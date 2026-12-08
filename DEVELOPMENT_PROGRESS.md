# CLIPFLOW Development Progress

Status labels describe verified work, not intent. Phase numbers follow the 23-phase mission. See [ARCHITECTURE.md](./ARCHITECTURE.md), [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) and [DEPLOYMENT.md](./DEPLOYMENT.md).

## Verified state

- Backend: `npm run build` clean; full unit suite passing (explicit file list in `package.json`; new test files must be added there).
- Frontend (`frontend/`): `npm run lint`, `npx tsc -b` and `npx vitest run` (36 tests) clean.
- Database-backed `npm run test:security` passed against a locally running API: tenant isolation, upload, edit operations, real FFmpeg renders checked with ffprobe, transcription persistence (stubbed Whisper), assistant workflows (mock AI), plus account/admin/plan-limit/caption/live-event authorization (`src/tests/accountSecurity.integration.test.ts`; it found and fixed a 500 when an admin targeted an unknown user).
- Browser E2E (`npm run test:e2e`, Playwright on system Edge, needs backend on :5000 and Vite on :5173): wrong-password rejection, registration to profile, session survives reload, dashboard/plans/history/settings, media upload, timeline edit, real export, sign-out and sign-in. 3/3 passing; test accounts and files are removed afterwards.
- Docker Compose stack (`db`, `migrate`, `api`, `frontend`) builds and runs with healthchecks; migrations `001`–`015` applied; `/api/v1/health` returns 200.
- Live Groq chat (`openai/gpt-oss-20b`) was verified earlier through the running stack. Whisper (`whisper-large-v3-turbo`) was verified with a small clip.
- Load test (local API, Postgres, mock AI, 50 connections): `/health` ~11.7k req/s, `/ready` ~2.9k req/s, p99 under 60 ms, 0 errors.

## Mission progress

| Phase | Status | Scope / remaining |
|---|---|---|
| 1–3 Foundation | **DONE** | Auth, tenant authorization, uploads/jobs, project/timeline persistence, FFmpeg exports. |
| 4 AI agent | **DONE** | Groq chat + Whisper adapters, mock provider, durable workflow queue, strict plan validation, transcript-aware prompts, tracked exports. Plan whitelist (`assistantPlan.ts`) does not yet cover `blur`/`effect`. |
| 5 Long-form editing | **DONE (scoped)** | Transcription, chapters, filler and retake detection, silence/scene analysis, audio enhancement export option. Filler detection is segment-level only. |
| 6 Shorts/Reels/TikTok | **DONE (scoped)** | Highlight candidates, platform presets (TikTok/Reels/Shorts), "create all N shorts", and provider-backed face-aware vertical reframing with center fallback. |
| 7 Text/image/script-to-video | **DONE (scoped)** | Script-to-video supports text scenes, optional OpenAI-compatible image generation, and optional narration voices, composed with FFmpeg. It is credential-gated and capped at 12 AI-generated scenes. |
| 8 Multimodal intelligence | **DONE (scoped)** | Explicit visual scene indexing, provider frame descriptions, persisted embeddings, and combined transcript/visual search. Indexing is capped at 12 scenes and has lexical fallback. |
| 9 Style/meme intelligence | **DONE (scoped)** | Provider-backed reference-video style recommendations, persisted references, and semantic matching against original generic meme layouts. Effects remain restricted to validated presets. |
| 10 Effects | **DONE (scoped)** | Blur, grading, opacity, fades, transitions, speed, multi-point keyframes for position/scale/opacity/rotation/volume, and animated text-graphic presets. |
| 11 Creator memory | **DONE (scoped)** | Manual preferences/notes plus opt-in learning from rendered timelines. Learned aspect ratio, grade, caption, animation, and pacing patterns include evidence/confidence and can be reset. |
| 12 Browser editor | **DONE (MVP+ professional controls)** | Drag/trim/nudge, snapping, zoom, track mute/visibility, duplication, ripple delete, volume/effects, animated graphics, captions, keyboard/ARIA support, responsive layout, and cinematic intro. Still not a replacement for a desktop NLE. |
| Long-form production | **DONE (scoped)** | AI transcript chapters, semantic and transcript search, editable lower thirds/chapter titles/callouts, narration and visual generation, track/timeline controls, and draft/standard/high/master FFmpeg exports with 320 kbps master audio. |
| Experience system | **DONE (premium foundation)** | Reusable Three.js galaxy shell, cinematic 3D brand film, split-screen authentication gateway, responsive studio glass surfaces, and reduced-motion/WebGL fallbacks without disrupting application workflows. |
| 13 Collaboration | **DONE (scoped)** | Invitations (manual delivery), roles, timestamped comments, authenticated one-second SSE timeline/comment updates, active collaborator presence, and graceful stream shutdown. No multi-region/shared Redis presence yet. |
| Account platform | **DONE (beta)** | Dashboard, profile, history, settings, ₹0/₹999/₹8,999 plan selection, server-enforced Free limits, pending-payment semantics, admin user/subscription/status controls. Payment collection remains intentionally disabled. |
| 14 QA/version control | **DONE** | Revisions, undo/redo, versions, CI workflow, secret scan, `.gitignore` hardening. |
| 15–17 Integration, E2E, security tests | **DONE** | API-level journeys, account/admin authorization tests, and a Playwright browser journey (register, edit, export). |
| 18 Security/performance | **DONE** | Helmet, nginx CSP/headers, Postgres-backed shared rate limits, 413/400 body errors, one-hop trust proxy, load test. |
| 19 Operations | **DONE** | Healthchecks, `scripts/backup.ps1` and `restore.ps1` (restore verified in a scratch DB), TLS and monitoring guidance. TLS not tested on a real domain. |
| 20 GitHub | **DONE** when pushed; see git log | Logical commits, secrets excluded. |
| 21–22 Deployment/live verification | **BLOCKED** | Needs a host, domain and credentials. No live URL is claimed. |
| 23 Final report | **PENDING** | After deployment. |

## Known gaps

- Bundle is ~800 kB (Three.js intro); lazy-loading would help.
- Saved captions are served by `GET /api/v1/projects/:projectId/captions` (latest per media asset, read permission) and loaded when the editor opens, so burn-in works after reloads.
- Rate limiting is per client IP; the authenticated-workload load profile was not tested.
- Object storage, Redis, and multi-node render workers are not implemented; media lives on local Docker volumes.
- Payment collection, invoices, taxes, renewal webhooks, refunds, and billing portal are not implemented; paid plans remain pending until an administrator activates them manually.
- Platform admin assignment is intentionally manual in the database; no user can self-promote.

## Rules

- Never print or commit `.env` values; `verify-groq-assistant.ps1` is git-ignored because it embeds a project ID.
- Authorized user-owned media only; no protected-content downloads.
- Prompts and project metadata go to the configured chat provider; audio goes to the transcription provider only on an explicit transcription request. Raw video frames are not analyzed.
