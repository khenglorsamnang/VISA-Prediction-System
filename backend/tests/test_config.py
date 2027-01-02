import os

import pytest

from backend.app.core.config import load_settings


def _clear_email_env(monkeypatch) -> None:
    names = (
        "EMAIL_PROVIDER",
        "SMTP_HOST",
        "SMTP_PORT",
        "SMTP_USERNAME",
        "SMTP_PASSWORD",
        "SMTP_FROM_EMAIL",
        "SMTP_FROM_NAME",
        "SMTP_STARTTLS",
        "SMTP_SSL",
        "SMTP_TIMEOUT_SECONDS",
        "RESEND_API_KEY",
        "EMAIL_FROM",
        "APP_PUBLIC_URL",
    )
    for name in names:
        monkeypatch.delenv(name, raising=False)


def test_smtp_config_parses_boolean_and_integer_values(monkeypatch) -> None:
    _clear_email_env(monkeypatch)
    monkeypatch.setenv("EMAIL_PROVIDER", "smtp")
    monkeypatch.setenv("SMTP_HOST", "smtp.gmail.com")
    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setenv("SMTP_USERNAME", "gmail@example.test")
    monkeypatch.setenv("SMTP_PASSWORD", "app-password")
    monkeypatch.setenv("SMTP_FROM_EMAIL", "gmail@example.test")
    monkeypatch.setenv("SMTP_STARTTLS", "true")
    monkeypatch.setenv("SMTP_SSL", "false")
    monkeypatch.setenv("SMTP_TIMEOUT_SECONDS", "12.5")
    monkeypatch.setenv("APP_PUBLIC_URL", "http://127.0.0.1:5173")

    settings = load_settings()

    assert settings.smtp_port == 587
    assert settings.smtp_starttls is True
    assert settings.smtp_ssl is False
    assert settings.smtp_timeout_seconds == 12.5
    assert settings.smtp_configured


def test_resend_config_does_not_parse_or_require_smtp(monkeypatch) -> None:
    _clear_email_env(monkeypatch)
    monkeypatch.setenv("EMAIL_PROVIDER", "resend")
    monkeypatch.setenv("RESEND_API_KEY", "re_test_key")
    monkeypatch.setenv("EMAIL_FROM", "Global Eagle <no-reply@example.test>")
    monkeypatch.setenv("APP_PUBLIC_URL", "https://visa.example.test")
    monkeypatch.setenv("SMTP_PORT", "not-an-integer")
    monkeypatch.setenv("SMTP_STARTTLS", "not-a-boolean")

    settings = load_settings()

    assert settings.email_provider == "resend"
    assert settings.resend_configured
    assert settings.smtp_port is None
    assert settings.smtp_starttls is None


def test_missing_smtp_port_is_not_replaced_with_default(monkeypatch) -> None:
    _clear_email_env(monkeypatch)
    monkeypatch.setenv("EMAIL_PROVIDER", "smtp")
    monkeypatch.setenv("SMTP_HOST", "smtp.gmail.com")
    monkeypatch.setenv("SMTP_USERNAME", "gmail@example.test")
    monkeypatch.setenv("SMTP_PASSWORD", "app-password")
    monkeypatch.setenv("SMTP_FROM_EMAIL", "gmail@example.test")
    monkeypatch.setenv("SMTP_STARTTLS", "true")
    monkeypatch.setenv("SMTP_SSL", "false")
    monkeypatch.setenv("SMTP_TIMEOUT_SECONDS", "10")
    monkeypatch.setenv("APP_PUBLIC_URL", "http://127.0.0.1:5173")

    settings = load_settings()

    assert settings.smtp_port is None
    assert not settings.smtp_configured


def test_invalid_smtp_boolean_is_rejected(monkeypatch) -> None:
    _clear_email_env(monkeypatch)
    monkeypatch.setenv("EMAIL_PROVIDER", "smtp")
    monkeypatch.setenv("SMTP_STARTTLS", "sometimes")

    with pytest.raises(ValueError, match="SMTP_STARTTLS"):
        load_settings()


def test_invalid_smtp_integer_is_rejected(monkeypatch) -> None:
    _clear_email_env(monkeypatch)
    monkeypatch.setenv("EMAIL_PROVIDER", "smtp")
    monkeypatch.setenv("SMTP_PORT", "587.5")

    with pytest.raises(ValueError, match="SMTP_PORT"):
        load_settings()
