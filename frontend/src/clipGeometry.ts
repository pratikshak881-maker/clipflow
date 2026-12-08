export interface GeometryClip {
  type: "video" | "audio" | "image" | "text";
  start: number;
  duration: number;
  sourceStart: number;
  playbackRate: number;
  properties?: Record<string, unknown>;
}

export interface ClipChanges {
  start: number;
  duration: number;
  sourceStart: number;
  sourceDuration: number;
  properties?: Record<string, unknown>;
}

export const MINIMUM_CLIP_SECONDS = 0.1;
export const MAXIMUM_TIMELINE_SECONDS = 14400;

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function isSourceBound(clip: GeometryClip): boolean {
  return clip.type === "video" || clip.type === "audio";
}

// The server requires fades and transitions to fit inside the clip.
function fitFades(
  properties: Record<string, unknown> | undefined,
  duration: number
): Record<string, unknown> | undefined {
  if (!properties) return undefined;
  let changed = false;
  const next: Record<string, unknown> = { ...properties };
  for (const key of ["fadeIn", "fadeOut"]) {
    const value = next[key];
    if (typeof value === "number" && value > duration) {
      next[key] = duration;
      changed = true;
    }
  }
  for (const key of ["transitionIn", "transitionOut"]) {
    const value = next[key];
    if (value && typeof value === "object") {
      const transitionDuration = (value as { duration?: unknown }).duration;
      if (typeof transitionDuration === "number" && transitionDuration > duration) {
        next[key] = { ...(value as object), duration };
        changed = true;
      }
    }
  }
  return changed ? next : undefined;
}

function build(
  clip: GeometryClip,
  start: number,
  duration: number,
  sourceStart: number
): ClipChanges {
  const properties = fitFades(clip.properties, duration);
  return {
    start,
    duration,
    sourceStart,
    // Left unrounded so the server's duration/speed consistency check always holds.
    sourceDuration: duration * clip.playbackRate,
    ...(properties && { properties }),
  };
}

export function moveClip(clip: GeometryClip, deltaSeconds: number): ClipChanges {
  const start = Math.min(
    Math.max(0, clip.start + deltaSeconds),
    MAXIMUM_TIMELINE_SECONDS - clip.duration
  );
  return build(clip, round(start), clip.duration, clip.sourceStart);
}

export function trimClipEnd(clip: GeometryClip, deltaSeconds: number): ClipChanges {
  const duration = round(
    Math.min(
      Math.max(MINIMUM_CLIP_SECONDS, clip.duration + deltaSeconds),
      MAXIMUM_TIMELINE_SECONDS - clip.start
    )
  );
  return build(clip, clip.start, duration, clip.sourceStart);
}

export function trimClipStart(clip: GeometryClip, deltaSeconds: number): ClipChanges {
  let delta = deltaSeconds;
  delta = Math.max(delta, -clip.start);
  delta = Math.min(delta, clip.duration - MINIMUM_CLIP_SECONDS);
  if (isSourceBound(clip)) {
    delta = Math.max(delta, -clip.sourceStart / clip.playbackRate);
  }
  return build(
    clip,
    round(clip.start + delta),
    round(clip.duration - delta),
    isSourceBound(clip) ? round(clip.sourceStart + delta * clip.playbackRate) : clip.sourceStart
  );
}

export function pixelsToSeconds(
  deltaPixels: number,
  laneWidthPixels: number,
  timelineSeconds: number
): number {
  if (laneWidthPixels <= 0) return 0;
  return (deltaPixels / laneWidthPixels) * timelineSeconds;
}

export function snapClipStart(
  changes: ClipChanges,
  edges: number[],
  thresholdSeconds: number
): ClipChanges {
  const candidates = [changes.start, changes.start + changes.duration];
  let adjustment = 0;
  let nearest = thresholdSeconds + 1;
  for (const candidate of candidates) {
    for (const edge of edges) {
      const distance = Math.abs(candidate - edge);
      if (distance <= thresholdSeconds && distance < nearest) {
        nearest = distance;
        adjustment = edge - candidate;
      }
    }
  }
  return adjustment === 0
    ? changes
    : { ...changes, start: Math.max(0, round(changes.start + adjustment)) };
}
