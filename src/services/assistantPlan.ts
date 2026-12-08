import { HttpError } from "../middleware/errorHandler.js";
import { applyTimelineOperation } from "./timelineOperations.js";
import type { EditingTimeline } from "./timelineValidator.js";

const operationFields: Readonly<Record<string, ReadonlySet<string>>> = {
  addTrack: new Set(["type", "trackType", "name"]),
  removeTrack: new Set(["type", "trackId"]),
  updateTrack: new Set(["type", "trackId", "changes"]),
  addClip: new Set(["type", "trackId", "clip"]),
  updateClip: new Set(["type", "clipId", "changes"]),
  removeClip: new Set(["type", "clipId"]),
  duplicateClip: new Set(["type", "clipId"]),
  rippleDelete: new Set(["type", "clipId"]),
  trim: new Set(["type", "clipId", "start", "duration"]),
  cut: new Set(["type", "clipId", "from", "to"]),
  split: new Set(["type", "clipId", "at"]),
  merge: new Set(["type", "clipIds"]),
  crop: new Set(["type", "clipId", "crop"]),
  resize: new Set(["type", "clipId", "width", "height"]),
  rotate: new Set(["type", "clipId", "degrees"]),
  speed: new Set(["type", "clipId", "rate"]),
  reverse: new Set(["type", "clipId", "enabled"]),
  silenceRemoval: new Set(["type", "clipId", "thresholdDb", "minimumSilence"]),
  extractAudio: new Set(["type", "videoClipId", "audioTrackId"]),
  replaceAudio: new Set(["type", "videoClipId", "audioTrackId", "audioAssetId", "volume"]),
  mixAudio: new Set(["type", "clipId", "volume"]),
  fade: new Set(["type", "clipId", "fadeIn", "fadeOut"]),
  subtitles: new Set(["type", "trackId", "items"]),
  textOverlay: new Set(["type", "trackId", "start", "duration", "text", "properties"]),
  imageOverlay: new Set([
    "type", "trackId", "assetId", "start", "duration", "layer", "x", "y", "width", "height",
  ]),
  zoom: new Set(["type", "clipId", "startScale", "endScale", "duration"]),
  animate: new Set(["type", "clipId", "property", "from", "to", "duration"]),
  transition: new Set(["type", "clipId", "position", "duration"]),
  color: new Set(["type", "clipId", "brightness", "contrast", "saturation"]),
  setCanvas: new Set(["type", "width", "height", "fitMode"]),
};

const clipFields = new Set([
  "id", "type", "assetId", "text", "start", "duration", "sourceStart",
  "sourceDuration", "playbackRate", "layer", "properties", "keyframes",
]);
const clipPropertyFields = new Set([
  "crop", "width", "height", "rotation", "reverse", "muteAudio", "silenceRemoval",
  "volume", "fadeIn", "fadeOut", "transitionIn", "transitionOut", "color",
  "fit", "opacity", "x", "y", "fontSize", "fontColor", "backgroundColor",
]);

function validateClipProperties(
  properties: Record<string, unknown>,
  label: string
): void {
  assertOnlyKeys(properties, clipPropertyFields, label);
  const nestedFields: Record<string, ReadonlySet<string>> = {
    crop: new Set(["x", "y", "width", "height"]),
    silenceRemoval: new Set(["thresholdDb", "minimumSilence"]),
    transitionIn: new Set(["type", "duration"]),
    transitionOut: new Set(["type", "duration"]),
    color: new Set(["brightness", "contrast", "saturation"]),
  };
  for (const [field, allowed] of Object.entries(nestedFields)) {
    const nestedValue = properties[field];
    if (isObject(nestedValue)) {
      assertOnlyKeys(nestedValue, allowed, `${label}.${field}`);
    }
  }
}

function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string
): void {
  const unexpected = Object.keys(value).find((key) => !allowed.has(key));
  if (unexpected) {
    throw new HttpError(
      502,
      "AI_INVALID_TOOL_CALL",
      `${label} contains unsupported field '${unexpected}'`
    );
  }
}

