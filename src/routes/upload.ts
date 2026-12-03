import { randomUUID } from "node:crypto";
import express from "express";
import type { Request, Response } from "express";
import fs from "node:fs";
import { promises as fsPromises } from "node:fs";
import multer from "multer";
import path from "node:path";

import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import { createUploadJob } from "../services/jobService.js";
import {
  isUuid,
  requireProjectPermission,
} from "../services/authorizationService.js";
import { getVideoInfo } from "../services/videoService.js";
import { logger } from "../utils/logger.js";

const router = express.Router();
const uploadFolder = path.resolve("uploads");
fs.mkdirSync(uploadFolder, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, uploadFolder);
  },
  filename: (_req, file, callback) => {
    callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024,
    files: 1,
    fields: 0,
    parts: 1,
  },
  fileFilter: (_req, file, callback) => {
    const allowedTypes: Record<string, string[]> = {
      ".mp4": ["video/mp4"],
      ".mov": ["video/quicktime"],
      ".mkv": ["video/x-matroska", "video/mkv"],
      ".webm": ["video/webm"],
    };
    const extension = path.extname(file.originalname).toLowerCase();
    const allowedMimeTypes = allowedTypes[extension];
    if (allowedMimeTypes?.includes(file.mimetype)) {
      callback(null, true);
    } else {
      callback(new Error("Invalid video extension or MIME type"));
    }
  },
});

router.use(authenticate);

function requireUploadScope(req: Request): {
  userId: string;
  workspaceId: string;
  projectId: string;
} {
  const user = req.authUser;
  const workspaceId = req.query.workspaceId;
  const projectId = req.query.projectId;
  if (!user) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
  }
  if (!isUuid(workspaceId) || !isUuid(projectId)) {
    throw new HttpError(
      400,
      "INVALID_PROJECT_SCOPE",
      "Valid workspaceId and projectId query parameters are required"
    );
  }
  return { userId: user.id, workspaceId, projectId };
}

async function removeIncompleteUpload(filePath: string): Promise<void> {
  try {
    await fsPromises.unlink(filePath);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return;
    }
    logger.error("incomplete_upload_cleanup_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

router.post("/", async (req: Request, res: Response, next) => {
  let scope: ReturnType<typeof requireUploadScope>;
  try {
    scope = requireUploadScope(req);
    await requireProjectPermission(
      scope.userId,
      scope.workspaceId,
      scope.projectId,
      "edit"
    );
    await fsPromises.mkdir(uploadFolder, { recursive: true });
  } catch (error) {
    next(error);
    return;
  }

  upload.single("video")(req, res, async (uploadError) => {
    if (uploadError) {
      if (req.file) {
        await removeIncompleteUpload(req.file.path);
      }
      const isSizeError =
        uploadError instanceof multer.MulterError &&
        uploadError.code === "LIMIT_FILE_SIZE";
      next(
        new HttpError(
          isSizeError ? 413 : 400,
          isSizeError ? "UPLOAD_TOO_LARGE" : "UPLOAD_REJECTED",
          isSizeError
            ? "Video exceeds the 500 MB upload limit"
            : uploadError.message
        )
      );
      return;
    }

    if (!req.file) {
      next(
        new HttpError(
          400,
          "VIDEO_REQUIRED",
          "Please upload a video using the field name 'video'"
        )
      );
      return;
    }

    let videoInfo: Awaited<ReturnType<typeof getVideoInfo>>;
    try {
      videoInfo = await getVideoInfo(req.file.filename);
      if (!videoInfo.video) {
        throw new Error("Uploaded file does not contain a video stream");
      }
    } catch (error) {
      await removeIncompleteUpload(req.file.path);
      logger.error("video_upload_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      next(
        new HttpError(
          400,
          "VIDEO_VALIDATION_FAILED",
          "Video validation or upload processing failed"
        )
      );
      return;
    }

    try {
      const job = await createUploadJob({
        filename: req.file.filename,
        originalFilename: req.file.originalname.slice(0, 255),
        mimeType: req.file.mimetype,
        sizeBytes: req.file.size,
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        userId: scope.userId,
      });

      res.status(201).json({
        success: true,
        message: "Video validated and uploaded successfully!",
        filename: req.file.filename,
        size: req.file.size,
        videoInfo: {
          duration: videoInfo.duration,
          format: videoInfo.format,
        },
        job,
      });
    } catch (error) {
      await removeIncompleteUpload(req.file.path);
      next(error);
    }
  });
});

export default router;
