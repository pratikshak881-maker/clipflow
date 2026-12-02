# CLIPFLOW Architecture

## Current verified system

- **API:** Express 5 with TypeScript, started by `src/server.ts`.
- **API infrastructure:** Legacy `/api` endpoints remain available; `/api/v1` currently provides authentication, health, and authenticated workspace listing, alongside database readiness, environment validation, JSON errors for unmatched routes, structured server logs, and CORS controls.
- **Database:** PostgreSQL through `pg`; the database now has 29 public tables, including the original `video_jobs` table and the migrated project/workspace domain schema.
- **Media:** Uploads are stored on local disk under `uploads/`. FFprobe extracts metadata and FFmpeg generates thumbnails.
- **Jobs:** `video_jobs` stores upload-processing state. The worker claims jobs transactionally with `FOR UPDATE SKIP LOCKED`, retries failures, and recovers stale locks.
- **Frontend:** React, TypeScript, and Vite provide upload, transfer progress, job status/history, thumbnail display, and playback.
- **Operations:** Helmet, API/upload rate limits, a daily dry-run cleanup scan, and SIGINT/SIGTERM shutdown handling are present.
- **Authentication:** `/api/v1/auth` supports registration, login, logout, session refresh/rotation, and current-user lookup. Passwords use salted scrypt hashes; opaque session tokens are stored as SHA-256 hashes and delivered in HTTP-only cookies. Authentication lifecycle smoke tests and focused password-service tests pass.
- **Authorization boundary:** Workspace listing is scoped to the authenticated user. Project-level authorization is not implemented. Legacy `/api` upload and job routes remain available to preserve the current client and are not tenant-scoped; do not use them for multi-user private data.
- **Tests:** Backend TypeScript check, frontend production build, and frontend lint pass. `npm test` currently runs focused password-service unit tests; broader automated backend, integration, and end-to-end suites remain to be added.
- **Migrations:** `npm run db:migrate` applies ordered SQL migrations under `migrations/`; `npm run db:rollback` rolls back the latest migration. Server startup verifies the core migration rather than changing the schema.
- **Environment:** `src/config/env.ts` validates database URL, runtime mode, and port. `.env.example` documents currently consumed variables without secrets.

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

- Every user-owned record is scoped through a workspace and project authorization check.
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

## Rollout constraints

- Migrations must preserve existing `video_jobs` data and support rollback where safe.
- Authentication and workspace isolation must exist before exposing multi-user project data.
- Browser media APIs require feature detection and fallback behavior.
- YouTube integrations must use authorized user-owned media and respect platform policies.
- Subjective editing quality cannot be guaranteed by technical output checks.
- Deployment is blocked until provider accounts, credentials, storage, and worker capacity are available.
