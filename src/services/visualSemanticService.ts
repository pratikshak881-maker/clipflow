import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createOpenAiMediaProvider,
  MediaGenerationProviderError,
} from "../ai/openAiMediaProvider.js";
import { env } from "../config/env.js";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getAuthorizedProjectScope } from "./authorizationService.js";
import { analyzeMediaFile } from "./mediaAnalysisService.js";
import { getProjectMediaAsset } from "./mediaAssetService.js";
import { mediaPath } from "./transcriptionService.js";

export interface SemanticSegment {
  start: number;
  end: number;
  description: string;
  embedding: number[];
  source: "visual";
}

const maximumFrames = 12;

function extractFrame(input: string, output: string, start: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-nostats", "-loglevel", "error",
      "-ss", String(start),
      "-i", input,
      "-frames:v", "1",
      "-vf", "scale=1280:-2",
      "-q:v", "3",
      "-y", output,
    ], { windowsHide: true });
    const timer = setTimeout(() => child.kill(), 30_000);
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Could not sample a semantic frame: ${stderr.trim()}`));
    });
  });
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length !== right.length || left.length === 0) return 0;
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index]! * right[index]!;
    leftMagnitude += left[index]! ** 2;
    rightMagnitude += right[index]! ** 2;
  }
  const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);
  return denominator > 0 ? dot / denominator : 0;
}

export async function buildVisualSemantics(
  userId: string,
  projectId: string,
  assetId: string
): Promise<SemanticSegment[]> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "edit");
  const asset = await getProjectMediaAsset(userId, projectId, assetId);
  if (!asset || !asset.mimeType.startsWith("video/")) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Video asset not found");
  }
  if (!env.mediaGeneration.enabled) {
    throw new HttpError(
      503,
      "AI_MEDIA_NOT_CONFIGURED",
      "Visual understanding requires AI_MEDIA_API_KEY or OPENAI_API_KEY."
    );
  }
  const inputPath = mediaPath(asset.storageKey);
  const analysis = await analyzeMediaFile(inputPath, true);
  const sceneCandidates = analysis.scenes
    .filter((scene) => scene.end > scene.start)
    .slice(0, maximumFrames);
  if (sceneCandidates.length === 0 && analysis.durationSeconds > 0) {
    sceneCandidates.push({ start: 0, end: analysis.durationSeconds });
  }
  const provider = createOpenAiMediaProvider();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "clipflow-semantics-"));
  try {
    const segments: SemanticSegment[] = [];
    for (const [index, scene] of sceneCandidates.entries()) {
      const sampleAt = scene.start + Math.max(0.1, (scene.end - scene.start) / 2);
      const framePath = path.join(directory, `frame-${index}.jpg`);
      await extractFrame(inputPath, framePath, sampleAt);
      const frame = await fs.readFile(framePath);
      try {
        const description = await provider.describeImage(frame, "image/jpeg");
        const embedding = await provider.embedText(description);
        segments.push({
          start: Math.round(scene.start * 100) / 100,
          end: Math.round(scene.end * 100) / 100,
          description,
          embedding,
          source: "visual",
        });
      } catch (error) {
        if (error instanceof MediaGenerationProviderError) {
          throw new HttpError(502, "VISUAL_ANALYSIS_FAILED", error.message);
        }
        throw error;
      }
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `DELETE FROM media_semantic_segments
         WHERE workspace_id = $1 AND project_id = $2 AND media_asset_id = $3`,
        [scope.workspaceId, projectId, assetId]
      );
      for (const segment of segments) {
        await client.query(
          `INSERT INTO media_semantic_segments
             (workspace_id, project_id, media_asset_id, start_seconds, end_seconds,
              content, embedding, provider_model)
           VALUES ($1, $2, $3, $4, $5, $6, $7::double precision[], $8)`,
          [
            scope.workspaceId,
            projectId,
            assetId,
            segment.start,
            segment.end,
            segment.description,
            segment.embedding,
            env.mediaGeneration.embeddingModel,
          ]
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    return segments;
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

export async function embedSearchQuery(text: string): Promise<number[] | null> {
  if (!env.mediaGeneration.enabled) return null;
  try {
    return await createOpenAiMediaProvider().embedText(text);
  } catch (error) {
    if (error instanceof MediaGenerationProviderError) {
      throw new HttpError(502, "SEMANTIC_SEARCH_FAILED", error.message);
    }
    throw error;
  }
}
