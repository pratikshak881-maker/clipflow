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

Optional script-to-video AI imagery and narration use `AI_MEDIA_API_KEY` (or `OPENAI_API_KEY`), `AI_MEDIA_BASE_URL`, `AI_IMAGE_MODEL`, `AI_SPEECH_MODEL`, and `AI_SPEECH_VOICE`. Without a key, normal text-scene script-to-video rendering remains available.

The same media provider uses `AI_VISION_MODEL` to place the largest visible face in 9:16 Shorts. A centered crop is used when detection is unavailable or no clear face is found.

Visual semantic search uses `AI_VISION_MODEL` to describe sampled scenes and `AI_EMBEDDING_MODEL` to store project-scoped vectors in PostgreSQL. Open media insights and select **Index visual content** before searching by visual concepts. Search retains transcript-based lexical results if semantic search is unavailable.

Media insights can analyze a video as a reference style and apply a validated grade/fade recommendation to all video clips. Meme matching ranks original generic two-caption layouts from the visual index; it does not download or reuse external meme artwork.

Text overlays can use fade, slide-in, or pop animation presets. The timeline stores bounded linear keyframes for position, scale, opacity, rotation, and volume; FFmpeg applies them during preview and export.

The browser timeline includes edge snapping, track hide/mute controls, clip duplication (`Ctrl/Cmd+D`), ripple delete, midpoint split, keyboard nudging, and animated title presets.

The premium experience layer includes a cinematic Three.js intro and a persistent reactive galaxy environment across authentication and studio surfaces. It respects reduced-motion preferences, uses guarded WebGL initialization, and keeps the full editing workflow available when 3D rendering is unavailable.

Creator preference learning is opt-in. Enable **Learn my style from rendered projects** to derive aspect ratio, grading, caption, animation, and pacing patterns from newly queued renders. Learned values show confidence/evidence and can be reset independently of manual preferences.

Long-form production includes editable animated lower thirds, chapter cards, callouts, transcript chapters/highlights, AI semantic search, and draft/standard/high/master export profiles. Development requests use Vite's same-origin `/api` proxy so session cookies remain stable across the browser and backend.

## Accounts and subscriptions

Signed-in users land on a dashboard with profile, history, settings, and subscription pages. New registrations open directly on profile setup.

- Free: ₹0, 3 projects, 10 exports/month, 1 GB media, standard-quality export maximum.
- Pro Monthly: ₹999, 100 projects, 250 exports/month, 100 GB media, master export.
- Pro Yearly: ₹8,999, 250 projects, 500 exports/month, 250 GB media, master export.

Paid plans are selection-only until payment integration is configured. Admins can activate plans manually from the admin dashboard after assigning the role with:

```sql
UPDATE users SET is_admin = true WHERE lower(email) = lower('admin@example.com');
```

Admin status is never inferred from workspace role or first registration.

## Tests

```powershell
npm test                    # backend unit tests (generates its own media fixture)
npx tsc --noEmit            # backend type check
npm run test:security       # database-backed security/editing/account tests; needs the API running and CLIPFLOW_TEST_API_URL=http://localhost:5000
npm run test:e2e            # Playwright browser journey; needs the API on :5000 and `cd frontend; npm run dev` on :5173 (uses system Edge)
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
