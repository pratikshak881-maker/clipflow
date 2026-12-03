# CLIPFLOW operations guide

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
