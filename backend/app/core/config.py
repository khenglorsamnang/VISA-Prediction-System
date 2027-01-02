import math
import os
import re
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import dotenv_values, load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parents[3]
ENV_FILE = PROJECT_ROOT / ".env"


def _load_environment_file() -> None:
    values = dotenv_values(ENV_FILE)
    load_dotenv(ENV_FILE, override=False)
    for key, value in values.items():
        if value is not None and not os.getenv(key, "").strip():
            os.environ[key] = value


_load_environment_file()

BANK_STATEMENT_MAX_FILE_SIZE = 50 * 1024 * 1024


def _csv_values(value: str) -> tuple[str, ...]:
    return tuple(item.strip().rstrip("/") for item in value.split(",") if item.strip())


def _env_bool(name: str, default: bool | None) -> bool | None:
    value = os.getenv(name)
    if value is None:
        return default
    normalized = value.strip().casefold()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ValueError(f"{name} must be a boolean value")


def _env_int(name: str, default: int | None) -> int | None:
    value = os.getenv(name)
    if value is None or not value.strip():
        return default
    try:
        return int(value.strip())
    except ValueError as error:
        raise ValueError(f"{name} must be an integer") from error


def _env_float(name: str, default: float | None) -> float | None:
    value = os.getenv(name)
    if value is None or not value.strip():
        return default
    try:
        return float(value.strip())
    except ValueError as error:
        raise ValueError(f"{name} must be a number") from error


def parse_jwt_lifetime(value: str) -> timedelta:
    match = re.fullmatch(
        r"\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?|m|minutes?|h|hours?|d|days?|w|weeks?)?\s*",
        value,
        re.IGNORECASE,
    )
    if not match:
        raise ValueError("JWT_EXPIRES_IN must be a valid duration")

    amount = float(match.group(1))
    unit = (match.group(2) or "ms").lower()
    multipliers = {
        "ms": 0.001,
        "millisecond": 0.001,
        "milliseconds": 0.001,
        "s": 1,
        "second": 1,
        "seconds": 1,
        "m": 60,
        "minute": 60,
        "minutes": 60,
        "h": 3600,
        "hour": 3600,
        "hours": 3600,
        "d": 86400,
        "day": 86400,
        "days": 86400,
        "w": 604800,
        "week": 604800,
        "weeks": 604800,
    }
    seconds = amount * multipliers[unit]
    if seconds <= 0:
        raise ValueError("JWT_EXPIRES_IN must be greater than zero")
    return timedelta(seconds=seconds)


@dataclass(frozen=True)
class Settings:
    app_name: str
    app_version: str
    mongodb_uri: str
    mongodb_database: str
    jwt_secret: str
    jwt_expires_in: str
    cors_origins: tuple[str, ...]
    max_file_size: int
    log_level: str
    ai_service_url: str
    ai_service_timeout_seconds: float
    ocr_job_poll_interval_seconds: float = 0.5
    app_public_url: str = ""
    password_reset_token_ttl_minutes: int = 20
    smtp_host: str = ""
    smtp_port: int | None = None
    smtp_username: str = ""
    smtp_password: str = ""
    smtp_from_email: str = ""
    smtp_from_name: str = "Global Eagle Agency Workspace"
    smtp_starttls: bool | None = None
    smtp_ssl: bool | None = None
    smtp_timeout_seconds: float | None = None
    email_provider: str = "smtp"
    resend_api_key: str = ""
    email_from: str = ""

    @property
    def smtp_configured(self) -> bool:
        return bool(
            self.smtp_host
            and self.smtp_port is not None
            and self.smtp_from_email
            and (bool(self.smtp_username) == bool(self.smtp_password))
            and self.smtp_starttls is not None
            and self.smtp_ssl is not None
            and not (self.smtp_starttls and self.smtp_ssl)
            and (self.smtp_starttls or self.smtp_ssl)
            and self.smtp_timeout_seconds is not None
        )

    @property
    def resend_configured(self) -> bool:
        return bool(self.resend_api_key and self.email_from)


