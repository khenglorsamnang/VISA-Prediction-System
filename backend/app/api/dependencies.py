import logging
import asyncio
from typing import Any

import jwt
from fastapi import Depends, Request
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError

from ..core.config import settings
from ..core.errors import APIError
from .mongo_helpers import id_query

VALID_ROLES = frozenset({"ADMIN", "STAFF"})
logger = logging.getLogger(__name__)


def get_mongo_database(request: Request) -> AsyncDatabase:
    database = getattr(request.app.state, "database", None)
    if database is None:
        raise APIError(503, "MongoDB client is not initialized")
    return database


async def get_current_principal(request: Request) -> dict[str, str]:
    auth_header = request.headers.get("authorization", "").strip()
    parts = auth_header.split(None, 1)
    token = parts[1].strip() if len(parts) == 2 and parts[0].lower() == "bearer" else ""
    if not token:
        logger.warning("Authentication rejected: bearer token missing")
        raise APIError(401, "Authentication required")

    try:
        claims: Any = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=["HS256"],
            options={"require": ["exp"]},
        )
    except jwt.InvalidTokenError as error:
        logger.warning(
            "Authentication rejected: invalid or expired JWT (%s)",
            error.__class__.__name__,
        )
        raise APIError(401, "Invalid or expired token") from error

    if not isinstance(claims, dict) or not all(
        isinstance(claims.get(field), str) and claims[field]
        for field in ("id", "email", "role")
    ):
        logger.warning("Authentication rejected: required JWT claims missing")
        raise APIError(401, "Invalid or expired token")
    role = claims["role"].strip().upper()
    if role not in VALID_ROLES:
        logger.warning("Authentication rejected: unknown role")
        raise APIError(403, "Insufficient permissions")

    database = getattr(request.app.state, "database", None)
    if database is not None:
        session_id = str(claims.get("sid") or "")
        if not session_id:
            raise APIError(
                403,
                "This login session is not active.",
            )
        async def load_session():
            return await database["user_sessions"].find_one(
                {
                    "userId": claims["id"],
                    "sessionId": session_id,
                },
                {"logoutAt": 1, "revokedAt": 1, "status": 1, "lastHeartbeatAt": 1},
            )

        async def load_user():
            return await database["users"].find_one(
                id_query(claims["id"]),
                {"status": 1, "isActive": 1, "preferences": 1, "role": 1},
            )

        try:
            session, user = await asyncio.gather(
                load_session(),
                load_user(),
            )
        except (AttributeError, TypeError):
            session, user = None, None
        except (PyMongoError, TypeError, ValueError) as error:
            logger.exception("Could not verify session or account status")
            raise APIError(503, "Account status could not be verified") from error
        if (
            not session
            or session.get("logoutAt")
            or session.get("revokedAt")
        ):
            raise APIError(
                403,
                "This login session has been revoked.",
            )
        if not user:
            raise APIError(401, "Invalid or expired token")
        account_status = str(user.get("status") or "ACTIVE").strip().upper()
        if account_status == "INACTIVE" or user.get("isActive") is False:
            raise APIError(
                403,
                "Your account has been deactivated. Please contact your administrator.",
            )
        if account_status == "SUSPENDED":
            raise APIError(
                403,
                "Your account has been suspended. Please contact your administrator.",
            )
    return {
        "id": claims["id"],
        "email": claims["email"],
        "role": role,
        "sid": claims.get("sid", ""),
        "preferences": user.get("preferences", {}) if isinstance(user, dict) else {},
    }


async def get_logout_principal(request: Request) -> dict[str, str]:
    auth_header = request.headers.get("authorization", "").strip()
    parts = auth_header.split(None, 1)
    token = parts[1].strip() if len(parts) == 2 and parts[0].lower() == "bearer" else ""
    if not token:
        logger.warning("Logout rejected: bearer token missing")
        raise APIError(401, "Authentication required")

    try:
        claims: Any = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=["HS256"],
            options={"require": ["exp"], "verify_exp": False},
        )
    except jwt.InvalidTokenError as error:
        logger.warning(
            "Logout rejected: invalid JWT (%s)",
            error.__class__.__name__,
        )
        raise APIError(401, "Invalid or expired token") from error

    if not isinstance(claims, dict) or not all(
        isinstance(claims.get(field), str) and claims[field]
        for field in ("id", "email", "role", "sid")
    ):
        logger.warning("Logout rejected: required JWT claims missing")
        raise APIError(401, "Invalid or expired token")
    role = claims["role"].strip().upper()
    if role not in VALID_ROLES:
        logger.warning("Logout rejected: unknown role")
        raise APIError(403, "Insufficient permissions")
    return {
        "id": claims["id"],
        "email": claims["email"],
        "role": role,
        "sid": claims["sid"],
    }


def require_roles(*roles: str):
    async def check_role(
        principal: dict[str, str] = Depends(get_current_principal),
    ) -> dict[str, str]:
        allowed_roles = {role.strip().upper() for role in roles}
        principal_role = principal["role"].strip().upper()
        if principal_role not in allowed_roles:
            logger.warning(
                "Role authorization denied for role=%s", principal_role
            )
            raise APIError(403, "Insufficient permissions")
        logger.info("Role authorization granted for role=%s", principal_role)
        return principal

    return check_role
