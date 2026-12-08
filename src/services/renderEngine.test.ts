import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  buildSrt,
  coverCropFilter,
  keyframeExpression,
  renderTimeline,
  videoEffectFilter,
} from "./renderEngine.js";
import type { TimelineClip } from "./timelineValidator.js";

const ffmpegAvailable = spawnSync("ffmpeg", ["-version"]).status === 0;

test("face-aware cover crop positions vertical crops and clamps the focus", () => {
  assert.match(coverCropFilter(1080, 1920, 0.75), /\(iw-1080\)\*0.75/);
  assert.match(coverCropFilter(1080, 1920, 5), /\(iw-1080\)\*1/);
  assert.match(coverCropFilter(1080, 1920, -1), /\(iw-1080\)\*0/);
});

test("keyframe expressions interpolate multiple segments", () => {
  const clip: TimelineClip = {
    id: "00000000-0000-4000-8000-000000000001",
    type: "text",
    text: "Title",
    start: 0,
    duration: 2,
    sourceStart: 0,
    sourceDuration: 2,
    playbackRate: 1,
    layer: 0,
    properties: {},
    keyframes: [
      { property: "x" as const, time: 0, value: -200 },
      { property: "x" as const, time: 0.5, value: 40 },
      { property: "x" as const, time: 2, value: 80 },
    ],
  };
  const expression = keyframeExpression(clip, "x", 0, "t");
  assert.ok(expression);
  assert.match(expression, /if\(lt\(t\\,2/);
  assert.match(expression, /-200\+\(240\)/);
});

test(
  "animated text keyframes render with ffmpeg",
  { skip: !ffmpegAvailable },
  async () => {
    const output = `${randomUUID()}.mp4`;
    try {
      const result = await renderTimeline(
        {
          schemaVersion: 1,
          width: 320,
          height: 180,
          frameRate: 15,
          tracks: [{
            id: randomUUID(),
            type: "overlay",
            name: "Titles",
            order: 0,
            clips: [{
              id: randomUUID(),
              type: "text",
              text: "Animated title",
              start: 0,
              duration: 1,
              sourceStart: 0,
              sourceDuration: 1,
              playbackRate: 1,
              layer: 0,
              properties: {
                fontSize: 30,
                fontColor: "#ffffff",
              },
              keyframes: [
                { property: "x", time: 0, value: -100 },
                { property: "x", time: 0.5, value: 40 },
                { property: "opacity", time: 0, value: 0 },
                { property: "opacity", time: 0.5, value: 1 },
                { property: "scale", time: 0, value: 0.5 },
                { property: "scale", time: 0.5, value: 1 },
              ],
            }],
          }],
        },
        new Map(),
        output,
        { mode: "preview", format: "mp4" },
        new AbortController().signal,
        () => {}
      );
      assert.equal(result.mimeType, "video/mp4");
      assert.ok(result.sizeBytes > 0);
    } finally {
      await rm(path.resolve("outputs", output), { force: true });
    }
  }
);

test(
  "every colour-grade effect is accepted by ffmpeg",
  { skip: !ffmpegAvailable },
  () => {
    for (const effect of ["grayscale", "sepia", "vignette", "cinematic", "vivid", "warm", "cool", "noir"]) {
      const filter = videoEffectFilter(effect);
      assert.ok(filter, effect);
      const result = spawnSync(
        "ffmpeg",
        ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=0.5", "-vf", filter, "-f", "null", "-"],
        { encoding: "utf8" }
      );
      assert.equal(result.status, 0, `${effect}: ${result.stderr}`);
    }
  }
);

test("videoEffectFilter maps known effects and ignores unknown ones", () => {
  assert.equal(videoEffectFilter("grayscale"), "hue=s=0");
  assert.ok(videoEffectFilter("sepia")?.startsWith("colorchannelmixer="));
  assert.equal(videoEffectFilter("vignette"), "vignette=PI/4");
  assert.equal(videoEffectFilter("none"), undefined);
  assert.equal(videoEffectFilter("; rm -rf"), undefined);
});

test("buildSrt formats segments as sequential, timestamped SRT entries", () => {
  const srt = buildSrt([
    { start: 0, end: 1.5, text: "Hello" },
    { start: 1.5, end: 3.2, text: "world" },
  ]);
  assert.equal(
    srt,
    "1\n00:00:00,000 --> 00:00:01,500\nHello\n\n2\n00:00:01,500 --> 00:00:03,200\nworld\n"
  );
});

test("buildSrt sorts out-of-order segments by start time", () => {
  const srt = buildSrt([
    { start: 5, end: 6, text: "second" },
    { start: 0, end: 1, text: "first" },
  ]);
  assert.ok(srt.indexOf("first") < srt.indexOf("second"));
});

test("buildSrt skips blank-text segments", () => {
  const srt = buildSrt([
    { start: 0, end: 1, text: "   " },
    { start: 1, end: 2, text: "keep me" },
  ]);
  assert.equal(srt.includes("keep me"), true);
  assert.equal(srt.split("\n\n").filter((entry) => entry.trim().length > 0).length, 1);
});

test("buildSrt skips segments where end does not exceed start", () => {
  const srt = buildSrt([
    { start: 2, end: 2, text: "zero duration" },
    { start: 3, end: 1, text: "inverted" },
    { start: 0, end: 1, text: "valid" },
  ]);
  assert.equal(srt.includes("zero duration"), false);
  assert.equal(srt.includes("inverted"), false);
  assert.equal(srt.includes("valid"), true);
});

test("buildSrt formats timestamps past an hour correctly", () => {
  const srt = buildSrt([{ start: 3661.25, end: 3662.5, text: "late" }]);
  assert.ok(srt.includes("01:01:01,250 --> 01:01:02,500"));
});

test("buildSrt returns an empty string for no usable segments", () => {
  assert.equal(buildSrt([]), "");
});
