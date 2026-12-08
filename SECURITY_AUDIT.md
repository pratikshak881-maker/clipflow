# CLIPFLOW Security Audit

## Scope and result

The review covered Express routes, authentication middleware, workspace/project checks, job persistence, and local media delivery.

The original review found one high-severity issue: legacy upload, job, video, and thumbnail endpoints were public and globally scoped. The remediation now requires a valid session, binds uploads and jobs to a workspace/project and requester, and scopes job/media reads through workspace membership. Additive migrations `002_upload_job_ownership` and `003_tenant_ownership_constraints` add lookup indexes and database foreign-key integrity without altering or deleting existing records. Historical jobs with no ownership scope remain inaccessible through the API; they were not deleted or assigned to an arbitrary user.

## Endpoint inventory

| Method | URL | Authentication | Workspace requirement | Project requirement / authorization | Status |
|---|---|---|---|---|---|
| GET | `/health` | Public | None | Health only | Public by design |
| GET | `/ready` | Public | None | Returns readiness only | Public by design |
| GET | `/api/v1/health` | Public | None | Health only | Public by design |
| POST | `/api/v1/auth/register` | Public; origin validation and auth rate limit | Creates a personal workspace and owner membership | None | Public by design |
| POST | `/api/v1/auth/login` | Public; origin validation and auth rate limit | Session belongs to authenticated user | None | Public by design |
| POST | `/api/v1/auth/refresh` | Session token and origin validation; auth rate limit | Session belongs to authenticated user | None | Protected by token |
| POST | `/api/v1/auth/logout` | Session token is revoked when present; origin validation and auth rate limit | Session scoped | None | Protected by token |
| GET | `/api/v1/auth/me` | Required | User scoped | None | Protected |
| GET | `/api/v1/workspaces` | Required | Lists only authenticated user's memberships | None | Protected and scoped |
| GET | `/api/v1/workspaces/:workspaceId/projects` | Required | Requires workspace membership | Lists projects in that workspace; rejects invalid workspace IDs | Protected and scoped |
| POST | `/api/v1/workspaces/:workspaceId/projects` | Required | Requires owner, admin, or editor role | Creates project in the authorized workspace | Protected and role-checked |
| POST | `/api/upload` | Required | Workspace membership required | Requires owner/admin/editor-equivalent edit role and active project; transaction rechecks access before creating media and job records | Protected and scoped |
| POST | `/api/jobs` | Required | Workspace membership required | Requires edit role and an existing media asset in the requested project | Protected and scoped |
| GET | `/api/jobs` | Required | Membership join limits results | Includes only jobs in accessible, non-deleted projects | Protected and scoped |
| GET | `/api/jobs/:id` | Required | Membership join limits lookup | Requires job's project to be accessible; inaccessible IDs return not found | Protected and scoped |
| GET | `/api/jobs/video-info/:filename` | Required | Asset must be in a member workspace | Requires a non-deleted asset joined to an accessible project; filename is validated | Protected and scoped |
| GET | `/api/jobs/thumbnail/:filename` | Required | Asset must be in a member workspace | Requires a non-deleted asset joined to an accessible project; filename is validated | Protected and scoped |
| GET | `/api/jobs/download-thumbnail/:filename` | Required | Job must belong to a member workspace | Thumbnail path must match an accessible job; filename is validated | Protected and scoped |
| GET | `/api/jobs/video/:filename` | Required | Job must belong to a member workspace | Video is resolved from the accessible job record, not an arbitrary client path; filename is validated | Protected and scoped |
| GET | `/api/v1/projects/:projectId` | Required | Workspace membership required | Reads only an accessible project | Protected and scoped |
| PATCH | `/api/v1/projects/:projectId` | Required | Workspace membership required | Owner/admin/editor role required; validates title and description | Protected and role-checked |
| DELETE | `/api/v1/projects/:projectId` | Required | Workspace membership required | Owner/admin role required; soft-deletes the project | Protected and role-checked |
| POST | `/api/v1/workspaces/:workspaceId/projects/:projectId/media` | Required | Workspace membership required | Owner/admin/editor role; validates media type and probes content before associating asset to project | Protected and scoped |
| GET | `/api/v1/projects/:projectId/media` | Required | Workspace membership required | Lists media only for an accessible project | Protected and scoped |
| GET | `/api/v1/projects/:projectId/media/:assetId/stream` | Required | Workspace membership required | Resolves a validated storage key from the authorized project asset | Protected and scoped; range-capable |
| GET | `/api/v1/projects/:projectId/timeline` | Required | Workspace membership required | Reads timeline only for an accessible project | Protected and scoped |
| PUT | `/api/v1/projects/:projectId/timeline` | Required | Workspace membership required | Owner/admin/editor role; validates timeline and expected revision | Protected and role-checked |
| POST | `/api/v1/projects/:projectId/operations` | Required | Workspace membership required | Owner/admin/editor role; validates operation and expected revision | Protected and role-checked |
| GET | `/api/v1/projects/:projectId/operations` | Required | Workspace membership required | Lists operation history for an accessible project | Protected and scoped |
| POST | `/api/v1/projects/:projectId/undo` | Required | Workspace membership required | Owner/admin/editor role; checks expected revision | Protected and role-checked |
| POST | `/api/v1/projects/:projectId/redo` | Required | Workspace membership required | Owner/admin/editor role; checks expected revision | Protected and role-checked |
| GET | `/api/v1/projects/:projectId/versions` | Required | Workspace membership required | Lists saved versions for an accessible project | Protected and scoped |
| POST | `/api/v1/projects/:projectId/versions` | Required | Workspace membership required | Owner/admin/editor role; validates description | Protected and role-checked |
| GET | `/api/v1/projects/:projectId/versions/:versionId` | Required | Workspace membership required | Version lookup is constrained to the authorized project | Protected and scoped |
| POST | `/api/v1/projects/:projectId/versions/:versionId/restore` | Required | Workspace membership required | Owner/admin/editor role; checks expected revision | Protected and role-checked |
| POST | `/api/v1/projects/:projectId/previews` | Required | Workspace membership required | Owner/admin/editor role; creates an idempotent render job from a validated timeline snapshot | Protected and role-checked |
| POST | `/api/v1/projects/:projectId/exports` | Required | Workspace membership required | Owner/admin/editor role; creates an idempotent MP4 render job | Protected and role-checked |
| POST | `/api/v1/projects/:projectId/audio-extractions` | Required | Workspace membership required | Owner/admin/editor role; creates an MP3 render job | Protected and role-checked |
| GET | `/api/v1/projects/:projectId/exports` | Required | Workspace membership required | Lists only exports belonging to the authorized project | Protected and scoped |
| GET | `/api/v1/projects/:projectId/exports/:exportId` | Required | Workspace membership required | Export lookup is constrained to the authorized project | Protected and scoped |
| POST | `/api/v1/projects/:projectId/exports/:exportId/cancel` | Required | Workspace membership required | Owner/admin/editor role; cancels only the project-scoped render job | Protected and role-checked |
| POST | `/api/v1/projects/:projectId/exports/:exportId/retry` | Required | Workspace membership required | Owner/admin/editor role; retries only the project-scoped render job | Protected and role-checked |
| GET | `/api/v1/projects/:projectId/exports/:exportId/download` | Required | Workspace membership required | Resolves completed output only for the authorized project; validates generated filename | Protected and scoped; range-capable |
| POST | `/api/v1/projects/:projectId/assistant/messages` | Required | Owner/admin/editor role required | Validates prompt size/schema, applies a dedicated 20-request/15-minute limiter, stores the prompt and queues a project-scoped workflow | Protected and rate-limited |
| GET | `/api/v1/projects/:projectId/assistant/conversations` | Required | Workspace membership required | Lists only the authenticated user's conversations within the authorized project | Protected and user-scoped |
| GET | `/api/v1/projects/:projectId/assistant/workflows/:workflowId` | Required | Workspace membership required | Requires project and workflow IDs to match and workflow ownership to match the authenticated user | Protected and user-scoped |
| GET | `/api/v1/workspaces/:workspaceId/members` | Required | Workspace membership required | Lists members only after caller authorization | Protected and scoped |
| POST | `/api/v1/workspaces/:workspaceId/invitations` | Required | Workspace owner/admin required | Validates invite email/role; stores only a hash of the random token; invitation expires after seven days | Protected and role-checked; delivery is manual |
| GET | `/api/v1/workspaces/:workspaceId/invitations` | Required | Workspace owner/admin required | Lists invitation metadata without disclosing token hashes or raw tokens | Protected and role-checked |
| DELETE | `/api/v1/workspaces/:workspaceId/invitations/:invitationId` | Required | Workspace owner/admin required | Revokes only an invitation in the authorized workspace | Protected and scoped |
| PATCH | `/api/v1/workspaces/:workspaceId/members/:memberId` | Required | Workspace owner/admin required | Changes an eligible member role; owner role cannot be assigned through this route | Protected and role-checked |
| DELETE | `/api/v1/workspaces/:workspaceId/members/:memberId` | Required | Workspace owner/admin required | Removes a member within the authorized workspace | Protected and scoped |
| POST | `/api/v1/invitations/accept` | Required | Authenticated account email must match invitation email | Validates hashed token, expiry, revocation/acceptance state, and workspace invitation membership | Protected |
| GET | `/api/v1/projects/:projectId/members` | Required | Workspace membership required | Lists project overrides only for an accessible project | Protected and scoped |
| PUT | `/api/v1/projects/:projectId/members/:memberId` | Required | Workspace owner/admin required | Sets editor/viewer override for a current workspace member | Protected and role-checked |
| DELETE | `/api/v1/projects/:projectId/members/:memberId` | Required | Workspace owner/admin required | Removes override within the authorized project | Protected and scoped |
| GET | `/api/v1/preferences` | Required | Authenticated user | Reads only the caller's creator preferences | Protected and user-scoped |
| PUT | `/api/v1/preferences` | Required | Authenticated user | Validates and upserts only the caller's creator preferences | Protected and user-scoped |

