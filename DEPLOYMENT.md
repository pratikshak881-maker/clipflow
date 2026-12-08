# CLIPFLOW operations guide

## Deploy on a free VM (step by step)

Works on any Ubuntu 22.04/24.04 VM: Google Compute Engine `e2-micro` (always-free in `us-west1`, `us-central1`, `us-east1`; confirm on Google's pricing page), Oracle Cloud Always Free, or any paid VPS. 1 GB RAM is enough to run, but renders will be slow; 4 GB or more is comfortable.

1. **Create the VM.** Ubuntu LTS, at least a 30 GB disk, and allow HTTP and HTTPS traffic. On Google Cloud: Compute Engine, Create instance, tick "Allow HTTP traffic" and "Allow HTTPS traffic".
2. **Reserve a static IP** and attach it to the VM (Google Cloud: VPC network, IP addresses, Reserve external static address). Otherwise the IP changes on restart.
3. **Point a domain at it.** Add an `A` record for `clipflow.example.com` to the static IP. A free subdomain from DuckDNS also works. HTTPS needs a real hostname, and login cookies require HTTPS.
4. **Connect over SSH, fetch the code and run the setup script:**
   ```bash
   git clone https://github.com/pratikshak881-maker/clipflow.git
   cd clipflow
   bash deploy/setup-vm.sh      # swap, Docker, firewall, nightly backup cron
   ```
   Log out and back in once so the `docker` group applies.
5. **Create `.env`** (copy `.env.example`) and set at least:
   ```
   POSTGRES_PASSWORD=<long URL-safe password>
   DOMAIN=clipflow.example.com
   CORS_ORIGINS=https://clipflow.example.com
   APP_BASE_URL=https://clipflow.example.com
   GROQ_API_KEY=...            # editing assistant and transcription
   OPENAI_API_KEY=...          # optional: AI visuals, narration, face reframing
   SMTP_HOST/SMTP_USER/SMTP_PASS/SMTP_FROM   # optional: password-reset and invitation emails
   ```
6. **Start it:**
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   docker compose -f docker-compose.yml -f docker-compose.prod.yml ps
   ```
   The first build takes several minutes on a small VM. Migrations run automatically. Caddy fetches the HTTPS certificate on the first request once DNS resolves.
7. **Check it:** open `https://clipflow.example.com`, create an account, and visit `https://clipflow.example.com/ready`.
8. **Make yourself administrator** (once, after registering):
   ```bash
   docker compose exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "UPDATE users SET is_admin = true WHERE lower(email) = lower('"'"'you@example.com'"'"');"'
   ```
9. **Update later:** `git pull`, then rerun the `up -d --build` command from step 6.
10. **Backups:** the setup script schedules `deploy/backup.sh` nightly at 02:30 into `backups/`. Also copy that folder off the VM, for example with `gcloud storage cp` or `rclone`, and snapshot the disk.

Use the prod override file on every `docker compose` command (or add `COMPOSE_FILE=docker-compose.yml:docker-compose.prod.yml` to `.env`). It adds Caddy and sets `TRUST_PROXY=2` for the Caddy to nginx to API chain.

Payment is intentionally disabled, so paid plans stay pending until an administrator activates them from the Admin page. This procedure has not been run on a real VM yet; validate the compose and nginx files locally only.

## Services and health

| Service | Check | Compose healthcheck |
|---|---|---|
| `db` | `pg_isready` | yes |
| `api` | `GET /ready` (verifies the database) | yes (`node` fetch) |
| `frontend` (nginx) | `GET /` | yes, and it waits for a healthy `api` |

`docker compose ps` shows `healthy` for each. `/health` (liveness) and `/ready` (readiness) are also proxied by nginx for external monitors.

## Backup and restore

```powershell
.\scripts\backup.ps1                  # backups\clipflow-<timestamp>.dump (keeps the newest 14)
.\scripts\backup.ps1 -IncludeMedia    # also copies uploaded media
.\scripts\restore.ps1 -File backups\clipflow-<timestamp>.dump -Force   # DESTRUCTIVE
```

- Dumps use `pg_dump -Fc`. `backups/` is git-ignored; copy it off the host (object storage, another machine). A backup on the same disk is not a disaster-recovery plan.
- Schedule `backup.ps1` with Windows Task Scheduler, or `cron` on Linux with the equivalent `docker compose exec` / `docker compose cp` commands.
- Restore stops `api` and `frontend`, runs `pg_restore --clean --if-exists`, then starts them again.
- Test a backup without touching live data by restoring it into a scratch database (`CREATE DATABASE restore_check`, then `pg_restore -d restore_check`).
- Rendered outputs and thumbnails can be regenerated from projects; uploaded media cannot, so back up `uploaded_media` if it matters.

## TLS

The bundled nginx listens on `127.0.0.1:8080` over HTTP and the API sends HSTS headers. For a public host, terminate TLS in front of it with a reverse proxy that holds a certificate for your domain, for example Caddy:

```
clipflow.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

Caddy obtains and renews certificates automatically (ports 80 and 443 must reach the host). Then set in `.env`:

```
CORS_ORIGINS=https://clipflow.example.com
APP_BASE_URL=https://clipflow.example.com
TRUST_PROXY=true   # one hop: nginx. If Caddy also forwards headers to nginx, use 2.
```

Auth cookies are `Secure`, so the app only works for browsers over HTTPS or `localhost`. This guide was not exercised against a real domain.

## Monitoring

- Uptime: poll `https://<domain>/ready` every minute and alert on non-200.
- Logs: the API writes one JSON object per line (`level`, `event`, ...). Use `docker compose logs -f api` and alert on `"level":"error"`. Rate limits are enforced in Postgres (`rate_limit_hits`), so they are shared across API instances and survive restarts.
- Containers: `restart: unless-stopped` restarts crashed services. Alert on `unhealthy` in `docker compose ps`.
- Disk: media and renders grow without bound. Watch the Docker volumes `uploaded_media`, `rendered_outputs`, `thumbnails` and `postgres_data`.
- Secrets live only in `.env` (git-ignored). Rotate any key that has been pasted into chat or logs.
