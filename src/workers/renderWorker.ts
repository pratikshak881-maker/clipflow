import { promises as fs } from "node:fs";
import path from "node:path";
import { logger } from "../utils/logger.js";
import { renderTimeline, type RenderResult } from "../services/renderEngine.js";
import {
  claimNextRenderJob,
  completeRenderJob,
  failOrRetryRenderJob,
  getCaptionSegmentsForWorker,
  getRenderAssetsForWorker,
  getRenderJobForWorker,
  isRenderCancellationRequested,
  recoverStuckRenderJobs,
  updateRenderProgress,
} from "../services/renderService.js";

let isStopping = false;
let workerInterval: ReturnType<typeof setInterval> | undefined;
let activeProcessing: Promise<void> | undefined;
let activeJobId: string | undefined;
let activeController: AbortController | undefined;

const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

async function removeOutput(storageKey: string): Promise<void> {
  if (!/^[0-9a-f-]{36}\.(mp4|mp3)$/i.test(storageKey)) return;
  try {
    await fs.unlink(path.resolve("outputs", storageKey));
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) return;
    throw error;
  }
}

async function processRenderJob(jobId: string): Promise<void> {
  const controller = new AbortController();
  activeController = controller;
  activeJobId = jobId;
  let latestProgress = 0;
  let latestStoredProgress = -1;
  let outputKey: string | undefined;
  let renderError: unknown;
  let rendering: Promise<
    | { kind: "completed"; result: RenderResult }
    | { kind: "failed"; error: unknown }
  > | undefined;

  try {
    const job = await getRenderJobForWorker(jobId);
    outputKey = job.outputFilename;
    const assets = await getRenderAssetsForWorker(jobId);
    const captionSegments =
      job.settings.burnInCaptions && job.settings.captionAssetId
        ? await getCaptionSegmentsForWorker(
            job.workspaceId,
            job.projectId,
            job.settings.captionAssetId
          )
        : undefined;
    rendering = renderTimeline(
      job.timeline,
      assets,
      job.outputFilename,
      job.settings,
      controller.signal,
      (progress) => {
        latestProgress = progress;
      },
      captionSegments
    ).then(
      (result) => ({ kind: "completed" as const, result }),
      (error: unknown) => ({ kind: "failed" as const, error })
    );

    while (true) {
      const state = await Promise.race([
        rendering,
        delay(1000).then(() => ({ kind: "tick" as const })),
      ]);
      if (state.kind !== "tick") {
        if (state.kind === "failed") renderError = state.error;
        if (state.kind === "completed") {
          if (latestStoredProgress !== 95) {
            await updateRenderProgress(jobId, 95, "Verifying output");
          }
          await completeRenderJob(
            jobId,
            state.result.storageKey,
            state.result.mimeType,
            state.result.sizeBytes,
            state.result.duration
          );
        }
        break;
      }

      if (isStopping) {
        controller.abort();
      } else if (await isRenderCancellationRequested(jobId)) {
        controller.abort();
      }
      if (latestProgress !== latestStoredProgress) {
        latestStoredProgress = latestProgress;
        await updateRenderProgress(jobId, latestProgress, "Rendering");
      }
    }

    if (renderError !== undefined) {
      await failOrRetryRenderJob(
        jobId,
        renderError instanceof Error ? renderError.message : String(renderError),
        isStopping
      );
      if (outputKey) await removeOutput(outputKey);
    }
  } catch (error) {
    controller.abort();
    if (rendering) await rendering;
    logger.error("render_job_failed", {
      jobId,
      error: error instanceof Error ? error.message : String(error),
    });
    await failOrRetryRenderJob(
      jobId,
      error instanceof Error ? error.message : String(error),
      isStopping
    );
    if (outputKey) await removeOutput(outputKey);
  } finally {
    if (activeJobId === jobId) {
      activeJobId = undefined;
      activeController = undefined;
    }
  }
}

async function processRenderQueue(): Promise<void> {
  while (!isStopping) {
    const jobId = await claimNextRenderJob();
    if (!jobId) return;
    await processRenderJob(jobId);
  }
}

export async function processRenderJobs(): Promise<void> {
  if (isStopping || activeProcessing) return activeProcessing;
  const processing = processRenderQueue();
  activeProcessing = processing;
  try {
    await processing;
  } finally {
    if (activeProcessing === processing) activeProcessing = undefined;
  }
}

export async function startRenderWorker(): Promise<void> {
  const recovered = await recoverStuckRenderJobs();
  logger.info("render_recovery_completed", { recovered });
  isStopping = false;
  void processRenderJobs().catch((error: unknown) => {
    logger.error("render_worker_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  workerInterval = setInterval(() => {
    void processRenderJobs().catch((error: unknown) => {
      logger.error("render_worker_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }, 3000);
}

export function cancelActiveRender(jobId: string): void {
  if (activeJobId === jobId) activeController?.abort();
}

export async function stopRenderWorker(): Promise<void> {
  isStopping = true;
  if (workerInterval) {
    clearInterval(workerInterval);
    workerInterval = undefined;
  }
  activeController?.abort();
  await activeProcessing;
}
