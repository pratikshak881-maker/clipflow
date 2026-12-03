# CLIPFLOW

AI-assisted video editing: authenticated workspaces and projects, a browser timeline editor, FFmpeg rendering/export, transcription, and a prompt-driven editing assistant.

See [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md) for what is implemented and tested, [ARCHITECTURE.md](ARCHITECTURE.md) for design, and [SECURITY_AUDIT.md](SECURITY_AUDIT.md) for the security review.

## Local development

Requirements: Node.js 24, PostgreSQL 17, FFmpeg on `PATH`.

```powershell
copy .env.example .env      # set DATABASE_URL (and GROQ_API_KEY for live AI/transcription)
npm ci
npm run db:migrate
npm run dev                 # API on http://localhost:5000
cd frontend; npm ci; npm run dev   # UI on http://localhost:5173
```

Set `AI_PROVIDER=mock` to run the assistant without a provider key.

## Tests

```powershell
npm test                    # backend unit tests (generates its own media fixture)
npx tsc --noEmit            # backend type check
npm run test:security       # database-backed security/editing tests; needs the API running and CLIPFLOW_TEST_API_URL=http://localhost:5000
cd frontend; npm test; npm run lint; npm run build
```

CI (`.github/workflows/ci.yml`) runs all of the above against a PostgreSQL service.

## Deployment (Docker Compose)

> The Docker configuration has not been verified in the development environment (Docker was unavailable). Run the checks below on the target host before exposing it.

1. Create `.env` with at least a URL-safe `POSTGRES_PASSWORD`; set `CORS_ORIGINS` to the public UI origin, plus `GROQ_API_KEY` for live AI.
2. `docker compose up -d --build` runs the database, applies migrations (`migrate` service), then starts the API and the UI (bound to `127.0.0.1:8080`).
3. Put a TLS-terminating reverse proxy in front of port 8080. The API trusts proxy headers (`TRUST_PROXY=true`), so only expose the proxy.
4. Verify: `curl http://127.0.0.1:8080/` loads the UI, and the API `/health` endpoint responds through the proxy.
5. Back up the `postgres_data`, `uploaded_media` and `rendered_outputs` volumes.

Rollback: `npm run db:rollback` reverts the latest migration (each migration has a tested `.down.sql`).

Never commit `.env`; it is gitignored.
