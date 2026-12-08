import express from "express";
import fs from "node:fs";
import path from "node:path";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import { isUuid } from "../services/authorizationService.js";
import {
  cancelRenderJob,
  createRenderJob,
  getCompletedExportPath,
  getRenderJob,
  listRenderJobs,
  retryRenderJob,
} from "../services/renderService.js";
import {
  changeProjectTimelineHistory,
  createProjectVersion,
  getProjectTimeline,
  getProjectVersion,
  listProjectOperations,
  listProjectVersions,
  performProjectTimelineOperation,
  restoreProjectVersion,
  saveProjectTimeline,
} from "../services/timelineService.js";
import { cancelActiveRender } from "../workers/renderWorker.js";

const router = express.Router();
router.use(authenticate);

function requireUserId(req: express.Request): string {
  if (!req.authUser) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
  }
  return req.authUser.id;
}

function requireProjectId(value: unknown): string {
  if (!isUuid(value)) {
    throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID is invalid");
  }
  return value;
}

function requireRevision(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new HttpError(400, "INVALID_TIMELINE_REVISION", "expectedRevision must be a non-negative integer");
  }
  return value;
}

function requestObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_BODY", "A JSON request body is required");
  }
  return value as Record<string, unknown>;
}

function requireRenderJobId(value: unknown): string {
  if (!isUuid(value)) {
    throw new HttpError(400, "INVALID_EXPORT_ID", "Export ID is invalid");
  }
  return value;
}

function requireVersionId(value: unknown): string {
  if (!isUuid(value)) {
    throw new HttpError(400, "INVALID_VERSION_ID", "Version ID is invalid");
  }
  return value;
}

function renderSettings(bodyValue: unknown): {
  width?: number;
  height?: number;
  format?: "mp4" | "mp3";
  burnInCaptions?: boolean;
  captionAssetId?: string;
  enhanceAudio?: boolean;
  quality?: "draft" | "standard" | "high" | "master";
} {
  if (bodyValue === undefined) return {};
  const body = requestObject(bodyValue);
  const unexpected = Object.keys(body).find(
    (key) => !["width", "height", "format", "burnInCaptions", "captionAssetId", "enhanceAudio", "quality"].includes(key)
  );
  if (unexpected) {
    throw new HttpError(400, "INVALID_RENDER_SETTINGS", `Unsupported setting '${unexpected}'`);
  }
  const output: {
    width?: number;
    height?: number;
    format?: "mp4" | "mp3";
    burnInCaptions?: boolean;
    captionAssetId?: string;
    enhanceAudio?: boolean;
    quality?: "draft" | "standard" | "high" | "master";
  } = {};
  if (body.quality !== undefined) {
    if (!["draft", "standard", "high", "master"].includes(String(body.quality))) {
      throw new HttpError(
        400,
        "INVALID_RENDER_QUALITY",
        "quality must be draft, standard, high, or master"
      );
    }
    output.quality = body.quality as "draft" | "standard" | "high" | "master";
  }
  if (body.enhanceAudio !== undefined) {
    if (typeof body.enhanceAudio !== "boolean") {
      throw new HttpError(400, "INVALID_RENDER_SETTINGS", "enhanceAudio must be a boolean");
    }
    output.enhanceAudio = body.enhanceAudio;
  }
  if (body.format !== undefined) {
    if (body.format !== "mp4" && body.format !== "mp3") {
      throw new HttpError(400, "INVALID_RENDER_FORMAT", "format must be mp4 or mp3");
    }
    output.format = body.format;
  }
  for (const key of ["width", "height"] as const) {
    if (body[key] === undefined) continue;
    if (
      typeof body[key] !== "number" ||
      !Number.isInteger(body[key]) ||
      body[key] < 64 ||
      body[key] > (key === "width" ? 3840 : 2160)
    ) {
      throw new HttpError(400, "INVALID_RENDER_DIMENSIONS", `${key} is invalid`);
    }
    output[key] = body[key];
  }
  if (body.burnInCaptions !== undefined) {
    if (typeof body.burnInCaptions !== "boolean") {
      throw new HttpError(400, "INVALID_RENDER_SETTINGS", "burnInCaptions must be a boolean");
    }
    output.burnInCaptions = body.burnInCaptions;
  }
  if (body.captionAssetId !== undefined) {
    if (!isUuid(body.captionAssetId)) {
      throw new HttpError(400, "INVALID_RENDER_SETTINGS", "captionAssetId is invalid");
    }
    output.captionAssetId = body.captionAssetId;
  }
  return output;
}

router.get("/projects/:projectId/timeline", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const state = await getProjectTimeline(userId, projectId);
    res.json({ success: true, ...state });
  } catch (error) {
    next(error);
  }
});

router.put("/projects/:projectId/timeline", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const body = requestObject(req.body);
    const state = await saveProjectTimeline(
      userId,
      projectId,
      requireRevision(body.expectedRevision),
      body.timeline
    );
    res.json({ success: true, ...state });
  } catch (error) {
    next(error);
  }
});

