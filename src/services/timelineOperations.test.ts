import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { applyTimelineOperation } from "./timelineOperations.js";
import { defaultTimeline, validateTimeline } from "./timelineValidator.js";

test("timeline operations split, trim, and preserve source positions", () => {
  const assetId = randomUUID();
  const clipId = randomUUID();
  const trackId = randomUUID();
  let timeline = validateTimeline({
    ...defaultTimeline(),
    tracks: [{
      id: trackId,
      type: "video",
      name: "Video",
      order: 0,
      muted: false,
      hidden: false,
      clips: [{
        id: clipId,
        type: "video",
        assetId,
        start: 0,
        duration: 4,
        sourceStart: 10,
        sourceDuration: 8,
        playbackRate: 2,
        layer: 0,
        properties: {},
        keyframes: [
          { property: "x", time: 1, value: 10 },
          { property: "x", time: 3, value: 30 },
        ],
      }],
    }],
  });

  timeline = applyTimelineOperation(timeline, {
    type: "split",
    clipId,
    at: 2,
  }).timeline;
  assert.equal(timeline.tracks[0]!.clips.length, 2);
  const [left, right] = timeline.tracks[0]!.clips;
  assert.equal(left!.duration, 2);
  assert.equal(right!.start, 2);
  assert.equal(right!.sourceStart, 14);
  assert.deepEqual(right!.keyframes, [{ property: "x", time: 1, value: 30 }]);

  timeline = applyTimelineOperation(timeline, {
    type: "trim",
    clipId: right!.id,
    start: 2.5,
    duration: 1,
  }).timeline;
  const trimmed = timeline.tracks[0]!.clips.find((clip) => clip.id === right!.id);
  assert.equal(trimmed?.sourceStart, 15);
  assert.equal(trimmed?.sourceDuration, 2);
  assert.deepEqual(trimmed?.keyframes, [
    { property: "x", time: 0.5, value: 30 },
  ]);
});

test("timeline validation rejects unsafe or inconsistent render data", () => {
  const assetId = randomUUID();
  const trackId = randomUUID();
  const clipId = randomUUID();
  const valid = {
    ...defaultTimeline(),
    tracks: [{
      id: trackId,
      type: "video",
      name: "Video",
      order: 0,
      clips: [{
        id: clipId,
        type: "video",
        assetId,
        start: 0,
        duration: 2,
        sourceStart: 0,
        sourceDuration: 2,
        playbackRate: 1,
      }],
    }],
  };
  assert.throws(() =>
    validateTimeline({
      ...valid,
      tracks: [{
        ...valid.tracks[0],
        clips: [{
          ...valid.tracks[0]!.clips[0],
          properties: { crop: { x: 0.9, y: 0, width: 0.2, height: 1 } },
        }],
      }],
    }),
  );
  assert.throws(() =>
    validateTimeline({
      ...valid,
      tracks: [{
        ...valid.tracks[0],
        clips: [{
          ...valid.tracks[0]!.clips[0],
          sourceDuration: 1,
        }],
      }],
    }),
  );
});

test("face-aware reframing accepts normalized focus positions", () => {
  const timeline = validateTimeline({
    ...defaultTimeline(),
    tracks: [{
      id: randomUUID(),
      type: "video",
      name: "Video",
      order: 0,
      clips: [],
    }],
  });
  const clipId = randomUUID();
  const trackId = timeline.tracks[0]!.id;
  const withClip = applyTimelineOperation(timeline, {
    type: "addClip",
    trackId,
    clip: {
      id: clipId,
      type: "video",
      assetId: randomUUID(),
      start: 0,
      duration: 2,
      sourceStart: 0,
      sourceDuration: 2,
      playbackRate: 1,
      properties: { fit: "cover", faceFocusX: 0.73 },
    },
  }).timeline;
  assert.equal(withClip.tracks[0]!.clips[0]!.properties.faceFocusX, 0.73);
  assert.throws(
    () => applyTimelineOperation(withClip, {
      type: "updateClip",
      clipId,
      changes: { properties: { faceFocusX: 1.1 } },
    }),
    /faceFocusX/
  );
});