Legacy video-processing jobs still have no cancel/retry endpoints. Render export jobs have project-scoped cancellation and retry endpoints.

## Finding

| # | Severity | File | Lines | Vulnerability | Confidence | Status |
|---|---|---|---|---|---|---|
| 1 | 🟠 HIGH | `src/server.ts`, `src/routes/upload.ts`, `src/routes/jobs.ts` | Original review: server route mounts; upload handler; all job and media handlers | Unauthenticated users could upload files, enumerate global jobs, and access videos and thumbnails from shared storage. | 10/10 | Remediated and verified by database-backed HTTP integration test |

## Authorization and storage controls added

- Uploads require a session and a valid workspace/project pair before Multer accepts the file; membership and edit permission are rechecked inside the database transaction that creates the media asset and job.
- Uploaded assets record `uploaded_by`, `workspace_id`, `project_id`, a generated storage key, MIME type, size, and processing state. Jobs record the requester and the same workspace/project scope.
- Database constraints enforce that non-null uploaders and job requesters are workspace members, and that each job's media asset belongs to the same workspace and project.
- User-facing job queries join workspace membership and project records. Ownerless historical job rows remain hidden rather than being attributed to a user.
- Video and thumbnail endpoints authorize against the corresponding asset/job before resolving a server-generated filename under the fixed local storage directories. `sendFile` preserves HTTP range support for video playback.
- Upload filename generation uses random UUIDs; extension/MIME allowlists, the existing FFprobe content validation, and the 500 MB file limit remain in place.
- The worker remains a trusted service process and does not require browser sessions. It only processes queued jobs and records completion state.

