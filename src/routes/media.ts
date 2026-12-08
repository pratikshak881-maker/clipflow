import { randomUUID } from "node:crypto";
import express from "express";
import rateLimit from "express-rate-limit";
import { PostgresRateLimitStore } from "../middleware/postgresRateLimitStore.js";
import multer from "multer";
import fs from "node:fs";
import { promises as fsPromises } from "node:fs";
import path from "node:path";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  createMediaAsset,
  getProjectMediaAsset,
  listProjectMedia,
  probeMediaFile,
} from "../services/mediaAssetService.js";
import {
  isUuid,
  requireProjectPermission,
} from "../services/authorizationService.js";
import { listProjectCaptions, transcribeProjectMedia } from "../services/transcriptionService.js";
import { analyzeProjectMedia, getProjectTranscriptInsights } from "../services/mediaAnalysisService.js";
import { searchProjectTranscripts } from "../services/searchService.js";
import {
  generateScriptVideo,
  SCRIPT_STYLES,
  SCRIPT_VOICES,
} from "../services/scriptVideoService.js";
import { PLATFORM_PRESETS, type PlatformPreset } from "../services/transcriptInsights.js";
import { logger } from "../utils/logger.js";
import { env } from "../config/env.js";
import { detectProjectFaceFocus } from "../services/faceReframeService.js";
import { buildVisualSemantics } from "../services/visualSemanticService.js";
import {
  analyzeStyleReference,
  listStyleReferences,
  matchMemeTemplates,
} from "../services/styleReferenceService.js";

const router = express.Router();
const uploadFolder = path.resolve("uploads");
const allowedTypes: Record<string, { mimeTypes: string[]; kind: "video" | "audio" | "image" }> = {
  ".mp4": { mimeTypes: ["video/mp4"], kind: "video" },
  ".mov": { mimeTypes: ["video/quicktime"], kind: "video" },
  ".mkv": { mimeTypes: ["video/x-matroska", "video/mkv"], kind: "video" },
  ".webm": { mimeTypes: ["video/webm"], kind: "video" },
  ".mp3": { mimeTypes: ["audio/mpeg"], kind: "audio" },
  ".m4a": { mimeTypes: ["audio/mp4", "audio/x-m4a"], kind: "audio" },
  ".wav": { mimeTypes: ["audio/wav", "audio/x-wav"], kind: "audio" },
  ".ogg": { mimeTypes: ["audio/ogg"], kind: "audio" },
  ".flac": { mimeTypes: ["audio/flac", "audio/x-flac"], kind: "audio" },
  ".aac": { mimeTypes: ["audio/aac"], kind: "audio" },
  ".png": { mimeTypes: ["image/png"], kind: "image" },
  ".jpg": { mimeTypes: ["image/jpeg"], kind: "image" },
  ".jpeg": { mimeTypes: ["image/jpeg"], kind: "image" },
  ".webp": { mimeTypes: ["image/webp"], kind: "image" },
};
const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, uploadFolder),
  filename: (_req, file, callback) => {
    callback(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 500 * 1024 * 1024, files: 1, fields: 0, parts: 1 },
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const type = allowedTypes[extension];
    if (type?.mimeTypes.includes(file.mimetype)) {
      callback(null, true);
    } else {
      callback(new Error("Unsupported media extension or MIME type"));
    }
  },
});

router.use(authenticate);
const transcriptionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  store: new PostgresRateLimitStore("transcription"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Transcription limit reached. Please try again later.",
  },
});

const scriptVideoLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 6,
  store: new PostgresRateLimitStore("script-video"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Script-to-video limit reached. Please try again later.",
  },
});

const faceReframeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  store: new PostgresRateLimitStore("face-reframe"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Face reframing limit reached. Please try again later.",
  },
});

const visualSemanticsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 3,
  store: new PostgresRateLimitStore("visual-semantics"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Visual analysis limit reached. Please try again later.",
  },
});

function requireIds(
  workspaceId: unknown,
  projectId: unknown
): { workspaceId: string; projectId: string } {
  if (!isUuid(workspaceId) || !isUuid(projectId)) {
    throw new HttpError(400, "INVALID_PROJECT_SCOPE", "Workspace and project IDs must be valid UUIDs");
  }
  return { workspaceId, projectId };
}

function safeStoragePath(storageKey: string): string {
  if (
    path.basename(storageKey) !== storageKey ||
    !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm|mp3|m4a|wav|ogg|flac|aac|png|jpe?g|webp)$/i.test(storageKey)
  ) {
    throw new Error("Stored media key is invalid");
  }
  return path.resolve(uploadFolder, storageKey);
}

