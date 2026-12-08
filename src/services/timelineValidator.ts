import { HttpError } from "../middleware/errorHandler.js";

export type ClipType = "video" | "audio" | "image" | "text";
export type TrackType = "video" | "audio" | "overlay";

export interface Keyframe {
  property: "x" | "y" | "scale" | "opacity" | "rotation" | "volume";
  time: number;
  value: number;
}

export interface TimelineClip {
  id: string;
  type: ClipType;
  assetId?: string;
  text?: string;
  start: number;
  duration: number;
  sourceStart: number;
  sourceDuration: number;
  playbackRate: number;
  layer: number;
  properties: Record<string, unknown>;
  keyframes: Keyframe[];
}

export interface TimelineTrack {
  id: string;
  type: TrackType;
  name: string;
  order: number;
  muted: boolean;
  hidden: boolean;
  clips: TimelineClip[];
}

export interface EditingTimeline {
  schemaVersion: 1;
  width: number;
  height: number;
  frameRate: number;
  tracks: TimelineTrack[];
}

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const keyframeProperties = new Set([
  "x",
  "y",
  "scale",
  "opacity",
  "rotation",
  "volume",
]);
export const clipEffects = [
  "none", "grayscale", "sepia", "vignette", "cinematic", "vivid", "warm", "cool", "noir",
];

const clipPropertyKeys = new Set([
  "x",
  "y",
  "width",
  "height",
  "opacity",
  "volume",
  "rotation",
  "reverse",
  "fit",
  "crop",
  "color",
  "fadeIn",
  "fadeOut",
  "transitionIn",
  "transitionOut",
  "silenceRemoval",
  "fontSize",
  "fontColor",
  "backgroundColor",
  "textAlign",
  "blur",
  "effect",
  "faceFocusX",
]);

function invalid(message: string): never {
  throw new HttpError(400, "INVALID_TIMELINE", message);
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    invalid(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function allowedKeys(
  value: Record<string, unknown>,
  keys: ReadonlySet<string>,
  label: string
): void {
  const unexpected = Object.keys(value).find((key) => !keys.has(key));
  if (unexpected) invalid(`${label} contains unsupported field '${unexpected}'`);
}

function numberValue(
  value: unknown,
  label: string,
  minimum: number,
  maximum: number,
  fallback?: number
): number {
  const number = value === undefined ? fallback : value;
  if (
    typeof number !== "number" ||
    !Number.isFinite(number) ||
    number < minimum ||
    number > maximum
  ) {
    invalid(`${label} must be between ${minimum} and ${maximum}`);
  }
  return number;
}

function optionalNumber(
  object: Record<string, unknown>,
  key: string,
  minimum: number,
  maximum: number
): number | undefined {
  if (object[key] === undefined) return undefined;
  return numberValue(object[key], key, minimum, maximum);
}

function booleanValue(
  value: unknown,
  label: string,
  fallback = false
): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") invalid(`${label} must be a boolean`);
  return value;
}

function uuidValue(value: unknown, label: string): string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    invalid(`${label} must be a valid UUID`);
  }
  return value;
}

function parseTransition(
  value: unknown,
  label: string,
  clipDuration: number
): { type: "fade"; duration: number } | undefined {
  if (value === undefined) return undefined;
  const transition = objectValue(value, label);
  allowedKeys(transition, new Set(["type", "duration"]), label);
  if (transition.type !== "fade") {
    invalid(`${label} currently supports only the 'fade' transition`);
  }
  return {
    type: "fade",
    duration: numberValue(
      transition.duration,
      `${label}.duration`,
      0.001,
      Math.min(10, clipDuration)
    ),
  };
}

