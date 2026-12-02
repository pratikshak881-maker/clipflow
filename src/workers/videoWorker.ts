import {
  claimNextJob,
  updateJobStatus,
  updateJobResult,
  updateJobError,
  updateJobProgress,
  scheduleJobRetry,
} from "../services/jobService.js";

import {
  getVideoInfo,
  generateThumbnail,
} from "../services/videoService.js";

let isStopping = false;
let workerInterval: ReturnType<typeof setInterval> | undefined;
let activeProcessing: Promise<void> | undefined;

async function recoverStuckJobs(): Promise<void> {
  const { pool } = await import("../config/database.js");

  const result = await pool.query(
    `UPDATE video_jobs
     SET status = CASE
           WHEN attempts >= max_attempts THEN 'failed'
           ELSE 'queued'
         END,
         progress = 0,
         current_stage = CASE
           WHEN attempts >= max_attempts
             THEN 'Failed - maximum attempts reached'
           ELSE 'Recovered after restart'
         END,
         locked_at = NULL
     WHERE status = 'processing'
       AND locked_at < NOW() - INTERVAL '5 minutes'
     RETURNING id, status`
  );

  console.log(
    `Job recovery completed: ${result.rowCount ?? 0} jobs recovered`
  );
}

async function processJobsLoop(): Promise<void> {
  while (!isStopping) {
    const job = await claimNextJob();
    if (!job) break;

    try {
      await updateJobProgress(job.id, 10, "Reading video metadata");
      console.log(`Processing ${job.filename}, attempt ${job.attempts}`);

      const videoInfo = await getVideoInfo(job.filename);

      await updateJobProgress(job.id, 60, "Generating thumbnail");
      const thumbnail = await generateThumbnail(job.filename);

      await updateJobProgress(job.id, 90, "Saving results");
      await updateJobResult(
        job.id,
        {
          ...(videoInfo.duration !== undefined && {
            duration: videoInfo.duration,
          }),
          ...(videoInfo.size !== undefined && {
            size: videoInfo.size,
          }),
          ...(videoInfo.format !== undefined && {
            format: videoInfo.format,
          }),
        },
        thumbnail
      );

      await updateJobStatus(job.id, "completed");
      console.log(`Job ${job.id} completed successfully`);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);

      await updateJobError(job.id, message);

      if (job.attempts < job.maxAttempts) {
        const delaySeconds = Math.pow(2, job.attempts) * 10;

        await scheduleJobRetry(job.id, delaySeconds);

        console.log(
          `Retrying job ${job.id} in ${delaySeconds} seconds`
        );
      } else {
        await updateJobProgress(job.id, 0, "Failed");
        await updateJobStatus(job.id, "failed");
        console.log(`Job ${job.id} failed permanently`);
      }
    }
  }
}

export async function processJobs(): Promise<void> {
  if (isStopping) return;
  if (activeProcessing) return activeProcessing;

  const processing = processJobsLoop();
  activeProcessing = processing;

  try {
    await processing;
  } finally {
    if (activeProcessing === processing) {
      activeProcessing = undefined;
    }
  }
}

export async function startVideoWorker(): Promise<void> {
  await recoverStuckJobs();
  console.log("Job recovery check completed");

  isStopping = false;
  void processJobs().catch(console.error);

  workerInterval = setInterval(() => {
    processJobs().catch(console.error);
  }, 5000);
}

export async function stopVideoWorker(): Promise<void> {
  isStopping = true;
  if (workerInterval) {
    clearInterval(workerInterval);
    workerInterval = undefined;
  }

  await activeProcessing;
}