async function removeUpload(filePath: string): Promise<void> {
  try {
    await fsPromises.unlink(filePath);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) return;
    logger.error("media_upload_cleanup_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

router.post(
  "/workspaces/:workspaceId/projects/:projectId/media",
  async (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      next(new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue"));
      return;
    }
    let scope: { workspaceId: string; projectId: string };
    try {
      scope = requireIds(req.params.workspaceId, req.params.projectId);
      await requireProjectPermission(user.id, scope.workspaceId, scope.projectId, "edit");
      await fsPromises.mkdir(uploadFolder, { recursive: true });
    } catch (error) {
      next(error);
      return;
    }

    upload.single("media")(req, res, async (uploadError) => {
      if (uploadError) {
        if (req.file) await removeUpload(req.file.path);
        const tooLarge =
          uploadError instanceof multer.MulterError &&
          uploadError.code === "LIMIT_FILE_SIZE";
        next(new HttpError(
          tooLarge ? 413 : 400,
          tooLarge ? "UPLOAD_TOO_LARGE" : "UPLOAD_REJECTED",
          tooLarge ? "Media exceeds the 500 MB upload limit" : uploadError.message
        ));
        return;
      }
      const file = req.file;
      if (!file) {
        next(new HttpError(400, "MEDIA_REQUIRED", "Upload a file using the 'media' field"));
        return;
      }
      const mediaType = allowedTypes[path.extname(file.originalname).toLowerCase()];
      if (!mediaType) {
        await removeUpload(file.path);
        next(new HttpError(400, "MEDIA_TYPE_REJECTED", "Unsupported media type"));
        return;
      }

      let metadata: Awaited<ReturnType<typeof probeMediaFile>>;
      try {
        metadata = await probeMediaFile(file.path);
      } catch (error) {
        await removeUpload(file.path);
        logger.error("media_upload_probe_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        next(new HttpError(400, "MEDIA_VALIDATION_FAILED", "Uploaded media could not be validated"));
        return;
      }

      try {
        const asset = await createMediaAsset({
          userId: user.id,
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          originalFilename: file.originalname,
          storageKey: file.filename,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          mediaKind: mediaType.kind,
        }, metadata);
        res.status(201).json({ success: true, asset });
      } catch (error) {
        await removeUpload(file.path);
        if (error instanceof HttpError) {
          next(error);
        } else {
          logger.error("media_asset_creation_failed", {
            error: error instanceof Error ? error.message : String(error),
          });
          next(error);
        }
      }
    });
  }
);

router.get("/projects/:projectId/media", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const { projectId } = req.params;
    if (!isUuid(projectId)) throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID is invalid");
    const assets = await listProjectMedia(user.id, projectId);
    res.json({ success: true, assets });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/media/:assetId/stream", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const { projectId, assetId } = req.params;
    if (!isUuid(projectId) || !isUuid(assetId)) {
      throw new HttpError(400, "INVALID_MEDIA_ID", "Project and asset IDs must be valid UUIDs");
    }
    const asset = await getProjectMediaAsset(user.id, projectId, assetId);
    if (!asset) throw new HttpError(404, "MEDIA_NOT_FOUND", "Media asset not found");
    const filePath = safeStoragePath(asset.storageKey);
    if (!fs.existsSync(filePath)) {
      throw new HttpError(404, "MEDIA_NOT_FOUND", "Media file not found");
    }
    res.type(asset.mimeType).sendFile(filePath, (error) => {
      if (error && !res.headersSent) next(error);
    });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/projects/:projectId/media/:assetId/transcription",
  transcriptionLimiter,
  async (req, res, next) => {
    try {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
      }
      const { projectId, assetId } = req.params;
      if (!isUuid(projectId) || !isUuid(assetId)) {
        throw new HttpError(400, "INVALID_MEDIA_ID", "Project and asset IDs must be valid UUIDs");
      }
      const body = req.body ?? {};
      if (
        typeof body !== "object" ||
        body === null ||
        Array.isArray(body) ||
        Object.keys(body).length > 0
      ) {
        throw new HttpError(400, "INVALID_BODY", "Transcription does not accept request fields");
      }
      const caption = await transcribeProjectMedia(user.id, projectId, assetId);
      res.status(201).json({ success: true, caption });
    } catch (error) {
      next(error);
    }
  }
);

router.get("/projects/:projectId/captions", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    const { projectId } = req.params;
    if (!isUuid(projectId)) {
      throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID must be a valid UUID");
    }
    const captions = await listProjectCaptions(user.id, projectId);
    res.json({ success: true, captions });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/search", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    const { projectId } = req.params;
    if (!isUuid(projectId)) {
      throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID must be a valid UUID");
    }
    const query = typeof req.query.q === "string" ? req.query.q : "";
    const hits = await searchProjectTranscripts(user.id, projectId, query);
    res.json({ success: true, hits });
  } catch (error) {
    next(error);
  }
});

router.get("/script-video/styles", (_req, res) => {
  res.json({
    success: true,
    styles: Object.entries(SCRIPT_STYLES).map(([id, style]) => ({ id, name: style.name })),
    generation: {
      enabled: env.mediaGeneration.enabled,
      voices: SCRIPT_VOICES,
      defaultVoice: env.mediaGeneration.defaultVoice,
    },
  });
});