router.post("/projects/:projectId/operations", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const body = requestObject(req.body);
    const state = await performProjectTimelineOperation(
      userId,
      projectId,
      requireRevision(body.expectedRevision),
      body.operation
    );
    res.json({ success: true, ...state });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/operations", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const rawLimit = req.query.limit;
    const limit =
      typeof rawLimit === "string" && /^\d+$/.test(rawLimit)
        ? Math.min(100, Math.max(1, Number(rawLimit)))
        : 50;
    const operations = await listProjectOperations(userId, projectId, limit);
    res.json({ success: true, operations });
  } catch (error) {
    next(error);
  }
});

for (const direction of ["undo", "redo"] as const) {
  router.post(`/projects/:projectId/${direction}`, async (req, res, next) => {
    try {
      const userId = requireUserId(req);
      const projectId = requireProjectId(req.params.projectId);
      const body = requestObject(req.body);
      const state = await changeProjectTimelineHistory(
        userId,
        projectId,
        requireRevision(body.expectedRevision),
        direction
      );
      res.json({ success: true, ...state });
    } catch (error) {
      next(error);
    }
  });
}

router.get("/projects/:projectId/versions", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const versions = await listProjectVersions(userId, projectId);
    res.json({ success: true, versions });
  } catch (error) {
    next(error);
  }
});

router.post("/projects/:projectId/versions", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const body = req.body === undefined ? {} : requestObject(req.body);
    let description: string | null = null;
    if (body.description !== undefined && body.description !== null) {
      if (typeof body.description !== "string" || body.description.length > 500) {
        throw new HttpError(400, "INVALID_VERSION_DESCRIPTION", "Version description must be 500 characters or fewer");
      }
      description = body.description.trim() || null;
    }
    const version = await createProjectVersion(userId, projectId, description);
    res.status(201).json({ success: true, version });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/versions/:versionId", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const versionId = requireVersionId(req.params.versionId);
    const version = await getProjectVersion(userId, projectId, versionId);
    res.json({ success: true, version });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/projects/:projectId/versions/:versionId/restore",
  async (req, res, next) => {
    try {
      const userId = requireUserId(req);
      const projectId = requireProjectId(req.params.projectId);
      const versionId = requireVersionId(req.params.versionId);
      const body = requestObject(req.body);
      const state = await restoreProjectVersion(
        userId,
        projectId,
        versionId,
        requireRevision(body.expectedRevision)
      );
      res.json({ success: true, ...state });
    } catch (error) {
      next(error);
    }
  }
);

async function submitRender(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
  mode: "preview" | "export",
  forcedFormat?: "mp4" | "mp3"
): Promise<void> {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const dimensions = renderSettings(req.body);
    const job = await createRenderJob(
      userId,
      projectId,
      { mode, ...dimensions, ...(forcedFormat && { format: forcedFormat }) },
      req.get("Idempotency-Key")
    );
    res.status(202).json({ success: true, export: job });
  } catch (error) {
    next(error);
  }
}

router.post("/projects/:projectId/previews", (req, res, next) => {
  void submitRender(req, res, next, "preview");
});

router.post("/projects/:projectId/exports", (req, res, next) => {
  void submitRender(req, res, next, "export");
});

router.post("/projects/:projectId/audio-extractions", (req, res, next) => {
  void submitRender(req, res, next, "export", "mp3");
});

router.get("/projects/:projectId/exports", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const exports = await listRenderJobs(userId, projectId);
    res.json({ success: true, exports });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/exports/:exportId", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const exportId = requireRenderJobId(req.params.exportId);
    const job = await getRenderJob(userId, projectId, exportId);
    res.json({ success: true, export: job });
  } catch (error) {
    next(error);
  }
});

router.post("/projects/:projectId/exports/:exportId/cancel", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const exportId = requireRenderJobId(req.params.exportId);
    const result = await cancelRenderJob(userId, projectId, exportId);
    if (result.active) cancelActiveRender(exportId);
    res.json({ success: true, export: result.job });
  } catch (error) {
    next(error);
  }
});

router.post("/projects/:projectId/exports/:exportId/retry", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const exportId = requireRenderJobId(req.params.exportId);
    const job = await retryRenderJob(userId, projectId, exportId);
    res.status(202).json({ success: true, export: job });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/exports/:exportId/download", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const exportId = requireRenderJobId(req.params.exportId);
    const output = await getCompletedExportPath(userId, projectId, exportId);
    if (
      path.basename(output.outputFilename) !== output.outputFilename ||
      !/^[0-9a-f-]{36}\.(mp4|mp3)$/i.test(output.outputFilename)
    ) {
      throw new Error("Stored export key is invalid");
    }
    const filePath = path.resolve("outputs", output.outputFilename);
    if (!fs.existsSync(filePath)) {
      throw new HttpError(404, "EXPORT_FILE_NOT_FOUND", "Export file is no longer available");
    }
    res.type(output.mimeType).sendFile(filePath, (error) => {
      if (error && !res.headersSent) next(error);
    });
  } catch (error) {
    next(error);
  }
});

export default router;
