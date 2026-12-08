import ffmpeg from "fluent-ffmpeg";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TranscriptionResult } from "../ai/groqTranscriptionProvider.js";
import {
  createGroqTranscriptionProvider,
  TranscriptionProviderError,
} from "../ai/groqTranscriptionProvider.js";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getAuthorizedProjectScope } from "./authorizationService.js";
import { getProjectMediaAsset } from "./mediaAssetService.js";

const maximumTranscriptionBytes = 25 * 1024 * 1024;
const maximumSourceBytes = 500 * 1024 * 1024;
const allowedStorageKey =
  /^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm|mp3|m4a|wav|ogg|flac|aac)$/i;

export interface SpeechTranscriber {
  transcribe(
    audio: Uint8Array,
    filename: string,
    mimeType: string
  ): Promise<TranscriptionResult>;
}

interface SaveCaptionInput {
  workspaceId: string;
  projectId: string;
  assetId: string;
  userId: string;
  transcription: TranscriptionResult;
}

export interface TranscriptionServiceDependencies {
  authorizeProjectScope?: typeof getAuthorizedProjectScope;
  getProjectMediaAsset?: typeof getProjectMediaAsset;
  transcriberFactory?: () => SpeechTranscriber;
  saveCaption?: (input: SaveCaptionInput) => Promise<{ id: string; createdAt: Date }>;
}

export function mediaPath(storageKey: string): string {
  if (path.basename(storageKey) !== storageKey || !allowedStorageKey.test(storageKey)) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
  }
  return path.resolve("uploads", storageKey);
}

async function saveCaption(
  input: SaveCaptionInput
): Promise<{ id: string; createdAt: Date }> {
  const saved = await pool.query<{ id: string; created_at: Date }>(
    `INSERT INTO captions
       (workspace_id, project_id, media_asset_id, language, source, content, created_by)
     SELECT $1, $2, $3, 'und', $4, $5::jsonb, $6
     WHERE EXISTS (
       SELECT 1
       FROM projects AS p
       JOIN workspace_members AS wm
         ON wm.workspace_id = p.workspace_id AND wm.user_id = $6
       LEFT JOIN project_members AS pm
         ON pm.workspace_id = p.workspace_id
        AND pm.project_id = p.id AND pm.user_id = $6
       JOIN media_assets AS ma
         ON ma.workspace_id = p.workspace_id AND ma.project_id = p.id
       WHERE p.workspace_id = $1 AND p.id = $2 AND p.status = 'active'
         AND ma.id = $3 AND ma.status = 'ready'
         AND CASE
           WHEN wm.role IN ('owner', 'admin') THEN wm.role
           ELSE COALESCE(pm.role, wm.role)
         END IN ('owner', 'admin', 'editor')
     )
     RETURNING id, created_at`,
    [
      input.workspaceId,
      input.projectId,
      input.assetId,
      `groq-whisper-${input.transcription.model}`,
      JSON.stringify({
        text: input.transcription.text,
        segments: input.transcription.segments,
        model: input.transcription.model,
      }),
      input.userId,
    ]
  );
  const caption = saved.rows[0];
  if (!caption) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
  }
  return { id: caption.id, createdAt: caption.created_at };
}

export interface SavedCaption {
  id: string;
  projectId: string;
  mediaAssetId: string;
  text: string;
  segments: { start: number; end: number; text: string }[];
  model: string;
  createdAt: string;
}

export interface CaptionRow {
  id: string;
  project_id: string;
  media_asset_id: string;
  content: unknown;
  created_at: Date;
}

export function toSavedCaption(row: CaptionRow): SavedCaption | null {
  const content = row.content as {
    text?: unknown;
    segments?: unknown;
    model?: unknown;
  } | null;
  if (!content || !Array.isArray(content.segments)) return null;
  const segments = content.segments.filter(
    (segment): segment is { start: number; end: number; text: string } =>
      typeof segment === "object" &&
      segment !== null &&
      Number.isFinite((segment as { start: unknown }).start) &&
      Number.isFinite((segment as { end: unknown }).end) &&
      typeof (segment as { text: unknown }).text === "string"
  );
  return {
    id: row.id,
    projectId: row.project_id,
    mediaAssetId: row.media_asset_id,
    text: typeof content.text === "string" ? content.text : segments.map((s) => s.text).join(" "),
    segments,
    model: typeof content.model === "string" ? content.model : "unknown",
    createdAt: row.created_at.toISOString(),
  };
}

// Latest saved transcript per media asset, so captions survive reloads and new sessions.
export async function listProjectCaptions(
  userId: string,
  projectId: string,
  dependencies: Pick<TranscriptionServiceDependencies, "authorizeProjectScope"> & {
    query?: (sql: string, params: unknown[]) => Promise<{ rows: CaptionRow[] }>;
  } = {}
): Promise<SavedCaption[]> {
  const authorize = dependencies.authorizeProjectScope ?? getAuthorizedProjectScope;
  const scope = await authorize(userId, projectId, "read");
  const run =
    dependencies.query ??
    ((sql: string, params: unknown[]) => pool.query<CaptionRow>(sql, params));
  const result = await run(
    `SELECT DISTINCT ON (c.media_asset_id)
            c.id, c.project_id, c.media_asset_id, c.content, c.created_at
     FROM captions c
     JOIN media_assets m
       ON m.workspace_id = c.workspace_id AND m.project_id = c.project_id
      AND m.id = c.media_asset_id AND m.status = 'ready'
     WHERE c.workspace_id = $1 AND c.project_id = $2
     ORDER BY c.media_asset_id, c.created_at DESC, c.id DESC`,
    [scope.workspaceId, projectId]
  );
  return result.rows
    .map(toSavedCaption)
    .filter((caption): caption is SavedCaption => caption !== null);
}

