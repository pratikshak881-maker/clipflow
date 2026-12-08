import express from "express";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  addCreatorMemory,
  deleteCreatorMemory,
  listCreatorMemories,
} from "../services/creatorMemoryService.js";
import {
  getCreatorPreferences,
  saveCreatorPreferences,
} from "../services/creatorPreferenceService.js";
import {
  listLearnedPreferences,
  resetLearnedPreferences,
} from "../services/creatorLearningService.js";

const router = express.Router();
router.use(authenticate);

function requireUserId(req: express.Request): string {
  if (!req.authUser) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
  }
  return req.authUser.id;
}

router.get("/preferences", async (req, res, next) => {
  try {
    const preferences = await getCreatorPreferences(requireUserId(req));
    res.json({ success: true, preferences });
  } catch (error) {
    next(error);
  }
});

router.put("/preferences", async (req, res, next) => {
  try {
    const preferences = await saveCreatorPreferences(
      requireUserId(req),
      req.body
    );
    res.json({ success: true, preferences });
  } catch (error) {
    next(error);
  }
});

router.get("/memory", async (req, res, next) => {
  try {
    const query = typeof req.query.q === "string" ? req.query.q : undefined;
    res.json({ success: true, memories: await listCreatorMemories(requireUserId(req), query) });
  } catch (error) {
    next(error);
  }
});

router.post("/memory", async (req, res, next) => {
  try {
    const memory = await addCreatorMemory(requireUserId(req), req.body?.content);
    res.status(201).json({ success: true, memory });
  } catch (error) {
    next(error);
  }
});

router.delete("/memory/:id", async (req, res, next) => {
  try {
    await deleteCreatorMemory(requireUserId(req), req.params.id ?? "");
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.get("/learned-preferences", async (req, res, next) => {
  try {
    res.json({
      success: true,
      preferences: await listLearnedPreferences(requireUserId(req)),
    });
  } catch (error) {
    next(error);
  }
});

router.delete("/learned-preferences", async (req, res, next) => {
  try {
    await resetLearnedPreferences(requireUserId(req));
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;
