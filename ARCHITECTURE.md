# CLIPFLOW Architecture

## Current verified system

- **API:** Express 5 with TypeScript, started by `src/server.ts`.
- **API infrastructure:** `/api/v1` provides authentication, workspaces, project CRUD, media upload/list/stream, editing timelines, operation history, undo/redo, versions, previews, exports, render progress, retry/cancellation, and authorized downloads. Legacy `/api` upload and job paths remain compatible with the dashboard and require authentication and tenant-scoped asset/job authorization.
- **Database:** PostgreSQL through `pg`; additive migrations `001`–`008` define the workspace/project domain, tenant ownership constraints, persistent timeline JSON/revision history, export queue, media references from current and historical timeline versions, collaboration roles/invitations, and creator preferences. Migration 008 preserves a preferences table that existed before its migration record.
- **Media:** Uploads are stored on local disk under `uploads/`. FFprobe extracts metadata and FFmpeg generates thumbnails.
- **Jobs:** `video_jobs` stores upload-processing state. The worker claims jobs transactionally with `FOR UPDATE SKIP LOCKED`, retries failures, and recovers stale locks.
- **Editing:** `project_timelines` stores schema-versioned JSON timelines with optimistic revisions. `project_timeline_history` stores undo/redo snapshots and project versions retain restorable timeline snapshots. Clips support bounded linear keyframes for position, scale, opacity, rotation, and volume.
- **Rendering:** `export_jobs` snapshots the authorized timeline and referenced assets. A separate render worker performs FFmpeg/FFprobe preview, MP4 export, and MP3 audio extraction; progress, cancellation, bounded retry, output verification, and project-scoped downloads are supported.
- **AI assistant:** Existing `prompts`, `ai_workflows`, and `ai_workflow_steps` tables persist project-scoped requests, plans, tool steps, and status. When opted in, newly queued render snapshots update bounded learned style signals with evidence counts and confidence. Groq chat uses `openai/gpt-oss-20b` for structured editing plans through the OpenAI-compatible chat-completions API. The authenticated project-media transcription endpoint checks edit permission, extracts bounded MP3 audio with FFmpeg, calls the separate Groq `whisper-large-v3-turbo` adapter, and persists timestamped segments in `captions`. Authorized assistant prompts receive persisted project transcripts as context. Editing plans execute through the timeline service, enqueue an idempotent FFmpeg export, track rendering through the existing worker, and expose an authorized download URL only after output verification. Audio is sent to the transcription provider only when a user explicitly requests transcription.
- **Frontend:** React, TypeScript, and Vite provide authenticated upload/job flows, a project media bin, an initial browser timeline editor, preview/version/export controls, a project-scoped assistant, workspace/project role management, creator preference controls, script-to-video generation with optional AI imagery and narration, face-aware 9:16 Short creation, explicit visual semantic indexing, reference-style recommendations, and original meme layout matching.
- **Operations:** Helmet, API/upload rate limits, a daily dry-run cleanup scan, and SIGINT/SIGTERM shutdown handling are present.
- **Authentication:** `/api/v1/auth` supports registration, login, logout, session refresh/rotation, and current-user lookup. Passwords use salted scrypt hashes; opaque session tokens are stored as SHA-256 hashes and delivered in HTTP-only cookies. Authentication lifecycle smoke tests and focused password-service tests pass.
- **Authorization boundary:** Uploads and legacy job/media reads require a session and project/workspace authorization. Effective project roles preserve owner/admin privileges and apply editor/viewer overrides to workspace editors/viewers. Workspace invitations and membership administration are implemented; invitation links are delivered manually because no email service is configured.
- **Realtime collaboration:** Authorized project EventSource streams publish timeline revisions, comment counts, and in-memory active-user presence every second. This works within a single API process; multi-node deployments require a shared pub/sub adapter.
- **Tests:** The latest focused run passed the backend production build, `npx tsc --noEmit`, all 43 backend unit tests, frontend production build, and frontend lint. `npm run test:security` skips the database-backed test when its API/database configuration is absent; transcription authorization and persistence assertions require `CLIPFLOW_TEST_API_URL` and `DATABASE_URL` and are not verified in this environment. Separate live Groq chat and Whisper requests succeeded; the Whisper check returned text and timestamped output for the existing MP4 fixture.
- **Assistant:** Authenticated endpoints under `/api/v1/projects/:projectId/assistant` submit prompts, list a user's project conversation history, and expose workflow status/progress. Creator preferences may provide style guidance. Provider responses are parsed into a strict top-level plan with per-operation field allowlists and passed through the existing timeline reducer; arbitrary commands and FFmpeg arguments are rejected. Provider token counts (or a request unit when unavailable) are stored with workspace/project/user scope, provider, and model, without prompt content or credentials. Clarification responses are supported. The assistant can request vertical canvas conversion, but it does not inspect video/audio, transcribe media, or automatically select highlights.
- **Migrations:** `npm run db:migrate` applies ordered SQL migrations under `migrations/`; `npm run db:rollback` rolls back the latest migration. Server startup verifies required migrations through `008_creator_preferences`. Migration 008's rollback intentionally leaves the potentially pre-existing preferences table/data intact.
- **Environment:** `src/config/env.ts` validates database URL, runtime mode, CORS origins, and port. `.env.example` documents configuration names and contains no credentials.
- **Packaging/CI:** Backend and frontend Dockerfiles, local `docker-compose.yml` (PostgreSQL plus persistent media volumes), and a GitHub Actions workflow are present. Docker was not available to verify image builds/Compose. Compose is a local single-host starting point, not production deployment: TLS termination, object storage, backups, monitoring, and worker scaling need platform-specific configuration.

