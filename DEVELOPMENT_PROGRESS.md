# CLIPFLOW Development Progress

Status labels describe verified work, not intent. Phase numbers follow the 23-phase mission. See [ARCHITECTURE.md](./ARCHITECTURE.md), [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) and [DEPLOYMENT.md](./DEPLOYMENT.md).

## Verified state

- Backend: `npm run build` clean; `npm test` 71/71 passing (explicit file list in `package.json`; new test files must be added there).
- Frontend (`frontend/`): `npm run lint`, `npx tsc -b` and `npx vitest run` (28 tests) clean.
- Database-backed `npm run test:security` passed against a throwaway Postgres and a locally running API: tenant isolation, upload, edit operations, real FFmpeg renders checked with ffprobe, transcription persistence (stubbed Whisper), assistant workflows (mock AI).
- Docker Compose stack (`db`, `migrate`, `api`, `frontend`) builds and runs with healthchecks; migrations `001`–`012` applied; `/api/v1/health` returns 200.
- Live Groq chat (`openai/gpt-oss-20b`) was verified earlier through the running stack. Whisper (`whisper-large-v3-turbo`) was verified with a small clip.
- Load test (local API, Postgres, mock AI, 50 connections): `/health` ~11.7k req/s, `/ready` ~2.9k req/s, p99 under 60 ms, 0 errors.

## Mission progress

| Phase | Status | Scope / remaining |
|---|---|---|
| 1–3 Foundation | **DONE** | Auth, tenant authorization, uploads/jobs, project/timeline persistence, FFmpeg exports. |
| 4 AI agent | **DONE** | Groq chat + Whisper adapters, mock provider, durable workflow queue, strict plan validation, transcript-aware prompts, tracked exports. Plan whitelist (`assistantPlan.ts`) does not yet cover `blur`/`effect`. |
| 5 Long-form editing | **DONE (scoped)** | Transcription, chapters, filler and retake detection, silence/scene analysis, audio enhancement export option. Filler detection is segment-level only. |
| 6 Shorts/Reels/TikTok | **DONE (scoped)** | Highlight candidates, platform presets (TikTok/Reels/Shorts), "create all N shorts". No face-aware vertical reframing. |
| 7 Text/image/script-to-video | **PARTIAL** | Script-to-video renders text scenes (4 styles, silent audio, ffmpeg) into a media asset. No AI visuals or voice (needs external providers). |
| 8 Multimodal intelligence | **PARTIAL** | Lexical (TF-IDF) search over transcripts with "Add clip". No frame analysis or embeddings. |
| 9 Style/meme intelligence | **PARTIAL** | Colour-grade presets (cinematic, vivid, warm, cool, noir). No reference-video analysis or meme template matching. |
| 10 Effects | **DONE (scoped)** | Blur, grayscale, sepia, vignette, opacity, fades, transitions, speed. No keyframes or animated graphics. |
| 11 Creator memory | **DONE (scoped)** | Preferences plus searchable notes injected into assistant context. Preferences are not learned automatically. |
| 12 Browser editor | **DONE (scoped)** | Drag/trim/nudge, zoom, volume, effects, captions burn-in, keyboard and ARIA support, responsive layout, cinematic intro. Not a full professional NLE. |
| 13 Collaboration | **DONE (scoped)** | Invitations (manual delivery), roles, timestamped comments, polling live refresh (6 s timeline, 8 s comments). No WebSockets or presence. Email delivery skipped by request. |
| 14 QA/version control | **DONE** | Revisions, undo/redo, versions, CI workflow, secret scan, `.gitignore` hardening. |
| 15–17 Integration, E2E, security tests | **DONE (API level)** | Real-media API journey passes. No browser-driven Playwright suite. |
| 18 Security/performance | **DONE** | Helmet, nginx CSP/headers, Postgres-backed shared rate limits, 413/400 body errors, one-hop trust proxy, load test. |
| 19 Operations | **DONE** | Healthchecks, `scripts/backup.ps1` and `restore.ps1` (restore verified in a scratch DB), TLS and monitoring guidance. TLS not tested on a real domain. |
| 20 GitHub | **DONE** when pushed; see git log | Logical commits, secrets excluded. |
| 21–22 Deployment/live verification | **BLOCKED** | Needs a host, domain and credentials. No live URL is claimed. |
| 23 Final report | **PENDING** | After deployment. |

## Known gaps

- Bundle is ~800 kB (Three.js intro); lazy-loading would help.
- No GET route for saved captions; the burn-in selector only knows captions generated in the current session.
- Rate limiting is per client IP; the authenticated-workload load profile was not tested.
- Object storage, Redis, and multi-node render workers are not implemented; media lives on local Docker volumes.

## Rules

- Never print or commit `.env` values; `verify-groq-assistant.ps1` is git-ignored because it embeds a project ID.
- Authorized user-owned media only; no protected-content downloads.
- Prompts and project metadata go to the configured chat provider; audio goes to the transcription provider only on an explicit transcription request. Raw video frames are not analyzed.
