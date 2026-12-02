import express from "express";
import type { Request, Response, Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getUserWorkspaces } from "../services/workspaceService.js";

const router: Router = express.Router();

router.get("/", authenticate, async (req: Request, res: Response, next) => {
  try {
    const user = req.authUser;
    if (!user) {
      throw new HttpError(
        401,
        "AUTHENTICATION_REQUIRED",
        "Sign in to continue"
      );
    }

    const workspaces = await getUserWorkspaces(user.id);
    res.json({ success: true, workspaces });
  } catch (error) {
    next(error);
  }
});

export default router;
