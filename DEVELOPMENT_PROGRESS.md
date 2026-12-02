# CLIPFLOW Development Progress

This file is the persistent execution checklist. Status labels describe verified work, not intent.

## Verified baseline

- Backend: `npx tsc --noEmit` — **passed**.
- Frontend: `npm run build` — **passed**.
- Frontend: `npm run lint` — **passed**.
- Before migration, the live database contained only `video_jobs`; its data and existing statuses were inspected without printing environment credentials.
- Database migration `001_core_schema` is applied. The database now contains 29 public tables and 69 foreign-key constraints. The SQL down/up scripts passed a transactional round-trip test; that test transaction was rolled back.
- Root `npm test` runs two focused password-service unit tests. There is not yet a full backend, integration, or end-to-end test suite.
- Existing features: video upload/content validation, metadata extraction, thumbnail generation, job status/progress/retry/recovery, job history, and video streaming/playback.
- Existing operational controls: Helmet, general/API upload rate limiting, daily cleanup in dry-run mode, and signal-based shutdown.
- Not verified: production deployment, multi-tenant authorization for legacy APIs, object storage, Redis, AI-provider credentials, or external integrations.

## Execution checklist

- [x] **Phase 1 — Inspect existing repository.** Inventory, source review, baseline checks, and read-only database schema inspection completed.
- [x] **Phase 2 — Create architecture and implementation checklist.** See [ARCHITECTURE.md](./ARCHITECTURE.md) and this file.
- [x] **Phase 3 — Build database and migrations.** Added the domain schema, migration runner, rollback command, and verified the applied schema while preserving legacy jobs.
- [ ] **Phase 4 — Implement backend infrastructure.** In progress: startup verifies migrations; validated environment config, `/api/v1` routes, CORS controls, request-body limit, readiness endpoint, structured server logs, JSON 404/error handling, registration/login/logout/session refresh, hashed opaque session tokens, HTTP-only cookies, password hashing, and authenticated `GET /api/v1/workspaces` are in place. The workspace query scopes results to the authenticated user. Remaining work includes broader request validation, repositories for the rest of the domain, and project-level authorization. Legacy `/api` job and upload routes remain public and globally scoped for current-client compatibility; do not expose project data until authorization is implemented.
- [ ] **Phase 5 — Test database and backend modules.** Started: two password hashing/verification tests pass; local integration smoke tests verified auth registration/login/refresh/logout, token rotation/revocation, cookie flags, rejection without authentication, and isolation between two users' workspace lists. Add automated database-backed tests and verify remaining permissions and core services.
- [ ] **Phase 6 — Implement media processing and workers.** Storage adapters, resilient queue decisions, media operations, cancellation, and verification.
- [ ] **Phase 7 — Test media processing.** Exercise real FFmpeg/FFprobe operations, failures, retries, and output checks with local fixtures.
- [ ] **Phase 8 — Implement AI agent.** Provider adapters, validated plans, allowlisted tool calls, and conversational project operations.
- [ ] **Phase 9 — Test AI workflows.** Test schemas and failure paths locally; verify real-provider flows only when credentials are configured.
- [ ] **Phase 10 — Implement remaining backend APIs.** Projects, workspaces, timeline, exports, collaboration, and version history.
- [ ] **Phase 11 — Run backend suite.** Resolve critical backend failures before frontend expansion.
- [ ] **Phase 12 — Build frontend.** Implement real product screens using existing React/TypeScript/Vite stack.
- [ ] **Phase 13 — Test frontend independently.** Add component, interaction, accessibility, and responsive tests.
- [ ] **Phase 14 — Integrate frontend and backend.** Connect authenticated project, upload, editing, progress, and export workflows.
- [ ] **Phase 15 — Run integration tests.** Verify persisted state and API/UI behavior against the real local services.
- [ ] **Phase 16 — Run end-to-end tests.** Exercise the full supported user workflow with real media.
- [ ] **Phase 17 — Fix discovered defects.** Rerun the affected tests after each fix.
- [ ] **Phase 18 — Production checks.** Builds, security review, performance checks, and operational readiness.
- [ ] **Phase 19 — Prepare deployment.** Docker, CI/CD, environment documentation, storage/queue configuration, and recovery procedures.
- [ ] **Phase 20 — Deploy and verify.** Blocked until required accounts, credentials, and deployment permissions are available.

## Acceptance status

| Area | Status |
|---|---|
| Existing upload/job dashboard | **COMPLETED AND TESTED** for the current local workflow |
| Backend/frontend baseline checks | **COMPLETED AND TESTED** |
| Initial domain schema and migration runner | **COMPLETED AND TESTED** (one additive migration applied; down/up SQL round-trip tested transactionally) |
| Authentication | **PARTIALLY IMPLEMENTED AND SMOKE-TESTED** (registration, login, logout, session refresh, salted password hashes, HTTP-only cookies) |
| Multi-tenant authorization | **NOT IMPLEMENTED** |
| Full domain schema and migrations | **NOT IMPLEMENTED** |
| Nonlinear timeline editor and collaboration | **NOT IMPLEMENTED** |
| AI editing and multimodal indexing | **NOT IMPLEMENTED**; real providers require credentials |
| Extended editing/export engine | **PARTIALLY IMPLEMENTED** (metadata and thumbnails only) |
| Automated backend/integration/E2E suites | **PARTIALLY IMPLEMENTED** (password-service unit tests only; auth integration was manually smoke-tested) |
| Production deployment | **BLOCKED BY CREDENTIALS** and infrastructure setup |

## Current blockers and rules

- Keep all current project changes; do not overwrite user modifications.
- Do not inspect or print `.env` values. Required names are documented without secret values.
- Do not download or import protected YouTube content; support authorized user-owned media only.
- Do not report AI, timeline, collaboration, or deployment features as complete until implemented and tested.
- Stage or commit changes only when explicitly requested.