function extractCompressedAudio(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const command = ffmpeg(inputPath)
      .noVideo()
      .audioCodec("libmp3lame")
      .audioChannels(1)
      .audioFrequency(16000)
      .audioBitrate("48k")
      .format("mp3");
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      command.kill("SIGKILL");
    }, 5 * 60 * 1000);
    command
      .on("error", () => {
        clearTimeout(timeout);
        reject(
          timedOut
            ? new HttpError(
                504,
                "AUDIO_EXTRACTION_TIMEOUT",
                "Audio extraction exceeded the processing time limit"
              )
            : new HttpError(
                422,
                "AUDIO_EXTRACTION_FAILED",
                "Audio could not be extracted from this media"
              )
        );
      })
      .on("end", () => {
        clearTimeout(timeout);
        resolve();
      })
      .save(outputPath);
  });
}

async function removeTemporaryDirectory(directory: string): Promise<void> {
  try {
    await fs.rm(directory, { recursive: true, force: true });
  } catch {
    throw new Error("Temporary transcription audio could not be cleaned up");
  }
}

export async function transcribeProjectMedia(
  userId: string,
  projectId: string,
  assetId: string,
  dependencies: TranscriptionServiceDependencies = {}
): Promise<Record<string, unknown>> {
  const authorize = dependencies.authorizeProjectScope ?? getAuthorizedProjectScope;
  const findAsset = dependencies.getProjectMediaAsset ?? getProjectMediaAsset;
  const transcriberFactory =
    dependencies.transcriberFactory ?? createGroqTranscriptionProvider;
  const persistCaption = dependencies.saveCaption ?? saveCaption;
  const scope = await authorize(userId, projectId, "edit");
  const asset = await findAsset(userId, projectId, assetId);
  if (!asset) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
  }
  if (!asset.mimeType.startsWith("audio/") && !asset.mimeType.startsWith("video/")) {
    throw new HttpError(
      415,
      "MEDIA_TYPE_NOT_SUPPORTED",
      "Only audio and video assets can be transcribed"
    );
  }

  const inputPath = mediaPath(asset.storageKey);
  let inputStat;
  try {
    inputStat = await fs.stat(inputPath);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      throw new HttpError(404, "MEDIA_NOT_FOUND", "Media file not found");
    }
    throw error;
  }
  if (!inputStat.isFile()) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Media file not found");
  }
  if (inputStat.size > maximumSourceBytes) {
    throw new HttpError(
      413,
      "MEDIA_FILE_TOO_LARGE",
      "Media exceeds the 500 MB transcription input limit"
    );
  }

  const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "clipflow-transcription-")
  );
  const audioPath = path.join(temporaryDirectory, `${randomUUID()}.mp3`);
  try {
    await extractCompressedAudio(inputPath, audioPath);
    const audioStat = await fs.stat(audioPath);
    if (!audioStat.isFile() || audioStat.size === 0) {
      throw new HttpError(422, "AUDIO_EXTRACTION_FAILED", "No audio stream was found");
    }
    if (audioStat.size > maximumTranscriptionBytes) {
      throw new HttpError(
        413,
        "TRANSCRIPTION_FILE_TOO_LARGE",
        "Compressed audio exceeds the provider's 25 MB limit"
      );
    }

    let transcriber: SpeechTranscriber;
    try {
      transcriber = transcriberFactory();
    } catch (error) {
      if (error instanceof TranscriptionProviderError) {
        throw new HttpError(503, "TRANSCRIPTION_UNAVAILABLE", error.message);
      }
      throw error;
    }

    let transcription: TranscriptionResult;
    try {
      transcription = await transcriber.transcribe(
        await fs.readFile(audioPath),
        "transcription.mp3",
        "audio/mpeg"
      );
    } catch (error) {
      if (error instanceof TranscriptionProviderError) {
        throw new HttpError(502, "TRANSCRIPTION_FAILED", error.message);
      }
      throw error;
    }

    if (!transcription.text.trim() && transcription.segments.length === 0) {
      throw new HttpError(
        422,
        "TRANSCRIPT_EMPTY",
        "No speech was detected in this media"
      );
    }

    const segmentTextLength = transcription.segments.reduce(
      (total, segment) => total + segment.text.length,
      0
    );
    if (
      transcription.text.length > 1_000_000 ||
      segmentTextLength > 1_000_000 ||
      transcription.segments.length > 10_000 ||
      transcription.segments.some(
        (segment) =>
          segment.start < 0 ||
          segment.end < segment.start ||
          segment.end > 14_400 ||
          segment.text.length > 4000
      )
    ) {
      throw new HttpError(
        413,
        "TRANSCRIPTION_TOO_LARGE",
        "The generated transcript exceeds the supported size"
      );
    }

    await authorize(userId, projectId, "edit");
    const caption = await persistCaption({
      workspaceId: scope.workspaceId,
      projectId,
      assetId,
      userId,
      transcription,
    });

    return {
      id: caption.id,
      projectId,
      mediaAssetId: assetId,
      text: transcription.text,
      segments: transcription.segments,
      model: transcription.model,
      createdAt: caption.createdAt.toISOString(),
    };
  } finally {
    await removeTemporaryDirectory(temporaryDirectory);
  }
}
