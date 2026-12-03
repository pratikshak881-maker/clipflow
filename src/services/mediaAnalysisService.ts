import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import type { TranscriptionSegment } from "../ai/groqTranscriptionProvider.js";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { analyzeTranscript, type TranscriptInsights } from "./transcriptInsights.js";
import { getAuthorizedProjectScope } from "./authorizationService.js";
import { getProjectMediaAsset } from "./mediaAssetService.js";
import { mediaPath } from "./transcriptionService.js";

export interface SilenceRange {
  start: number;
  end: number;
  duration: number;
}

export interface MediaAnalysis {
  durationSeconds: number;
  silences: SilenceRange[];
  sceneChanges: number[];
  scenes: Array<{ start: number; end: number }>;
}

const analysisTimeoutMs = 5 * 60 * 1000;

export function parseDuration(output: string): number {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(output);
  if (!match) return 0;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function parseSilences(output: string, durationSeconds: number): SilenceRange[] {
  const silences: SilenceRange[] = [];
  let openStart: number | null = null;
  for (const line of output.split(/\r?\n/)) {
    const start = /silence_start:\s*(-?\d+(?:\.\d+)?)/.exec(line);
    if (start) {
      openStart = Math.max(0, Number(start[1]));
      continue;
    }
    const end = /silence_end:\s*(-?\d+(?:\.\d+)?)/.exec(line);
    if (end && openStart !== null) {
      const endTime = Number(end[1]);
      silences.push({ start: openStart, end: endTime, duration: endTime - openStart });
      openStart = null;
    }
  }
  // Silence that runs to the end of the file has no silence_end line.
  if (openStart !== null && durationSeconds > openStart) {
    silences.push({
      start: openStart,
      end: durationSeconds,
      duration: durationSeconds - openStart,
    });
  }
  return silences;
}

export function parseSceneChanges(output: string): number[] {
  const times: number[] = [];
  for (const match of output.matchAll(/pts_time:(\d+(?:\.\d+)?)/g)) {
    times.push(Number(match[1]));
  }
  return [...new Set(times)].sort((a, b) => a - b);
}

export function buildScenes(
  changes: number[],
  durationSeconds: number
): Array<{ start: number; end: number }> {
  const boundaries = [0, ...changes.filter((t) => t > 0 && t < durationSeconds), durationSeconds];
  const scenes: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    if (boundaries[index + 1]! > boundaries[index]!) {
      scenes.push({ start: boundaries[index]!, end: boundaries[index + 1]! });
    }
  }
  return scenes;
}

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", ["-hide_banner", "-nostats", ...args], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let output = "";
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const timeout = setTimeout(() => child.kill("SIGKILL"), analysisTimeoutMs);
    child.on("error", () => {
      clearTimeout(timeout);
      reject(new HttpError(500, "ANALYSIS_UNAVAILABLE", "Media analysis tools are unavailable"));
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve(output);
      else reject(new HttpError(422, "ANALYSIS_FAILED", "Media could not be analyzed"));
    });
  });
}

export async function analyzeMediaFile(
  inputPath: string,
  hasVideo: boolean,
  options: { noiseDb?: number; minimumSilence?: number; sceneThreshold?: number } = {}
): Promise<MediaAnalysis> {
  const noiseDb = options.noiseDb ?? -35;
  const minimumSilence = options.minimumSilence ?? 0.5;
  const sceneThreshold = options.sceneThreshold ?? 0.3;

  const silenceOutput = await runFfmpeg([
    "-i", inputPath, "-vn",
    "-af", `silencedetect=noise=${noiseDb}dB:d=${minimumSilence}`,
    "-f", "null", "-",
  ]);
  const durationSeconds = parseDuration(silenceOutput);
  const silences = parseSilences(silenceOutput, durationSeconds);

  let sceneChanges: number[] = [];
  if (hasVideo) {
    const sceneOutput = await runFfmpeg([
      "-i", inputPath, "-an",
      "-vf", `select='gt(scene,${sceneThreshold})',showinfo`,
      "-f", "null", "-",
    ]);
    sceneChanges = parseSceneChanges(sceneOutput);
  }
  return {
    durationSeconds,
    silences,
    sceneChanges,
    scenes: buildScenes(sceneChanges, durationSeconds),
  };
}

