from __future__ import annotations

from datetime import datetime, timezone, timedelta
from typing import Any
import time
import asyncio
import logging

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from ..core.errors import APIError
from .dependencies import (
    get_current_principal,
    get_logout_principal,
    get_mongo_database,
)
from .mongo_helpers import public_document

router = APIRouter()
logger = logging.getLogger(__name__)

_online_users_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_ONLINE_USERS_CACHE_SECONDS = 5.0

IDLE_AFTER = timedelta(minutes=5)
OFFLINE_AFTER = timedelta(minutes=2)


class HeartbeatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sessionId: str = Field(min_length=1, max_length=128)
    lastActivityAt: datetime | None = None
    deviceInfo: dict[str, Any] | None = None
    browserInfo: dict[str, Any] | None = None


class LogoutRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sessionId: str = Field(min_length=1, max_length=128)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def session_status(
    session: dict[str, Any],
    now: datetime,
) -> str:
    if session.get("logoutAt"):
        return "offline"
    heartbeat = session.get("lastHeartbeatAt")
    if not isinstance(heartbeat, datetime):
        return "offline"
    if heartbeat.tzinfo is None:
        heartbeat = heartbeat.replace(tzinfo=timezone.utc)
    if now - heartbeat > OFFLINE_AFTER:
        return "offline"
    activity = session.get("lastActivityAt") or heartbeat
    if not isinstance(activity, datetime):
        activity = heartbeat
    if activity.tzinfo is None:
        activity = activity.replace(tzinfo=timezone.utc)
    if now - activity > IDLE_AFTER:
        return "idle"
    return "online"


def summarize_sessions(
    sessions: list[dict[str, Any]],
    now: datetime,
) -> dict[str, Any]:
    active_sessions: list[dict[str, Any]] = []
    statuses: list[str] = []
    latest_activity: datetime | None = None
    for session in sessions:
        status = session_status(session, now)
        if status != "offline":
            active_sessions.append(session)
        statuses.append(status)
        candidate = session.get("lastActivityAt") or session.get("lastHeartbeatAt")
        if isinstance(candidate, datetime):
            if candidate.tzinfo is None:
                candidate = candidate.replace(tzinfo=timezone.utc)
            if latest_activity is None or candidate > latest_activity:
                latest_activity = candidate
    status = "online" if "online" in statuses else ("idle" if "idle" in statuses else "offline")
    return {
        "onlineStatus": status,
        "lastSeen": latest_activity,
        "activeSessions": len(active_sessions),
    }


