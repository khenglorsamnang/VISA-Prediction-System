# Docker deployment

This deployment keeps the existing React/Vite frontend, FastAPI application,
OCR implementation, and MongoDB data model. It does not expose MongoDB, the
backend, or OCR directly to the Internet.

## Architecture and capacity decision

```text
Staff browser -- HTTPS --> Nginx (static React app, TLS, /api proxy)
                                  |
                                  +--> FastAPI backend
                                         |--> MongoDB Atlas, or private MongoDB
                                         |--> private OCR service
                                         +--> private persistent file volume
```

Only Nginx publishes host ports 80 and 443. Port 8081 is bound to the VM's
loopback interface for optional first-admin setup over an SSH tunnel. The
backend stores documents under `/app/backend/storage/private`; Nginx does not
mount or serve that directory. Existing authenticated document routes remain
the only download path.

**The current OCR requirements make a dependable always-free VM unlikely.**
`paddlepaddle==3.3.1` has Linux x86_64 wheels on PyPI, but no Linux ARM64 wheel
listed for that release. Oracle's Always Free Ampere allocation is ARM64
(2 OCPUs and 12 GB RAM); its AMD E2 micro VM has only 1 GB RAM. Do not select
Ampere for this image unless the OCR stack is separately changed and validated.
For PaddleOCR, use an x86_64 VM with at least 2-4 vCPUs and 8 GB RAM as an
initial test target. This is a recommendation, not a tested capacity guarantee:
measure OCR latency and memory with representative documents and concurrent
staff before relying on it.

| Service | Free option | Important constraints |
| --- | --- | --- |
| VM | Oracle Always Free | A1 is ARM64 and the current PaddlePaddle Linux wheel is not available for that architecture. E2.1.Micro is 1 GB RAM. Capacity shortages and idle-instance reclamation are possible; its 200 GB block-volume allowance includes boot volumes. |
| MongoDB | Atlas Free (formerly M0) | Small shared tier with fixed storage/resources, one free cluster per project, no private endpoint, and standard backups are not generally available (the docs describe a private-preview backup feature). Appropriate for a pilot only; monitor storage and operations. |
| DNS/TLS | Cloudflare Free | DNS and Universal SSL are not application compute or private file storage. DNS-only records plus this deployment's Let's Encrypt certificate keep document traffic directly encrypted to the VM. If you proxy traffic through Cloudflare, it terminates TLS and can see request contents; also configure trusted real-client-IP handling before enabling the proxy. |
| Other free hosts | Trial/hobby tiers | No other always-free option is recommended for this stateful x86 OCR workload. Temporary credits, sleeping services, resource caps, and missing persistent disks are not an equivalent production guarantee. |

Free-tier terms and quotas change. Review the current provider limits before
provisioning. Neither free infrastructure nor this Compose configuration
promises production uptime or support for 30 simultaneous OCR jobs.

## Inspect before migrating data

The repository currently has conflicting database defaults: the backend falls
back to `visadoc_ai`, while the local `.env.example` names `visadoc_agency`.
The production example therefore requires an explicit database name and URI.
Use the name of the database that actually contains the application's
collections; do not infer it from either default. The deployment does not read
or overwrite the existing root `.env`.

Before moving an existing installation:

1. Record the MongoDB source and exact database name. Make and verify a
   database backup before changing Compose or moving data. If the previous
   Compose-managed Mongo container `visadoc-mongo` is still running, this
   PowerShell command makes a read-only dump of the selected database:

   ```powershell
   $dbName = 'REPLACE_WITH_EXACT_DATABASE_NAME'
   $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
   $backupPath = (New-Item -ItemType Directory -Force .\backups).FullName
   $mongoUri = "mongodb://127.0.0.1:27017/$dbName"
   $archivePath = "/backup/legacy-$stamp.archive.gz"
   docker run --rm --network container:visadoc-mongo --mount "type=bind,source=$backupPath,target=/backup" mongodb/mongodb-database-tools:100.12.0 mongodump --uri $mongoUri --archive $archivePath --gzip
   ```

   Replace the database-name placeholder, verify the archive exists, and
   encrypt it before copying it off the Windows machine. This assumes the old
   Compose Mongo container is running without authentication, as in the
   repository's previous Compose file.
2. The old Compose file used a `mongo_data` volume. The new local-Mongo option
   uses a separate `visadoc-mongo-secure` volume; the old volume is not deleted
   or mounted automatically. Never use `docker compose down -v` during
   migration.
3. Back up `backend/storage` separately. Database backups do not contain the
   private document files.
4. Existing records may contain absolute Windows `storagePath` values. Copying
   files to the Linux volume alone will not make those paths valid: the
   application requires files to resolve inside
   `/app/backend/storage/private`. Inventory and migrate these path values and
   the corresponding files as one controlled operation. Do not deploy
   historical document records until retrieval is verified.
