import express from "express";
import { authenticate } from "../middleware/authenticate.js";
import { HttpError } from "../middleware/errorHandler.js";
import { isUuid } from "../services/authorizationService.js";
import {
  addProjectComment,
  deleteProjectComment,
  getProjectLiveState,
  listProjectComments,
} from "../services/commentService.js";
import {
  acceptWorkspaceInvitation,
  createWorkspaceInvitation,
  listProjectMembers,
  listWorkspaceInvitations,
  listWorkspaceMembers,
  removeWorkspaceMember,
  revokeWorkspaceInvitation,
  setProjectMemberRole,
  updateWorkspaceMemberRole,
} from "../services/collaborationService.js";

const router = express.Router();
router.use(authenticate);

function requireUserId(req: express.Request): string {
  if (!req.authUser) {
    throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
  }
  return req.authUser.id;
}

function requireUuid(value: unknown, label: string): string {
  if (!isUuid(value)) {
    throw new HttpError(400, `INVALID_${label.toUpperCase()}`, `${label} is invalid`);
  }
  return value;
}

function requestObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "INVALID_BODY", "A JSON request body is required");
  }
  return value as Record<string, unknown>;
}

function requiredRole<const T extends readonly string[]>(
  value: unknown,
  allowed: T
): T[number] {
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new HttpError(
      400,
      "INVALID_ROLE",
      `Role must be one of: ${allowed.join(", ")}`
    );
  }
  return value as T[number];
}

router.get("/projects/:projectId/comments", async (req, res, next) => {
  try {
    const comments = await listProjectComments(
      requireUserId(req),
      requireUuid(req.params.projectId, "project ID")
    );
    res.json({ success: true, comments });
  } catch (error) {
    next(error);
  }
});

router.post("/projects/:projectId/comments", async (req, res, next) => {
  try {
    const comment = await addProjectComment(
      requireUserId(req),
      requireUuid(req.params.projectId, "project ID"),
      requestObject(req.body)
    );
    res.status(201).json({ success: true, comment });
  } catch (error) {
    next(error);
  }
});

router.delete("/projects/:projectId/comments/:commentId", async (req, res, next) => {
  try {
    await deleteProjectComment(
      requireUserId(req),
      requireUuid(req.params.projectId, "project ID"),
      req.params.commentId ?? ""
    );
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/live", async (req, res, next) => {
  try {
    const live = await getProjectLiveState(
      requireUserId(req),
      requireUuid(req.params.projectId, "project ID")
    );
    res.json({ success: true, ...live });
  } catch (error) {
    next(error);
  }
});

router.get("/workspaces/:workspaceId/members", async (req, res, next) => {
  try {
    const members = await listWorkspaceMembers(
      requireUserId(req),
      requireUuid(req.params.workspaceId, "workspace ID")
    );
    res.json({ success: true, members });
  } catch (error) {
    next(error);
  }
});

router.post("/workspaces/:workspaceId/invitations", async (req, res, next) => {
  try {
    const body = requestObject(req.body);
    if (typeof body.email !== "string") {
      throw new HttpError(400, "INVALID_EMAIL", "email must be a string");
    }
    const role = requiredRole(body.role, ["admin", "editor", "viewer"]);
    const invitation = await createWorkspaceInvitation(
      requireUserId(req),
      requireUuid(req.params.workspaceId, "workspace ID"),
      body.email,
      role
    );
    res.status(201).json({
      success: true,
      invitation,
      delivery: "manual",
    });
  } catch (error) {
    next(error);
  }
});

router.get("/workspaces/:workspaceId/invitations", async (req, res, next) => {
  try {
    const invitations = await listWorkspaceInvitations(
      requireUserId(req),
      requireUuid(req.params.workspaceId, "workspace ID")
    );
    res.json({ success: true, invitations });
  } catch (error) {
    next(error);
  }
});

router.delete(
  "/workspaces/:workspaceId/invitations/:invitationId",
  async (req, res, next) => {
    try {
      await revokeWorkspaceInvitation(
        requireUserId(req),
        requireUuid(req.params.workspaceId, "workspace ID"),
        requireUuid(req.params.invitationId, "invitation ID")
      );
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

router.patch(
  "/workspaces/:workspaceId/members/:memberId",
  async (req, res, next) => {
    try {
      const body = requestObject(req.body);
      const role = requiredRole(body.role, ["admin", "editor", "viewer"]);
      await updateWorkspaceMemberRole(
        requireUserId(req),
        requireUuid(req.params.workspaceId, "workspace ID"),
        requireUuid(req.params.memberId, "member ID"),
        role
      );
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  "/workspaces/:workspaceId/members/:memberId",
  async (req, res, next) => {
    try {
      await removeWorkspaceMember(
        requireUserId(req),
        requireUuid(req.params.workspaceId, "workspace ID"),
        requireUuid(req.params.memberId, "member ID")
      );
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

router.post("/invitations/accept", async (req, res, next) => {
  try {
    const body = requestObject(req.body);
    if (typeof body.token !== "string") {
      throw new HttpError(400, "INVALID_INVITATION", "token must be a string");
    }
    const user = req.authUser;
    if (!user) {
      throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    }
    const membership = await acceptWorkspaceInvitation(
      user.id,
      user.email,
      body.token
    );
    res.json({ success: true, membership });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:projectId/members", async (req, res, next) => {
  try {
    const members = await listProjectMembers(
      requireUserId(req),
      requireUuid(req.params.projectId, "project ID")
    );
    res.json({ success: true, members });
  } catch (error) {
    next(error);
  }
});

router.put(
  "/projects/:projectId/members/:memberId",
  async (req, res, next) => {
    try {
      const body = requestObject(req.body);
      const role = requiredRole(body.role, ["editor", "viewer"]);
      await setProjectMemberRole(
        requireUserId(req),
        requireUuid(req.params.projectId, "project ID"),
        requireUuid(req.params.memberId, "member ID"),
        role
      );
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

router.delete(
  "/projects/:projectId/members/:memberId",
  async (req, res, next) => {
    try {
      await setProjectMemberRole(
        requireUserId(req),
        requireUuid(req.params.projectId, "project ID"),
        requireUuid(req.params.memberId, "member ID"),
        null
      );
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
