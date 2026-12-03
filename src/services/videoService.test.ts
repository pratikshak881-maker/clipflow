import assert from "node:assert/strict";
import test from "node:test";
import { thumbnailTimestamp } from "./videoService.js";

test("thumbnail timestamp stays inside short videos and caps at 2 seconds", () => {
  assert.equal(thumbnailTimestamp(2), 1);
  assert.equal(thumbnailTimestamp(0.5), 0.25);
  assert.equal(thumbnailTimestamp(60), 2);
  assert.equal(thumbnailTimestamp(undefined), 0);
  assert.equal(thumbnailTimestamp(Number.NaN), 0);
});