5. Confirm the target database already has an active `ADMIN`, or prepare a
   new empty database and use the loopback-only first-run procedure below.
   Public registration creates inactive `STAFF` accounts; it does not create
   an administrator.

To restore that legacy dump, copy the verified archive to the deployment
machine, set `MONGODB_DATABASE` to the same database name, and run
`mongo-restore` only against a fresh target. For private Mongo, start the new
Mongo service first so it can initialize its users, restore before starting
the backend, then start the full stack:

```powershell
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.local-mongo.yml up -d mongo
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.local-mongo.yml --profile maintenance run --rm -e BACKUP_FILE="legacy-YYYYMMDD-HHMMSS.archive.gz" mongo-restore
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.local-mongo.yml up -d --build
```

For Atlas, omit the local-Mongo overlay. Decrypt the archive only on the
deployment host, and replace the example backup filename with the actual one.

The database and private-file migration are intentionally not automated:
their current locations and existing `storagePath` values must be confirmed
first.

## Prepare the production environment

On Windows PowerShell, from the repository root:

```powershell
Copy-Item .env.production.example .env.production
notepad .env.production
```

Set `DOMAIN`, `LETSENCRYPT_EMAIL`, and matching HTTPS origins. Set
`MONGODB_URI` and `MONGODB_DATABASE` to the actual existing database. For
Atlas, create a database user with only the required database access, add the
VM's public egress IP to the Atlas IP access list, and URL-encode special
characters in the URI password. The backend requirements include `dnspython`,
which PyMongo uses for `mongodb+srv://` DNS resolution.

Generate a URL-safe JWT secret without printing it to the terminal:

```powershell
$bytes = New-Object byte[] 48
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$secret = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
Set-Clipboard -Value $secret
$rng.Dispose()
```

Paste the clipboard value into `JWT_SECRET` in `.env.production`. For a local
Mongo deployment, use cryptographically random URL-safe passwords for both
Mongo users; hex-encoded random bytes avoid URI escaping. The root user is for
Mongo initialization and health checks; the backend uses a separate
database-scoped `readWrite` user created only when the new volume is first
initialized.

To generate a Mongo password without displaying it, use this PowerShell
snippet once for each password and paste the clipboard value into the relevant
`.env.production` field:

```powershell
$bytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
$password = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
Set-Clipboard -Value $password
$rng.Dispose()
```

Do not commit `.env.production`, paste credentials into issue trackers, or
include it in support logs. On Linux, restrict it with `chmod 600 .env.production`.
Compose injects environment values into containers, where
users with Docker-daemon access can inspect them; treat VM/Docker administration
as privileged access. For stronger secret isolation, use a managed secret
service and adapt the application to consume mounted secret files.

The existing authentication uses bearer JWTs in browser local/session storage,
not cookies, so there is no cookie `Secure` flag to configure here. HTTPS
protects requests in transit, but this deployment does not add HttpOnly
cookies, 2FA, token revocation, or shared rate-limit storage; keep the existing
admin/staff controls and browser XSS protections under review.

## Choose MongoDB

### MongoDB Atlas

Use the base Compose file only. Atlas must allow the VM's egress IP; do not
allow `0.0.0.0/0`. Use an Atlas database user limited to the application's
database, and set its URI in `.env.production`.

### Private Docker MongoDB

This is an alternative to Atlas, not an additional database. Fill in the
`MONGO_INITDB_ROOT_*` and `MONGO_APP_*` values in `.env.production`, using
URL-safe passwords, then run Compose with the overlay:

```powershell
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.local-mongo.yml config --quiet
docker compose --env-file .env.production -f docker-compose.yml -f docker-compose.local-mongo.yml up -d --build
```

The Mongo container has no published host port and uses authentication. The
initialization script creates a `readWrite` user in the configured database.
Mongo's initialization scripts run only for a new empty volume. The new
`visadoc-mongo-secure` volume is separate from the previous `mongo_data`
volume; back up and restore existing data into this target instead of reusing
or deleting the old volume.

For Atlas, omit `-f docker-compose.local-mongo.yml` from every command.

## VM, Docker, and domain setup

1. Provision an Ubuntu x86_64 VM. For a pilot on Oracle, verify the selected
   shape is eligible and has adequate memory; the Always Free x86 micro is not
   a suitable PaddleOCR recommendation.
2. In the cloud network security rules, allow TCP 80 and 443 from the Internet
   and SSH (22) only from administrator IP addresses. Do not allow 27017,
   8000, 8001, 8002, or 8081 from the Internet. Docker-published ports can
   bypass host firewall tooling; use the cloud network rules as the primary
   boundary and review Docker's firewall guidance.