const contextAnalysisCache = new Map<string, MediaAnalysis | null>();
const maximumContextRanges = 40;

// Best-effort: an analysis failure must never block the assistant.
export async function getAnalysisContext(
  assets: Array<Record<string, unknown>>
): Promise<Record<string, unknown>[]> {
  const results: Record<string, unknown>[] = [];
  for (const asset of assets.slice(0, 3)) {
    if (
      typeof asset.id !== "string" ||
      typeof asset.storage_key !== "string" ||
      typeof asset.mime_type !== "string" ||
      asset.status !== "ready" ||
      !(asset.mime_type.startsWith("video/") || asset.mime_type.startsWith("audio/"))
    ) {
      continue;
    }
    const cacheKey = `${asset.id}:${asset.storage_key}`;
    let analysis = contextAnalysisCache.get(cacheKey);
    if (analysis === undefined) {
      try {
        analysis = await analyzeMediaFile(
          mediaPath(asset.storage_key),
          asset.mime_type.startsWith("video/")
        );
      } catch {
        analysis = null;
      }
      contextAnalysisCache.set(cacheKey, analysis);
    }
    if (!analysis) continue;
    const round = (value: number) => Math.round(value * 100) / 100;
    results.push({
      mediaAssetId: asset.id,
      durationSeconds: round(analysis.durationSeconds),
      silences: analysis.silences
        .slice(0, maximumContextRanges)
        .map((s) => ({ start: round(s.start), end: round(s.end) })),
      scenes: analysis.scenes
        .slice(0, maximumContextRanges)
        .map((s) => ({ start: round(s.start), end: round(s.end) })),
    });
  }
  return results;
}

export async function getProjectTranscriptInsights(
  userId: string,
  projectId: string,
  assetId: string,
  options: { maximumSeconds?: number; count?: number } = {}
): Promise<TranscriptInsights> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const asset = await getProjectMediaAsset(userId, projectId, assetId);
  if (!asset) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
  }
  const result = await pool.query<{ content: { segments?: unknown } }>(
    `SELECT content FROM captions
     WHERE workspace_id = $1 AND project_id = $2 AND media_asset_id = $3
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [scope.workspaceId, projectId, assetId]
  );
  const content = result.rows[0]?.content;
  if (!content) {
    throw new HttpError(404, "TRANSCRIPT_NOT_FOUND", "Transcribe this media before requesting insights");
  }
  const segments = Array.isArray(content.segments)
    ? content.segments.filter(
        (s): s is TranscriptionSegment =>
          typeof s === "object" &&
          s !== null &&
          typeof (s as TranscriptionSegment).start === "number" &&
          typeof (s as TranscriptionSegment).end === "number" &&
          typeof (s as TranscriptionSegment).text === "string"
      )
    : [];
  return analyzeTranscript(segments, options);
}

export async function analyzeProjectMedia(
  userId: string,
  projectId: string,
  assetId: string
): Promise<MediaAnalysis> {
  await getAuthorizedProjectScope(userId, projectId, "read");
  const asset = await getProjectMediaAsset(userId, projectId, assetId);
  if (!asset) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
  }
  const isVideo = asset.mimeType.startsWith("video/");
  if (!isVideo && !asset.mimeType.startsWith("audio/")) {
    throw new HttpError(415, "MEDIA_TYPE_NOT_SUPPORTED", "Only audio and video assets can be analyzed");
  }
  const inputPath = mediaPath(asset.storageKey);
  try {
    const stat = await fs.stat(inputPath);
    if (!stat.isFile()) throw new Error("not a file");
  } catch {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Media file not found");
  }
  return analyzeMediaFile(inputPath, isVideo);
}
