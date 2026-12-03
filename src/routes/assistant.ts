import express from "express";
import rateLimit from "express-rate-limit";
import { PostgresRateLimitStore } from "../middleware/postgresRateLimitStore.js";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import { isUuid } from "../services/authorizationService.js";
import {
  createAssistantWorkflow,
  getAssistantWorkflow,
  listAssistantConversation,
} from "../services/aiEditingService.js";

const router = express.Router();
const assistantPromptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  store: new PostgresRateLimitStore("assistant"),
  passOnStoreError: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Assistant prompt limit reached. Please try again later.",
  },
});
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

router.post(
  "/projects/:projectId/assistant/messages",
  assistantPromptLimiter,
  async (req, res, next) => {
    try {
      const userId = requireUserId(req);
      const projectId = requireProjectId(req.params.projectId);
      const body = req.body as Record<string, unknown> | null;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new HttpError(400, "INVALID_BODY", "A JSON request body is required");
      }
      const unexpected = Object.keys(body).find((key) => key !== "prompt");
      if (unexpected) {
        throw new HttpError(400, "INVALID_BODY", `Unsupported field '${unexpected}'`);
      }
      if (
        typeof body.prompt !== "string" ||
        body.prompt.trim().length === 0 ||
        body.prompt.length > 4000
      ) {
        throw new HttpError(
          400,
          "INVALID_ASSISTANT_PROMPT",
          "Prompt must be between 1 and 4000 characters"
        );
      }
      const workflow = await createAssistantWorkflow(
        userId,
        projectId,
        body.prompt
      );
      res.status(202).json({ success: true, workflow });
    } catch (error) {
      next(error);
    }
  }
);

router.get("/projects/:projectId/assistant/conversations", async (req, res, next) => {
  try {
    const userId = requireUserId(req);
    const projectId = requireProjectId(req.params.projectId);
    const rawLimit = req.query.limit;
    const limit =
      typeof rawLimit === "string" && /^\d+$/.test(rawLimit)
        ? Math.min(50, Math.max(1, Number(rawLimit)))
        : 20;
    const conversations = await listAssistantConversation(userId, projectId, limit);
    res.json({ success: true, conversations });
  } catch (error) {
    next(error);
  }
});

router.get(
  "/projects/:projectId/assistant/workflows/:workflowId",
  async (req, res, next) => {
    try {
      const userId = requireUserId(req);
      const projectId = requireProjectId(req.params.projectId);
      if (!isUuid(req.params.workflowId)) {
        throw new HttpError(400, "INVALID_WORKFLOW_ID", "Workflow ID is invalid");
      }
      const workflow = await getAssistantWorkflow(
        userId,
        projectId,
        req.params.workflowId
      );
      res.json({ success: true, workflow });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