3. Install Docker Engine and the Compose plugin on Ubuntu using Docker's
   official repository:

   ```bash
   sudo apt-get update
   sudo apt-get install -y ca-certificates curl
   sudo install -m 0755 -d /etc/apt/keyrings
   sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   sudo chmod a+r /etc/apt/keyrings/docker.asc
   echo "Types: deb
   URIs: https://download.docker.com/linux/ubuntu
   Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
   Components: stable
   Architectures: $(dpkg --print-architecture)
   Signed-By: /etc/apt/keyrings/docker.asc" | sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null
   sudo apt-get update
   sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
   sudo systemctl enable --now docker
   sudo docker run --rm hello-world
   ```

   These Linux commands are run after connecting from Windows with
   `ssh ubuntu@<VM_PUBLIC_IP>`. Prefer `sudo docker ...`; membership in the
   `docker` group is effectively root access.
4. Clone or upload the repository using an authorized SSH key. On the VM,
   create `.env.production` from the example and edit it there. Do not copy
   the local `.env` file.
5. In Cloudflare DNS, add an A record for `DOMAIN` pointing to the VM's public
   IP and initially set it to **DNS only**. Make sure the name resolves to the
   VM and inbound TCP 80 is reachable for Let's Encrypt HTTP validation.
6. Validate without printing environment values, then build and start:

   ```bash
   sudo docker compose --env-file .env.production config --quiet
   sudo docker compose --env-file .env.production up -d --build
   ```

   The frontend initially serves only the ACME challenge on public HTTP and
   returns 503 for other public paths until a certificate exists. This avoids
   serving login or document traffic over public HTTP during certificate
   bootstrap. Port 8081 is bound only to VM loopback for administrator setup.
7. Issue the certificate and restart Nginx to load it:

   ```bash
   sudo docker compose --env-file .env.production --profile certbot run --rm certbot
   sudo docker compose --env-file .env.production up -d --force-recreate frontend
   ```

   Public HTTPS should now serve the React app; port 80 redirects to HTTPS.
   Renew certificates regularly with:

   ```bash
   sudo docker compose --env-file .env.production --profile certbot run --rm certbot renew --webroot -w /var/www/certbot
   sudo docker compose --env-file .env.production up -d --force-recreate frontend
   ```

   Schedule these renewal commands weekly with a systemd timer or another
   monitored scheduler. The second command reloads the renewed certificate.
   Do not enable Cloudflare proxying without reviewing that it terminates TLS
   and adding a trusted Cloudflare real-IP configuration.

### Optional first administrator

If and only if the target database is empty, the app's local first-run flow can
be used over SSH without making setup public:

1. Set `LOCAL_SETUP_ENABLED=true` in `.env.production` temporarily and
   recreate only the backend:

   ```bash
   sudo docker compose --env-file .env.production up -d --force-recreate backend
   ```

   If using local Mongo, pass both
   `-f docker-compose.yml -f docker-compose.local-mongo.yml` to this and the
   final backend command.
2. From Windows PowerShell, open a tunnel and keep it running:

   ```powershell
   ssh -N -L 18081:127.0.0.1:8081 ubuntu@<VM_PUBLIC_IP>
   ```
3. Open `http://localhost:18081` on that same computer and complete the
   first-run administrator form. The tunnel reaches a host-loopback-only port;
   the public web ports do not expose this setup route.
4. Set `LOCAL_SETUP_ENABLED=false` and recreate the backend. Verify normal
   administrator login before inviting staff.

Do not enable this on a database with existing users. The endpoint refuses
setup once a user exists.

## Windows local Docker check

Start Docker Desktop with Linux containers, then run these commands from the
repository root. The current `.env.production.example` contains placeholders;
replace them before starting services.

```powershell
docker info
docker compose version
docker compose --env-file .env.production config --quiet
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production ps
```

For a local Mongo database, pass both
`-f docker-compose.yml -f docker-compose.local-mongo.yml` to every Compose
command. Local Vite development remains unchanged and continues to use its
existing `/api` development proxy.

## Backups and restore

MongoDB records and private files are separate. Back up both, encrypt copies
before transferring them off the VM, keep the encryption key separately, and
regularly test restore into a fresh target. Atlas Free does not provide the
same standard backup guarantees as a dedicated paid tier.

From PowerShell in the repository directory:

```powershell
New-Item -ItemType Directory -Force .\backups | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
docker compose --env-file .env.production --profile maintenance run --rm -e BACKUP_FILE="visadoc-$stamp.archive.gz" mongo-tools
docker compose --env-file .env.production --profile maintenance run --rm -e BACKUP_FILE="visadoc-$stamp" storage-backup
Get-ChildItem .\backups
```

For local Mongo, add `-f docker-compose.yml -f docker-compose.local-mongo.yml`
to the two backup commands. The artifacts contain sensitive applicant data;
encrypt them before off-site storage and do not commit the `backups` directory.

