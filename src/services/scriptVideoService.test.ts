import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findFontFile } from "./renderEngine.js";
import { buildFilterGraph, planScenes, validateScript, wrapLines } from "./scriptVideoService.js";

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
