# FastAPI backend

## Run locally

From the project root, create and activate a Python virtual environment, then install dependencies:

```powershell
py -3.12 -m venv .venv312
.\.venv312\Scripts\Activate.ps1
python -m pip install -r backend\requirements-dev.txt
npm run dev:backend
```

The `dev` and `start` scripts use the active environment's `python` command and work on Windows, macOS, and Linux.

The API reads `MONGODB_URI`, `MONGODB_DATABASE`, `JWT_SECRET`, `CORS_ORIGINS`, and `MAX_FILE_SIZE` from the root `.env`. Password reset email is optional; configure the SMTP values described below to enable it.

- Swagger UI: `http://127.0.0.1:8003/docs`
- Liveness: `GET http://127.0.0.1:8003/api/health`
- Readiness: `GET http://127.0.0.1:8003/api/ready` (performs a read-only MongoDB ping)

The app does not seed user data. When MongoDB is available, startup ensures the password-reset token hash, owner, and expiration indexes.

## Authentication

The FastAPI API exposes `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/forgot-password`, and `POST /api/auth/reset-password`. Login accepts `{ "email": "...", "password": "..." }`; usernames are not login identifiers. It preserves the existing response fields, bcrypt password hashes (`password`, `passwordHash`, or `password_hash`), and HS256 JWT claims (`id`, `email`, and `role`). Case-insensitive email values and MongoDB ObjectId user IDs are supported. Public registration creates an inactive `STAFF` account; an administrator must activate it before login. Registration does not accept a client-supplied role. Logout is client-side token removal because this API uses stateless JWTs and has no token revocation store.

Set `JWT_SECRET` in the root `.env`; this API uses that configured value for both JWT signing and verification. Share it with another service only if that service actually validates these tokens. Development falls back to the legacy `dev_secret`; production startup requires `JWT_SECRET`. `JWT_EXPIRES_IN` defaults to `7d`.

FastAPI does not seed user accounts. Only `ADMIN` and `STAFF` are valid stored or token roles; unsupported legacy role values cannot authenticate. Authentication tests use a fake MongoDB client and do not write to the configured database.

Country and customer routes preserve the existing collection names, ObjectId country IDs, response envelopes, duplicate checks, and reference-protected deletion. Country mutations require the `ADMIN` role; all routes require a valid JWT. CRUD tests use a fake MongoDB client and do not change the original database.

Password reset uses one-time 256-bit random tokens. Only SHA-256 token hashes are persisted in the `password_reset_tokens` collection; indexes enforce token-hash uniqueness, one active token per user, and expiration cleanup. The default expiry is 20 minutes and can be set from 15 to 30 minutes. The emailed link stores the token in its URL fragment so the token is not sent in HTTP referrer headers; the frontend submits it to the reset endpoint. Unknown email addresses receive the same generic response as registered ones. If SMTP is missing, the endpoint returns the same configuration-unavailable response for every email and does not issue a token.

To enable SMTP delivery, set `EMAIL_PROVIDER=smtp` and configure these root `.env` values:

- `APP_PUBLIC_URL` — public frontend origin (for example `https://agency.example.com`); production reset links require HTTPS.
- `SMTP_HOST` and `SMTP_FROM_EMAIL` — required to enable email.
- `SMTP_PORT` — defaults to `587`.
- `SMTP_USERNAME` and `SMTP_PASSWORD` — optional together for authenticated SMTP; store the password only in the environment/secret manager.
- `SMTP_STARTTLS` — defaults to `true`; set `false` when the provider uses implicit TLS.
- `SMTP_SSL` — defaults to `false`; set `true` for implicit TLS (port 465), and disable STARTTLS.
- `SMTP_FROM_NAME` — defaults to `Global Eagle Agency Workspace`.
- `SMTP_TIMEOUT_SECONDS` — defaults to `10`, maximum `60`.
- `PASSWORD_RESET_TOKEN_TTL_MINUTES` — defaults to `20`, allowed range `15`–`30`.

For Resend delivery, set `EMAIL_PROVIDER=resend` and configure:

- `RESEND_API_KEY` — Resend API key.
- `EMAIL_FROM` — verified Resend sender, for example `no-reply@your-domain.com` or `Global Eagle <no-reply@your-domain.com>`.
- `APP_PUBLIC_URL` — public frontend URL used for reset links.

When Resend is selected, SMTP variables are ignored. When SMTP is selected,
Resend variables are ignored. Render should use Resend environment variables;
local development can use SMTP. Do not use localhost URLs in production.

The sample names are present in the root `.env.example`; do not commit real SMTP credentials. If SMTP delivery fails after an account lookup, the API keeps its generic response to prevent email enumeration and logs the delivery failure without recording the recipient, password, or reset token. Verify delivery through the configured provider's operational telemetry.

The API also applies the Express limits of 1,000 requests per 15 minutes, 10 login requests, 5 password-reset requests, and 10 password-reset submissions per 15 minutes, per client IP. These counters are process-local; use shared rate-limit storage before running multiple FastAPI workers or replicas. Existing bearer sessions are stateless and are not revoked by a password reset; they remain valid until their JWT expiry.

## Workspace settings

The authenticated Settings API stores agency-wide settings in the MongoDB
`app_settings` collection and per-user profile/preferences in the existing
`users` collection. `ADMIN` can update agency settings, view system status,
manage backups, and view all settings audit records. `STAFF` can read agency
branding; all authenticated users can update only their own profile and
preferences. User roles are limited to `ADMIN` and `STAFF`.

- `GET/PATCH /api/settings/global` — read agency/global settings; updates are Admin-only.
- `DELETE /api/settings/global/general` — Admin reset of general defaults.
- `GET/PUT /api/settings/preferences` — current user's language, theme, date/time-zone, and notification preferences.
- `PATCH /api/settings/profile` and `POST /api/settings/password` — current user's profile and password.
- `GET /api/settings/system` — Admin-only live database/OCR status and safe configuration values.
- `GET/POST /api/settings/backups`, `GET /api/settings/backups/{id}/download`, and `GET /api/settings/export` — Admin-only logical data archives.
- `GET /api/settings/activity` — Admin sees all recorded events; other users see their own.

Logical backups are ZIP archives under `backend/storage/backups`, outside the
frontend's static mount. They are local snapshots, not off-site disaster
recovery. Backup metadata and settings audit events are stored in
`settings_backups` and `settings_activity`. There is no 2FA/session-revocation
provider or email/in-app notification delivery integration; those controls are
not represented as active features.

## Tests

Run from the project root with the virtual environment activated:

```powershell
python -m pytest backend\tests -q
```

See [the migration plan](../docs/fastapi-migration-plan.md) for audited feature coverage, API mapping, data safeguards, and phase status.