Restore only into a fresh/empty database with the same database name and a
fresh storage volume. The Mongo restore command intentionally does not use
`--drop`; do not point it at a live database expecting a clean rollback.

```powershell
$stamp = 'visadoc-YYYYMMDD-HHMMSS'
docker compose --env-file .env.production --profile maintenance run --rm -e BACKUP_FILE="$stamp.archive.gz" mongo-restore
```

For local Mongo, include
`-f docker-compose.yml -f docker-compose.local-mongo.yml` on the restore
command as well.

For file restore, stop application writes, change
`BACKEND_STORAGE_VOLUME` in `.env.production` to a new volume name (for
example `visadoc-backend-storage-restore-1`), then run:

```powershell
docker compose --env-file .env.production --profile maintenance run --rm -e BACKUP_FILE="$stamp" storage-restore
docker compose --env-file .env.production up -d
```

The original named volume remains available for rollback. Restore the matching
database and files together, verify authenticated document retrieval, and
retain the original volumes until the restore is accepted. `docker compose
down` preserves named volumes; never add `-v` during routine maintenance.

## Verification and operational checks

Run these checks after startup; do not treat a running container as a passing
application test:

```powershell
docker compose --env-file .env.production ps
curl.exe -fsS https://visa.example.com/api/health
curl.exe -fsS https://visa.example.com/api/ready
docker compose --env-file .env.production exec -T ai-service python -c "import json,urllib.request; print(json.load(urllib.request.urlopen('http://127.0.0.1:8001/health')))"
docker compose --env-file .env.production exec -T backend python -c "from pymongo import MongoClient; from app.core.config import settings; c=MongoClient(settings.mongodb_uri,serverSelectionTimeoutMS=5000); print(c.admin.command('ping')['ok']); c.close()"
```

Then, in a staging environment with non-sensitive test files:

- Confirm login for an administrator and a staff account; verify admin-only
  user/settings actions are rejected for staff.
- Verify public registration creates an inactive staff account and that an
  administrator must activate it.
- Test passport, national-ID, and bank-statement OCR through the application;
  inspect the internal OCR `/health` response and confirm the reported
  `provider` is expected. Test document upload, authenticated retrieval, and
  denial without a valid token.
- Upload an allowed document near the configured size limit and confirm larger
  uploads are rejected.
- Restart the backend and OCR containers, then verify records and uploaded
  files remain accessible.
- Check that HTTP redirects to HTTPS, browser service-worker behavior remains
  functional, and `/api` responses are not cached.

No live credentials, cloud resources, real applicant documents, or production
database are available in this repository session, so these integration tests
must be performed by the deployment operator in staging.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Docker reports a missing Docker Desktop pipe on Windows | Start Docker Desktop and ensure its Linux engine is selected; `docker compose config --quiet` does not require the engine, but builds and containers do. |
| Public HTTP returns 503 | Expected until the ACME certificate is issued. Confirm the A record, port 80, `DOMAIN`, and `LETSENCRYPT_EMAIL`, then run the Certbot command. |
| Certbot validation fails | Confirm the hostname resolves to this VM, DNS is not pointing at an old host, inbound 80 is allowed, and no other service occupies the port. |
| Backend stays unhealthy | Inspect `docker compose logs backend`; verify the exact database name/URI, Atlas IP allow-list, credentials, and `pymongo[srv]` install. Do not print or paste the URI into logs/issues. |
| OCR stays unhealthy or reports `degraded` | Inspect `docker compose logs ai-service`; first startup may download PaddleOCR models. Verify x86_64, available disk/RAM, Tesseract languages, and model-cache volumes. The API health response reports the active provider and fallback state. |
| Large document upload returns 413 | Nginx permits 55 MiB; backend defaults to 50 MiB and the bank-statement API has its own 50 MiB limit. Check both app configuration and client-side requirements. |
| Historical document download returns 404 | Verify file presence and the database `storagePath`; Windows absolute paths are not valid Linux container paths and must be migrated into the private storage root. |
| Staff cannot reset a password | Configure SMTP settings and HTTPS `APP_PUBLIC_URL`; otherwise the existing API intentionally reports that email delivery is unavailable. |
| Data appears missing after switching Compose files | Stop and inspect volumes; do not delete them. The old `mongo_data` volume and new secure Mongo volume are distinct. Restore from a verified backup into the intended target. |

Inspect logs before sharing them; redact file names, applicant data, addresses,
and any credentials.

## References

- [Oracle Always Free resources and limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [MongoDB Atlas Free cluster](https://www.mongodb.com/docs/atlas/tutorial/deploy-free-tier-cluster/)
- [MongoDB Atlas Free cluster limitations](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/)
- [Cloudflare Universal SSL](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/)
- [Docker Engine installation on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)
- [PaddlePaddle 3.3.1 distribution files](https://pypi.org/project/paddlepaddle/3.3.1/)
