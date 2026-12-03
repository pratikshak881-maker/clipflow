import assert from "node:assert/strict";
import test from "node:test";
import { normalizeComment } from "./commentService.js";

test("normalizeComment trims text and rounds the timestamp", () => {
  assert.deepEqual(normalizeComment("  Cut this part  ", 12.3456), {
    content: "Cut this part",
    timelineSeconds: 12.35,
  });
  assert.deepEqual(normalizeComment("General note", undefined), {
    content: "General note",
    timelineSeconds: null,
  });
});

test("normalizeComment rejects bad content and timestamps", () => {
  assert.throws(() => normalizeComment("  ", undefined), /1 to 2000/);
  assert.throws(() => normalizeComment("x".repeat(2001), undefined), /1 to 2000/);
  assert.throws(() => normalizeComment(5, undefined), /must be a string/);
  assert.throws(() => normalizeComment("ok", -1), /between 0 and 14400/);
  assert.throws(() => normalizeComment("ok", "5"), /between 0 and 14400/);
});
