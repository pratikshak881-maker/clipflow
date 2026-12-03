import express from "express";
import fs from "node:fs";
import path from "node:path";

import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  createJobFromAsset,
  getAllJobs,
  getJob,
  getJobForFilename,
  getJobForThumbnail,
} from "../services/jobService.js";
import {
  isUuid,
  getReadableAsset,
  requireProjectPermission,
} from "../services/authorizationService.js";
import {
  generateThumbnail,
  getVideoInfo,
} from "../services/videoService.js";

const router = express.Router();
const videoFilenamePattern = /^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i;
const thumbnailFilenamePattern = /^[a-zA-Z0-9_-]+\.png$/i;

router.use(authenticate);

function requireUserId(req: express.Request): string {
  if (!req.authUser) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
  }
  return req.authUser.id;
}

function requireVideoFilename(value: unknown): string {
  if (
    typeof value !== "string" ||
    path.basename(value) !== value ||
    !videoFilenamePattern.test(value)
  ) {
    throw new HttpError(400, "INVALID_FILENAME", "Invalid video filename");
  }
  return value;
}

router.post("/", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const { filename, workspaceId, projectId } = req.body ?? {};
    const safeFilename = requireVideoFilename(filename);
    if (!isUuid(workspaceId) || !isUuid(projectId)) {
      throw new HttpError(
        400,
        "INVALID_PROJECT_SCOPE",
        "Valid workspaceId and projectId are required"
      );
    }
    await requireProjectPermission(
      userId,
      workspaceId,
      projectId,
      "edit"
    );
    if (!fs.existsSync(path.resolve("uploads", safeFilename))) {
      throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
    }

    const job = await createJobFromAsset(
      safeFilename,
      workspaceId,
      projectId,
      userId
    );
    res.status(201).json({ success: true, job });
  } catch (error) {
    next(error);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const jobs = await getAllJobs(requireUserId(req));
    res.json({ success: true, jobs });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const id = req.params.id;
    if (!isUuid(id)) {
      throw new HttpError(400, "INVALID_JOB_ID", "A valid job ID is required");
    }
    const job = await getJob(id, userId);
    if (!job) throw new HttpError(404, "JOB_NOT_FOUND", "Job not found");
    res.json({ success: true, job });
  } catch (error) {
    next(error);
  }
});

router.get("/video-info/:filename", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const filename = requireVideoFilename(req.params.filename);
    const asset = await getReadableAsset(userId, filename);
    if (!asset) throw new HttpError(404, "MEDIA_NOT_FOUND", "Media not found");
    const videoInfo = await getVideoInfo(asset.storageKey);
    res.json({ success: true, videoInfo });
  } catch (error) {
    next(error);
  }
});

router.get("/thumbnail/:filename", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const filename = requireVideoFilename(req.params.filename);
    const asset = await getReadableAsset(userId, filename);
    if (!asset) throw new HttpError(404, "MEDIA_NOT_FOUND", "Media not found");
    const thumbnail = await generateThumbnail(asset.storageKey);
    res.json({
      success: true,
      message: "Thumbnail generated successfully",
      thumbnail,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/download-thumbnail/:filename", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const requestedFilename = req.params.filename;
    if (
      typeof requestedFilename !== "string" ||
      path.basename(requestedFilename) !== requestedFilename ||
      !thumbnailFilenamePattern.test(requestedFilename)
    ) {
      throw new HttpError(400, "INVALID_FILENAME", "Invalid thumbnail filename");
    }
    const thumbnailKey = path.join("thumbnails", requestedFilename);
    const job = await getJobForThumbnail(thumbnailKey, userId);
    if (!job) {
      throw new HttpError(404, "THUMBNAIL_NOT_FOUND", "Thumbnail not found");
    }
    const thumbnailPath = path.resolve("thumbnails", requestedFilename);
    if (!fs.existsSync(thumbnailPath)) {
      throw new HttpError(404, "THUMBNAIL_NOT_FOUND", "Thumbnail not found");
    }
    res.sendFile(thumbnailPath, (error) => {
      if (error && !res.headersSent) next(error);
    });
  } catch (error) {
    next(error);
  }
});

router.get("/video/:filename", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const filename = requireVideoFilename(req.params.filename);
    const job = await getJobForFilename(filename, userId);
    if (!job) throw new HttpError(404, "VIDEO_NOT_FOUND", "Video not found");
    const videoPath = path.resolve("uploads", job.filename);
    if (!fs.existsSync(videoPath)) {
      throw new HttpError(404, "VIDEO_NOT_FOUND", "Video not found");
    }
    res.sendFile(videoPath, (error) => {
      if (error && !res.headersSent) next(error);
    });
  } catch (error) {
    next(error);
  }
});

export default router;