function parseProperties(
  value: unknown,
  clipDuration: number
): Record<string, unknown> {
  const input = value === undefined ? {} : objectValue(value, "clip.properties");
  allowedKeys(input, clipPropertyKeys, "clip.properties");
  const output: Record<string, unknown> = {};

  for (const key of ["x", "y"] as const) {
    const number = optionalNumber(input, key, -10000, 10000);
    if (number !== undefined) output[key] = number;
  }
  const faceFocusX = optionalNumber(input, "faceFocusX", 0, 1);
  if (faceFocusX !== undefined) output.faceFocusX = faceFocusX;
  for (const key of ["width", "height"] as const) {
    const number = optionalNumber(input, key, 1, 7680);
    if (number !== undefined) output[key] = number;
  }
  for (const [key, min, max] of [
    ["opacity", 0, 1],
    ["volume", 0, 4],
    ["rotation", -3600, 3600],
    ["fadeIn", 0, clipDuration],
    ["fadeOut", 0, clipDuration],
    ["fontSize", 6, 300],
    ["blur", 0, 50],
  ] as const) {
    const number = optionalNumber(input, key, min, max);
    if (number !== undefined) output[key] = number;
  }
  if (input.reverse !== undefined) {
    output.reverse = booleanValue(input.reverse, "properties.reverse");
  }
  if (input.muteAudio !== undefined) {
    output.muteAudio = booleanValue(input.muteAudio, "properties.muteAudio");
  }
  if (input.fit !== undefined) {
    if (input.fit !== "contain" && input.fit !== "cover") {
      invalid("properties.fit must be 'contain' or 'cover'");
    }
    output.fit = input.fit;
  }
  for (const key of ["fontColor", "backgroundColor"] as const) {
    if (input[key] !== undefined) {
      if (
        typeof input[key] !== "string" ||
        !/^#[0-9a-f]{6}$/i.test(input[key])
      ) {
        invalid(`properties.${key} must be a six-digit hex color`);
      }
      output[key] = input[key];
    }
  }
  if (input.effect !== undefined) {
    if (!clipEffects.includes(String(input.effect))) {
      invalid(`properties.effect must be one of: ${clipEffects.join(", ")}`);
    }
    output.effect = input.effect;
  }
  if (input.textAlign !== undefined) {
    if (!["left", "center", "right"].includes(String(input.textAlign))) {
      invalid("properties.textAlign must be left, center, or right");
    }
    output.textAlign = input.textAlign;
  }
  if (input.crop !== undefined) {
    const crop = objectValue(input.crop, "properties.crop");
    allowedKeys(crop, new Set(["x", "y", "width", "height"]), "properties.crop");
    const x = numberValue(crop.x, "crop.x", 0, 1);
    const y = numberValue(crop.y, "crop.y", 0, 1);
    const width = numberValue(crop.width, "crop.width", 0.01, 1);
    const height = numberValue(crop.height, "crop.height", 0.01, 1);
    if (x + width > 1 || y + height > 1) {
      invalid("Crop bounds must remain inside the source frame");
    }
    output.crop = { x, y, width, height };
  }
  if (input.color !== undefined) {
    const color = objectValue(input.color, "properties.color");
    allowedKeys(color, new Set(["brightness", "contrast", "saturation"]), "properties.color");
    output.color = {
      ...(color.brightness !== undefined && {
        brightness: numberValue(color.brightness, "color.brightness", -1, 1),
      }),
      ...(color.contrast !== undefined && {
        contrast: numberValue(color.contrast, "color.contrast", 0, 3),
      }),
      ...(color.saturation !== undefined && {
        saturation: numberValue(color.saturation, "color.saturation", 0, 3),
      }),
    };
  }
  for (const key of ["transitionIn", "transitionOut"] as const) {
    const transition = parseTransition(input[key], `properties.${key}`, clipDuration);
    if (transition) output[key] = transition;
  }
  if (input.silenceRemoval !== undefined) {
    const silence = objectValue(input.silenceRemoval, "properties.silenceRemoval");
    allowedKeys(silence, new Set(["thresholdDb", "minimumSilence"]), "properties.silenceRemoval");
    output.silenceRemoval = {
      thresholdDb: numberValue(
        silence.thresholdDb,
        "silenceRemoval.thresholdDb",
        -80,
        -10,
        -45
      ),
      minimumSilence: numberValue(
        silence.minimumSilence,
        "silenceRemoval.minimumSilence",
        0.05,
        10,
        0.3
      ),
    };
  }
  return output;
}

