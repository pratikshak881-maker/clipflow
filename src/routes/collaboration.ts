import express from "express";
import { randomUUID } from "node:crypto";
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

interface PresenceClient {
  userId: string;
  displayName: string;
  lastSeenAt: number;
}

const presenceClients = new Map<string, Map<string, PresenceClient>>();
const activeEventStreams = new Set<express.Response>();

export function closeProjectEventStreams(): void {
  for (const response of activeEventStreams) response.end();
  activeEventStreams.clear();
}

function projectPresence(projectId: string) {
  const clients = presenceClients.get(projectId);
  if (!clients) return [];
  const now = Date.now();
  const active = [...clients.values()]
    .filter((client) => now - client.lastSeenAt < 15_000)
    .map(({ userId, displayName }) => ({ userId, displayName }));
  return [...new Map(active.map((person) => [person.userId, person])).values()];
}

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

router.get("/projects/:projectId/events", async (req, res, next) => {
  const projectId = req.params.projectId ?? "";
  const user = req.authUser;
  if (!user) {
    next(new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue"));
    return;
  }
  if (!isUuid(projectId)) {
    next(new HttpError(400, "INVALID_PROJECT_ID", "Project ID is invalid"));
    return;
  }
  try {
    const initial = await getProjectLiveState(user.id, projectId);
    const clientId = randomUUID();
    const clients = presenceClients.get(projectId) ?? new Map();
    clients.set(clientId, {
      userId: user.id,
      displayName: user.displayName || user.email.split("@")[0]!,
      lastSeenAt: Date.now(),
    });
    presenceClients.set(projectId, clients);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    activeEventStreams.add(res);
    let revision = initial.revision;
    let commentCount = initial.commentCount;
    let running = false;
    const send = async () => {
      if (running || res.writableEnded) return;
      running = true;
      try {
        clients.get(clientId)!.lastSeenAt = Date.now();
        const live = await getProjectLiveState(user.id, projectId);
        revision = live.revision;
        commentCount = live.commentCount;
        res.write(
          `event: state\ndata: ${JSON.stringify({
            revision,
            commentCount,
            presence: projectPresence(projectId),
          })}\n\n`
        );
      } catch (error) {
        res.write(
          `event: error\ndata: ${JSON.stringify({
            message: error instanceof Error ? error.message : "Live updates stopped",
          })}\n\n`
        );
      } finally {
        running = false;
      }
    };
    await send();
    const interval = setInterval(() => {
      void send();
    }, 1000);
    req.on("close", () => {
      clearInterval(interval);
      activeEventStreams.delete(res);
      clients.delete(clientId);
      if (clients.size === 0) presenceClients.delete(projectId);
    });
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
