import assert from "node:assert/strict";
import test from "node:test";
import { rankSegments, stem, tokenize } from "./searchService.js";
import { cosineSimilarity } from "./visualSemanticService.js";

const segments = [
  { start: 0, end: 4, text: "Welcome to the channel, today we talk about video editing." },
  { start: 4, end: 9, text: "First, the pricing of our new camera is surprisingly low." },
  { start: 9, end: 14, text: "Editing a clip is easy: trim, split and export." },
  { start: 14, end: 18, text: "Thanks for watching, see you next week." },
];

test("tokenize drops stop words and stems simple suffixes", () => {
  assert.deepEqual(tokenize("The editing of edited clips"), ["edit", "edit", "clip"]);
  assert.equal(stem("is"), "is");
});

test("rankSegments finds related wording and ranks better matches first", () => {
  const hits = rankSegments(segments, "how to edit a clip");
  assert.equal(hits[0]?.start, 9);
  assert.ok(hits.some((hit) => hit.start === 0));
  assert.ok(!hits.some((hit) => hit.start === 14));
});

test("rankSegments returns nothing for empty, stop-word or unmatched queries", () => {
  assert.deepEqual(rankSegments(segments, "the of"), []);
  assert.deepEqual(rankSegments(segments, "quantum physics"), []);
  assert.equal(rankSegments(segments, "camera pricing", 1).length, 1);
});

test("cosine similarity ranks matching embedding vectors", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.ok(cosineSimilarity([1, 1], [1, 0.8]) > 0.99);
  assert.equal(cosineSimilarity([1], [1, 2]), 0);
});
