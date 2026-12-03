import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  analyzeMediaFile,
  buildScenes,
  parseDuration,
  parseSceneChanges,
  parseSilences,
} from "./mediaAnalysisService.js";

test("parsers read duration, silences (including trailing) and scene times", () => {
  const log = [
    "  Duration: 00:01:02.50, start: 0.0",
    "[silencedetect] silence_start: 1.5",
    "[silencedetect] silence_end: 3.0 | silence_duration: 1.5",
    "[silencedetect] silence_start: 60",
    "pts_time:4.2 pts_time:4.2",
    "pts_time:10.0",
  ].join("\n");
  assert.equal(parseDuration(log), 62.5);
  assert.deepEqual(parseSilences(log, 62.5), [
    { start: 1.5, end: 3, duration: 1.5 },
    { start: 60, end: 62.5, duration: 2.5 },
  ]);
  assert.deepEqual(parseSceneChanges(log), [4.2, 10]);
});

test("buildScenes ignores out-of-range changes", () => {
  assert.deepEqual(buildScenes([0, 4, 99], 10), [
    { start: 0, end: 4 },
    { start: 4, end: 10 },
  ]);
});

test("analysis finds real silence and a real scene change in generated media", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "clipflow-analysis-"));
  const file = path.join(dir, "sample.mp4");
  try {
    // 0-2s tone on red, 2-4s silence on blue.
    execFileSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=red:s=160x120:d=2:r=24",
      "-f", "lavfi", "-i", "color=c=blue:s=160x120:d=2:r=24",
      "-f", "lavfi", "-i", "sine=frequency=800:duration=2",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
      "-filter_complex",
      "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a]concat=n=2:v=0:a=1,atrim=0:4[a]",
      "-map", "[v]", "-map", "[a]", "-t", "4", "-pix_fmt", "yuv420p", "-y", file,
    ]);
    const result = await analyzeMediaFile(file, true);
    assert.ok(result.durationSeconds > 3.5 && result.durationSeconds < 4.5);
    assert.ok(result.silences.some((s) => s.start > 1.5 && s.start < 2.5 && s.duration > 1));
    assert.ok(result.sceneChanges.some((t) => t > 1.5 && t < 2.5));
    assert.equal(result.scenes.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
