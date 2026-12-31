import asyncio
import hashlib
import logging
import os
import re
import secrets
import smtplib
import ssl
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr
from typing import Any
from urllib.parse import quote, urlsplit
from uuid import uuid4

import bcrypt
import jwt
from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import DuplicateKeyError, PyMongoError

from ..core.config import parse_jwt_lifetime, settings
from ..core.errors import APIError
from .dependencies import VALID_ROLES, get_current_principal, get_mongo_database
from .mongo_helpers import id_query, public_document

logger = logging.getLogger(__name__)
router = APIRouter()
PASSWORD_RESET_EMAIL_RE = re.compile(
    r"^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@"
    r"[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?"
    r"(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+$",
    re.IGNORECASE,
)
PASSWORD_RESET_ACCEPTED_MESSAGE = (
    "If an account exists for this email, reset instructions may be delivered "
    "shortly. Contact your administrator if you do not receive an email."
)
PASSWORD_RESET_INVALID_MESSAGE = "Reset link is invalid or expired."


class RegisterRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    email: str | None = None
    password: str | None = None


class LoginRequest(BaseModel):
    email: str | None = None
    password: str | None = None


class ForgotPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str | None = None


class ResetPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    token: str | None = None
    password: str | None = None
    confirm_password: str | None = Field(default=None, alias="confirmPassword")


def _password_bytes(password: str) -> bytes:
    return password.encode("utf-8")[:72]


def _password_reset_email_configured() -> bool:
    if (
        not settings.smtp_configured
        or not PASSWORD_RESET_EMAIL_RE.fullmatch(settings.smtp_from_email)
    ):
        return False
    public_url = urlsplit(settings.app_public_url)
    if (
        not public_url.netloc
        or (
            os.getenv("NODE_ENV", "").casefold() == "production"
            and public_url.scheme != "https"
        )
    ):
        return False
    return True


def _send_password_reset_email(
    recipient: str,
    reset_url: str,
    expiration_minutes: int,
) -> None:
    message = EmailMessage()
    message["Subject"] = "Reset your Global Eagle password"
    message["From"] = formataddr((settings.smtp_from_name, settings.smtp_from_email))
    message["To"] = recipient
    message.set_content(
        "Hello,\n\n"
        "We received a request to reset the password for your Global Eagle "
        "Agency Workspace account.\n\n"
        f"Reset your password using this link:\n{reset_url}\n\n"
        f"This link expires in {expiration_minutes} minutes and can only be used "
        "once. If you did not request this change, you can ignore this email.\n"
    )

    smtp_client = smtplib.SMTP_SSL if settings.smtp_ssl else smtplib.SMTP
    with smtp_client(
        settings.smtp_host,
        settings.smtp_port,
        timeout=settings.smtp_timeout_seconds,
    ) as connection:
        if settings.smtp_starttls:
            connection.starttls(context=ssl.create_default_context())
        if settings.smtp_username:
            connection.login(settings.smtp_username, settings.smtp_password)
        connection.send_message(message)


def _sign_token(user: dict[str, Any], session_id: str | None = None) -> str:
    role = str(user.get("role", "")).strip().upper()
    if role not in VALID_ROLES:
        raise ValueError("User role is not supported")
    issued_at = datetime.now(timezone.utc)
    claims: dict[str, Any] = {
        "id": str(user["_id"]),
        "email": user["email"],
        "role": role,
        "iat": issued_at,
        "exp": issued_at + parse_jwt_lifetime(settings.jwt_expires_in),
    }
    if session_id:
        claims["sid"] = session_id
    return jwt.encode(
        claims,
        settings.jwt_secret,
        algorithm="HS256",
    )


def _public_user(user: dict[str, Any]) -> dict[str, Any]:
    safe_user = public_document(user)
    if isinstance(safe_user.get("role"), str):
        safe_user["role"] = safe_user["role"].strip().upper()
    return safe_user


