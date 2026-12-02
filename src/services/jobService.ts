
import { randomUUID } from "crypto";
import { pool } from "../config/database.js";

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
}

function mapJob(row: any): VideoJob {
  return {
    id: row.id,
    filename: row.filename,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    progress: row.progress,
    currentStage: row.current_stage,
    videoInfo: row.video_info ?? undefined,
    thumbnail: row.thumbnail ?? undefined,
    error: row.error ?? undefined,
  };
}

export async function createJob(
  filename: string
): Promise<VideoJob> {
  const id = randomUUID();

  const result = await pool.query(
    `INSERT INTO video_jobs (id, filename, status)
     VALUES ($1, $2, 'queued')
     RETURNING *`,
    [id, filename]
  );

  return mapJob(result.rows[0]);
}

export async function getJob(
  id: string
): Promise<VideoJob | undefined> {
  const result = await pool.query(
    "SELECT * FROM video_jobs WHERE id = $1",
    [id]
  );

  return result.rows[0]
    ? mapJob(result.rows[0])
    : undefined;
}

export async function getAllJobs(): Promise<VideoJob[]> {
  const result = await pool.query(
    "SELECT * FROM video_jobs ORDER BY created_at DESC"
  );

  return result.rows.map(mapJob);
}

export async function updateJobStatus(
  id: string,
  status: JobStatus
): Promise<VideoJob | undefined> {
  const result = await pool.query(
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

  return result.rows[0]
    ? mapJob(result.rows[0])
    : undefined;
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
