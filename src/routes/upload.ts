
import express from "express";
import type { Request, Response } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";

import { createJob } from "../services/jobService.js";
import { getVideoInfo } from "../services/videoService.js";

const router = express.Router();

const uploadFolder = path.resolve("uploads");

fs.mkdirSync(uploadFolder, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => {
    callback(null, uploadFolder);
  },

  filename: (_req, file, callback) => {
    const uniqueName =
      `${Date.now()}-${Math.round(Math.random() * 1e9)}` +
      path.extname(file.originalname).toLowerCase();

    callback(null, uniqueName);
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

    if (
      allowedMimeTypes &&
      allowedMimeTypes.includes(file.mimetype)
    ) {
      callback(null, true);
    } else {
      callback(
        new Error("Invalid video extension or MIME type")
      );
    }
  },
});

router.post("/", (req: Request, res: Response) => {
  upload.single("video")(req, res, async (error) => {
    if (error) {
      res.status(400).json({
        success: false,
        message: error.message,
      });
      return;
    }

    if (!req.file) {
      res.status(400).json({
        success: false,
        message: "Please upload a video using the field name 'video'",
      });
      return;
    }

    let videoInfo: Awaited<ReturnType<typeof getVideoInfo>>;

    try {
      // Validate the actual video using FFmpeg
      videoInfo = await getVideoInfo(req.file.filename);

      if (!videoInfo.video) {
        throw new Error("Uploaded file does not contain a video stream");
      }
    } catch (validationError) {
      fs.unlink(req.file.path, () => {});

      res.status(400).json({
        success: false,
        message: "Video validation failed",
        error:
          validationError instanceof Error
            ? validationError.message
            : String(validationError),
      });
      return;
    }

    // Create a job only after successful validation
    try {
      const job = await createJob(req.file.filename);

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
    } catch (databaseError) {
      fs.unlink(req.file.path, () => {});

      console.error("Job creation failed:", databaseError);

      res.status(500).json({
        success: false,
        message: "Video uploaded, but job creation failed",
      });
    }
  });
});

export default router;
