from __future__ import annotations

import base64
import binascii
import asyncio
import logging
import re
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from bson import json_util
from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from pymongo.asynchronous.database import AsyncDatabase
from pymongo.errors import PyMongoError
from starlette.background import BackgroundTask

from ..core.config import PROJECT_ROOT, settings as app_settings
from ..core.errors import APIError
from .dependencies import get_current_principal, get_mongo_database, require_roles
from .mongo_helpers import id_query, public_document

logger = logging.getLogger(__name__)
router = APIRouter()
BACKUP_DIRECTORY = PROJECT_ROOT / "backend" / "storage" / "backups"
MAX_LOGO_BYTES = 2 * 1024 * 1024
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
PHONE_PATTERN = re.compile(r"^[+0-9().\-\s]{5,32}$")
IMAGE_DATA_PATTERN = re.compile(r"^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$")



def _validate_image_data(value: str | None) -> str | None:
    if value is None or value == "":
        return value
    match = IMAGE_DATA_PATTERN.fullmatch(value)
    if not match:
        raise ValueError("Use a PNG, JPEG, or WebP image")
    if len(match.group(2)) > 4 * ((MAX_LOGO_BYTES + 2) // 3):
        raise ValueError("Image must be smaller than 5 MB")
    try:
        decoded = base64.b64decode(match.group(2), validate=True)
    except binascii.Error as error:
        raise ValueError("The image data is invalid") from error
    if not decoded or len(decoded) > MAX_LOGO_BYTES:
        raise ValueError("Image must be smaller than 5 MB")
    image_type = match.group(1)
    valid_signature = (
        decoded.startswith(b"\x89PNG\r\n\x1a\n")
        if image_type == "png"
        else decoded.startswith(b"\xff\xd8\xff")
        if image_type == "jpeg"
        else decoded.startswith(b"RIFF") and decoded[8:12] == b"WEBP"
    )
    if not valid_signature:
        raise ValueError("The image content does not match its file type")
    return value


class APIModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GeneralSettings(APIModel):
    appName: str | None = Field(default=None, max_length=100)
    language: str | None = None
    dateFormat: str | None = None
    timezone: str | None = None

    @field_validator("language")
    @classmethod
    def valid_language(cls, value: str | None) -> str | None:
        if value is not None and value not in {"en", "kh"}:
            raise ValueError("Language must be en or kh")
        return value

    @field_validator("dateFormat")
    @classmethod
    def valid_date_format(cls, value: str | None) -> str | None:
        if value is not None and value not in {"YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"}:
            raise ValueError("Unsupported date format")
        return value

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str | None) -> str | None:
        if value is not None:
            try:
                ZoneInfo(value)
            except (ZoneInfoNotFoundError, ValueError) as error:
                raise ValueError("Unknown time zone") from error
        return value


class AgencySettings(APIModel):
    name: str | None = Field(default=None, max_length=120)
    logoDataUrl: str | None = None
    businessAddress: str | None = Field(default=None, max_length=500)
    phone: str | None = Field(default=None, max_length=32)
    officialEmail: str | None = Field(default=None, max_length=254)
    website: str | None = Field(default=None, max_length=200)
    description: str | None = Field(default=None, max_length=2000)

    @field_validator("phone")
    @classmethod
    def valid_phone(cls, value: str | None) -> str | None:
        if value and not PHONE_PATTERN.fullmatch(value):
            raise ValueError("Enter a valid phone number")
        return value

    @field_validator("officialEmail")
    @classmethod
    def valid_email(cls, value: str | None) -> str | None:
        if value and not EMAIL_PATTERN.fullmatch(value):
            raise ValueError("Enter a valid email address")
        return value.lower() if value else value

    @field_validator("website")
    @classmethod
    def valid_website(cls, value: str | None) -> str | None:
        if value and not re.fullmatch(r"https?://[^\s/$.?#].[^\s]*", value, re.IGNORECASE):
            raise ValueError("Website must start with http:// or https://")
        return value

    @field_validator("logoDataUrl")
    @classmethod
    def valid_logo(cls, value: str | None) -> str | None:
        return _validate_image_data(value)


class GlobalSettingsUpdate(APIModel):
    general: GeneralSettings | None = None
    agency: AgencySettings | None = None


class NotificationPreferences(APIModel):
    visaApplications: bool = True
    documentUploads: bool = True
    verificationCompleted: bool = True
    applicationStatusChanges: bool = True
    verificationFailures: bool = True
    systemAlerts: bool = True