router.post("/projects/:projectId/script-to-video", scriptVideoLimiter, async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    const { projectId } = req.params;
    if (!isUuid(projectId)) {
      throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID must be a valid UUID");
    }
    const body = req.body ?? {};
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new HttpError(400, "INVALID_BODY", "Request body must be a JSON object");
    }
    const asset = await generateScriptVideo(
      user.id,
      projectId,
      body.script,
      body.style,
      body.generation
    );
    res.status(201).json({ success: true, asset });
  } catch (error) {
    next(error);
  }
});

router.post("/projects/:projectId/media/:assetId/face-focus", faceReframeLimiter, async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    if (!isUuid(req.params.projectId) || !isUuid(req.params.assetId)) {
      throw new HttpError(400, "INVALID_MEDIA_ID", "Project and asset IDs must be valid UUIDs");
    }
    const body = req.body ?? {};
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new HttpError(400, "INVALID_BODY", "Request body must be a JSON object");
    }
    const result = await detectProjectFaceFocus(
      user.id,
      req.params.projectId,
      req.params.assetId,
      (body as Record<string, unknown>).start
    );
    res.json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/projects/:projectId/media/:assetId/visual-index",
  visualSemanticsLimiter,
  async (req, res, next) => {
    try {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
      }
      if (!isUuid(req.params.projectId) || !isUuid(req.params.assetId)) {
        throw new HttpError(
          400,
          "INVALID_MEDIA_ID",
          "Project and asset IDs must be valid UUIDs"
        );
      }
      const segments = await buildVisualSemantics(
        user.id,
        req.params.projectId,
        req.params.assetId
      );
      res.status(201).json({
        success: true,
        segments: segments.map(({ embedding: _embedding, ...segment }) => segment),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  "/projects/:projectId/media/:assetId/style-reference",
  visualSemanticsLimiter,
  async (req, res, next) => {
    try {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
      }
      if (!isUuid(req.params.projectId) || !isUuid(req.params.assetId)) {
        throw new HttpError(
          400,
          "INVALID_MEDIA_ID",
          "Project and asset IDs must be valid UUIDs"
        );
      }
      const reference = await analyzeStyleReference(
        user.id,
        req.params.projectId,
        req.params.assetId
      );
      res.status(201).json({ success: true, reference });
    } catch (error) {
      next(error);
    }
  }
);

router.get("/projects/:projectId/style-references", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    if (!isUuid(req.params.projectId)) {
      throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID must be a valid UUID");
    }
    const references = await listStyleReferences(user.id, req.params.projectId);
    res.json({ success: true, references });
  } catch (error) {
    next(error);
  }
});

router.get(
  "/projects/:projectId/media/:assetId/meme-templates",
  async (req, res, next) => {
    try {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
      }
      if (!isUuid(req.params.projectId) || !isUuid(req.params.assetId)) {
        throw new HttpError(
          400,
          "INVALID_MEDIA_ID",
          "Project and asset IDs must be valid UUIDs"
        );
      }
      const templates = await matchMemeTemplates(
        user.id,
        req.params.projectId,
        req.params.assetId
      );
      res.json({ success: true, templates });
    } catch (error) {
      next(error);
    }
  }
);

router.get("/projects/:projectId/media/:assetId/analysis", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    const { projectId, assetId } = req.params;
    if (!isUuid(projectId) || !isUuid(assetId)) {
      throw new HttpError(400, "INVALID_MEDIA_ID", "Project and asset IDs must be valid UUIDs");
    }
    const analysis = await analyzeProjectMedia(user.id, projectId, assetId);
    res.json({ success: true, analysis });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/media/:assetId/insights", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    const { projectId, assetId } = req.params;
    if (!isUuid(projectId) || !isUuid(assetId)) {
      throw new HttpError(400, "INVALID_MEDIA_ID", "Project and asset IDs must be valid UUIDs");
    }
    const platformQuery = typeof req.query.platform === "string" ? req.query.platform : undefined;
    if (platformQuery !== undefined && !(platformQuery in PLATFORM_PRESETS)) {
      throw new HttpError(400, "INVALID_PLATFORM", "platform must be tiktok, reels or shorts");
    }
    const countQuery = typeof req.query.count === "string" ? Number(req.query.count) : undefined;
    if (countQuery !== undefined && (!Number.isInteger(countQuery) || countQuery < 1 || countQuery > 10)) {
      throw new HttpError(400, "INVALID_COUNT", "count must be an integer from 1 to 10");
    }
    const insightOptions: { maximumSeconds?: number; count?: number } = {};
    if (platformQuery) {
      insightOptions.maximumSeconds = PLATFORM_PRESETS[platformQuery as PlatformPreset].maximumSeconds;
    }
    if (countQuery !== undefined) insightOptions.count = countQuery;
    const insights = await getProjectTranscriptInsights(user.id, projectId, assetId, insightOptions);
    res.json({ success: true, insights });
  } catch (error) {
    next(error);
  }
});

export default router;