function parseClip(value: unknown): TimelineClip {
  const input = objectValue(value, "clip");
  const allowed = new Set([
    "id",
    "type",
    "assetId",
    "text",
    "start",
    "duration",
    "sourceStart",
    "sourceDuration",
    "playbackRate",
    "layer",
    "properties",
    "keyframes",
  ]);
  allowedKeys(input, allowed, "clip");
  const type = input.type;
  if (!["video", "audio", "image", "text"].includes(String(type))) {
    invalid("clip.type must be video, audio, image, or text");
  }
  const clipType = type as ClipType;
  const id = uuidValue(input.id, "clip.id");
  const start = numberValue(input.start, "clip.start", 0, 14400);
  const duration = numberValue(input.duration, "clip.duration", 0.001, 14400);
  if (start + duration > 14400) invalid("Timeline duration cannot exceed 4 hours");
  const playbackRate = numberValue(input.playbackRate, "clip.playbackRate", 0.05, 16, 1);
  const sourceStart = numberValue(input.sourceStart, "clip.sourceStart", 0, 86400, 0);
  const sourceDuration = numberValue(
    input.sourceDuration,
    "clip.sourceDuration",
    0.001,
    86400,
    duration * playbackRate
  );
  if (Math.abs(sourceDuration / duration - playbackRate) > 0.001) {
    invalid("clip.sourceDuration, duration, and playbackRate must be consistent");
  }
  const layer = numberValue(input.layer, "clip.layer", -1000, 1000, 0);
  if (!Number.isInteger(layer)) invalid("clip.layer must be an integer");
  const properties = parseProperties(input.properties, duration);

  let assetId: string | undefined;
  let text: string | undefined;
  if (clipType === "text") {
    if (input.assetId !== undefined) invalid("Text clips cannot reference media assets");
    if (typeof input.text !== "string" || input.text.trim().length === 0 || input.text.length > 2000) {
      invalid("Text clips require 1 to 2000 characters");
    }
    text = input.text;
  } else {
    assetId = uuidValue(input.assetId, "clip.assetId");
    if (input.text !== undefined) invalid("Only text clips may contain text");
  }

  const keyframesInput = input.keyframes ?? [];
  if (!Array.isArray(keyframesInput) || keyframesInput.length > 500) {
    invalid("clip.keyframes must be an array of at most 500 entries");
  }
  const keyframes = keyframesInput.map((entry) => {
    const keyframe = objectValue(entry, "keyframe");
    allowedKeys(keyframe, new Set(["property", "time", "value"]), "keyframe");
    if (
      typeof keyframe.property !== "string" ||
      !keyframeProperties.has(keyframe.property)
    ) {
      invalid("keyframe.property is not supported");
    }
    const property = keyframe.property as Keyframe["property"];
    const ranges: Record<Keyframe["property"], [number, number]> = {
      x: [-10000, 10000],
      y: [-10000, 10000],
      scale: [0.05, 8],
      opacity: [0, 1],
      rotation: [-3600, 3600],
      volume: [0, 4],
    };
    const [minimum, maximum] = ranges[property];
    return {
      property: keyframe.property as Keyframe["property"],
      time: numberValue(keyframe.time, "keyframe.time", 0, duration),
      value: numberValue(
        keyframe.value,
        `keyframe.value for ${property}`,
        minimum,
        maximum
      ),
    };
  });
  keyframes.sort((a, b) => a.time - b.time || a.property.localeCompare(b.property));
  for (let index = 1; index < keyframes.length; index += 1) {
    const previous = keyframes[index - 1]!;
    const current = keyframes[index]!;
    if (previous.property === current.property && previous.time === current.time) {
      invalid("A clip cannot contain duplicate keyframes for the same property and time");
    }
  }

  return {
    id,
    type: clipType,
    ...(assetId && { assetId }),
    ...(text !== undefined && { text }),
    start,
    duration,
    sourceStart,
    sourceDuration,
    playbackRate,
    layer,
    properties,
    keyframes,
  };
}

