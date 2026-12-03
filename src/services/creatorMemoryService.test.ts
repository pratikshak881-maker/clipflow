import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMemoryContent } from "./creatorMemoryService.js";

test("normalizeMemoryContent trims and accepts valid notes", () => {
  assert.equal(normalizeMemoryContent("  Always use gold captions  "), "Always use gold captions");
});

test("normalizeMemoryContent rejects empty, oversized and non-string notes", () => {
  assert.throws(() => normalizeMemoryContent("   "), /1 to 1000/);
  assert.throws(() => normalizeMemoryContent("x".repeat(1001)), /1 to 1000/);
  assert.throws(() => normalizeMemoryContent(42), /must be a string/);
});