def load_settings() -> Settings:
    mongodb_uri = os.getenv(
        "MONGODB_URI", "mongodb://localhost:27017/visadoc_ai"
    ).strip()
    jwt_secret = os.getenv("JWT_SECRET", "").strip()
    if not jwt_secret:
        if os.getenv("NODE_ENV", "").casefold() == "production":
            raise ValueError("JWT_SECRET must be set in production")
        jwt_secret = "dev_secret"
    uri_database = urlsplit(mongodb_uri).path.lstrip("/").split("/", 1)[0]
    max_file_size = int(os.getenv("MAX_FILE_SIZE", str(10 * 1024 * 1024)))
    if max_file_size < 1:
        raise ValueError("MAX_FILE_SIZE must be a positive number")
    ai_service_timeout_seconds = float(os.getenv("AI_SERVICE_TIMEOUT_SECONDS", "900"))
    if (
        not math.isfinite(ai_service_timeout_seconds)
        or ai_service_timeout_seconds <= 0
    ):
        raise ValueError("AI_SERVICE_TIMEOUT_SECONDS must be greater than zero")
    ocr_job_poll_interval_seconds = float(
        os.getenv("OCR_JOB_POLL_INTERVAL_SECONDS", "0.5")
    )
    if (
        not math.isfinite(ocr_job_poll_interval_seconds)
        or ocr_job_poll_interval_seconds <= 0
    ):
        raise ValueError("OCR_JOB_POLL_INTERVAL_SECONDS must be greater than zero")

    app_public_url = os.getenv("APP_PUBLIC_URL", "").strip().rstrip("/")
    parsed_public_url = urlsplit(app_public_url)
    if app_public_url and (
        parsed_public_url.scheme not in {"http", "https"}
        or not parsed_public_url.netloc
        or parsed_public_url.username
        or parsed_public_url.password
        or parsed_public_url.query
        or parsed_public_url.fragment
    ):
        raise ValueError("APP_PUBLIC_URL must be an absolute HTTP(S) URL")

    password_reset_token_ttl_minutes = int(
        os.getenv("PASSWORD_RESET_TOKEN_TTL_MINUTES", "20")
    )
    if not 15 <= password_reset_token_ttl_minutes <= 30:
        raise ValueError(
            "PASSWORD_RESET_TOKEN_TTL_MINUTES must be between 15 and 30"
        )

    email_provider = os.getenv("EMAIL_PROVIDER", "smtp").strip().lower()
    if email_provider not in {"smtp", "resend"}:
        raise ValueError("EMAIL_PROVIDER must be smtp or resend")
    smtp_host = ""
    smtp_port = None
    smtp_username = ""
    smtp_password = ""
    smtp_from_email = ""
    smtp_from_name = "Global Eagle Agency Workspace"
    smtp_starttls = None
    smtp_ssl = None
    smtp_timeout_seconds = None
    resend_api_key = ""
    email_from = ""
    if email_provider == "smtp":
        smtp_host = os.getenv("SMTP_HOST", "").strip()
        smtp_port = _env_int("SMTP_PORT", None)
        smtp_username = os.getenv("SMTP_USERNAME", "").strip()
        smtp_password = os.getenv("SMTP_PASSWORD", "")
        smtp_from_email = os.getenv("SMTP_FROM_EMAIL", "").strip()
        smtp_from_name = (
            os.getenv("SMTP_FROM_NAME", "Global Eagle Agency Workspace").strip()
            or "Global Eagle Agency Workspace"
        )
        smtp_starttls = _env_bool("SMTP_STARTTLS", None)
        smtp_ssl = _env_bool("SMTP_SSL", None)
        smtp_timeout_seconds = _env_float("SMTP_TIMEOUT_SECONDS", None)
    else:
        resend_api_key = os.getenv("RESEND_API_KEY", "").strip()
        email_from = os.getenv("EMAIL_FROM", "").strip()
    if "\r" in resend_api_key or "\n" in resend_api_key:
        raise ValueError("RESEND_API_KEY must not contain line breaks")
    if "\r" in email_from or "\n" in email_from:
        raise ValueError("EMAIL_FROM must not contain line breaks")
    if smtp_port is not None and not 1 <= smtp_port <= 65535:
        raise ValueError("SMTP_PORT must be between 1 and 65535")
    if "\r" in smtp_from_email or "\n" in smtp_from_email:
        raise ValueError("SMTP_FROM_EMAIL must be a valid email address")
    if "\r" in smtp_from_name or "\n" in smtp_from_name:
        raise ValueError("SMTP_FROM_NAME must not contain line breaks")
    if (
        "\r" in smtp_host
        or "\n" in smtp_host
        or any(char.isspace() for char in smtp_host)
    ):
        raise ValueError("SMTP_HOST must be a valid host name")
    if (
        smtp_timeout_seconds is not None
        and (
            not math.isfinite(smtp_timeout_seconds)
            or smtp_timeout_seconds <= 0
            or smtp_timeout_seconds > 60
        )
    ):
        raise ValueError("SMTP_TIMEOUT_SECONDS must be between 0 and 60")

    default_cors = (
        "http://localhost:5174,http://127.0.0.1:5174,"
        "http://localhost:5173,http://127.0.0.1:5173"
    )
    cors_origins = _csv_values(
        os.getenv(
            "CORS_ORIGINS",
            os.getenv("CLIENT_URL", default_cors),
        )
    )
    if not cors_origins:
        cors_origins = tuple(default_cors.split(","))

    jwt_expires_in = os.getenv("JWT_EXPIRES_IN", "7d").strip() or "7d"
    parse_jwt_lifetime(jwt_expires_in)

    return Settings(
        app_name=os.getenv("FASTAPI_APP_NAME", "VisaDoc AI API"),
        app_version=os.getenv("FASTAPI_APP_VERSION", "0.1.0"),
        mongodb_uri=mongodb_uri,
        mongodb_database=(
            os.getenv("MONGODB_DATABASE", "").strip()
            or uri_database
            or "visadoc_ai"
        ),
        jwt_secret=jwt_secret,
        jwt_expires_in=jwt_expires_in,
        cors_origins=cors_origins,
        max_file_size=max_file_size,
        log_level=os.getenv("LOG_LEVEL", "INFO").upper(),
        ai_service_url=os.getenv("AI_SERVICE_URL", "http://127.0.0.1:8002").rstrip("/"),
        ai_service_timeout_seconds=ai_service_timeout_seconds,
        ocr_job_poll_interval_seconds=ocr_job_poll_interval_seconds,
        app_public_url=app_public_url,
        password_reset_token_ttl_minutes=password_reset_token_ttl_minutes,
        smtp_host=smtp_host,
        smtp_port=smtp_port,
        smtp_username=smtp_username,
        smtp_password=smtp_password,
        smtp_from_email=smtp_from_email,
        smtp_from_name=smtp_from_name,
        smtp_starttls=smtp_starttls,
        smtp_ssl=smtp_ssl,
        smtp_timeout_seconds=smtp_timeout_seconds,
        email_provider=email_provider,
        resend_api_key=resend_api_key,
        email_from=email_from,
    )


settings = load_settings()
