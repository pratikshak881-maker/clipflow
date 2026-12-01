import express from "express";
import fs from "fs";
import path from "path";

import {
  createJob,
  getJob,
  getAllJobs,
} from "../services/jobService.js";
import {
  getVideoInfo,
  generateThumbnail,
} from "../services/videoService.js";

const router = express.Router();

router.post("/", async (req, res) => {
  try {
    const { filename } = req.body;

    if (typeof filename !== "string" || filename.trim().length === 0) {
      res.status(400).json({
        success: false,
        message: "A valid filename is required",
      });
      return;
    }

    const safeFilename = filename.trim();

    if (
      path.basename(safeFilename) !== safeFilename ||
      !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i.test(safeFilename)
    ) {
      res.status(400).json({
        success: false,
        message: "Invalid video filename",
      });
      return;
    }

    const videoPath = path.resolve("uploads", safeFilename);

    if (!fs.existsSync(videoPath)) {
      res.status(404).json({
        success: false,
        message: "Uploaded video not found",
      });
      return;
    }

    const job = await createJob(safeFilename);

    res.status(201).json({
      success: true,
      job,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

router.get("/", async (_req, res) => {
  try {
    const jobs = await getAllJobs();

    res.json({
      success: true,
      jobs,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const id = req.params.id;
    if (typeof id !== "string" || id.trim().length === 0) {
      res.status(400).json({
        success: false,
        message: "A valid job ID is required",
      });
      return;
    }

    const job = await getJob(id);

    if (!job) {
      res.status(404).json({
        success: false,
        message: "Job not found",
      });
      return;
    }

    res.json({
      success: true,
      job,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

router.get("/video-info/:filename", async (req, res) => {
  try {
    const filename = req.params.filename;
    if (
      typeof filename !== "string" ||
      path.basename(filename) !== filename ||
      !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i.test(filename)
    ) {
      res.status(400).json({
        success: false,
        message: "Invalid video filename",
      });
      return;
    }

    const videoInfo = await getVideoInfo(filename);

    res.json({
      success: true,
      videoInfo,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

router.get("/thumbnail/:filename", async (req, res) => {
  try {
    const filename = req.params.filename;
    if (
      typeof filename !== "string" ||
      path.basename(filename) !== filename ||
      !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i.test(filename)
    ) {
      res.status(400).json({
        success: false,
        message: "Invalid video filename",
      });
      return;
    }

    const thumbnail = await generateThumbnail(filename);

    res.json({
      success: true,
      message: "Thumbnail generated successfully",
      thumbnail,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error instanceof Error ? error.message : String(error),
    });
  }
});

router.get("/download-thumbnail/:filename", (req, res) => {
  const requestedFilename = req.params.filename;
  if (typeof requestedFilename !== "string") {
    res.status(400).json({
      success: false,
      message: "Invalid thumbnail filename",
    });
    return;
  }

  const filename = path.basename(requestedFilename);
  if (!/^[a-zA-Z0-9_-]+\.png$/i.test(filename)) {
    res.status(400).json({
      success: false,
      message: "Invalid thumbnail filename",
    });
    return;
  }

  const thumbnailPath = path.resolve("thumbnails", filename);

  res.download(thumbnailPath, filename, (error) => {
    if (error && !res.headersSent) {
      res.status(404).json({
        success: false,
        message: "Thumbnail not found",
      });
    }
  });
});

router.get("/video/:filename", (req, res) => {
  const requestedFilename = req.params.filename;

  if (typeof requestedFilename !== "string") {
    res.status(400).json({
      success: false,
      message: "Invalid video filename",
    });
    return;
  }

  const filename = path.basename(requestedFilename);

  if (
    filename !== requestedFilename ||
    !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i.test(filename)
  ) {
    res.status(400).json({
      success: false,
      message: "Invalid video filename",
    });
    return;
  }

  const videoPath = path.resolve("uploads", filename);

  if (!fs.existsSync(videoPath)) {
    res.status(404).json({
      success: false,
      message: "Video not found",
    });
    return;
  }

  res.sendFile(videoPath);
});

export default router;