class UserPreferences(APIModel):
    language: str = "en"
    theme: str = "light"
    dateFormat: str = "YYYY-MM-DD"
    timezone: str = "Asia/Phnom_Penh"
    notifications: NotificationPreferences = Field(default_factory=NotificationPreferences)

    @field_validator("language")
    @classmethod
    def valid_language(cls, value: str) -> str:
        if value not in {"en", "kh"}:
            raise ValueError("Language must be en or kh")
        return value

    @field_validator("theme")
    @classmethod
    def valid_theme(cls, value: str) -> str:
        if value not in {"light", "dark"}:
            raise ValueError("Theme must be light or dark")
        return value

    @field_validator("dateFormat")
    @classmethod
    def valid_date_format(cls, value: str) -> str:
        if value not in {"YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"}:
            raise ValueError("Unsupported date format")
        return value

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise ValueError("Unknown time zone") from error
        return value


class ProfileUpdate(APIModel):
    fullName: str | None = Field(default=None, min_length=1, max_length=120)
    email: str | None = Field(default=None, max_length=254)
    phone: str | None = Field(default=None, max_length=32)
    avatarDataUrl: str | None = None

    @field_validator("email")
    @classmethod
    def valid_email(cls, value: str | None) -> str | None:
        if value is not None and not EMAIL_PATTERN.fullmatch(value.strip()):
            raise ValueError("Enter a valid email address")
        return value.strip().lower() if value else value

    @field_validator("phone")
    @classmethod
    def valid_phone(cls, value: str | None) -> str | None:
        if value and not PHONE_PATTERN.fullmatch(value):
            raise ValueError("Enter a valid phone number")
        return value

    @field_validator("avatarDataUrl")
    @classmethod
    def valid_avatar(cls, value: str | None) -> str | None:
        return _validate_image_data(value)


class PasswordUpdate(APIModel):
    currentPassword: str = Field(min_length=1, max_length=128)
    newPassword: str = Field(min_length=8, max_length=128)


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def record_activity(
    database: AsyncDatabase,
    actor: dict[str, str],
    action: str,
    module: str,
    result: str = "success",
) -> None:
    await database["settings_activity"].insert_one(
        {
            "_id": str(uuid.uuid4()),
            "userId": actor["id"],
            "userEmail": actor["email"],
            "action": action,
            "module": module,
            "result": result,
            "createdAt": _now(),
        }
    )


def _global_settings(document: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "general": (document or {}).get("general", {}),
        "agency": (document or {}).get("agency", {}),
        "updatedAt": (document or {}).get("updatedAt"),
    }


@router.get("/global")
async def get_global_settings(
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN", "STAFF")),
) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        document = await database["app_settings"].find_one({"_id": "global"})
    except PyMongoError as error:
        logger.exception("Could not load global settings")
        raise APIError(503, "Settings are unavailable") from error
    result = _global_settings(document)
    logger.info(
        "GET /api/settings/global completed in %.2fms",
        (time.perf_counter() - started) * 1000,
    )
    return result


