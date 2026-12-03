
import { randomUUID } from "crypto";
import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { WorkspaceRole } from "./authorizationService.js";

export type JobStatus =
  | "queued"
  | "processing"
  | "completed"
  | "failed";

export interface VideoJob {
  id: string;
  filename: string;
  status: JobStatus;
  createdAt: string;
  attempts: number;
  maxAttempts: number;
  progress: number;
  currentStage: string;
  videoInfo?: {
    duration?: number;
    size?: number;
    format?: string;
  };
  thumbnail?: string;
  error?: string;
}

export interface UploadJobInput {
  filename: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  workspaceId: string;
  projectId: string;
  userId: string;
}

interface JobRow {
  id: string;
  filename: string;
  status: JobStatus;
  created_at: Date;
  attempts: number;
  max_attempts: number;
  progress: number;
  current_stage: string;
  video_info: NonNullable<VideoJob["videoInfo"]> | null;
  thumbnail: string | null;
  error: string | null;
  media_asset_id?: string | null;
}

function mapJob(row: JobRow): VideoJob {
  return {
    id: row.id,
    filename: row.filename,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    progress: row.progress,
    currentStage: row.current_stage,
    ...(row.video_info !== null && { videoInfo: row.video_info }),
    ...(row.thumbnail !== null && { thumbnail: row.thumbnail }),
    ...(row.error !== null && { error: row.error }),
  };
}

async function assertProjectUploadPermission(
  client: PoolClient,
  userId: string,
  workspaceId: string,
  projectId: string
): Promise<void> {
  const result = await client.query<{ role: WorkspaceRole }>(
    `SELECT CASE
              WHEN wm.role IN ('owner', 'admin') THEN wm.role
              ELSE COALESCE(pm.role, wm.role)
            END AS role
     FROM workspace_members AS wm
     JOIN projects AS p
       ON p.workspace_id = wm.workspace_id
     LEFT JOIN project_members AS pm
       ON pm.workspace_id = p.workspace_id
      AND pm.project_id = p.id
      AND pm.user_id = wm.user_id
     WHERE wm.workspace_id = $1
       AND p.id = $2
       AND wm.user_id = $3
       AND p.status = 'active'
     FOR SHARE OF wm, p`,
    [workspaceId, projectId, userId]
  );
  const role = result.rows[0]?.role;
  if (!role) {
    throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  if (role === "viewer") {
    throw new HttpError(403, "PROJECT_PERMISSION_DENIED", "Insufficient project permissions");
  }
}

export async function verifyDatabaseSchema(): Promise<void> {
  const migrationTable = await pool.query(
    "SELECT to_regclass('public.schema_migrations') AS table_name"
  );

  if (!migrationTable.rows[0]?.table_name) {
    throw new Error(
      'Database schema is not migrated. Run "npm run db:migrate" before starting the server.'
    );
  }

  const coreMigration = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE name = $1",
    ["001_core_schema"]
  );

  if (!coreMigration.rowCount) {
    throw new Error(
      'Required database migration is missing. Run "npm run db:migrate" before starting the server.'
    );
  }

  const ownershipMigration = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE name = $1",
    ["002_upload_job_ownership"]
  );
  if (!ownershipMigration.rowCount) {
    throw new Error(
      'Required ownership migration is missing. Run "npm run db:migrate" before starting the server.'
    );
  }

  const integrityMigration = await pool.query(
    "SELECT 1 FROM schema_migrations WHERE name = $1",
    ["003_tenant_ownership_constraints"]
  );
  if (!integrityMigration.rowCount) {
    throw new Error(
      'Required tenant ownership constraints are missing. Run "npm run db:migrate" before starting the server.'
    );
  }

  for (const migrationName of [
    "004_video_editing_engine",
    "005_timeline_asset_integrity",
    "006_timeline_history_asset_integrity",
    "007_collaboration",
    "008_creator_preferences",
  ]) {
    const result = await pool.query(
      "SELECT 1 FROM schema_migrations WHERE name = $1",
      [migrationName]
    );
    if (!result.rowCount) {
      throw new Error(
        `Required database migration ${migrationName} is missing. Run "npm run db:migrate" before starting the server.`
      );
    }
  }
}

