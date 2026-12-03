import express from "express";
import type { Router } from "express";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import { isUuid } from "../services/authorizationService.js";
import {
  createWorkspaceProject,
  deleteProject,
  getProjectForUser,
  listWorkspaceProjects,
  updateProject,
} from "../services/projectService.js";

const router: Router = express.Router();
const projectTitleMaxLength = 120;
const projectDescriptionMaxLength = 5000;

router.use(authenticate);

router.get("/workspaces/:workspaceId/projects", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const { workspaceId } = req.params;
    if (!isUuid(workspaceId)) {
      throw new HttpError(400, "INVALID_WORKSPACE_ID", "Workspace ID is invalid");
    }

    const projects = await listWorkspaceProjects(user.id, workspaceId);
    res.json({ success: true, projects });
  } catch (error) {
    next(error);
  }
});

router.post("/workspaces/:workspaceId/projects", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const { workspaceId } = req.params;
    if (!isUuid(workspaceId)) {
      throw new HttpError(400, "INVALID_WORKSPACE_ID", "Workspace ID is invalid");
    }

    const title = req.body?.title;
    if (
      typeof title !== "string" ||
      title.trim().length === 0 ||
      title.trim().length > projectTitleMaxLength
    ) {
      throw new HttpError(
        400,
        "INVALID_PROJECT_TITLE",
        `Project title must be between 1 and ${projectTitleMaxLength} characters`
      );
    }

    const project = await createWorkspaceProject(
      user.id,
      workspaceId,
      title.trim()
    );
    res.status(201).json({ success: true, project });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const { projectId } = req.params;
    if (!isUuid(projectId)) {
      throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID is invalid");
    }
    const project = await getProjectForUser(user.id, projectId);
    res.json({ success: true, project });
  } catch (error) {
    next(error);
  }
});

router.patch("/projects/:projectId", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const { projectId } = req.params;
    if (!isUuid(projectId)) {
      throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID is invalid");
    }
    const body = req.body as Record<string, unknown> | null;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "INVALID_BODY", "A JSON request body is required");
    }
    const changes: { title?: string; description?: string | null } = {};
    if (Object.hasOwn(body, "title")) {
      if (
        typeof body.title !== "string" ||
        body.title.trim().length === 0 ||
        body.title.trim().length > projectTitleMaxLength
      ) {
        throw new HttpError(400, "INVALID_PROJECT_TITLE", "Project title is invalid");
      }
      changes.title = body.title.trim();
    }
    if (Object.hasOwn(body, "description")) {
      if (
        body.description !== null &&
        (typeof body.description !== "string" ||
          body.description.length > projectDescriptionMaxLength)
      ) {
        throw new HttpError(400, "INVALID_PROJECT_DESCRIPTION", "Project description is invalid");
      }
      changes.description = typeof body.description === "string"
        ? body.description.trim()
        : null;
    }
    if (Object.keys(changes).length === 0) {
      throw new HttpError(400, "EMPTY_PROJECT_UPDATE", "Provide a title or description to update");
    }
    const project = await updateProject(user.id, projectId, changes);
    res.json({ success: true, project });
  } catch (error) {
    next(error);
  }
});

router.delete("/projects/:projectId", async (req, res, next) => {
  try {
    const user = req.authUser;
    if (!user) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const { projectId } = req.params;
    if (!isUuid(projectId)) {
      throw new HttpError(400, "INVALID_PROJECT_ID", "Project ID is invalid");
    }
    await deleteProject(user.id, projectId);
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;
