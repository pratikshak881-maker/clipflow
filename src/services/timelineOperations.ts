import { randomUUID } from "node:crypto";
import { HttpError } from "../middleware/errorHandler.js";
import {
  validateTimeline,
  type EditingTimeline,
  type TimelineClip,
  type TimelineTrack,
} from "./timelineValidator.js";

type JsonObject = Record<string, unknown>;

function operationObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_OPERATION", "An operation object is required");
  }
  return value as JsonObject;
}

function requiredString(
  input: JsonObject,
  key: string,
  maxLength = 100
): string {
  const value = input[key];
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maxLength
  ) {
    throw new HttpError(400, "INVALID_OPERATION", `${key} must be a non-empty string`);
  }
  return value.trim();
}

function finiteNumber(
  input: JsonObject,
  key: string,
  minimum: number,
  maximum: number,
  optional = false
): number | undefined {
  const value = input[key];
  if (value === undefined && optional) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new HttpError(
      400,
      "INVALID_OPERATION",
      `${key} must be between ${minimum} and ${maximum}`
    );
  }
  return value;
}

function findTrack(timeline: EditingTimeline, id: string): TimelineTrack {
  const track = timeline.tracks.find((candidate) => candidate.id === id);
  if (!track) throw new HttpError(404, "TRACK_NOT_FOUND", "Timeline track not found");
  return track;
}

function findClip(
  timeline: EditingTimeline,
  id: string
): { track: TimelineTrack; clip: TimelineClip } {
  for (const track of timeline.tracks) {
    const clip = track.clips.find((candidate) => candidate.id === id);
    if (clip) return { track, clip };
  }
  throw new HttpError(404, "CLIP_NOT_FOUND", "Timeline clip not found");
}

function capEffects(clip: TimelineClip): TimelineClip {
  const properties = { ...clip.properties };
  for (const key of ["fadeIn", "fadeOut"] as const) {
    const value = properties[key];
    if (typeof value === "number") properties[key] = Math.min(value, clip.duration);
  }
  for (const key of ["transitionIn", "transitionOut"] as const) {
    const transition = properties[key];
    if (transition && typeof transition === "object") {
      const value = transition as { type: "fade"; duration: number };
      properties[key] = {
        ...value,
        duration: Math.min(value.duration, clip.duration),
      };
    }
  }
  return { ...clip, properties };
}

function addClipDefaults(value: unknown): TimelineClip {
  const clip = operationObject(value);
  const duration =
    typeof clip.duration === "number" && Number.isFinite(clip.duration)
      ? clip.duration
      : undefined;
  if (duration === undefined) {
    throw new HttpError(400, "INVALID_OPERATION", "clip.duration is required");
  }
  const playbackRate =
    typeof clip.playbackRate === "number" ? clip.playbackRate : 1;
  return validateTimeline({
    schemaVersion: 1,
    width: 1280,
    height: 720,
    frameRate: 30,
    tracks: [
      {
        id: randomUUID(),
        type: clip.type === "audio" ? "audio" : clip.type === "text" || clip.type === "image" ? "overlay" : "video",
        name: "Validation",
        order: 0,
        clips: [
          {
            ...clip,
            id: clip.id ?? randomUUID(),
            start: clip.start ?? 0,
            sourceStart: clip.sourceStart ?? 0,
            sourceDuration:
              clip.sourceDuration ?? duration * playbackRate,
            playbackRate,
            layer: clip.layer ?? 0,
            properties: clip.properties ?? {},
            keyframes: clip.keyframes ?? [],
          },
        ],
      },
    ],
  }).tracks[0]!.clips[0]!;
}

function trimClip(
  clip: TimelineClip,
  start: number,
  duration: number
): TimelineClip {
  const timelineOffset = start - clip.start;
  const sourceOffset = timelineOffset * clip.playbackRate;
  return capEffects({
    ...clip,
    start,
    duration,
    sourceStart: clip.sourceStart + sourceOffset,
    sourceDuration: duration * clip.playbackRate,
    keyframes: clip.keyframes
      .filter((keyframe) =>
        keyframe.time >= timelineOffset &&
        keyframe.time <= timelineOffset + duration
      )
      .map((keyframe) => ({
        ...keyframe,
        time: keyframe.time - timelineOffset,
      })),
  });
}

