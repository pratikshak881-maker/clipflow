import ffmpeg from "fluent-ffmpeg";
import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { WorkspaceRole } from "./authorizationService.js";
import {
  assertStorageCapacity,
  logAccountActivity,
} from "./accountService.js";

export interface MediaUploadInput {
  userId: string;
  workspaceId: string;
  projectId: string;
  originalFilename: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  mediaKind: "video" | "audio" | "image";
}

interface ProbeMetadata {
  format: {
    duration?: number;
    size?: number;
    format_name?: string;
  };
  streams: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    avg_frame_rate?: string;
  }>;
}

export function probeMediaFile(absolutePath: string): Promise<ProbeMetadata> {
  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(absolutePath, (error, metadata) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(metadata as ProbeMetadata);
    });
  });
}

function assertUploadPermission(
  client: PoolClient,
  userId: string,
  workspaceId: string,
  projectId: string
): Promise<{ role: WorkspaceRole }> {
  return client
    .query<{ role: WorkspaceRole }>(
      `SELECT CASE
                WHEN wm.role IN ('owner', 'admin') THEN wm.role
                ELSE COALESCE(pm.role, wm.role)
              END AS role
       FROM workspace_members AS wm
       JOIN projects AS p
         ON p.workspace_id = wm.workspace_id
       LEFT JOIN project_members AS pm
         ON pm.workspace_id = p.workspace_id
        AND pm.project_id = p.id
        AND pm.user_id = wm.user_id
       WHERE wm.workspace_id = $1
         AND p.id = $2
         AND wm.user_id = $3
         AND p.status = 'active'
       FOR SHARE OF wm, p`,
      [workspaceId, projectId, userId]
    )
    .then((result) => {
      const membership = result.rows[0];
      if (!membership) {
        throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
      }
      if (membership.role === "viewer") {
        throw new HttpError(
          403,
          "PROJECT_PERMISSION_DENIED",
          "Insufficient project permissions"
        );
      }
      return membership;
    });
}

function parseFrameRate(value: string | undefined): number | null {
  if (!value) return null;
  const [numeratorText, denominatorText] = value.split("/");
  const numerator = Number(numeratorText);
  const denominator = Number(denominatorText ?? "1");
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator === 0
  ) {
    return null;
  }
  return numerator / denominator;
}

export async function createMediaAsset(
  input: MediaUploadInput,
  metadata: ProbeMetadata
): Promise<Record<string, unknown>> {
  const expectedStream =
    input.mediaKind === "image" ? "video" : input.mediaKind;
  const stream = metadata.streams.find(
    (candidate) => candidate.codec_type === expectedStream
  );
  if (!stream) {
    throw new HttpError(
      400,
      "MEDIA_VALIDATION_FAILED",
      `The uploaded file does not contain a ${expectedStream} stream`
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await assertUploadPermission(
      client,
      input.userId,
      input.workspaceId,
      input.projectId
    );
    await assertStorageCapacity(client, input.userId, input.sizeBytes);
    const result = await client.query(
      `INSERT INTO media_assets
         (workspace_id, project_id, uploaded_by, original_filename,
          storage_key, mime_type, size_bytes, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'ready')
       RETURNING id, workspace_id, project_id, original_filename,
                 storage_key, mime_type, size_bytes, status, created_at`,
      [
        input.workspaceId,
        input.projectId,
        input.userId,
        input.originalFilename.slice(0, 255),
        input.storageKey,
        input.mimeType,
        input.sizeBytes,
      ]
    );
    const asset = result.rows[0];
    if (!asset) throw new Error("Media asset creation returned no row");
    await logAccountActivity(client, input.userId, "media", "Added media to a project", {
      assetId: asset.id,
      filename: input.originalFilename,
      sizeBytes: input.sizeBytes,
    });

    if (input.mediaKind === "video") {
      const videoStream = metadata.streams.find(
        (candidate) => candidate.codec_type === "video"
      );
      const audioStream = metadata.streams.find(
        (candidate) => candidate.codec_type === "audio"
      );
      await client.query(
        `INSERT INTO video_metadata
           (media_asset_id, duration_seconds, width, height, frame_rate,
            video_codec, audio_codec, has_audio, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [
          asset.id,
          metadata.format.duration ?? null,
          videoStream?.width ?? null,
          videoStream?.height ?? null,
          parseFrameRate(videoStream?.avg_frame_rate),
          videoStream?.codec_name ?? null,
          audioStream?.codec_name ?? null,
          Boolean(audioStream),
          JSON.stringify({
            format: metadata.format.format_name ?? null,
          }),
        ]
      );
    }

    await client.query("COMMIT");
    return asset;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listProjectMedia(
  userId: string,
  projectId: string
): Promise<Record<string, unknown>[]> {
  const result = await pool.query(
    `SELECT ma.id, ma.original_filename, ma.storage_key, ma.mime_type,
            ma.size_bytes, ma.status, ma.created_at,
            vm.duration_seconds, vm.width, vm.height, vm.frame_rate
     FROM projects AS p
     JOIN workspace_members AS wm
       ON wm.workspace_id = p.workspace_id
      AND wm.user_id = $2
     JOIN media_assets AS ma
       ON ma.workspace_id = p.workspace_id
      AND ma.project_id = p.id
     LEFT JOIN video_metadata AS vm
       ON vm.media_asset_id = ma.id
     WHERE p.id = $1
       AND p.status != 'deleted'
       AND ma.status != 'deleted'
     ORDER BY ma.created_at DESC, ma.id`,
    [projectId, userId]
  );
  if (result.rowCount === 0) {
    const project = await pool.query(
      `SELECT 1
       FROM projects AS p
       JOIN workspace_members AS wm
         ON wm.workspace_id = p.workspace_id
        AND wm.user_id = $2
       WHERE p.id = $1 AND p.status != 'deleted'`,
      [projectId, userId]
    );
    if (project.rowCount === 0) {
      throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
    }
  }
  return result.rows;
}

export async function getProjectMediaAsset(
  userId: string,
  projectId: string,
  assetId: string
): Promise<{ storageKey: string; mimeType: string } | undefined> {
  const result = await pool.query<{
    storage_key: string;
    mime_type: string;
  }>(
    `SELECT ma.storage_key, ma.mime_type
     FROM media_assets AS ma
     JOIN projects AS p
       ON p.workspace_id = ma.workspace_id
      AND p.id = ma.project_id
     JOIN workspace_members AS wm
       ON wm.workspace_id = p.workspace_id
      AND wm.user_id = $3
     WHERE p.id = $1
       AND ma.id = $2
       AND p.status != 'deleted'
       AND ma.status = 'ready'`,
    [projectId, assetId, userId]
  );
  const asset = result.rows[0];
  return asset
    ? { storageKey: asset.storage_key, mimeType: asset.mime_type }
    : undefined;
}