## Target architecture

Keep the existing application usable while introducing capabilities behind explicit modules and additive database migrations.

```text
React/Vite client
    │ HTTPS / versioned JSON API / streaming
    ▼
Express API
  ├─ auth and authorization
  ├─ request validation and centralized errors
  ├─ versioned route/controller modules
  └─ application services
      ├─ PostgreSQL repositories and migrations
      ├─ media storage adapter (local development, S3-compatible production)
      ├─ FFmpeg/FFprobe processing
      ├─ job/worker adapters
      └─ AI provider adapters and validated editing plans
                 │
                 ├─ PostgreSQL: projects, media, jobs, edits, versions
                 ├─ Redis-backed queue: only if justified and configured
                 └─ Object storage: only when production credentials exist
```

## Module boundaries

- **HTTP layer:** Routes map requests to controllers. Controllers authenticate, validate, call application services, and return a consistent response shape. Version new APIs under `/api/v1`; preserve current `/api` routes until clients migrate.
- **Application services:** Own upload, project, editing, export, and AI workflows without depending on Express request/response objects.
- **Persistence:** Repositories own SQL. Versioned migrations define schema changes; runtime startup must not silently mutate production schema.
- **Media storage:** An interface separates filesystem development storage from production object storage. Persist storage keys, not arbitrary client paths.
- **Processing:** API requests enqueue work and remain responsive. Workers claim idempotent jobs, report progress, retry bounded failures, and verify outputs.
- **AI:** Provider adapters are optional and credential-gated. Models produce schema-validated plans; only allowlisted application tools execute. Never execute model-generated shell commands.
- **Frontend:** API client, auth/session state, project state, timeline representation, and UI components remain separate. The serialized timeline is the source project; preview and exports are derived outputs.

## Data and access boundaries

- Every user-owned record is scoped through a workspace and project authorization check. Editing mutations and rendering require owner/admin/editor workspace roles; viewers can read but cannot mutate or render.
- Database foreign keys and unique constraints enforce relationships and idempotency; API checks enforce the caller's permissions.
- Media requests resolve server-owned storage keys and never accept filesystem paths from clients.
- Secrets are loaded from environment variables, excluded from version control, and documented by name in `.env.example` only.
- Local development may use filesystem media storage. Production storage, AI providers, Redis, and deployment targets remain disabled until configured and verified.

## Processing lifecycle

1. Validate upload metadata and content, then persist the asset and job transactionally.
2. Queue work and return a job identifier.
3. A worker claims the job, records progress, and performs isolated media operations with validated arguments.
4. Verify the generated media technically before marking the job complete.
5. Persist outputs, storage references, and an operation/version record.
6. Expose status, preview, and download only after project authorization.

## Editing API and supported operations

The authenticated `/api/v1` editing API persists a version-1 JSON timeline composed of typed tracks and clips. Timeline writes and operations use `expectedRevision` for optimistic concurrency. The reducer models track/clip management, cut, trim, split, merge, crop, resize, rotate, speed/reverse, silence removal, audio extraction/replacement/mixing, fades, subtitles/text/image overlays, zoom keyframes, transitions, and color adjustments. FFmpeg renders the currently supported subset of video/image/text layers and audio processing; not every modeled operation has equivalent visual rendering. Generated output is verified with FFprobe. Text rendering requires an installed font (or `CLIPFLOW_FONT_FILE`).