function validateClipPayload(value: unknown, label: string): void {
  if (!isObject(value)) return;
  assertOnlyKeys(value, clipFields, label);
  const properties = value.properties;
  if (isObject(properties)) {
    validateClipProperties(properties, `${label}.properties`);
  }
  const keyframes = value.keyframes;
  if (Array.isArray(keyframes)) {
    for (const [index, keyframe] of keyframes.entries()) {
      if (isObject(keyframe)) {
        assertOnlyKeys(
          keyframe,
          new Set(["property", "time", "value"]),
          `${label}.keyframes[${index}]`
        );
      }
    }
  }
}

function validateOperationShape(operation: Record<string, unknown>): void {
  const allowedFields = operationFields[String(operation.type)];
  if (!allowedFields) {
    throw new HttpError(
      502,
      "AI_INVALID_TOOL_CALL",
      `AI requested unsupported tool '${String(operation.type)}'`
    );
  }
  assertOnlyKeys(operation, allowedFields, `AI tool call '${String(operation.type)}'`);

  if (operation.type === "addClip") {
    validateClipPayload(operation.clip, "AI clip");
  } else if (operation.type === "updateClip" && isObject(operation.changes)) {
    validateClipPayload(operation.changes, "AI clip changes");
  } else if (operation.type === "crop" && isObject(operation.crop)) {
    assertOnlyKeys(operation.crop, new Set(["x", "y", "width", "height"]), "AI crop");
  } else if (operation.type === "subtitles" && Array.isArray(operation.items)) {
    for (const [index, item] of operation.items.entries()) {
      if (!isObject(item)) continue;
      assertOnlyKeys(
        item,
        new Set(["start", "duration", "text", "properties"]),
        `AI subtitle ${index}`
      );
      if (isObject(item.properties)) {
        validateClipProperties(item.properties, `AI subtitle ${index} properties`);
      }
    }
  } else if (
    operation.type === "textOverlay" &&
    isObject(operation.properties)
  ) {
    validateClipProperties(operation.properties, "AI text overlay properties");
  }
}

export interface AssistantPlan {
  kind: "answer" | "clarification" | "edit";
  message: string;
  operations: Record<string, unknown>[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateAssistantPlan(
  content: string,
  timeline: EditingTimeline
): AssistantPlan {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    throw new HttpError(
      502,
      "AI_INVALID_RESPONSE",
      "AI provider returned an invalid structured plan"
    );
  }
  if (!isObject(value)) {
    throw new HttpError(502, "AI_INVALID_RESPONSE", "AI plan must be an object");
  }
  const unexpected = Object.keys(value).find(
    (key) => !["kind", "message", "operations"].includes(key)
  );
  if (unexpected) {
    throw new HttpError(
      502,
      "AI_INVALID_RESPONSE",
      `AI plan contains unsupported field '${unexpected}'`
    );
  }
  if (
    !["answer", "clarification", "edit"].includes(String(value.kind)) ||
    typeof value.message !== "string" ||
    value.message.trim().length === 0 ||
    value.message.length > 4000 ||
    !Array.isArray(value.operations) ||
    value.operations.length > 15
  ) {
    throw new HttpError(502, "AI_INVALID_RESPONSE", "AI plan has an invalid shape");
  }

  const operations: Record<string, unknown>[] = [];
  let candidate = timeline;
  for (const operation of value.operations) {
    if (!isObject(operation) || typeof operation.type !== "string") {
      throw new HttpError(502, "AI_INVALID_TOOL_CALL", "AI tool call is invalid");
    }
    validateOperationShape(operation);
    try {
      candidate = applyTimelineOperation(candidate, operation).timeline;
    } catch (error) {
      if (error instanceof HttpError) {
        throw new HttpError(
          422,
          "AI_TOOL_VALIDATION_FAILED",
          `AI tool call '${operation.type}' failed validation: ${error.message}`
        );
      }
      throw error;
    }
    operations.push(operation);
  }

  if ((value.kind === "edit") !== (operations.length > 0)) {
    throw new HttpError(
      502,
      "AI_INVALID_RESPONSE",
      "Edit plans must contain operations; other responses must not"
    );
  }
  return {
    kind: value.kind as AssistantPlan["kind"],
    message: value.message.trim(),
    operations,
  };
}
