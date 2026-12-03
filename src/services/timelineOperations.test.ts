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