export function defaultTimeline(): EditingTimeline {
  return {
    schemaVersion: 1,
    width: 1280,
    height: 720,
    frameRate: 30,
    tracks: [],
  };
}

export function validateTimeline(value: unknown): EditingTimeline {
  const input = objectValue(value, "timeline");
  allowedKeys(
    input,
    new Set(["schemaVersion", "width", "height", "frameRate", "tracks"]),
    "timeline"
  );
  if (input.schemaVersion !== 1) {
    invalid("timeline.schemaVersion must be 1");
  }
  const width = numberValue(input.width, "timeline.width", 64, 3840);
  const height = numberValue(input.height, "timeline.height", 64, 2160);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width % 2 !== 0 ||
    height % 2 !== 0
  ) {
    invalid("Timeline dimensions must be even whole pixels");
  }
  const frameRate = numberValue(input.frameRate, "timeline.frameRate", 1, 120);
  const tracksInput = input.tracks;
  if (!Array.isArray(tracksInput) || tracksInput.length > 100) {
    invalid("timeline.tracks must contain at most 100 tracks");
  }

  const trackIds = new Set<string>();
  const clipIds = new Set<string>();
  let totalClips = 0;
  const tracks = tracksInput.map((entry) => {
    const track = objectValue(entry, "track");
    allowedKeys(
      track,
      new Set(["id", "type", "name", "order", "muted", "hidden", "clips"]),
      "track"
    );
    const id = uuidValue(track.id, "track.id");
    if (trackIds.has(id)) invalid("Track IDs must be unique");
    trackIds.add(id);
    if (!["video", "audio", "overlay"].includes(String(track.type))) {
      invalid("track.type must be video, audio, or overlay");
    }
    if (
      typeof track.name !== "string" ||
      track.name.trim().length === 0 ||
      track.name.length > 100
    ) {
      invalid("track.name must contain 1 to 100 characters");
    }
    const order = numberValue(track.order, "track.order", 0, 1000);
    if (!Number.isInteger(order)) invalid("track.order must be an integer");
    if (!Array.isArray(track.clips) || track.clips.length > 1000) {
      invalid("track.clips must contain at most 1000 clips");
    }
    totalClips += track.clips.length;
    if (totalClips > 2000) invalid("A timeline cannot contain more than 2000 clips");
    const clips = track.clips.map(parseClip);
    for (const clip of clips) {
      if (clipIds.has(clip.id)) invalid("Clip IDs must be unique across the timeline");
      clipIds.add(clip.id);
      if (track.type === "video" && !["video"].includes(clip.type)) {
        invalid("Video tracks may contain only video clips");
      }
      if (track.type === "audio" && clip.type !== "audio") {
        invalid("Audio tracks may contain only audio clips");
      }
      if (
        track.type === "overlay" &&
        !["image", "text"].includes(clip.type)
      ) {
        invalid("Overlay tracks may contain only image or text clips");
      }
    }
    clips.sort(
      (a, b) =>
        a.start - b.start ||
        a.layer - b.layer ||
        a.id.localeCompare(b.id)
    );
    return {
      id,
      type: track.type as TrackType,
      name: track.name.trim(),
      order,
      muted: booleanValue(track.muted, "track.muted"),
      hidden: booleanValue(track.hidden, "track.hidden"),
      clips,
    };
  });
  tracks.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  if (new Set(tracks.map((track) => track.order)).size !== tracks.length) {
    invalid("Track order values must be unique");
  }
  return { schemaVersion: 1, width, height, frameRate, tracks };
}

export function timelineAssetIds(timeline: EditingTimeline): string[] {
  return [...new Set(
    timeline.tracks.flatMap((track) =>
      track.clips.flatMap((clip) => (clip.assetId ? [clip.assetId] : []))
    )
  )].sort();
}