async def get_user_session_summary(
    database: AsyncDatabase,
    user_id: str,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = now or utc_now()
    sessions = await database["user_sessions"].find(
        {"userId": user_id},
        {
            "sessionId": 1,
            "loginAt": 1,
            "lastActivityAt": 1,
            "lastHeartbeatAt": 1,
            "logoutAt": 1,
            "status": 1,
            "deviceInfo": 1,
            "browserInfo": 1,
        },
    ).to_list(length=100)

    return summarize_sessions(sessions, now)


@router.post("/heartbeat")
async def heartbeat(
    payload: HeartbeatRequest,
    request: Request,
    principal: dict[str, str] = Depends(get_current_principal),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    started = time.perf_counter()
    now = utc_now()
    activity = payload.lastActivityAt
    if activity is not None:
        if activity.tzinfo is None:
            activity = activity.replace(tzinfo=timezone.utc)
        activity = min(activity, now)
    else:
        activity = now

    status = "idle" if now - activity > IDLE_AFTER else "online"
    user_agent = request.headers.get("user-agent", "")[:300]
    browser_info = dict(payload.browserInfo or {})
    if user_agent:
        browser_info.setdefault("userAgent", user_agent)

    session_sid = str(principal.get("sid") or "")
    if not session_sid:
        raise APIError(
            403,
            "This login session is not active.",
        )

    if session_sid != payload.sessionId:
        raise APIError(
            403,
            "This login session is not active.",
        )

    document = {
        "userId": principal["id"],
        "sessionId": payload.sessionId,
        "lastActivityAt": activity,
        "lastHeartbeatAt": now,
        "logoutAt": None,
        "status": status,
        "deviceInfo": dict(payload.deviceInfo or {}),
        "browserInfo": browser_info,
    }
    try:
        result = await database["user_sessions"].update_one(
            {
                "userId": principal["id"],
                "sessionId": payload.sessionId,
                "$or": [
                    {"logoutAt": None},
                    {"logoutAt": {"$exists": False}},
                ],
                "revokedAt": {"$exists": False},
            },
            {
                "$set": document,
            },
        )
    except PyMongoError as error:
        raise APIError(503, "Activity status could not be updated") from error
    if not result.matched_count:
        raise APIError(
            403,
            "This login session has been revoked.",
        )

    response = JSONResponse(content={
        "status": status,
        "sessionId": payload.sessionId,
        "lastActivityAt": activity.isoformat(),
        "lastHeartbeatAt": now.isoformat(),
    })
    logger.info(
        "POST /api/activity/heartbeat completed in %.2fms",
        (time.perf_counter() - started) * 1000,
    )
    return response


@router.post("/logout")
async def logout_session(
    payload: LogoutRequest,
    principal: dict[str, str] = Depends(get_logout_principal),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    now = utc_now()
    session_sid = str(principal.get("sid") or "")
    if not session_sid or session_sid != payload.sessionId:
        raise APIError(
            403,
            "This login session is not active.",
        )
    try:
        result = await database["user_sessions"].update_one(
            {"userId": principal["id"], "sessionId": payload.sessionId},
            {
                "$set": {
                    "logoutAt": now,
                    "revokedAt": now,
                    "status": "offline",
                    "revocationReason": "LOGOUT",
                }
            },
        )
    except PyMongoError as error:
        raise APIError(503, "Session could not be logged out") from error
    return JSONResponse(content={"loggedOut": bool(result.matched_count)})


@router.get("/online-users")
async def online_users(
    principal: dict[str, str] = Depends(get_current_principal),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    started = time.perf_counter()
    cache_key = "admin" if principal["role"] == "ADMIN" else f"user:{principal['id']}"
    cached = _online_users_cache.get(cache_key)
    if cached:
        expires_at, cached_users = cached
        if time.monotonic() < expires_at:
            logger.info(
                "GET /api/activity/online-users completed in %.2fms (cache)",
                (time.perf_counter() - started) * 1000,
            )
            return JSONResponse(content=jsonable_encoder({"users": cached_users}))
        _online_users_cache.pop(cache_key, None)
    try:
        async def load_users():
            if principal["role"] == "ADMIN":
                return await database["users"].find(
                    {},
                    {"_id": 1, "name": 1, "fullName": 1, "email": 1},
                ).to_list(length=None)
            return await database["users"].find(
                {"email": principal["email"]},
                {"_id": 1, "name": 1, "fullName": 1, "email": 1},
            ).to_list(length=2)

        async def load_sessions():
            session_query = (
                {}
                if principal["role"] == "ADMIN"
                else {"userId": principal["id"]}
            )
            return await database["user_sessions"].find(
                session_query,
                {
                    "userId": 1,
                    "sessionId": 1,
                    "lastActivityAt": 1,
                    "lastHeartbeatAt": 1,
                    "logoutAt": 1,
                    "status": 1,
                },
            ).to_list(length=1000)

        users, sessions = await asyncio.gather(
            load_users(),
            load_sessions(),
        )

        now = utc_now()
        sessions_by_user: dict[str, list[dict[str, Any]]] = {}
        for session in sessions:
            sessions_by_user.setdefault(str(session.get("userId") or ""), []).append(session)

        result = []
        for user in users:
            user_id = str(user["_id"])
            summary = public_document(
                summarize_sessions(sessions_by_user.get(user_id, []), now)
            )
            public = public_document(user)
            result.append({
                "_id": public["_id"],
                "name": public.get("name") or public.get("fullName"),
                "fullName": public.get("fullName") or public.get("name"),
                "email": public.get("email"),
                **summary,
            })
    except PyMongoError as error:
        raise APIError(503, "Online status is unavailable") from error

    response = JSONResponse(content=jsonable_encoder({"users": result}))
    _online_users_cache[cache_key] = (
        time.monotonic() + _ONLINE_USERS_CACHE_SECONDS,
        result,
    )
    logger.info(
        "GET /api/activity/online-users completed in %.2fms",
        (time.perf_counter() - started) * 1000,
    )
    return response


@router.get("/users/{user_id}/sessions")
async def user_sessions(
    user_id: str,
    principal: dict[str, str] = Depends(get_current_principal),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    if principal["role"] != "ADMIN" and principal["id"] != user_id:
        raise APIError(403, "Insufficient permissions")

    now = utc_now()
    try:
        sessions = await database["user_sessions"].find(
            {"userId": user_id},
            {
                "_id": 0,
                "sessionId": 1,
                "loginAt": 1,
                "lastActivityAt": 1,
                "lastHeartbeatAt": 1,
                "logoutAt": 1,
                "deviceInfo": 1,
                "browserInfo": 1,
            },
        ).sort("lastHeartbeatAt", -1).to_list(length=100)
    except PyMongoError as error:
        raise APIError(503, "Session status is unavailable") from error

    safe_sessions = [
        {
            "sessionId": session["sessionId"],
            "loginAt": session.get("loginAt"),
            "lastActivityAt": session.get("lastActivityAt"),
            "lastHeartbeatAt": session.get("lastHeartbeatAt"),
            "logoutAt": session.get("logoutAt"),
            "status": session_status(session, now),
            "deviceInfo": session.get("deviceInfo") or {},
            "browserInfo": session.get("browserInfo") or {},
        }
        for session in sessions
    ]
    serialized_sessions = public_document({"sessions": safe_sessions})["sessions"]
    return JSONResponse(
        content=jsonable_encoder({"sessions": serialized_sessions})
    )