export async function createUploadJob(input: UploadJobInput): Promise<VideoJob> {
  const id = randomUUID();
  const assetId = randomUUID();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await assertProjectUploadPermission(
      client,
      input.userId,
      input.workspaceId,
      input.projectId
    );
    await client.query(
      `INSERT INTO media_assets
         (id, workspace_id, project_id, uploaded_by, original_filename,
          storage_key, mime_type, size_bytes, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'processing')`,
      [
        assetId,
        input.workspaceId,
        input.projectId,
        input.userId,
        input.originalFilename,
        input.filename,
        input.mimeType,
        input.sizeBytes,
      ]
    );
    const result = await client.query<JobRow>(
      `INSERT INTO video_jobs
         (id, filename, status, workspace_id, project_id, media_asset_id, requested_by)
       VALUES ($1, $2, 'queued', $3, $4, $5, $6)
       RETURNING *`,
      [
        id,
        input.filename,
        input.workspaceId,
        input.projectId,
        assetId,
        input.userId,
      ]
    );
    const job = result.rows[0];
    if (!job) throw new Error("Upload job creation returned no job");
    await client.query("COMMIT");
    return mapJob(job);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createJobFromAsset(
  filename: string,
  workspaceId: string,
  projectId: string,
  userId: string
): Promise<VideoJob> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertProjectUploadPermission(client, userId, workspaceId, projectId);
    const asset = await client.query<{ id: string }>(
      `SELECT ma.id
       FROM media_assets AS ma
       WHERE ma.workspace_id = $1
         AND ma.project_id = $2
         AND ma.storage_key = $3
         AND ma.status != 'deleted'
       FOR SHARE`,
      [workspaceId, projectId, filename]
    );
    if (!asset.rows[0]) {
      throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
    }

    const result = await client.query<JobRow>(
      `INSERT INTO video_jobs
         (filename, status, workspace_id, project_id, media_asset_id, requested_by)
       VALUES ($1, 'queued', $2, $3, $4, $5)
       RETURNING *`,
      [filename, workspaceId, projectId, asset.rows[0].id, userId]
    );
    const job = result.rows[0];
    if (!job) throw new Error("Job creation returned no job");
    await client.query("COMMIT");
    return mapJob(job);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getJob(
  id: string,
  userId: string
): Promise<VideoJob | undefined> {
  const result = await pool.query<JobRow>(
    `SELECT j.*
     FROM video_jobs AS j
     JOIN workspace_members AS wm
       ON wm.workspace_id = j.workspace_id
      AND wm.user_id = $2
     JOIN projects AS p
       ON p.workspace_id = j.workspace_id
      AND p.id = j.project_id
     WHERE j.id = $1 AND p.status != 'deleted'`,
    [id, userId]
  );

  return result.rows[0]
    ? mapJob(result.rows[0])
    : undefined;
}

export async function getAllJobs(userId: string): Promise<VideoJob[]> {
  const result = await pool.query<JobRow>(
    `SELECT j.*
     FROM video_jobs AS j
     JOIN workspace_members AS wm
       ON wm.workspace_id = j.workspace_id
      AND wm.user_id = $1
     JOIN projects AS p
       ON p.workspace_id = j.workspace_id
      AND p.id = j.project_id
     WHERE p.status != 'deleted'
     ORDER BY j.created_at DESC`,
    [userId]
  );

  return result.rows.map(mapJob);
}

export async function getJobForFilename(
  filename: string,
  userId: string
): Promise<VideoJob | undefined> {
  const result = await pool.query<JobRow>(
    `SELECT j.*
     FROM video_jobs AS j
     JOIN workspace_members AS wm
       ON wm.workspace_id = j.workspace_id
      AND wm.user_id = $2
     JOIN projects AS p
       ON p.workspace_id = j.workspace_id
      AND p.id = j.project_id
     WHERE j.filename = $1 AND p.status != 'deleted'
     ORDER BY j.created_at DESC
     LIMIT 1`,
    [filename, userId]
  );
  return result.rows[0] ? mapJob(result.rows[0]) : undefined;
}

export async function getJobForThumbnail(
  thumbnail: string,
  userId: string
): Promise<VideoJob | undefined> {
  const result = await pool.query<JobRow>(
    `SELECT j.*
     FROM video_jobs AS j
     JOIN workspace_members AS wm
       ON wm.workspace_id = j.workspace_id
      AND wm.user_id = $2
     JOIN projects AS p
       ON p.workspace_id = j.workspace_id
      AND p.id = j.project_id
     WHERE j.thumbnail = $1 AND p.status != 'deleted'
     ORDER BY j.created_at DESC
     LIMIT 1`,
    [thumbnail, userId]
  );
  return result.rows[0] ? mapJob(result.rows[0]) : undefined;
}

export async function updateJobStatus(
  id: string,
  status: JobStatus
): Promise<VideoJob | undefined> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query<JobRow>(
      `UPDATE video_jobs
       SET status = $2,
           locked_at = CASE
             WHEN $2 = 'processing' THEN locked_at
             ELSE NULL
           END
       WHERE id = $1
       RETURNING *`,
      [id, status]
    );
    const row = result.rows[0];
    if (!row) {
      await client.query("COMMIT");
      return undefined;
    }

    if (row.media_asset_id && status === "completed") {
      await client.query(
        "UPDATE media_assets SET status = 'ready', updated_at = NOW() WHERE id = $1",
        [row.media_asset_id]
      );
    } else if (row.media_asset_id && status === "failed") {
      await client.query(
        "UPDATE media_assets SET status = 'failed', updated_at = NOW() WHERE id = $1",
        [row.media_asset_id]
      );
    }

    await client.query("COMMIT");
    return mapJob(row);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function incrementJobAttempts(
  id: string
): Promise<VideoJob | undefined> {
  const result = await pool.query(
    `UPDATE video_jobs
     SET attempts = attempts + 1
     WHERE id = $1
     RETURNING *`,
    [id]
  );

  return result.rows[0]
    ? mapJob(result.rows[0])
    : undefined;
}

export async function updateJobProgress(
  id: string,
  progress: number,
  currentStage: string
): Promise<VideoJob | undefined> {
  const result = await pool.query(
    `UPDATE video_jobs
     SET progress = $2, current_stage = $3
     WHERE id = $1
     RETURNING *`,
    [id, progress, currentStage]
  );

  return result.rows[0]
    ? mapJob(result.rows[0])
    : undefined;
}

export async function scheduleJobRetry(
  id: string,
  delaySeconds: number
): Promise<void> {
  await pool.query(
    `UPDATE video_jobs
     SET status = 'queued',
         progress = 0,
         current_stage = 'Retry scheduled',
         locked_at = NULL,
         next_attempt_at = NOW() + ($2 * INTERVAL '1 second')
     WHERE id = $1`,
    [id, delaySeconds]
  );
}

export async function updateJobResult(
  id: string,
  videoInfo: {
    duration?: number;
    size?: number;
    format?: string;
  },
  thumbnail: string
): Promise<VideoJob | undefined> {
  const result = await pool.query(
    `UPDATE video_jobs
     SET video_info = $2,
         thumbnail = $3,
         error = NULL,
         locked_at = NULL,
         progress = 100,
         current_stage = 'Completed'
     WHERE id = $1
     RETURNING *`,
    [id, JSON.stringify(videoInfo), thumbnail]
  );

  return result.rows[0]
    ? mapJob(result.rows[0])
    : undefined;
}

export async function updateJobError(
  id: string,
  error: string
): Promise<VideoJob | undefined> {
  const result = await pool.query(
    `UPDATE video_jobs
     SET error = $2
     WHERE id = $1
     RETURNING *`,
    [id, error]
  );

  return result.rows[0]
    ? mapJob(result.rows[0])
    : undefined;
}

export async function claimNextJob(): Promise<VideoJob | undefined> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query(
      `UPDATE video_jobs
       SET status = 'failed',
           current_stage = 'Failed - maximum attempts reached',
           locked_at = NULL
       WHERE status = 'queued'
         AND attempts >= max_attempts`
    );

    const result = await client.query(
      `SELECT *
       FROM video_jobs
       WHERE status = 'queued'
         AND attempts < max_attempts
         AND (
           next_attempt_at IS NULL
           OR next_attempt_at <= NOW()
         )
       ORDER BY created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`
    );

    if (result.rows.length === 0) {
      await client.query("COMMIT");
      return undefined;
    }

    const jobId = result.rows[0].id;

    const updated = await client.query(
      `UPDATE video_jobs
       SET status = 'processing',
           attempts = attempts + 1,
           locked_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [jobId]
    );

    await client.query("COMMIT");

    return mapJob(updated.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