async def _find_user_by_email(users: Any, email: str) -> dict[str, Any] | None:
    user = await users.find_one({"email": email})
    if user:
        return user
    return await users.find_one(
        {"email": {"$regex": f"^{re.escape(email)}$", "$options": "i"}}
    )


def _smtp_failure_reason(error: BaseException) -> str:
    reason = str(error).strip()
    return reason or error.__class__.__name__


@router.post("/forgot-password")
async def forgot_password(
    payload: ForgotPasswordRequest,
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    email = payload.email.strip().lower() if isinstance(payload.email, str) else ""
    if (
        not email
        or len(email) > 254
        or not PASSWORD_RESET_EMAIL_RE.fullmatch(email)
    ):
        return JSONResponse(
            status_code=400,
            content={"message": "Enter a valid email address"},
        )

    if not _password_reset_email_configured():
        logger.error(
            "Password reset unavailable: configure SMTP_HOST, SMTP_FROM_EMAIL, "
            "paired optional SMTP credentials, TLS transport, and an HTTPS "
            "APP_PUBLIC_URL in production"
        )
        return JSONResponse(
            status_code=503,
            content={
                "message": (
                    "Password reset email delivery is not configured. "
                    "Please contact your administrator."
                )
            },
        )

    try:
        user = await _find_user_by_email(database["users"], email)
        if user:
            logger.info(
                "Password reset account lookup succeeded; role=%s status=%s",
                str(user.get("role", "")).strip().upper() or "UNKNOWN",
                str(user.get("status", "")).strip().upper() or "UNKNOWN",
            )
            now = datetime.now(timezone.utc)
            raw_token = secrets.token_urlsafe(32)
            token_hash = hashlib.sha256(raw_token.encode("ascii")).hexdigest()
            tokens = database["password_reset_tokens"]
            await tokens.delete_many({"userId": user["_id"]})
            await tokens.insert_one(
                {
                    "userId": user["_id"],
                    "tokenHash": token_hash,
                    "createdAt": now,
                    "active": True,
                    "expiresAt": now + timedelta(
                        minutes=settings.password_reset_token_ttl_minutes
                    ),
                }
            )
            reset_url = (
                f"{settings.app_public_url.rstrip('/')}/reset-password"
                f"#token={quote(raw_token, safe='')}"
            )
            try:
                await asyncio.to_thread(
                    _send_password_reset_email,
                    email,
                    reset_url,
                    settings.password_reset_token_ttl_minutes,
                )
                logger.info("Password reset email accepted by SMTP provider")
            except (OSError, smtplib.SMTPException) as error:
                logger.error(
                    "Password reset email delivery failed: type=%s reason=%s",
                    error.__class__.__name__,
                    _smtp_failure_reason(error),
                )
        else:
            logger.info("Password reset account lookup completed; account_found=false")

    except DuplicateKeyError:
        logger.info(
            "Password reset request did not issue a token because a concurrent "
            "request already did"
        )
    except PyMongoError as error:
        logger.exception(
            "Password reset request could not access account storage (%s)",
            error.__class__.__name__,
        )
        raise APIError(503, "Password reset service is temporarily unavailable") from error

    return JSONResponse(
        status_code=202,
        content={"message": PASSWORD_RESET_ACCEPTED_MESSAGE},
    )


@router.post("/reset-password")
async def reset_password(
    payload: ResetPasswordRequest,
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    token = payload.token
    password = payload.password
    confirmation = payload.confirm_password
    if not token or len(token) > 256 or not password or confirmation is None:
        return JSONResponse(
            status_code=400,
            content={"message": "Reset token and password confirmation are required"},
        )
    if password != confirmation:
        return JSONResponse(
            status_code=400,
            content={"message": "Passwords do not match"},
        )
    if len(password) < 8 or len(password.encode("utf-8")) > 72:
        return JSONResponse(
            status_code=400,
            content={
                "message": (
                    "Password must be at least 8 characters and no more than "
                    "72 UTF-8 bytes"
                )
            },
        )

    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    now = datetime.now(timezone.utc)
    updated_at = now.isoformat(timespec="milliseconds").replace("+00:00", "Z")

    try:
        tokens = database["password_reset_tokens"]
        token_document = await tokens.find_one(
            {
                "tokenHash": token_hash,
                "expiresAt": {"$gt": now},
                "active": True,
            }
        )
        if not token_document:
            return JSONResponse(
                status_code=400,
                content={"message": PASSWORD_RESET_INVALID_MESSAGE},
            )

        password_hash = bcrypt.hashpw(
            _password_bytes(password), bcrypt.gensalt(10)
        ).decode("ascii")
        consumed = await tokens.update_one(
            {
                "_id": token_document["_id"],
                "expiresAt": {"$gt": now},
                "active": True,
            },
            {"$set": {"active": False, "usedAt": now}},
        )
        if not consumed.matched_count:
            return JSONResponse(
                status_code=400,
                content={"message": PASSWORD_RESET_INVALID_MESSAGE},
            )

        user_id = token_document["userId"]
        await tokens.update_many(
            {"userId": user_id, "active": True},
            {"$set": {"active": False, "usedAt": now}},
        )
        user_update = await database["users"].update_one(
            id_query(str(user_id)),
            {
                "$set": {
                    "password": password_hash,
                    "updatedAt": updated_at,
                },
                "$unset": {
                    "passwordHash": "",
                    "password_hash": "",
                },
            },
        )
        if not user_update.matched_count:
            logger.warning("Password reset token owner no longer exists")
            return JSONResponse(
                status_code=400,
                content={"message": PASSWORD_RESET_INVALID_MESSAGE},
            )
    except PyMongoError as error:
        logger.exception(
            "Password reset could not access account storage (%s)",
            error.__class__.__name__,
        )
        raise APIError(503, "Password reset service is temporarily unavailable") from error

    return JSONResponse(
        status_code=200,
        content={"message": "Password reset successful"},
    )


def _user_id(email: str) -> str:
    digest = hashlib.sha256(email.encode("utf-8")).hexdigest()
    return f"user-{digest}"


def _token_response(user: dict[str, Any]) -> dict[str, Any]:
    token = _sign_token(user)
    return {
        "token": token,
        "access_token": token,
        "user": _public_user(user),
    }


@router.post("/register")
async def register_user(
    payload: RegisterRequest,
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    name = payload.name.strip() if isinstance(payload.name, str) else ""
    email = payload.email.strip().lower() if isinstance(payload.email, str) else ""
    password = payload.password
    if not name or not email or not password:
        return JSONResponse(
            status_code=400,
            content={"message": "Name, email, and password are required"},
        )
    if len(password) < 8:
        return JSONResponse(
            status_code=400,
            content={"message": "Password must be at least 8 characters"},
        )

    now = (
        datetime.now(timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )
    user = {
        "_id": _user_id(email),
        "name": name,
        "email": email,
        "password": bcrypt.hashpw(_password_bytes(password), bcrypt.gensalt(10)).decode(
            "ascii"
        ),
        "role": "STAFF",
        "status": "INACTIVE",
        "createdAt": now,
        "updatedAt": now,
    }

    try:
        users = database["users"]
        if await _find_user_by_email(users, email):
            return JSONResponse(
                status_code=409, content={"message": "User already exists"}
            )
        await users.insert_one(user)
    except DuplicateKeyError:
        return JSONResponse(
            status_code=409, content={"message": "User already exists"}
        )
    except PyMongoError as error:
        logger.exception("Could not register user: %s", error.__class__.__name__)
        raise APIError(503, "User storage is unavailable") from error

    return JSONResponse(
        status_code=202,
        content={
            "message": "Registration submitted. An administrator must activate your Staff account before you can sign in."
        },
    )


@router.post("/login")
async def login_user(
    payload: LoginRequest,
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    logger.info("Login request received")
    email = payload.email.strip().lower() if isinstance(payload.email, str) else ""
    password = payload.password
    if not email or not password:
        logger.warning("Login rejected: missing credentials")
        return JSONResponse(
            status_code=400,
            content={"message": "Email and password are required"},
        )

    try:
        users = database["users"]
        user = await _find_user_by_email(users, email)
    except PyMongoError as error:
        logger.exception("Could not load user for login: %s", error.__class__.__name__)
        raise APIError(503, "User storage is unavailable") from error

    if not user:
        logger.warning("Login rejected: user lookup failed")
        return JSONResponse(
            status_code=401, content={"message": "Invalid credentials"}
        )

    account_status = user.get("status")
    account_is_active = not (
        account_status is not None
        and str(account_status).strip().upper() != "ACTIVE"
    ) and user.get("isActive") is not False
    logger.info("Login account lookup succeeded; active=%s", account_is_active)
    if not account_is_active:
        account_status = str(account_status or "").strip().upper()
        logger.warning(
            "Login rejected: account inactive userId=%s status=%s",
            str(user.get("_id") or ""),
            account_status or "INACTIVE",
        )
        if account_status == "SUSPENDED":
            return JSONResponse(
                status_code=403,
                content={
                    "message": "Your account has been suspended. Please contact your administrator."
                },
            )
        return JSONResponse(
            status_code=403,
            content={
                "message": "Your account has been deactivated. Please contact your administrator."
            },
        )
    stored_role = str(user.get("role", "")).strip().upper()
    if stored_role not in VALID_ROLES:
        logger.warning("Login rejected: unsupported account role")
        return JSONResponse(
            status_code=403,
            content={"message": "Account role is not supported; contact an administrator"},
        )

    stored_hash = (
        user.get("password")
        or user.get("passwordHash")
        or user.get("password_hash")
    )
    if isinstance(stored_hash, str):
        try:
            password_matches = bcrypt.checkpw(
                _password_bytes(password), stored_hash.encode("ascii")
            )
        except (ValueError, TypeError):
            password_matches = False
    else:
        password_matches = False

    if not password_matches:
        logger.warning("Login rejected: password verification failed")
        return JSONResponse(
            status_code=401, content={"message": "Invalid credentials"}
        )
    logger.info("Login password verification succeeded")

    session_id = str(uuid4())

    try:
        now = datetime.now(timezone.utc)
        await database["user_sessions"].update_one(
            {"userId": str(user["_id"]), "sessionId": session_id},
            {
                "$setOnInsert": {
                    "userId": str(user["_id"]),
                    "sessionId": session_id,
                    "lastActivityAt": now,
                    "lastHeartbeatAt": now,
                    "logoutAt": None,
                    "status": "online",
                    "loginAt": now,
                },
            },
            upsert=True,
        )
        token = _sign_token(user, session_id)
    except (KeyError, TypeError, ValueError, PyMongoError):
        logger.exception("JWT generation failed")
        return JSONResponse(
            status_code=500,
            content={"message": "Authentication token could not be generated"},
        )
    logger.info("Login JWT generation succeeded")

    response_payload = {
        "message": "Login successful",
        "token": token,
        "access_token": token,
        "sessionId": session_id,
        "user": _public_user(user),
    }
    return JSONResponse(status_code=200, content=response_payload)


@router.get("/me")
async def get_current_user(
    principal: dict[str, str] = Depends(get_current_principal),
    database: AsyncDatabase = Depends(get_mongo_database),
) -> JSONResponse:
    try:
        users = database["users"]
        user = await users.find_one(id_query(principal["id"]))
        if not user:
            user = await _find_user_by_email(users, principal["email"])
    except PyMongoError as error:
        logger.exception("Could not load current user: %s", error.__class__.__name__)
        raise APIError(503, "User storage is unavailable") from error

    if not user:
        return JSONResponse(status_code=404, content={"message": "User not found"})
    return JSONResponse(content={"user": _public_user(user)})
