import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getAuthorizedProjectScope, isUuid } from "./authorizationService.js";
import { getProjectTimeline } from "./timelineService.js";
import { recordCreatorLearning } from "./creatorLearningService.js";
import {
  assertRenderCapacity,
  logAccountActivity,
} from "./accountService.js";
import { timelineAssetIds, validateTimeline } from "./timelineValidator.js";
import type { CaptionSegment, RenderSettings } from "./renderEngine.js";

export type RenderStatus =
  | "queued"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled";

export interface RenderJob {
  id: string;
  projectId: string;
  status: RenderStatus;
  progress: number;
  currentStage: string;
  attempts: number;
  maxAttempts: number;
  timelineRevision: number;
  outputFilename: string | null;
  outputMimeType: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

interface RenderJobRow {
  id: string;
  project_id: string;
  status: RenderStatus;
  progress: number;
  current_stage: string;
  attempts: number;
  max_attempts: number;
  timeline_revision: string | number | null;
  output_filename: string | null;
  output_mime_type: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

interface RenderJobRetryRow extends RenderJobRow {
  export_settings: RenderSettings;
}

interface Scope {
  workspaceId: string;
  projectId: string;
}

function mapJob(row: RenderJobRow): RenderJob {
  return {
    id: row.id,
    projectId: row.project_id,
    status: row.status,
    progress: row.progress,
    currentStage: row.current_stage,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    timelineRevision: Number(row.timeline_revision ?? 0),
    outputFilename: row.output_filename,
    outputMimeType: row.output_mime_type,
    error: row.error,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}

async function transaction<T>(
  callback: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function validateSettings(settings: RenderSettings): RenderSettings {
  if (settings.mode !== "preview" && settings.mode !== "export") {
    throw new HttpError(400, "INVALID_RENDER_MODE", "Render mode is invalid");
  }
  const format = settings.format ?? "mp4";
  if (
    (format !== "mp4" && format !== "mp3") ||
    (settings.mode === "preview" && format !== "mp4")
  ) {
    throw new HttpError(400, "INVALID_RENDER_FORMAT", "Render format is not supported");
  }
  const width = settings.width ?? (settings.mode === "preview" ? 640 : undefined);
  const height = settings.height ?? (settings.mode === "preview" ? 360 : undefined);
  if (
    (width !== undefined &&
      (!Number.isInteger(width) || width < 64 || width > 3840)) ||
    (height !== undefined &&
      (!Number.isInteger(height) || height < 64 || height > 2160))
  ) {
    throw new HttpError(400, "INVALID_RENDER_DIMENSIONS", "Render dimensions are invalid");
  }
  if (settings.burnInCaptions !== undefined && typeof settings.burnInCaptions !== "boolean") {
    throw new HttpError(400, "INVALID_RENDER_SETTINGS", "burnInCaptions must be a boolean");
  }
  if (settings.captionAssetId !== undefined && !isUuid(settings.captionAssetId)) {
    throw new HttpError(400, "INVALID_RENDER_SETTINGS", "captionAssetId is invalid");
  }
  if (settings.enhanceAudio !== undefined && typeof settings.enhanceAudio !== "boolean") {
    throw new HttpError(400, "INVALID_RENDER_SETTINGS", "enhanceAudio must be a boolean");
  }
  if (
    settings.quality !== undefined &&
    !["draft", "standard", "high", "master"].includes(settings.quality)
  ) {
    throw new HttpError(400, "INVALID_RENDER_SETTINGS", "quality is invalid");
  }
  if (settings.burnInCaptions && format !== "mp4") {
    throw new HttpError(400, "INVALID_RENDER_SETTINGS", "burnInCaptions requires the mp4 format");
  }
  if (settings.burnInCaptions && !settings.captionAssetId) {
    throw new HttpError(400, "INVALID_RENDER_SETTINGS", "captionAssetId is required when burnInCaptions is enabled");
  }
  return {
    mode: settings.mode,
    format,
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
    ...(settings.enhanceAudio && { enhanceAudio: true }),
    ...(settings.quality && { quality: settings.quality }),
    ...(settings.burnInCaptions && {
      burnInCaptions: true,
      captionAssetId: settings.captionAssetId,
    }),
  };
}

async function authorizeEdit(
  client: PoolClient,
  userId: string,
  projectId: string
): Promise<Scope> {
  const result = await client.query<{
    workspace_id: string;
    role: string;
    status: string;
  }>(
    `SELECT p.workspace_id, p.status, wm.role
     FROM projects AS p
     JOIN workspace_members AS wm
       ON wm.workspace_id = p.workspace_id
      AND wm.user_id = $2
     WHERE p.id = $1 AND p.status != 'deleted'
     FOR SHARE OF p, wm`,
    [projectId, userId]
  );
  const project = result.rows[0];
  if (!project) throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
  if (!["owner", "admin", "editor"].includes(project.role)) {
    throw new HttpError(403, "PROJECT_PERMISSION_DENIED", "Insufficient project permissions");
  }
  if (project.status !== "active") {
    throw new HttpError(409, "PROJECT_NOT_ACTIVE", "Project is not active");
  }
  return { workspaceId: project.workspace_id, projectId };
}

export async function createRenderJob(
  userId: string,
  projectId: string,
  settingsInput: RenderSettings,
  idempotencyKey?: string
): Promise<RenderJob> {
  const settings = validateSettings(settingsInput);
  if (
    idempotencyKey !== undefined &&
    (idempotencyKey.length < 1 ||
      idempotencyKey.length > 128 ||
      !/^[a-zA-Z0-9._:-]+$/.test(idempotencyKey))
  ) {
    throw new HttpError(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key is invalid");
  }

  await getProjectTimeline(userId, projectId);
  const scope = await getAuthorizedProjectScope(userId, projectId, "edit");
  return transaction(async (client) => {
    const authorized = await authorizeEdit(client, userId, projectId);
    if (authorized.workspaceId !== scope.workspaceId) {
      throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
    }
    await assertRenderCapacity(client, userId, settings.quality ?? "standard");

    if (idempotencyKey) {
      const existing = await client.query<RenderJobRow>(
        `SELECT id, project_id, status, progress, current_stage, attempts,
                max_attempts, timeline_revision, output_filename,
                output_mime_type, error, created_at, updated_at, completed_at
         FROM export_jobs
         WHERE workspace_id = $1 AND project_id = $2 AND idempotency_key = $3`,
        [scope.workspaceId, projectId, idempotencyKey]
      );
      if (existing.rows[0]) return mapJob(existing.rows[0]);
    }

    const timelineResult = await client.query<{
      current_revision: string | number;
      timeline: unknown;
    }>(
      `SELECT current_revision, timeline
       FROM project_timelines
       WHERE workspace_id = $1 AND project_id = $2
       FOR SHARE`,
      [scope.workspaceId, projectId]
    );
    const timelineRow = timelineResult.rows[0];
    if (!timelineRow) throw new Error("Project timeline initialization failed");
    const timeline = validateTimeline(timelineRow.timeline);
    const assetIds = timelineAssetIds(timeline);
    if (assetIds.length > 0) {
      const assets = await client.query<{ id: string; status: string }>(
        `SELECT id, status
         FROM media_assets
         WHERE workspace_id = $1 AND project_id = $2
           AND id = ANY($3::uuid[])`,
        [scope.workspaceId, projectId, assetIds]
      );
      if (assets.rowCount !== assetIds.length) {
        throw new HttpError(409, "TIMELINE_ASSET_MISSING", "A timeline asset is no longer available");
      }
      if (assets.rows.some((asset) => asset.status !== "ready")) {
        throw new HttpError(409, "MEDIA_NOT_READY", "Timeline assets must finish processing first");
      }
    }
    if (settings.burnInCaptions && settings.captionAssetId) {
      if (!assetIds.includes(settings.captionAssetId)) {
        throw new HttpError(
          409,
          "CAPTION_ASSET_NOT_IN_TIMELINE",
          "The selected caption's media asset is not part of this timeline"
        );
      }
      const caption = await client.query<{ id: string }>(
        `SELECT id FROM captions
         WHERE workspace_id = $1 AND project_id = $2 AND media_asset_id = $3
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [scope.workspaceId, projectId, settings.captionAssetId]
      );
      if (!caption.rows[0]) {
        throw new HttpError(
          409,
          "CAPTION_NOT_AVAILABLE",
          "Generate a transcript for this media asset before burning in captions"
        );
      }
    }

    const id = randomUUID();
    const outputFilename = `${id}.${settings.format}`;
    const result = await client.query<RenderJobRow>(
      `INSERT INTO export_jobs
         (workspace_id, project_id, requested_by, status, export_settings,
          timeline_revision, timeline_snapshot, output_filename,
          output_mime_type, idempotency_key, current_stage)
       VALUES ($1, $2, $3, 'queued', $4::jsonb, $5, $6::jsonb,
               $7, $9, $8, 'Queued')
       ON CONFLICT (workspace_id, project_id, idempotency_key)
         WHERE idempotency_key IS NOT NULL
       DO NOTHING
       RETURNING id, project_id, status, progress, current_stage, attempts,
                 max_attempts, timeline_revision, output_filename,
                 output_mime_type, error, created_at, updated_at, completed_at`,
      [
        scope.workspaceId,
        projectId,
        userId,
        JSON.stringify(settings),
        timelineRow.current_revision,
        JSON.stringify(timeline),
        outputFilename,
        idempotencyKey ?? null,
        settings.format === "mp3" ? "audio/mpeg" : "video/mp4",
      ]
    );
    if (!result.rows[0] && idempotencyKey) {
      const duplicate = await client.query<RenderJobRow>(
        `SELECT id, project_id, status, progress, current_stage, attempts,
                max_attempts, timeline_revision, output_filename,
                output_mime_type, error, created_at, updated_at, completed_at
         FROM export_jobs
         WHERE workspace_id = $1 AND project_id = $2 AND idempotency_key = $3`,
        [scope.workspaceId, projectId, idempotencyKey]
      );
      if (duplicate.rows[0]) return mapJob(duplicate.rows[0]);
    }
    const job = result.rows[0];
    if (!job) throw new Error("Render job creation returned no row");
    for (const assetId of assetIds) {
      await client.query(
        `INSERT INTO export_job_assets
           (workspace_id, project_id, export_job_id, media_asset_id)
         VALUES ($1, $2, $3, $4)`,
        [scope.workspaceId, projectId, job.id, assetId]
      );
    }
    await recordCreatorLearning(client, userId, timeline);
    await logAccountActivity(client, userId, "export", "Queued a video export", {
      exportId: job.id,
      quality: settings.quality ?? "high",
      format: settings.format,
    });
    return mapJob(job);
  });
}

export async function getRenderJob(
  userId: string,
  projectId: string,
  jobId: string
): Promise<RenderJob> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const result = await pool.query<RenderJobRow>(
    `SELECT id, project_id, status, progress, current_stage, attempts,
            max_attempts, timeline_revision, output_filename,
            output_mime_type, error, created_at, updated_at, completed_at
     FROM export_jobs
     WHERE workspace_id = $1 AND project_id = $2 AND id = $3`,
    [scope.workspaceId, projectId, jobId]
  );
  const row = result.rows[0];
  if (!row) throw new HttpError(404, "EXPORT_NOT_FOUND", "Export job not found");
  return mapJob(row);
}

export async function listRenderJobs(
  userId: string,
  projectId: string
): Promise<RenderJob[]> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const result = await pool.query<RenderJobRow>(
    `SELECT id, project_id, status, progress, current_stage, attempts,
            max_attempts, timeline_revision, output_filename,
            output_mime_type, error, created_at, updated_at, completed_at
     FROM export_jobs
     WHERE workspace_id = $1 AND project_id = $2
     ORDER BY created_at DESC, id DESC
     LIMIT 100`,
    [scope.workspaceId, projectId]
  );
  return result.rows.map(mapJob);
}

export async function cancelRenderJob(
  userId: string,
  projectId: string,
  jobId: string
): Promise<{ job: RenderJob; active: boolean }> {
  return transaction(async (client) => {
    const scope = await authorizeEdit(client, userId, projectId);
    const result = await client.query<RenderJobRow>(
      `SELECT id, project_id, status, progress, current_stage, attempts,
              max_attempts, timeline_revision, output_filename,
              output_mime_type, error, created_at, updated_at, completed_at
       FROM export_jobs
       WHERE workspace_id = $1 AND project_id = $2 AND id = $3
       FOR UPDATE`,
      [scope.workspaceId, projectId, jobId]
    );
    const current = result.rows[0];
    if (!current) throw new HttpError(404, "EXPORT_NOT_FOUND", "Export job not found");
    if (current.status === "completed" || current.status === "failed" || current.status === "cancelled") {
      throw new HttpError(409, "EXPORT_NOT_CANCELLABLE", "Export is no longer active");
    }
    const active = current.status === "processing";
    const updated = await client.query<RenderJobRow>(
      `UPDATE export_jobs
       SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
           cancel_requested = CASE WHEN status = 'processing' THEN true ELSE cancel_requested END,
           current_stage = CASE WHEN status = 'queued' THEN 'Cancelled' ELSE current_stage END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, project_id, status, progress, current_stage, attempts,
                 max_attempts, timeline_revision, output_filename,
                 output_mime_type, error, created_at, updated_at, completed_at`,
      [jobId]
    );
    const job = updated.rows[0];
    if (!job) throw new Error("Render cancellation returned no job");
    return { job: mapJob(job), active };
  });
}

export async function retryRenderJob(
  userId: string,
  projectId: string,
  jobId: string
): Promise<RenderJob> {
  return transaction(async (client) => {
    const scope = await authorizeEdit(client, userId, projectId);
    const result = await client.query<RenderJobRetryRow>(
      `SELECT id, project_id, status, progress, current_stage, attempts,
              max_attempts, timeline_revision, output_filename,
              output_mime_type, error, created_at, updated_at, completed_at,
              export_settings
       FROM export_jobs
       WHERE workspace_id = $1 AND project_id = $2 AND id = $3
       FOR UPDATE`,
      [scope.workspaceId, projectId, jobId]
    );
    const current = result.rows[0];
    if (!current) throw new HttpError(404, "EXPORT_NOT_FOUND", "Export job not found");
    if (current.status !== "failed") {
      throw new HttpError(409, "EXPORT_NOT_RETRYABLE", "Only failed exports can be retried");
    }
    const settings = validateSettings(current.export_settings);
    const outputFilename = `${randomUUID()}.${settings.format}`;
    const updated = await client.query<RenderJobRow>(
      `UPDATE export_jobs
       SET status = 'queued',
           progress = 0,
           current_stage = 'Queued for retry',
           attempts = 0,
           locked_at = NULL,
           next_attempt_at = NULL,
           cancel_requested = false,
           output_filename = $2,
           error = NULL,
           completed_at = NULL,
           output_asset_id = NULL,
           updated_at = NOW()
       WHERE id = $1
       RETURNING id, project_id, status, progress, current_stage, attempts,
                 max_attempts, timeline_revision, output_filename,
                 output_mime_type, error, created_at, updated_at, completed_at`,
      [jobId, outputFilename]
    );
    const job = updated.rows[0];
    if (!job) throw new Error("Render retry returned no job");
    return mapJob(job);
  });
}

export async function getRenderJobForWorker(
  jobId: string
): Promise<{
  id: string;
  workspaceId: string;
  projectId: string;
  timeline: unknown;
  settings: RenderSettings;
  outputFilename: string;
}> {
  const result = await pool.query<{
    id: string;
    workspace_id: string;
    project_id: string;
    timeline_snapshot: unknown;
    export_settings: RenderSettings;
    output_filename: string;
  }>(
    `SELECT id, workspace_id, project_id, timeline_snapshot,
            export_settings, output_filename
     FROM export_jobs
     WHERE id = $1 AND status = 'processing'`,
    [jobId]
  );
  const job = result.rows[0];
  if (!job?.output_filename) throw new Error("Claimed render job could not be loaded");
  return {
    id: job.id,
    workspaceId: job.workspace_id,
    projectId: job.project_id,
    timeline: validateTimeline(job.timeline_snapshot),
    settings: validateSettings(job.export_settings),
    outputFilename: job.output_filename,
  };
}

export async function getRenderAssetsForWorker(
  jobId: string
): Promise<Map<string, { storageKey: string; mimeType: string }>> {
  const result = await pool.query<{
    id: string;
    storage_key: string;
    mime_type: string;
    status: string;
  }>(
    `SELECT ma.id, ma.storage_key, ma.mime_type, ma.status
     FROM export_job_assets AS eja
     JOIN media_assets AS ma
       ON ma.workspace_id = eja.workspace_id
      AND ma.project_id = eja.project_id
      AND ma.id = eja.media_asset_id
     WHERE eja.export_job_id = $1`,
    [jobId]
  );
  if (result.rows.some((asset) => asset.status !== "ready")) {
    throw new Error("A render input asset is no longer ready");
  }
  return new Map(
    result.rows.map((asset) => [
      asset.id,
      { storageKey: asset.storage_key, mimeType: asset.mime_type },
    ])
  );
}

export async function getCaptionSegmentsForWorker(
  workspaceId: string,
  projectId: string,
  mediaAssetId: string
): Promise<CaptionSegment[] | undefined> {
  const result = await pool.query<{ content: { segments?: unknown } }>(
    `SELECT content FROM captions
     WHERE workspace_id = $1 AND project_id = $2 AND media_asset_id = $3
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [workspaceId, projectId, mediaAssetId]
  );
  const content = result.rows[0]?.content;
  const segments = Array.isArray(content?.segments) ? content.segments : undefined;
  if (!segments) return undefined;
  return segments.filter(
    (segment): segment is CaptionSegment =>
      typeof segment === "object" &&
      segment !== null &&
      typeof (segment as CaptionSegment).start === "number" &&
      typeof (segment as CaptionSegment).end === "number" &&
      typeof (segment as CaptionSegment).text === "string"
  );
}

export async function updateRenderProgress(
  jobId: string,
  progress: number,
  currentStage: string
): Promise<void> {
  await pool.query(
    `UPDATE export_jobs
     SET progress = $2, current_stage = $3, updated_at = NOW()
     WHERE id = $1 AND status = 'processing'`,
    [jobId, Math.max(0, Math.min(99, Math.round(progress))), currentStage]
  );
}

export async function isRenderCancellationRequested(jobId: string): Promise<boolean> {
  const result = await pool.query<{ cancel_requested: boolean }>(
    "SELECT cancel_requested FROM export_jobs WHERE id = $1",
    [jobId]
  );
  return result.rows[0]?.cancel_requested ?? true;
}

export async function completeRenderJob(
  jobId: string,
  storageKey: string,
  mimeType: string,
  sizeBytes: number,
  duration: number
): Promise<void> {
  await transaction(async (client) => {
    const result = await client.query<{
      workspace_id: string;
      project_id: string;
    }>(
      `SELECT workspace_id, project_id
       FROM export_jobs
       WHERE id = $1 AND status = 'processing' AND cancel_requested = false
       FOR UPDATE`,
      [jobId]
    );
    const job = result.rows[0];
    if (!job) throw new HttpError(409, "RENDER_CANCELLED", "Render job is no longer active");
    const asset = await client.query<{ id: string }>(
      `INSERT INTO generated_assets
         (workspace_id, project_id, asset_type, storage_key, mime_type,
          size_bytes, metadata)
       VALUES ($1, $2, 'export', $3, $4, $5, $6::jsonb)
       RETURNING id`,
      [
        job.workspace_id,
        job.project_id,
        storageKey,
        mimeType,
        sizeBytes,
        JSON.stringify({ duration }),
      ]
    );
    if (!asset.rows[0]) throw new Error("Export asset creation returned no row");
    await client.query(
      `UPDATE export_jobs
       SET status = 'completed',
           progress = 100,
           current_stage = 'Completed',
           output_asset_id = $2,
           error = NULL,
           locked_at = NULL,
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [jobId, asset.rows[0].id]
    );
  });
}

export async function failOrRetryRenderJob(
  jobId: string,
  error: string,
  stopping: boolean
): Promise<void> {
  await transaction(async (client) => {
    const result = await client.query<{
      status: RenderStatus;
      attempts: number;
      max_attempts: number;
      cancel_requested: boolean;
    }>(
      `SELECT status, attempts, max_attempts, cancel_requested
       FROM export_jobs
       WHERE id = $1
       FOR UPDATE`,
      [jobId]
    );
    const job = result.rows[0];
    if (!job || job.status !== "processing") return;
    if (job.cancel_requested) {
      await client.query(
        `UPDATE export_jobs
         SET status = 'cancelled', current_stage = 'Cancelled',
             locked_at = NULL, updated_at = NOW()
         WHERE id = $1`,
        [jobId]
      );
      return;
    }
    if (stopping) {
      await client.query(
        `UPDATE export_jobs
         SET status = 'queued', current_stage = 'Recovered after shutdown',
             progress = 0, locked_at = NULL, next_attempt_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [jobId]
      );
      return;
    }
    if (job.attempts < job.max_attempts) {
      const delaySeconds = Math.min(300, 10 * 2 ** Math.max(job.attempts - 1, 0));
      await client.query(
        `UPDATE export_jobs
         SET status = 'queued', progress = 0,
             current_stage = 'Retry scheduled',
             locked_at = NULL,
             next_attempt_at = NOW() + ($2 * INTERVAL '1 second'),
             error = $3, updated_at = NOW()
         WHERE id = $1`,
        [jobId, delaySeconds, error.slice(0, 2000)]
      );
      return;
    }
    await client.query(
      `UPDATE export_jobs
       SET status = 'failed', progress = 0,
           current_stage = 'Failed', locked_at = NULL,
           error = $2, updated_at = NOW()
       WHERE id = $1`,
      [jobId, error.slice(0, 2000)]
    );
  });
}

export async function recoverStuckRenderJobs(): Promise<number> {
  const result = await pool.query(
    `UPDATE export_jobs
     SET status = CASE
           WHEN cancel_requested THEN 'cancelled'
           WHEN attempts >= max_attempts THEN 'failed'
           ELSE 'queued'
         END,
         current_stage = CASE
           WHEN cancel_requested THEN 'Cancelled'
           WHEN attempts >= max_attempts THEN 'Failed - maximum attempts reached'
           ELSE 'Recovered after restart'
         END,
         progress = CASE WHEN cancel_requested OR attempts >= max_attempts THEN progress ELSE 0 END,
         locked_at = NULL,
         next_attempt_at = CASE WHEN cancel_requested THEN next_attempt_at ELSE NOW() END,
         updated_at = NOW()
     WHERE status = 'processing'
       AND locked_at < NOW() - INTERVAL '5 minutes'`
  );
  return result.rowCount ?? 0;
}

export async function claimNextRenderJob(): Promise<string | undefined> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE export_jobs
       SET status = 'failed',
           current_stage = 'Failed - maximum attempts reached',
           locked_at = NULL,
           updated_at = NOW()
       WHERE status = 'queued'
         AND attempts >= max_attempts`
    );
    const result = await client.query<{ id: string }>(
      `SELECT id
       FROM export_jobs
       WHERE status = 'queued'
         AND attempts < max_attempts
         AND cancel_requested = false
         AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
       ORDER BY created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`
    );
    const job = result.rows[0];
    if (!job) {
      await client.query("COMMIT");
      return undefined;
    }
    await client.query(
      `UPDATE export_jobs
       SET status = 'processing', attempts = attempts + 1,
           locked_at = NOW(), current_stage = 'Preparing render',
           updated_at = NOW()
       WHERE id = $1`,
      [job.id]
    );
    await client.query("COMMIT");
    return job.id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getCompletedExportPath(
  userId: string,
  projectId: string,
  jobId: string
): Promise<{ outputFilename: string; mimeType: string }> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const result = await pool.query<{
    output_filename: string;
    output_mime_type: string;
  }>(
    `SELECT ej.output_filename, ga.mime_type AS output_mime_type
     FROM export_jobs AS ej
     JOIN generated_assets AS ga
       ON ga.workspace_id = ej.workspace_id
      AND ga.project_id = ej.project_id
      AND ga.id = ej.output_asset_id
     WHERE ej.workspace_id = $1
       AND ej.project_id = $2
       AND ej.id = $3
       AND ej.status = 'completed'`,
    [scope.workspaceId, projectId, jobId]
  );
  const exportAsset = result.rows[0];
  if (!exportAsset) {
    throw new HttpError(404, "EXPORT_NOT_FOUND", "Completed export not found");
  }
  return {
    outputFilename: exportAsset.output_filename,
    mimeType: exportAsset.output_mime_type,
  };
}