test("animate replaces a property's keyframe chain and validates ranges", () => {
  const timeline = validateTimeline({
    ...defaultTimeline(),
    tracks: [{
      id: randomUUID(),
      type: "overlay",
      name: "Graphics",
      order: 0,
      muted: false,
      hidden: false,
      clips: [{
        id: randomUUID(),
        type: "text",
        text: "Animated title",
        start: 0,
        duration: 3,
        sourceStart: 0,
        sourceDuration: 3,
        playbackRate: 1,
        layer: 0,
        properties: {},
        keyframes: [
          { property: "opacity", time: 1, value: 0.5 },
        ],
      }],
    }],
  });

  const clipId = timeline.tracks[0]!.clips[0]!.id;
  const animated = applyTimelineOperation(timeline, {
    type: "animate",
    clipId,
    property: "opacity",
    from: 0,
    to: 1,
    duration: 0.5,
  }).timeline;
  assert.deepEqual(animated.tracks[0]!.clips[0]!.keyframes, [
    { property: "opacity", time: 0, value: 0 },
    { property: "opacity", time: 0.5, value: 1 },
  ]);
  assert.throws(
    () => applyTimelineOperation(animated, {
      type: "animate",
      clipId,
      property: "opacity",
      from: -1,
      to: 1,
    }),
    /opacity/
  );
});

test("track controls, duplication and ripple delete preserve a usable timeline", () => {
  const assetId = randomUUID();
  const timeline = validateTimeline({
    ...defaultTimeline(),
    tracks: [{
      id: randomUUID(),
      type: "video",
      name: "Video",
      order: 0,
      clips: [0, 5, 10].map((start) => ({
        id: randomUUID(),
        type: "video",
        assetId,
        start,
        duration: 5,
        sourceStart: 0,
        sourceDuration: 5,
        playbackRate: 1,
      })),
    }],
  });
  const first = timeline.tracks[0]!.clips[0]!;
  const middle = timeline.tracks[0]!.clips[1]!;
  let edited = applyTimelineOperation(timeline, {
    type: "updateTrack",
    trackId: timeline.tracks[0]!.id,
    changes: { muted: true, hidden: true },
  }).timeline;
  assert.equal(edited.tracks[0]!.muted, true);
  assert.equal(edited.tracks[0]!.hidden, true);
  edited = applyTimelineOperation(edited, {
    type: "duplicateClip",
    clipId: first.id,
  }).timeline;
  assert.equal(edited.tracks[0]!.clips.length, 4);
  edited = applyTimelineOperation(edited, {
    type: "rippleDelete",
    clipId: middle.id,
  }).timeline;
  assert.equal(edited.tracks[0]!.clips.length, 3);
  assert.ok(edited.tracks[0]!.clips.some((clip) => clip.start === 5 && clip.duration === 5));
});

test("canvas operation supports vertical output with validated cover fitting", () => {
  const assetId = randomUUID();
  const timeline = validateTimeline({
    ...defaultTimeline(),
    tracks: [{
      id: randomUUID(),
      type: "video",
      name: "Video",
      order: 0,
      clips: [{
        id: randomUUID(),
        type: "video",
        assetId,
        start: 0,
        duration: 4,
        sourceStart: 0,
        sourceDuration: 4,
        playbackRate: 1,
      }],
    }],
  });

  const result = applyTimelineOperation(timeline, {
    type: "setCanvas",
    width: 1080,
    height: 1920,
    fitMode: "cover",
  }).timeline;

  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.equal(result.tracks[0]!.clips[0]!.properties.fit, "cover");
  assert.throws(() =>
    applyTimelineOperation(timeline, {
      type: "setCanvas",
      width: 1081,
      height: 1920,
    })
  );
});