@router.patch("/global")
async def update_global_settings(
    payload: GlobalSettingsUpdate,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> dict[str, Any]:
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise APIError(400, "No settings were provided")
    update = {f"{section}.{key}": value for section, values in changes.items() for key, value in values.items()}
    if not update:
        raise APIError(400, "No settings were provided")
    update["updatedAt"] = _now()
    update["updatedBy"] = principal["id"]
    try:
        await database["app_settings"].update_one(
            {"_id": "global"}, {"$set": update}, upsert=True
        )
        await record_activity(database, principal, "Updated global settings", "Settings")
        document = await database["app_settings"].find_one({"_id": "global"})
    except PyMongoError as error:
        logger.exception("Could not save global settings")
        raise APIError(503, "Settings could not be saved") from error
    result = _global_settings(document)
    return result


@router.delete("/global/general")
async def reset_general_settings(
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> dict[str, Any]:
    try:
        await database["app_settings"].update_one(
            {"_id": "global"},
            {
                "$unset": {"general": ""},
                "$set": {"updatedAt": _now(), "updatedBy": principal["id"]},
            },
        )
        await record_activity(database, principal, "Reset general settings", "Settings")
        document = await database["app_settings"].find_one({"_id": "global"})
    except PyMongoError as error:
        logger.exception("Could not reset general settings")
        raise APIError(503, "General settings could not be reset") from error
    result = _global_settings(document)
    return result


@router.get("/preferences")
async def get_preferences(
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(get_current_principal),
) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        global_document = await database["app_settings"].find_one({"_id": "global"})
    except PyMongoError as error:
        logger.exception("Could not load user preferences")
        raise APIError(503, "Preferences are unavailable") from error
    preferences = principal.get("preferences")
    if not isinstance(preferences, dict):
        try:
            user = await database["users"].find_one(id_query(principal["id"]))
        except PyMongoError as error:
            logger.exception("Could not load user preferences")
            raise APIError(503, "Preferences are unavailable") from error
        if not user:
            raise APIError(404, "User not found")
        preferences = user.get("preferences")
        if not isinstance(preferences, dict):
            preferences = {}
    general_defaults = (global_document or {}).get("general", {})
    result = {
        "language": preferences.get("language", general_defaults.get("language", "en")),
        "theme": preferences.get("theme", "light"),
        "dateFormat": preferences.get(
            "dateFormat", general_defaults.get("dateFormat", "YYYY-MM-DD")
        ),
        "timezone": preferences.get(
            "timezone", general_defaults.get("timezone", "Asia/Phnom_Penh")
        ),
        "notifications": preferences.get(
            "notifications", NotificationPreferences().model_dump()
        ),
    }
    logger.info(
        "GET /api/settings/preferences completed in %.2fms",
        (time.perf_counter() - started) * 1000,
    )
    return result


@router.put("/preferences")
async def update_preferences(
    payload: UserPreferences,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(get_current_principal),
) -> dict[str, Any]:
    preferences = payload.model_dump()
    try:
        result = await database["users"].update_one(
            id_query(principal["id"]),
            {"$set": {"preferences": preferences, "updatedAt": _now()}},
        )
        if not result.matched_count:
            raise APIError(404, "User not found")
        await record_activity(database, principal, "Updated preferences", "Preferences")
    except PyMongoError as error:
        logger.exception("Could not save user preferences")
        raise APIError(503, "Preferences could not be saved") from error
    return preferences


@router.patch("/profile")
async def update_profile(
    payload: ProfileUpdate,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(get_current_principal),
) -> dict[str, Any]:
    changes = payload.model_dump(exclude_unset=True)
    if not changes:
        raise APIError(400, "No profile fields were provided")
    if "fullName" in changes:
        changes["name"] = changes.pop("fullName").strip()
        if not changes["name"]:
            raise APIError(400, "Name cannot be empty")
    if "email" in changes and changes["email"] != principal["email"]:
        try:
            collision = await database["users"].find_one(
                {"email": {"$regex": f"^{re.escape(changes['email'])}$", "$options": "i"}}
            )
        except PyMongoError as error:
            logger.exception("Could not validate profile email")
            raise APIError(503, "Profile could not be saved") from error
        if collision and str(collision.get("_id")) != principal["id"]:
            raise APIError(409, "Email address is already in use")
    changes["updatedAt"] = _now()
    try:
        result = await database["users"].update_one(id_query(principal["id"]), {"$set": changes})
        if not result.matched_count:
            raise APIError(404, "User not found")
        user = await database["users"].find_one(id_query(principal["id"]))
        await record_activity(database, principal, "Updated account profile", "Account")
    except PyMongoError as error:
        logger.exception("Could not save account profile")
        raise APIError(503, "Profile could not be saved") from error
    return {"user": public_document(user)}


@router.post("/password")
async def update_password(
    payload: PasswordUpdate,
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(get_current_principal),
) -> dict[str, str]:
    import bcrypt

    try:
        user = await database["users"].find_one(id_query(principal["id"]))
    except PyMongoError as error:
        logger.exception("Could not load account for password change")
        raise APIError(503, "Password could not be changed") from error
    if not user:
        raise APIError(404, "User not found")
    password_field = next(
        (key for key in ("password", "passwordHash", "password_hash") if isinstance(user.get(key), str)),
        None,
    )
    stored_hash = user.get(password_field) if password_field else None
    try:
        valid = isinstance(stored_hash, str) and bcrypt.checkpw(
            payload.currentPassword.encode("utf-8")[:72], stored_hash.encode("ascii")
        )
    except (ValueError, TypeError):
        valid = False
    if not valid:
        raise APIError(400, "Current password is incorrect")
    if payload.currentPassword == payload.newPassword:
        raise APIError(400, "Choose a different password")
    new_hash = bcrypt.hashpw(
        payload.newPassword.encode("utf-8")[:72], bcrypt.gensalt(10)
    ).decode("ascii")
    try:
        await database["users"].update_one(
            id_query(principal["id"]),
            {"$set": {password_field or "password": new_hash, "updatedAt": _now()}},
        )
        await record_activity(database, principal, "Changed account password", "Security")
    except PyMongoError as error:
        logger.exception("Could not update account password")
        raise APIError(503, "Password could not be changed") from error
    return {"message": "Password changed"}


@router.get("/system")
async def get_system_configuration(
    request: Request,
    _principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> dict[str, Any]:
    started = time.perf_counter()
    database_status = getattr(request.app.state, "database_status", "disconnected")
    client = getattr(request.app.state, "mongo_client", None)

    async def ping_database() -> str:
        if client is None:
            return database_status
        try:
            await client.admin.command("ping")
            return "connected"
        except PyMongoError:
            logger.exception("MongoDB ping failed while loading system settings")
            return "disconnected"

    ai_health: dict[str, Any] = {}

    async def load_ai_health() -> dict[str, Any]:
        try:
            import httpx

            async with httpx.AsyncClient(timeout=2.0) as ai_client:
                response = await ai_client.get(f"{app_settings.ai_service_url}/health")
                if response.is_success:
                    health_payload = response.json()
                    if isinstance(health_payload, dict):
                        return health_payload
        except (httpx.HTTPError, ValueError):
            return {}
        return {}

    database_status, ai_health = await asyncio.gather(
        ping_database(),
        load_ai_health(),
    )
    ai_status = (
        "healthy"
        if ai_health.get("health_status") == "healthy"
        else "unavailable"
    )
    provider = str(ai_health.get("provider") or "Local OCR service")
    max_upload_bytes = ai_health.get("max_file_size")
    if not isinstance(max_upload_bytes, int) or max_upload_bytes <= 0:
        max_upload_bytes = app_settings.max_file_size
    max_pages = ai_health.get("max_pdf_pages")
    if not isinstance(max_pages, int) or max_pages <= 0:
        max_pages = None
    result = {
        "database": {"type": "MongoDB", "status": database_status},
        "ocr": {
            "status": ai_status,
            "provider": provider,
            "languages": ["English", "Khmer"],
            "maxUploadBytes": max_upload_bytes,
            "maxPdfPages": max_pages,
            "processingTimeoutSeconds": app_settings.ai_service_timeout_seconds,
            "configurationEditable": False,
        },
        "uploads": {
            "maxFileSizeBytes": max_upload_bytes,
            "allowedFileTypes": ["PDF", "JPEG", "PNG", "WebP"],
            "pageLimit": max_pages,
        },
        "verification": {
            "status": "configured",
            "requirementsSource": "Requirements Management",
            "configurationEditable": False,
        },
    }
    logger.info(
        "GET /api/settings/system completed in %.2fms",
        (time.perf_counter() - started) * 1000,
    )
    return result


def _remove_file(path: Path) -> None:
    path.unlink(missing_ok=True)


async def _write_archive(database: AsyncDatabase, destination: Path) -> int:
    BACKUP_DIRECTORY.mkdir(parents=True, exist_ok=True)
    collection_names = await database.list_collection_names()
    count = 0
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for collection_name in sorted(
            name for name in collection_names if name not in {"settings_backups"}
        ):
            documents = await database[collection_name].find({}).to_list(length=None)
            archive.writestr(
                f"collections/{collection_name}.json",
                json_util.dumps(documents, json_options=json_util.CANONICAL_JSON_OPTIONS),
            )
            count += len(documents)
        archive.writestr(
            "manifest.json",
            json_util.dumps(
                {
                    "database": "MongoDB",
                    "createdAt": _now(),
                    "collectionCount": len(collection_names),
                    "documentCount": count,
                },
                json_options=json_util.CANONICAL_JSON_OPTIONS,
            ),
        )
    return count


@router.post("/backups")
async def create_backup(
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> dict[str, Any]:
    backup_id = str(uuid.uuid4())
    path = BACKUP_DIRECTORY / f"{backup_id}.zip"
    try:
        document_count = await _write_archive(database, path)
        metadata = {
            "_id": backup_id,
            "fileName": path.name,
            "documentCount": document_count,
            "createdAt": _now(),
            "createdBy": principal["id"],
            "status": "completed",
        }
        await database["settings_backups"].insert_one(metadata)
    except (PyMongoError, OSError, zipfile.BadZipFile) as error:
        _remove_file(path)
        logger.exception("Database backup failed")
        raise APIError(503, "Database backup failed") from error
    return public_document(metadata)


@router.get("/backups")
async def list_backups(
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        records = await database["settings_backups"].find({}).to_list(length=None)
    except PyMongoError as error:
        logger.exception("Could not load backup history")
        raise APIError(503, "Backup history is unavailable") from error
    records.sort(key=lambda item: item.get("createdAt") or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
    result = {"backups": [public_document(item) for item in records[:100]]}
    logger.info(
        "GET /api/settings/backups completed in %.2fms",
        (time.perf_counter() - started) * 1000,
    )
    return result


@router.get("/backups/{backup_id}/download")
async def download_backup(
    backup_id: str,
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> FileResponse:
    try:
        record = await database["settings_backups"].find_one({"_id": backup_id})
    except PyMongoError as error:
        logger.exception("Could not find requested backup")
        raise APIError(503, "Backup is unavailable") from error
    if not record or record.get("fileName") != f"{backup_id}.zip":
        raise APIError(404, "Backup not found")
    path = (BACKUP_DIRECTORY / record["fileName"]).resolve()
    if path.parent != BACKUP_DIRECTORY.resolve() or not path.is_file():
        raise APIError(404, "Backup file not found")
    return FileResponse(
        path,
        media_type="application/zip",
        filename=path.name,
        headers={"Cache-Control": "no-store"},
    )


@router.get("/export")
async def export_data(
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(require_roles("ADMIN")),
) -> FileResponse:
    path = BACKUP_DIRECTORY / f"export-{uuid.uuid4()}.zip"
    try:
        document_count = await _write_archive(database, path)
        await record_activity(database, principal, "Exported application data", "Data & Backup")
    except (PyMongoError, OSError, zipfile.BadZipFile) as error:
        _remove_file(path)
        logger.exception("Application data export failed")
        raise APIError(503, "Application data export failed") from error
    return FileResponse(
        path,
        media_type="application/zip",
        filename="global-eagle-data-export.zip",
        headers={"Cache-Control": "no-store", "X-Export-Document-Count": str(document_count)},
        background=BackgroundTask(_remove_file, path),
    )


@router.get("/activity")
async def get_activity(
    database: AsyncDatabase = Depends(get_mongo_database),
    principal: dict[str, str] = Depends(get_current_principal),
    email: str | None = Query(default=None, max_length=254),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=200, ge=1, le=200),
) -> dict[str, Any]:
    query = {} if principal["role"] == "ADMIN" else {"userId": principal["id"]}
    if email and email.strip():
        query["userEmail"] = email.strip()
    try:
        records = await (
            database["settings_activity"]
            .find(query)
            .sort("createdAt", -1)
            .skip(skip)
            .limit(limit)
            .to_list(length=limit)
        )
    except PyMongoError as error:
        logger.exception("Could not load settings activity")
        raise APIError(503, "Activity history is unavailable") from error
    return {"activity": [public_document(item) for item in records]}


@router.get("/activity/users")
async def get_activity_users(
    database: AsyncDatabase = Depends(get_mongo_database),
    _principal: dict[str, str] = Depends(require_roles("ADMIN")),
    search: str = Query(default="", max_length=254),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=10, ge=1, le=100),
) -> dict[str, Any]:
    try:
        users = await database["users"].find(
            {},
            {"_id": 1, "name": 1, "email": 1, "avatarDataUrl": 1},
        ).to_list(length=None)
        activity_cursor = await database["settings_activity"].aggregate(
            [
                {
                    "$group": {
                        "_id": {
                            "userId": "$userId",
                            "userEmail": "$userEmail",
                        },
                        "activityCount": {"$sum": 1},
                        "lastActivity": {"$max": "$createdAt"},
                    }
                }
            ]
        )
        activity_groups = await activity_cursor.to_list(length=None)
    except PyMongoError as error:
        logger.exception("Could not load activity users")
        raise APIError(503, "Activity history is unavailable") from error
    users_by_id = {str(user["_id"]): user for user in users if "_id" in user}
    search_text = search.strip().casefold()
    activity_users = []
    for group in activity_groups:
        identity = group.get("_id") or {}
        user = users_by_id.get(str(identity.get("userId")), {})
        email = str(identity.get("userEmail") or user.get("email") or "").strip()
        if not email:
            continue
        name = str(user.get("name") or email).strip()
        if search_text and search_text not in name.casefold() and search_text not in email.casefold():
            continue
        last_activity = group.get("lastActivity")
        if isinstance(last_activity, datetime) and last_activity.tzinfo is None:
            last_activity = last_activity.replace(tzinfo=timezone.utc)
        activity_users.append(
            {
                "name": name,
                "email": email,
                "avatarDataUrl": user.get("avatarDataUrl"),
                "activityCount": group.get("activityCount", 0),
                "lastActivity": last_activity,
            }
        )
    activity_users.sort(
        key=lambda item: (
            item["lastActivity"] or datetime.min.replace(tzinfo=timezone.utc),
            item["email"].casefold(),
        ),
        reverse=True,
    )
    total = len(activity_users)
    return {"users": activity_users[skip : skip + limit], "total": total}
