import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findFontFile } from "./renderEngine.js";
import {
  buildFilterGraph,
  buildGeneratedFilterGraph,
  planScenes,
  validateGenerationOptions,
  validateScript,
  wrapLines,
} from "./scriptVideoService.js";

test("wrapLines wraps on word boundaries and truncates oversized words", () => {
  assert.deepEqual(wrapLines("one two three four", 9), ["one two", "three", "four"]);
  assert.equal(wrapLines("x".repeat(100), 10)[0]?.length, 10);
});

test("planScenes turns paragraphs into scenes with bounded durations", () => {
  const scenes = planScenes("Hello world.\n\nThis second paragraph has a few more words in it to read aloud.");
  assert.equal(scenes.length, 2);
  for (const scene of scenes) {
    assert.ok(scene.durationSeconds >= 2.5 && scene.durationSeconds <= 8);
    assert.ok(scene.lines.length > 0);
  }
  assert.ok(scenes[1]!.durationSeconds > scenes[0]!.durationSeconds);
});

test("planScenes splits a single block of text into several scenes by sentence", () => {
  const sentence = "This is a reasonably long sentence about editing video clips. ";
  assert.ok(planScenes(sentence.repeat(6)).length > 1);
});

test("validateScript rejects empty and oversized scripts", () => {
  assert.throws(() => validateScript(""), /few words/);
  assert.throws(() => validateScript(42), /few words/);
  assert.throws(() => validateScript("a".repeat(4001)), /limited to/);
  assert.equal(validateScript("Hello there"), "Hello there");
});

test("generation options reject invalid flags and voices", () => {
  assert.deepEqual(validateGenerationOptions({
    generateVisuals: true,
    narrate: true,
    voice: "nova",
  }), {
    generateVisuals: true,
    narrate: true,
    voice: "nova",
  });
  assert.throws(
    () => validateGenerationOptions({ narrate: "yes" }),
    /boolean values/
  );
  assert.throws(
    () => validateGenerationOptions({ voice: "unknown" }),
    /supported narration voice/
  );
});

test("generated filter graph combines scene images and narration with silent fallbacks", () => {
  const graph = buildGeneratedFilterGraph(
    planScenes("First scene.\n\nSecond scene."),
    "ocean",
    "/font.ttf",
    ["/scene-0.txt", "/scene-1.txt"],
    new Map([[0, 0]]),
    new Map([[1, 1]])
  );
  assert.match(graph, /\[0:v\]scale=1280:720/);
  assert.match(graph, /anullsrc=.*\[a0\]/);
  assert.match(graph, /\[1:a\]aresample=48000/);
  assert.match(graph, /concat=n=2:v=1:a=1\[v\]\[a\]/);
});

test("the generated filter graph renders a playable video with ffmpeg", async (t) => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
    t.skip("ffmpeg is not installed");
    return;
  }
  let fontFile: string;
  try {
    fontFile = await findFontFile();
  } catch {
    t.skip("no font available");
    return;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), "script-video-test-"));
  try {
    const scenes = planScenes("Hello world.\n\nA second scene appears here.");
    const textFiles: string[] = [];
    for (const [index, scene] of scenes.entries()) {
      const file = path.join(dir, `s${index}.txt`);
      await writeFile(file, scene.lines.join("\n"));
      textFiles.push(file);
    }
    const total = scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0);
    const output = path.join(dir, "out.mp4");
    const render = spawnSync(
      "ffmpeg",
      [
        "-v", "error",
        "-filter_complex", buildFilterGraph(scenes, "ocean", fontFile, textFiles),
        "-f", "lavfi", "-t", String(total), "-i", "anullsrc=r=44100:cl=stereo",
        "-map", "[v]", "-map", "0:a:0", "-c:v", "libx264", "-c:a", "aac", "-shortest", "-y", output,
      ],
      { encoding: "utf8" }
    );
    assert.equal(render.status, 0, render.stderr);
    const probe = spawnSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", output],
      { encoding: "utf8" }
    );
    const info = JSON.parse(probe.stdout) as {
      format: { duration: string };
      streams: Array<{ codec_type: string }>;
    };
    assert.ok(Math.abs(Number(info.format.duration) - total) < 0.5);
    assert.deepEqual(info.streams.map((s) => s.codec_type).sort(), ["audio", "video"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an AI-image and narration graph renders with ffmpeg", async (t) => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0) {
    t.skip("ffmpeg is not installed");
    return;
  }
  let fontFile: string;
  try {
    fontFile = await findFontFile();
  } catch {
    t.skip("no font available");
    return;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), "script-video-ai-test-"));
  try {
    const scenes = planScenes("A generated background.\n\nA narrated second scene.");
    const textFiles: string[] = [];
    for (const [index, scene] of scenes.entries()) {
      const file = path.join(dir, `s${index}.txt`);
      await writeFile(file, scene.lines.join("\n"));
      textFiles.push(file);
    }
    const image = path.join(dir, "scene.png");
    const narration = path.join(dir, "narration.wav");
    assert.equal(
      spawnSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=1536x1024:d=0.1",
        "-frames:v", "1", "-y", image,
      ]).status,
      0
    );
    assert.equal(
      spawnSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
        "-y", narration,
      ]).status,
      0
    );
    const graph = buildGeneratedFilterGraph(
      scenes,
      "midnight",
      fontFile,
      textFiles,
      new Map([[0, 0]]),
      new Map([[1, 1]])
    );
    const output = path.join(dir, "out.mp4");
    const render = spawnSync(
      "ffmpeg",
      [
        "-v", "error",
        "-loop", "1", "-framerate", "30", "-t", String(scenes[0]!.durationSeconds), "-i", image,
        "-i", narration,
        "-filter_complex", graph,
        "-map", "[v]", "-map", "[a]",
        "-c:v", "libx264", "-c:a", "aac", "-shortest", "-y", output,
      ],
      { encoding: "utf8" }
    );
    assert.equal(render.status, 0, render.stderr);
    const probe = spawnSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "stream=codec_type", "-of", "json", output],
      { encoding: "utf8" }
    );
    const info = JSON.parse(probe.stdout) as {
      streams: Array<{ codec_type: string }>;
    };
    assert.deepEqual(info.streams.map((stream) => stream.codec_type).sort(), ["audio", "video"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