Primary endpoints are:

- `GET/PUT /api/v1/projects/:projectId/timeline`
- `GET/POST /api/v1/projects/:projectId/operations`, plus `POST .../undo` and `POST .../redo`
- `GET/POST /api/v1/projects/:projectId/versions`, `GET .../versions/:versionId`, and `POST .../versions/:versionId/restore`
- `POST /api/v1/projects/:projectId/previews`, `POST .../exports`, and `POST .../audio-extractions`
- `GET /api/v1/projects/:projectId/exports`, `GET .../exports/:exportId`, plus project-scoped cancel, retry, and download routes
- `POST /api/v1/workspaces/:workspaceId/projects/:projectId/media`, `GET /api/v1/projects/:projectId/media`, `GET .../media/:assetId/stream`, and authenticated editor-only `POST .../media/:assetId/transcription`
- `POST /api/v1/projects/:projectId/assistant/messages`, `GET .../assistant/conversations`, and `GET .../assistant/workflows/:workflowId`
- `GET/PUT /api/v1/preferences`
- `GET /api/v1/workspaces/:workspaceId/members`; workspace invitations use `GET/POST .../invitations`, `DELETE .../invitations/:invitationId`, and authenticated `POST /api/v1/invitations/accept`
- Project overrides use `GET /api/v1/projects/:projectId/members` and `PUT/DELETE .../members/:memberId`

Editing/export requests are backend-authorized. The frontend editor and collaboration controls are an initial implementation; there is no full multimodal AI workflow, automated invitation email, or production storage/deployment integration.

Groq chat uses `AI_PROVIDER=groq`, `GROQ_API_KEY`, `AI_MODEL=openai/gpt-oss-20b`, and `GROQ_BASE_URL=https://api.groq.com/openai/v1`. Speech transcription is configured independently with `GROQ_TRANSCRIPTION_MODEL=whisper-large-v3-turbo` and a separate transcription adapter; the two model IDs are never interchanged. Script-to-video media generation is independently credential-gated through `AI_MEDIA_API_KEY` or `OPENAI_API_KEY`, with `AI_MEDIA_BASE_URL`, `AI_IMAGE_MODEL`, `AI_SPEECH_MODEL`, and `AI_SPEECH_VOICE`; its OpenAI-compatible image and speech responses are persisted only in temporary work directories and composed into the final project media asset by FFmpeg. The legacy `openai-compatible` provider and `AI_BASE_URL` remain supported. In development/test, no provider credentials selects the local mock; production rejects mock mode. Chat calls use a bounded timeout and at most one retry for transient failures. A small live Groq chat request and a live Whisper transcription request both succeeded; the Whisper check used existing project media and returned transcription text with timestamped segments. The existing `OPENAI_API_KEY` is not reused for Groq. The application requires `GROQ_API_KEY` when `AI_PROVIDER=groq`. Tool operations are run through the validated timeline reducer and persisted with edit history; edit workflows enqueue and monitor an export before reporting completion. The chat assistant does not inspect video frames or automatically select Shorts/Reels highlights. Users can explicitly generate timestamped transcripts from authorized project media, which are then available to the assistant as persisted caption context.

## Rollout constraints

- Migrations must preserve existing `video_jobs` data and support rollback where safe.
- Authentication and workspace isolation must exist before exposing multi-user project data.
- Browser media APIs require feature detection and fallback behavior.
- YouTube integrations must use authorized user-owned media and respect platform policies.
- Subjective editing quality cannot be guaranteed by technical output checks.
- Deployment is blocked until provider accounts, credentials, storage, and worker capacity are available.

## Local container startup

1. Copy `.env.example` to `.env`, set a strong URL-safe `POSTGRES_PASSWORD`, configure `GROQ_API_KEY`, and set `CORS_ORIGINS` to the frontend origins you will use. Docker Compose requires provider credentials; the local `npm run dev` workflow can use mock mode without them.
2. Run `docker compose up --build`.
3. Open `http://localhost:8080`; Compose runs migrations before starting the API and keeps PostgreSQL/uploads/exports/thumbnails in named volumes.

The Compose frontend binds only to loopback by default and trusts only its private Nginx hop for forwarded client IPs; if adding another proxy in front, configure its trusted IP chain explicitly. Compose is for local evaluation, not a public production deployment. Docker/Compose commands could not be exercised in the current environment because the Docker executable is unavailable.
