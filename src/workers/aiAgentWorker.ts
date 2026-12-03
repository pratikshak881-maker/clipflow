import {
  claimNextAssistantWorkflow,
  processPendingAssistantRenders,
  processAssistantWorkflow,
  recoverInterruptedAssistantWorkflows,
} from "../services/aiEditingService.js";
import { logger } from "../utils/logger.js";

let pollTimer: ReturnType<typeof setInterval> | undefined;
let activePoll: Promise<void> | undefined;

function poll(): Promise<void> {
  if (activePoll) return activePoll;
  const task = (async () => {
    await processPendingAssistantRenders();
    const workflowId = await claimNextAssistantWorkflow();
    if (workflowId) await processAssistantWorkflow(workflowId);
  })();
  activePoll = task.finally(() => {
    activePoll = undefined;
  });
  return activePoll;
}

function pollSafely(): void {
  void poll().catch((error) => {
    logger.error("assistant_worker_poll_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
}

export async function startAiAgentWorker(): Promise<void> {
  if (pollTimer) return;
  await recoverInterruptedAssistantWorkflows();
  pollTimer = setInterval(pollSafely, 1000);
  pollSafely();
}

export async function stopAiAgentWorker(): Promise<void> {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
  if (activePoll) await activePoll;
}
