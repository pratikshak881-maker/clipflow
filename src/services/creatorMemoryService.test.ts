import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMemoryContent } from "./creatorMemoryService.js";
import { deriveCreatorSignals } from "./creatorLearningService.js";

test("normalizeMemoryContent trims and accepts valid notes", () => {
  assert.equal(normalizeMemoryContent("  Always use gold captions  "), "Always use gold captions");
});

test("normalizeMemoryContent rejects empty, oversized and non-string notes", () => {
  assert.throws(() => normalizeMemoryContent("   "), /1 to 1000/);
  assert.throws(() => normalizeMemoryContent("x".repeat(1001)), /1 to 1000/);
  assert.throws(() => normalizeMemoryContent(42), /must be a string/);
});

test("creator learning derives bounded style signals from a validated timeline", () => {
  const signals = deriveCreatorSignals({
    schemaVersion: 1,
    width: 1080,
    height: 1920,
    frameRate: 30,
    tracks: [{
      id: "00000000-0000-4000-8000-000000000001",
      type: "overlay",
      name: "Graphics",
      order: 0,
      muted: false,
      hidden: false,
      clips: [{
        id: "00000000-0000-4000-8000-000000000002",
        type: "text",
        text: "Title",
        start: 0,
        duration: 4,
        sourceStart: 0,
        sourceDuration: 4,
        playbackRate: 1,
        layer: 0,
        properties: { fontSize: 64, effect: "warm" },
        keyframes: [
          { property: "x", time: 0, value: -400 },
          { property: "x", time: 0.5, value: 80 },
        ],
      }],
    }],
  });
  assert.deepEqual(
    signals.map((signal) => [signal.key, signal.value]),
    [
      ["aspect_ratio", "9:16"],
      ["preferred_effect", "warm"],
      ["caption_font_size", 64],
      ["preferred_animation", "slide"],
    ]
  );
});
