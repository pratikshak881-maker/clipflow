import express from "express";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import {
  getCreatorPreferences,
  saveCreatorPreferences,
} from "../services/creatorPreferenceService.js";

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

export default router;
