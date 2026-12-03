import assert from "node:assert/strict";
import test from "node:test";
import { buildSrt, videoEffectFilter } from "./renderEngine.js";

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
