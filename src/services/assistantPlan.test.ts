import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { HttpError } from "../middleware/errorHandler.js";
import { defaultTimeline, validateTimeline } from "./timelineValidator.js";
import { validateAssistantPlan } from "./assistantPlan.js";

function fixture() {
  const clipId = randomUUID();
  const timeline = validateTimeline({
    ...defaultTimeline(),
    tracks: [{
      id: randomUUID(),
      type: "video",
      name: "Video",
      order: 0,
      clips: [{
        id: clipId,
        type: "video",
        assetId: randomUUID(),
        start: 0,
        duration: 10,
        sourceStart: 0,
        sourceDuration: 10,
        playbackRate: 1,
      }],
    }],
  });
  return { clipId, timeline };
}

test("assistant plans validate and normalize allowed timeline operations", () => {
  const { clipId, timeline } = fixture();
  const plan = validateAssistantPlan(JSON.stringify({
    kind: "edit",
    message: "Trimmed the first two seconds.",
    operations: [{ type: "trim", clipId, start: 2, duration: 8 }],
  }), timeline);

  assert.equal(plan.kind, "edit");
  assert.equal(plan.operations.length, 1);
  assert.equal(plan.message, "Trimmed the first two seconds.");
});

test("assistant plans reject arbitrary tools, invalid timestamps, and unsupported claims", () => {
  const { clipId, timeline } = fixture();
  const invalidPlans = [
    {
      kind: "edit",
      message: "Running a command.",
      operations: [{ type: "executeShellCommand", command: "ffmpeg ..." }],
    },
    {
      kind: "edit",
      message: "Trimmed the clip.",
      operations: [{ type: "trim", clipId, start: 20, duration: 2 }],
    },
    {
      kind: "answer",
      message: "I watched the video and found a scene.",
      operations: [],
      command: "not allowed",
    },
  ];

  for (const plan of invalidPlans) {
    assert.throws(
      () => validateAssistantPlan(JSON.stringify(plan), timeline),
      (error: unknown) => error instanceof HttpError
    );
  }
});

test("assistant responses must be valid JSON and keep edits distinct from answers", () => {
  const { timeline } = fixture();
  assert.throws(
    () => validateAssistantPlan("not json", timeline),
    (error: unknown) => error instanceof HttpError && error.code === "AI_INVALID_RESPONSE"
  );
  assert.throws(
    () => validateAssistantPlan(JSON.stringify({
      kind: "edit",
      message: "No action",
      operations: [],
    }), timeline),
    (error: unknown) => error instanceof HttpError && error.code === "AI_INVALID_RESPONSE"
  );
});

test("assistant plans reject unknown operation fields and permit explicit clarification", () => {
  const { clipId, timeline } = fixture();
  assert.throws(
    () => validateAssistantPlan(JSON.stringify({
      kind: "edit",
      message: "Trimmed the clip.",
      operations: [{
        type: "trim",
        clipId,
        start: 0,
        duration: 5,
        ffmpegArgs: ["-f", "lavfi"],
      }],
    }), timeline),
    (error: unknown) =>
      error instanceof HttpError && error.code === "AI_INVALID_TOOL_CALL"
  );

  const clarification = validateAssistantPlan(JSON.stringify({
    kind: "clarification",
    message: "Which scene should I use?",
    operations: [],
  }), timeline);
  assert.equal(clarification.kind, "clarification");
  assert.deepEqual(clarification.operations, []);
});
