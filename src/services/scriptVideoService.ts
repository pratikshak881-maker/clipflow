import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { HttpError } from "../middleware/errorHandler.js";
import { getAuthorizedProjectScope } from "./authorizationService.js";
import { createMediaAsset, probeMediaFile } from "./mediaAssetService.js";
import { escapeFilterPath, findFontFile } from "./renderEngine.js";

export const SCRIPT_STYLES = {
  midnight: { name: "Midnight", colors: ["0x0b1020", "0x151c38"], text: "white" },
  ocean: { name: "Ocean", colors: ["0x06283d", "0x0b4f6c"], text: "white" },
  ember: { name: "Ember", colors: ["0x2b0f14", "0x4a1d1f"], text: "0xfff1e0" },
  paper: { name: "Paper", colors: ["0xf4efe6", "0xe8e0d0"], text: "0x1b1b1b" },
} as const;
export type ScriptStyle = keyof typeof SCRIPT_STYLES;

export interface ScriptScene {
  lines: string[];
  durationSeconds: number;
}

const WIDTH = 1280;
const HEIGHT = 720;
const MAX_SCRIPT_CHARACTERS = 4000;
const MAX_SCENES = 30;
const MAX_TOTAL_SECONDS = 240;
const LINE_CHARACTERS = 30;
const WORDS_PER_SECOND = 2.5;

export function wrapLines(text: string, width = LINE_CHARACTERS): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const piece = word.length > width ? word.slice(0, width) : word;
    if (current && current.length + 1 + piece.length > width) {
      lines.push(current);
      current = piece;
    } else {
      current = current ? `${current} ${piece}` : piece;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Paragraphs become scenes; a single block is split by sentence and regrouped into short scenes.
export function planScenes(script: string): ScriptScene[] {
  const normalized = script.replace(/\r\n/g, "\n").trim();
  let chunks = normalized.split(/\n\s*\n/).map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (chunks.length === 1) {
    const sentences = chunks[0]!.match(/[^.!?]+[.!?]*/g)?.map((s) => s.trim()).filter(Boolean) ?? [];
    chunks = [];
    let group = "";
    for (const sentence of sentences) {
      if (group && group.length + sentence.length + 1 > 110) {
        chunks.push(group);
        group = sentence;
      } else {
        group = group ? `${group} ${sentence}` : sentence;
      }
    }
    if (group) chunks.push(group);
  }
  return chunks.map((chunk) => {
    const lines = wrapLines(chunk.slice(0, 240));
    const words = chunk.split(/\s+/).length;
    const durationSeconds = Math.min(8, Math.max(2.5, Math.round((words / WORDS_PER_SECOND + 1) * 10) / 10));
    return { lines: lines.slice(0, 8), durationSeconds };
  });
}

export function validateScript(script: unknown): string {
  if (typeof script !== "string" || script.trim().length < 3) {
    throw new HttpError(400, "INVALID_SCRIPT", "Write a script of at least a few words");
  }
  if (script.length > MAX_SCRIPT_CHARACTERS) {
    throw new HttpError(400, "SCRIPT_TOO_LONG", `Scripts are limited to ${MAX_SCRIPT_CHARACTERS} characters`);
  }
  return script;
}

export function buildFilterGraph(
  scenes: ScriptScene[],
  style: ScriptStyle,
  fontFile: string,
  textFiles: string[]
): string {
  const palette = SCRIPT_STYLES[style];
  const parts = scenes.map((scene, index) => {
    const d = scene.durationSeconds;
    const fade = Math.min(0.5, d / 4);
    return (
      `color=c=${palette.colors[index % 2]}:s=${WIDTH}x${HEIGHT}:r=30:d=${d},` +
      `drawtext=fontfile='${escapeFilterPath(fontFile)}':textfile='${escapeFilterPath(textFiles[index]!)}':` +
      `fontcolor=${palette.text}:fontsize=54:line_spacing=16:x=(w-text_w)/2:y=(h-text_h)/2,` +
      `fade=t=in:st=0:d=${fade},fade=t=out:st=${(d - fade).toFixed(2)}:d=${fade},format=yuv420p[v${index}]`
    );
  });
  const inputs = scenes.map((_, index) => `[v${index}]`).join("");
  return `${parts.join(";")};${inputs}concat=n=${scenes.length}:v=1:a=0[v]`;
}

function runFfmpeg(args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-hide_banner", "-nostats", "-loglevel", "error", ...args], {
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg exited with code ${String(code)}: ${stderr.trim()}`));
    });
  });
}

export async function generateScriptVideo(
  userId: string,
  projectId: string,
  scriptInput: unknown,
  styleInput: unknown
): Promise<Record<string, unknown>> {
  const script = validateScript(scriptInput);
  const style: ScriptStyle =
    typeof styleInput === "string" && styleInput in SCRIPT_STYLES ? (styleInput as ScriptStyle) : "midnight";
  const scope = await getAuthorizedProjectScope(userId, projectId, "edit");
  const scenes = planScenes(script).filter((scene) => scene.lines.length > 0);
  if (scenes.length === 0) {
    throw new HttpError(400, "INVALID_SCRIPT", "The script has no usable text");
  }
  const total = scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0);
  if (scenes.length > MAX_SCENES || total > MAX_TOTAL_SECONDS) {
    throw new HttpError(
      400,
      "SCRIPT_TOO_LONG",
      `Scripts are limited to ${MAX_SCENES} scenes and ${MAX_TOTAL_SECONDS} seconds`
    );
  }

  const fontFile = await findFontFile();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "clipflow-script-"));
  const storageKey = `${randomUUID()}.mp4`;
  const outputPath = path.resolve("uploads", storageKey);
  try {
    const textFiles: string[] = [];
    for (const [index, scene] of scenes.entries()) {
      const file = path.join(workDir, `scene-${index}.txt`);
      await fs.writeFile(file, scene.lines.join("\n"), "utf8");
      textFiles.push(file);
    }
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await runFfmpeg(
      [
        "-filter_complex", buildFilterGraph(scenes, style, fontFile, textFiles),
        "-f", "lavfi", "-t", total.toFixed(2), "-i", "anullsrc=r=44100:cl=stereo",
        "-map", "[v]", "-map", "0:a:0",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-c:a", "aac", "-shortest", "-movflags", "+faststart", "-y", outputPath,
      ],
      180_000
    );
    const metadata = await probeMediaFile(outputPath);
    const stat = await fs.stat(outputPath);
    return await createMediaAsset(
      {
        userId,
        workspaceId: scope.workspaceId,
        projectId,
        originalFilename: `script-video-${SCRIPT_STYLES[style].name.toLowerCase()}.mp4`,
        storageKey,
        mimeType: "video/mp4",
        sizeBytes: stat.size,
        mediaKind: "video",
      },
      metadata
    );
  } catch (error) {
    await fs.rm(outputPath, { force: true });
    throw error;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
}
