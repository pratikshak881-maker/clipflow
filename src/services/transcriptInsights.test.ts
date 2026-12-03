import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeTranscript,
  buildChapters,
  detectFillers,
  detectRetakes,
  findShortCandidates,
} from "./transcriptInsights.js";

const seg = (start: number, end: number, text: string) => ({ start, end, text });

test("detectFillers counts fillers and flags filler-only segments", () => {
  const result = detectFillers([
    seg(0, 1, "Um, uh"),
    seg(1, 4, "So um this is the plan."),
    seg(4, 5, "Hmm"),
  ]);
  assert.equal(result.fillerWordCount, 4);
  assert.deepEqual(
    result.fillerOnlySegments.map((s) => [s.start, s.end]),
    [[0, 1], [4, 5]]
  );
});

test("buildChapters splits only on long pauses after the minimum length", () => {
  const chapters = buildChapters([
    seg(0, 20, "Welcome to the show today."),
    seg(20, 40, "We cover pricing first."),
    seg(45, 70, "Now the roadmap begins here."),
    seg(70.5, 90, "More roadmap detail."),
  ]);
  assert.equal(chapters.length, 2);
  assert.deepEqual([chapters[0]!.start, chapters[0]!.end], [0, 40]);
  assert.equal(chapters[1]!.title, "now the roadmap begins here");
});

test("findShortCandidates returns non-overlapping, sentence-aligned windows within limits", () => {
  const segments = Array.from({ length: 12 }, (_, i) =>
    seg(i * 10, i * 10 + 9, i === 3 ? "Why does this matter?" : `Point number ${i} is important here.`)
  );
  const result = findShortCandidates(segments, { count: 3 });
  assert.ok(result.length >= 2);
  for (const candidate of result) {
    assert.ok(candidate.duration >= 15 && candidate.duration <= 60);
  }
  for (let i = 1; i < result.length; i += 1) {
    assert.ok(result[i]!.start >= result[i - 1]!.end);
  }
});

test("empty or invalid transcripts yield empty insights", () => {
  const insights = analyzeTranscript([seg(5, 5, "x"), seg(2, 1, "y"), seg(0, 1, "  ")]);
  assert.deepEqual(insights, {
    fillerWordCount: 0,
    fillerOnlySegments: [],
    chapters: [],
    shortCandidates: [],
    retakes: [],
  });
});

test("detectRetakes flags an earlier take repeated shortly after", () => {
  const retakes = detectRetakes([
    seg(0, 4, "Welcome to the channel everyone today"),
    seg(6, 10, "Welcome to the channel everyone today"),
    seg(12, 16, "Now let us talk about pricing plans"),
  ]);
  assert.equal(retakes.length, 1);
  assert.equal(retakes[0]!.start, 0);
  assert.equal(retakes[0]!.repeatedAt, 6);
});

test("detectRetakes ignores repeats outside the window", () => {
  assert.deepEqual(
    detectRetakes([
      seg(0, 4, "Welcome to the channel everyone today"),
      seg(100, 104, "Welcome to the channel everyone today"),
    ]),
    []
  );
});
