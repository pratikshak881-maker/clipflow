import {
  getAllJobs,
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

let isProcessing = false;

async function recoverStuckJobs(): Promise<void> {
  const jobs = await getAllJobs();

  for (const job of jobs) {
    if (
      job.status === "processing" &&
      job.attempts < job.maxAttempts
    ) {
      // Recovery is handled using the database lock timestamp.
      // Only recover jobs whose lock is older than 5 minutes.
      const result = await import("../config/database.js");

      await result.pool.query(
        `UPDATE video_jobs
         SET status = 'queued',
             progress = 0,
             current_stage = 'Recovered after restart',
             locked_at = NULL
         WHERE id = $1
           AND status = 'processing'
           AND locked_at < NOW() - INTERVAL '5 minutes'`,
        [job.id]
      );
    }
  }

  console.log("Stuck job recovery check completed");
}

export async function processJobs(): Promise<void> {
  if (isProcessing) return;

  isProcessing = true;

  try {
    while (true) {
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
            duration: videoInfo.duration,
            size: videoInfo.size,
            format: videoInfo.format,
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
  } finally {
    isProcessing = false;
  }
}

export async function startVideoWorker(): Promise<void> {
  await recoverStuckJobs();
  console.log("Job recovery check completed");

  void processJobs().catch(console.error);

  setInterval(() => {
    processJobs().catch(console.error);
  }, 5000);
}