function addTextClip(
  timeline: EditingTimeline,
  trackId: string,
  start: number,
  duration: number,
  text: string,
  properties: Record<string, unknown> = {}
): string {
  const track = findTrack(timeline, trackId);
  if (track.type !== "overlay") {
    throw new HttpError(400, "INVALID_TRACK_TYPE", "Text and image overlays require an overlay track");
  }
  const clip = addClipDefaults({
    id: randomUUID(),
    type: "text",
    text,
    start,
    duration,
    sourceStart: 0,
    sourceDuration: duration,
    playbackRate: 1,
    layer: 0,
    properties,
    keyframes: [],
  });
  track.clips.push(clip);
  return clip.id;
}

export function applyTimelineOperation(
  current: EditingTimeline,
  value: unknown
): { timeline: EditingTimeline; type: string } {
  const timeline = structuredClone(current);
  const operation = operationObject(value);
  const type = requiredString(operation, "type", 40);

  switch (type) {
    case "addTrack": {
      const trackType = operation.trackType;
      if (!["video", "audio", "overlay"].includes(String(trackType))) {
        throw new HttpError(400, "INVALID_OPERATION", "trackType must be video, audio, or overlay");
      }
      const name = requiredString(operation, "name", 100);
      const order =
        timeline.tracks.reduce((maximum, track) => Math.max(maximum, track.order), -1) + 1;
      timeline.tracks.push({
        id: randomUUID(),
        type: trackType as TimelineTrack["type"],
        name,
        order,
        muted: false,
        hidden: false,
        clips: [],
      });
      break;
    }
    case "removeTrack": {
      const trackId = requiredString(operation, "trackId");
      findTrack(timeline, trackId);
      timeline.tracks = timeline.tracks.filter((track) => track.id !== trackId);
      timeline.tracks.forEach((track, index) => {
        track.order = index;
      });
      break;
    }
    case "updateTrack": {
      const track = findTrack(timeline, requiredString(operation, "trackId"));
      const changes = operationObject(operation.changes);
      const allowed = new Set(["name", "muted", "hidden"]);
      const unexpected = Object.keys(changes).find((key) => !allowed.has(key));
      if (unexpected) {
        throw new HttpError(400, "INVALID_TRACK_UPDATE", `Unsupported track field '${unexpected}'`);
      }
      if (changes.name !== undefined) {
        track.name = requiredString(changes, "name", 100);
      }
      if (changes.muted !== undefined) {
        if (typeof changes.muted !== "boolean") {
          throw new HttpError(400, "INVALID_TRACK_UPDATE", "Track muted must be boolean");
        }
        track.muted = changes.muted;
      }
      if (changes.hidden !== undefined) {
        if (typeof changes.hidden !== "boolean") {
          throw new HttpError(400, "INVALID_TRACK_UPDATE", "Track hidden must be boolean");
        }
        track.hidden = changes.hidden;
      }
      break;
    }
    case "addClip": {
      const track = findTrack(timeline, requiredString(operation, "trackId"));
      const clip = addClipDefaults(operation.clip);
      track.clips.push(clip);
      break;
    }
    case "updateClip": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const changes = operationObject(operation.changes);
      if ("id" in changes || "type" in changes) {
        throw new HttpError(400, "INVALID_OPERATION", "Clip ID and type cannot be changed");
      }
      const updated = addClipDefaults({ ...clip, ...changes, id: clip.id });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "removeClip": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      track.clips = track.clips.filter((candidate) => candidate.id !== clip.id);
      break;
    }
    case "duplicateClip": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const duplicate = addClipDefaults({
        ...clip,
        id: randomUUID(),
        start: clip.start + clip.duration,
        properties: structuredClone(clip.properties),
        keyframes: structuredClone(clip.keyframes),
      });
      track.clips.push(duplicate);
      break;
    }
    case "rippleDelete": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const removedStart = clip.start;
      const removedDuration = clip.duration;
      const removedEnd = removedStart + removedDuration;
      track.clips = track.clips.filter((candidate) => candidate.id !== clip.id);
      for (const later of track.clips) {
        if (later.start >= removedEnd) later.start = Math.max(removedStart, later.start - removedDuration);
      }
      break;
    }
    case "trim": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const end = clip.start + clip.duration;
      const start = finiteNumber(
        operation,
        "start",
        clip.start,
        end - 0.001,
        true
      ) ?? clip.start;
      const duration = finiteNumber(
        operation,
        "duration",
        0.001,
        end - start,
        true
      ) ?? end - start;
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? trimClip(clip, start, duration) : candidate
      );
      break;
    }
    case "cut":
    case "split": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      if (type === "split") {
        const at = finiteNumber(operation, "at", clip.start + 0.001, clip.start + clip.duration - 0.001)!;
        const leftDuration = at - clip.start;
        const left = trimClip(clip, clip.start, leftDuration);
        const right = {
          ...trimClip(clip, at, clip.start + clip.duration - at),
          id: randomUUID(),
        };
        track.clips = track.clips.flatMap((candidate) =>
          candidate.id === clip.id ? [left, right] : [candidate]
        );
        break;
      }
      const from = finiteNumber(operation, "from", clip.start, clip.start + clip.duration - 0.001)!;
      const to = finiteNumber(operation, "to", from + 0.001, clip.start + clip.duration)!;
      const end = clip.start + clip.duration;
      if (from <= clip.start && to >= end) {
        track.clips = track.clips.filter((candidate) => candidate.id !== clip.id);
      } else if (from <= clip.start) {
        track.clips = track.clips.map((candidate) =>
          candidate.id === clip.id ? trimClip(clip, to, end - to) : candidate
        );
      } else if (to >= end) {
        track.clips = track.clips.map((candidate) =>
          candidate.id === clip.id ? trimClip(clip, clip.start, from - clip.start) : candidate
        );
      } else {
        const left = trimClip(clip, clip.start, from - clip.start);
        const right = {
          ...trimClip(clip, to, end - to),
          id: randomUUID(),
        };
        track.clips = track.clips.flatMap((candidate) =>
          candidate.id === clip.id ? [left, right] : [candidate]
        );
      }
      break;
    }
    case "merge": {
      if (!Array.isArray(operation.clipIds) || operation.clipIds.length !== 2) {
        throw new HttpError(400, "INVALID_OPERATION", "merge requires exactly two clip IDs");
      }
      const firstId = String(operation.clipIds[0]);
      const secondId = String(operation.clipIds[1]);
      const first = findClip(timeline, firstId);
      const second = findClip(timeline, secondId);
      if (first.track.id !== second.track.id) {
        throw new HttpError(400, "INVALID_MERGE", "Clips must be on the same track");
      }
      const ordered = [first.clip, second.clip].sort((a, b) => a.start - b.start);
      const left = ordered[0];
      const right = ordered[1];
      if (!left || !right) {
        throw new HttpError(400, "INVALID_MERGE", "Two clips are required to merge");
      }
      const sameProperties =
        JSON.stringify(left.properties) === JSON.stringify(right.properties);
      if (
        left.type !== right.type ||
        left.assetId !== right.assetId ||
        Math.abs(left.start + left.duration - right.start) > 1 / timeline.frameRate ||
        Math.abs(left.sourceStart + left.sourceDuration - right.sourceStart) > 0.001 ||
        left.playbackRate !== right.playbackRate ||
        !sameProperties ||
        left.keyframes.length > 0 ||
        right.keyframes.length > 0
      ) {
        throw new HttpError(
          400,
          "INVALID_MERGE",
          "Only adjacent clips with matching media, timing, and effects can be merged"
        );
      }
      const merged = addClipDefaults({
        ...left,
        duration: left.duration + right.duration,
        sourceDuration: left.sourceDuration + right.sourceDuration,
      });
      first.track.clips = first.track.clips
        .filter((clip) => clip.id !== left.id && clip.id !== right.id)
        .concat(merged);
      break;
    }
    case "crop": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const crop = operationObject(operation.crop);
      const properties = { ...clip.properties, crop };
      const updated = addClipDefaults({ ...clip, properties });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "resize": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const properties = {
        ...clip.properties,
        width: finiteNumber(operation, "width", 1, 7680)!,
        height: finiteNumber(operation, "height", 1, 4320)!,
      };
      const updated = addClipDefaults({ ...clip, properties });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "rotate": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const properties = {
        ...clip.properties,
        rotation: finiteNumber(operation, "degrees", -3600, 3600)!,
      };
      const updated = addClipDefaults({ ...clip, properties });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "speed": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const playbackRate = finiteNumber(operation, "rate", 0.05, 16)!;
      const updated = addClipDefaults({
        ...clip,
        playbackRate,
        duration: clip.sourceDuration / playbackRate,
      });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? capEffects(updated) : candidate
      );
      break;
    }
    case "reverse": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const properties = {
        ...clip.properties,
        reverse: operation.enabled === undefined ? !clip.properties.reverse : operation.enabled,
      };
      const updated = addClipDefaults({ ...clip, properties });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "silenceRemoval": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const properties = {
        ...clip.properties,
        silenceRemoval: {
          thresholdDb: finiteNumber(operation, "thresholdDb", -80, -10, true) ?? -45,
          minimumSilence: finiteNumber(operation, "minimumSilence", 0.05, 10, true) ?? 0.3,
        },
      };
      const updated = addClipDefaults({ ...clip, properties });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "extractAudio": {
      const { clip: source } = findClip(timeline, requiredString(operation, "videoClipId"));
      if (source.type !== "video" || !source.assetId) {
        throw new HttpError(400, "INVALID_SOURCE_CLIP", "Audio extraction requires a video clip");
      }
      const track = findTrack(timeline, requiredString(operation, "audioTrackId"));
      if (track.type !== "audio") {
        throw new HttpError(400, "INVALID_TRACK_TYPE", "Extracted audio requires an audio track");
      }
      track.clips.push(addClipDefaults({
        id: randomUUID(),
        type: "audio",
        assetId: source.assetId,
        start: source.start,
        duration: source.duration,
        sourceStart: source.sourceStart,
        sourceDuration: source.sourceDuration,
        playbackRate: source.playbackRate,
        layer: source.layer,
        properties: {},
        keyframes: [],
      }));
      break;
    }
    case "replaceAudio": {
      const { track: videoTrack, clip: videoClip } = findClip(
        timeline,
        requiredString(operation, "videoClipId")
      );
      if (videoClip.type !== "video" || !videoClip.assetId) {
        throw new HttpError(400, "INVALID_SOURCE_CLIP", "Audio replacement requires a video clip");
      }
      const audioTrackId = requiredString(operation, "audioTrackId");
      const audioTrack = findTrack(timeline, audioTrackId);
      if (audioTrack.type !== "audio") {
        throw new HttpError(400, "INVALID_TRACK_TYPE", "Replacement audio requires an audio track");
      }
      const audioAssetId = requiredString(operation, "audioAssetId");
      const properties = { ...videoClip.properties, muteAudio: true };
      const updated = addClipDefaults({ ...videoClip, properties });
      videoTrack.clips = videoTrack.clips.map((candidate) =>
        candidate.id === videoClip.id ? updated : candidate
      );
      audioTrack.clips.push(addClipDefaults({
        id: randomUUID(),
        type: "audio",
        assetId: audioAssetId,
        start: videoClip.start,
        duration: videoClip.duration,
        sourceStart: 0,
        sourceDuration: videoClip.sourceDuration,
        playbackRate: videoClip.playbackRate,
        layer: videoClip.layer,
        properties: {
          volume: finiteNumber(operation, "volume", 0, 4, true) ?? 1,
        },
        keyframes: [],
      }));
      break;
    }
    case "mixAudio": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      if (clip.type !== "audio" && clip.type !== "video") {
        throw new HttpError(400, "INVALID_AUDIO_CLIP", "Audio mixing requires an audio-capable clip");
      }
      const updated = addClipDefaults({
        ...clip,
        properties: {
          ...clip.properties,
          volume: finiteNumber(operation, "volume", 0, 4)!,
        },
      });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "fade": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const properties = { ...clip.properties };
      const fadeIn = finiteNumber(operation, "fadeIn", 0, clip.duration, true);
      const fadeOut = finiteNumber(operation, "fadeOut", 0, clip.duration, true);
      if (fadeIn !== undefined) properties.fadeIn = fadeIn;
      if (fadeOut !== undefined) properties.fadeOut = fadeOut;
      const updated = addClipDefaults({ ...clip, properties });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "subtitles": {
      const track = findTrack(timeline, requiredString(operation, "trackId"));
      if (!Array.isArray(operation.items) || operation.items.length === 0 || operation.items.length > 500) {
        throw new HttpError(400, "INVALID_SUBTITLES", "Subtitles must contain 1 to 500 items");
      }
      for (const entry of operation.items) {
        const item = operationObject(entry);
        const start = finiteNumber(item, "start", 0, 14400)!;
        const duration = finiteNumber(item, "duration", 0.05, 14400)!;
        const text = requiredString(item, "text", 2000);
        addTextClip(timeline, track.id, start, duration, text, item.properties as JsonObject | undefined);
      }
      break;
    }
    case "textOverlay": {
      const start = finiteNumber(operation, "start", 0, 14400)!;
      const duration = finiteNumber(operation, "duration", 0.05, 14400)!;
      const text = requiredString(operation, "text", 2000);
      const properties = operation.properties === undefined
        ? {}
        : operationObject(operation.properties);
      addTextClip(timeline, requiredString(operation, "trackId"), start, duration, text, properties);
      break;
    }
    case "imageOverlay": {
      const track = findTrack(timeline, requiredString(operation, "trackId"));
      if (track.type !== "overlay") {
        throw new HttpError(400, "INVALID_TRACK_TYPE", "Image overlays require an overlay track");
      }
      track.clips.push(addClipDefaults({
        id: randomUUID(),
        type: "image",
        assetId: requiredString(operation, "assetId"),
        start: finiteNumber(operation, "start", 0, 14400)!,
        duration: finiteNumber(operation, "duration", 0.05, 14400)!,
        sourceStart: 0,
        sourceDuration: finiteNumber(operation, "duration", 0.05, 14400)!,
        playbackRate: 1,
        layer: finiteNumber(operation, "layer", -1000, 1000, true) ?? 0,
        properties: {
          ...(operation.x !== undefined && { x: finiteNumber(operation, "x", -10000, 10000)! }),
          ...(operation.y !== undefined && { y: finiteNumber(operation, "y", -10000, 10000)! }),
          ...(operation.width !== undefined && { width: finiteNumber(operation, "width", 1, 7680)! }),
          ...(operation.height !== undefined && { height: finiteNumber(operation, "height", 1, 4320)! }),
        },
        keyframes: [],
      }));
      break;
    }
    case "zoom": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const startScale = finiteNumber(operation, "startScale", 1, 8)!;
      const endScale = finiteNumber(operation, "endScale", 1, 8)!;
      const duration = finiteNumber(operation, "duration", 0.001, clip.duration, true) ?? clip.duration;
      const keyframes = clip.keyframes.filter((keyframe) => keyframe.property !== "scale");
      keyframes.push(
        { property: "scale", time: 0, value: startScale },
        { property: "scale", time: duration, value: endScale }
      );
      const updated = addClipDefaults({ ...clip, keyframes });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "animate": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const property = operation.property;
      if (
        !["x", "y", "scale", "opacity", "rotation", "volume"].includes(String(property))
      ) {
        throw new HttpError(400, "INVALID_ANIMATION", "Animation property is not supported");
      }
      const from = finiteNumber(operation, "from", -10000, 10000)!;
      const to = finiteNumber(operation, "to", -10000, 10000)!;
      const duration = finiteNumber(
        operation,
        "duration",
        0.001,
        clip.duration,
        true
      ) ?? clip.duration;
      const keyframes = clip.keyframes.filter(
        (keyframe) => keyframe.property !== property
      );
      keyframes.push(
        { property: property as TimelineClip["keyframes"][number]["property"], time: 0, value: from },
        { property: property as TimelineClip["keyframes"][number]["property"], time: duration, value: to }
      );
      const updated = addClipDefaults({ ...clip, keyframes });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "transition": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const position = operation.position;
      if (position !== "in" && position !== "out") {
        throw new HttpError(400, "INVALID_OPERATION", "position must be in or out");
      }
      const duration = finiteNumber(operation, "duration", 0.001, Math.min(10, clip.duration))!;
      const properties = {
        ...clip.properties,
        [position === "in" ? "transitionIn" : "transitionOut"]: {
          type: "fade",
          duration,
        },
      };
      const updated = addClipDefaults({ ...clip, properties });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "color": {
      const { track, clip } = findClip(timeline, requiredString(operation, "clipId"));
      const color = {
        ...(operation.brightness !== undefined && {
          brightness: finiteNumber(operation, "brightness", -1, 1)!,
        }),
        ...(operation.contrast !== undefined && {
          contrast: finiteNumber(operation, "contrast", 0, 3)!,
        }),
        ...(operation.saturation !== undefined && {
          saturation: finiteNumber(operation, "saturation", 0, 3)!,
        }),
      };
      const updated = addClipDefaults({
        ...clip,
        properties: { ...clip.properties, color },
      });
      track.clips = track.clips.map((candidate) =>
        candidate.id === clip.id ? updated : candidate
      );
      break;
    }
    case "setCanvas": {
      const width = finiteNumber(operation, "width", 64, 3840)!;
      const height = finiteNumber(operation, "height", 64, 2160)!;
      if (width % 2 !== 0 || height % 2 !== 0) {
        throw new HttpError(400, "INVALID_CANVAS", "Canvas dimensions must be even");
      }
      const fitMode = operation.fitMode ?? "contain";
      if (fitMode !== "contain" && fitMode !== "cover") {
        throw new HttpError(
          400,
          "INVALID_CANVAS",
          "fitMode must be contain or cover"
        );
      }
      timeline.width = width;
      timeline.height = height;
      for (const track of timeline.tracks) {
        for (const clip of track.clips) {
          if (clip.type !== "video" && clip.type !== "image") continue;
          clip.properties = { ...clip.properties, fit: fitMode };
        }
      }
      break;
    }
    default:
      throw new HttpError(400, "UNSUPPORTED_OPERATION", `Operation '${type}' is not supported`);
  }

  return { timeline: validateTimeline(timeline), type };
}