## Remaining limitations

- Invitation delivery is manual; there is no configured email sender. Invite acceptance requires an authenticated user whose email matches the invite.
- Platform admin access is a separate `users.is_admin` flag assigned only through database administration. Admin APIs re-check this flag; workspace owners cannot self-promote. Admin actions cannot suspend another platform administrator.
- Workspace/project access is covered by database-backed tests, but a full 20-case authorization matrix, adversarial concurrency testing, and independent penetration testing have not been completed.
- The AI API is present, but a provider/model must be configured before requests can be queued. Provider prompts include project/timeline metadata; video/audio semantic analysis is not implemented.
- Legacy video-job cancellation/retry endpoints do not exist. Render-job cancellation/retry are implemented separately.
- The existing abandoned-upload cleanup remains in dry-run mode. A crashed process can leave an unreferenced file until cleanup is deliberately enabled.
- The idempotency-key database column exists for legacy uploads/jobs, but request deduplication is implemented only for render submissions.
- The database-backed integration test exercises two real users/workspaces, unauthenticated rejection, cross-workspace job/video/thumbnail denial, viewer write denial, private assistant history, authorized upload and processing, MP4 preview, MP3 extraction, authorized and rejected assistant tool execution, export denial, and byte-range delivery. It is not a replacement for the broader authorization matrix or production penetration testing.
- The integration test additionally exercises invitation email matching/token non-disclosure, project viewer/editor overrides, and creator preference validation/isolation. Production container settings and proxy behavior still require deployment-specific verification.
