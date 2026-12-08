import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createOpenAiMediaProvider,
  MediaGenerationProviderError,
} from "../ai/openAiMediaProvider.js";
import { env } from "../config/env.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getProjectMediaAsset } from "./mediaAssetService.js";

export interface FaceFocusResult {
  focusX: number;
  detected: boolean;
  source: "vision" | "center";
}

function extractFrame(input: string, output: string, start: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-nostats", "-loglevel", "error",
      "-ss", String(start),
      "-i", input,
      "-frames:v", "1",
      "-vf", "scale=1024:-2",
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
      else reject(new Error(`Could not sample the video frame: ${stderr.trim()}`));
    });
  });
}

export async function detectProjectFaceFocus(
  userId: string,
  projectId: string,
  assetId: string,
  startInput: unknown
): Promise<FaceFocusResult> {
  if (
    typeof startInput !== "number" ||
    !Number.isFinite(startInput) ||
    startInput < 0 ||
    startInput > 86400
  ) {
    throw new HttpError(
      400,
      "INVALID_FACE_SAMPLE",
      "Face sample start must be between 0 and 86400 seconds"
    );
  }
  const asset = await getProjectMediaAsset(userId, projectId, assetId);
  if (!asset || !asset.mimeType.startsWith("video/")) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "Video asset not found");
  }
  if (!env.mediaGeneration.enabled) {
    return { focusX: 0.5, detected: false, source: "center" };
  }

  if (
    path.basename(asset.storageKey) !== asset.storageKey ||
    !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i.test(asset.storageKey)
  ) {
    throw new Error("Stored video key is invalid");
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "clipflow-face-"));
  try {
    const framePath = path.join(directory, "frame.jpg");
    const sourcePath = path.resolve("uploads", asset.storageKey);
    await extractFrame(sourcePath, framePath, startInput);
    const frame = await fs.readFile(framePath);
    try {
      const focusX = await createOpenAiMediaProvider().detectFaceFocus(
        frame,
        "image/jpeg"
      );
      return focusX === null
        ? { focusX: 0.5, detected: false, source: "center" }
        : { focusX, detected: true, source: "vision" };
    } catch (error) {
      if (error instanceof MediaGenerationProviderError) {
        throw new HttpError(502, "FACE_DETECTION_FAILED", error.message);
      }
      throw error;
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}
