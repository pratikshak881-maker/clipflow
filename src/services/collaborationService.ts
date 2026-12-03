import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { WorkspaceRole } from "./authorizationService.js";

type CollaboratorRole = "editor" | "viewer";

interface WorkspaceManager {
  role: "owner" | "admin";
  owner_user_id: string;
}

function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function inTransaction<T>(
  operation: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function requireWorkspaceManager(
  client: PoolClient,
  userId: string,
  workspaceId: string
): Promise<WorkspaceManager> {
  const result = await client.query<WorkspaceManager>(
    `SELECT wm.role, w.owner_user_id
     FROM workspace_members AS wm
     JOIN workspaces AS w ON w.id = wm.workspace_id
     WHERE wm.workspace_id = $1 AND wm.user_id = $2
     FOR UPDATE OF wm, w`,
    [workspaceId, userId]
  );
  const manager = result.rows[0];
  if (!manager) {
    throw new HttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found");
  }
  if (!["owner", "admin"].includes(manager.role)) {
    throw new HttpError(
      403,
      "WORKSPACE_PERMISSION_DENIED",
      "Workspace owner or admin permission is required"
    );
  }
  return manager;
}

async function requireProjectManager(
  client: PoolClient,
  userId: string,
  projectId: string
): Promise<{ workspaceId: string }> {
  const result = await client.query<{ workspace_id: string; role: WorkspaceRole }>(
    `SELECT p.workspace_id, wm.role
     FROM projects AS p
     JOIN workspace_members AS wm
       ON wm.workspace_id = p.workspace_id
      AND wm.user_id = $2
     WHERE p.id = $1 AND p.status != 'deleted'
     FOR UPDATE OF p, wm`,
    [projectId, userId]
  );
  const project = result.rows[0];
  if (!project) {
    throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  if (project.role !== "owner" && project.role !== "admin") {
    throw new HttpError(
      403,
      "PROJECT_PERMISSION_DENIED",
      "Workspace owner or admin permission is required"
    );
  }
  if (!project.workspace_id) throw new Error("Project workspace scope is missing");
  return { workspaceId: project.workspace_id };
}

export async function listWorkspaceMembers(
  userId: string,
  workspaceId: string
): Promise<Record<string, unknown>[]> {
  return inTransaction(async (client) => {
    await requireWorkspaceManager(client, userId, workspaceId);
    const result = await client.query(
      `SELECT u.id, u.email, u.display_name, wm.role, wm.created_at
       FROM workspace_members AS wm
       JOIN users AS u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1
       ORDER BY CASE wm.role
                  WHEN 'owner' THEN 0
                  WHEN 'admin' THEN 1
                  WHEN 'editor' THEN 2
                  ELSE 3
                END,
                lower(u.email)`,
      [workspaceId]
    );
    return result.rows;
  });
}

export async function createWorkspaceInvitation(
  userId: string,
  workspaceId: string,
  emailInput: string,
  role: Exclude<WorkspaceRole, "owner">
): Promise<Record<string, unknown>> {
  const email = emailInput.trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new HttpError(400, "INVALID_EMAIL", "Enter a valid invitation email");
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  return inTransaction(async (client) => {
    const manager = await requireWorkspaceManager(client, userId, workspaceId);
    if (role === "admin" && manager.role !== "owner") {
      throw new HttpError(
        403,
        "WORKSPACE_PERMISSION_DENIED",
        "Only the workspace owner can invite an admin"
      );
    }
    const existingMember = await client.query(
      `SELECT 1 FROM workspace_members AS wm
       JOIN users AS u ON u.id = wm.user_id
       WHERE wm.workspace_id = $1 AND lower(u.email) = $2`,
      [workspaceId, email]
    );
    if (existingMember.rowCount) {
      throw new HttpError(
        409,
        "ALREADY_A_WORKSPACE_MEMBER",
        "This email address already belongs to the workspace"
      );
    }
    await client.query(
      `UPDATE workspace_invitations
       SET revoked_at = NOW()
       WHERE workspace_id = $1 AND lower(email) = $2
         AND accepted_at IS NULL AND revoked_at IS NULL
         AND expires_at <= NOW()`,
      [workspaceId, email]
    );

    try {
      const result = await client.query(
        `INSERT INTO workspace_invitations
           (workspace_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, workspace_id, email, role, expires_at, created_at`,
        [workspaceId, email, role, hashInvitationToken(token), userId, expiresAt]
      );
      return { ...result.rows[0], token };
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "23505"
      ) {
        throw new HttpError(
          409,
          "INVITATION_ALREADY_PENDING",
          "A pending invitation already exists for this email"
        );
      }
      throw error;
    }
  });
}

export async function listWorkspaceInvitations(
  userId: string,
  workspaceId: string
): Promise<Record<string, unknown>[]> {
  return inTransaction(async (client) => {
    await requireWorkspaceManager(client, userId, workspaceId);
    const result = await client.query(
      `SELECT id, email, role, expires_at, accepted_at, revoked_at, created_at
       FROM workspace_invitations
       WHERE workspace_id = $1
       ORDER BY created_at DESC
       LIMIT 100`,
      [workspaceId]
    );
    return result.rows;
  });
}

export async function revokeWorkspaceInvitation(
  userId: string,
  workspaceId: string,
  invitationId: string
): Promise<void> {
  await inTransaction(async (client) => {
    const manager = await requireWorkspaceManager(client, userId, workspaceId);
    const invitation = await client.query<{ role: string }>(
      `SELECT role
       FROM workspace_invitations
       WHERE id = $1 AND workspace_id = $2
         AND accepted_at IS NULL AND revoked_at IS NULL
       FOR UPDATE`,
      [invitationId, workspaceId]
    );
    const row = invitation.rows[0];
    if (!row) {
      throw new HttpError(404, "INVITATION_NOT_FOUND", "Pending invitation not found");
    }
    if (row.role === "admin" && manager.role !== "owner") {
      throw new HttpError(
        403,
        "WORKSPACE_PERMISSION_DENIED",
        "Only the workspace owner can revoke an admin invitation"
      );
    }
    await client.query(
      "UPDATE workspace_invitations SET revoked_at = NOW() WHERE id = $1",
      [invitationId]
    );
  });
}

export async function acceptWorkspaceInvitation(
  userId: string,
  emailInput: string,
  token: string
): Promise<{ workspaceId: string; role: WorkspaceRole }> {
  if (token.length < 32 || token.length > 128) {
    throw new HttpError(400, "INVALID_INVITATION", "Invitation token is invalid");
  }
  return inTransaction(async (client) => {
    const invitationResult = await client.query<{
      id: string;
      workspace_id: string;
      email: string;
      role: WorkspaceRole;
      expires_at: Date;
      accepted_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT id, workspace_id, email, role, expires_at, accepted_at, revoked_at
       FROM workspace_invitations
       WHERE token_hash = $1
       FOR UPDATE`,
      [hashInvitationToken(token)]
    );
    const invitation = invitationResult.rows[0];
    if (
      !invitation ||
      invitation.accepted_at ||
      invitation.revoked_at ||
      invitation.expires_at <= new Date()
    ) {
      throw new HttpError(404, "INVITATION_NOT_FOUND", "Invitation is invalid or expired");
    }
    if (invitation.email !== emailInput.trim().toLowerCase()) {
      throw new HttpError(
        403,
        "INVITATION_EMAIL_MISMATCH",
        "Sign in with the email address that received this invitation"
      );
    }
    await client.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, invited_by)
       VALUES ($1, $2, $3, (
         SELECT invited_by FROM workspace_invitations WHERE id = $4
       ))`,
      [invitation.workspace_id, userId, invitation.role, invitation.id]
    );
    await client.query(
      "UPDATE workspace_invitations SET accepted_at = NOW() WHERE id = $1",
      [invitation.id]
    );
    return { workspaceId: invitation.workspace_id, role: invitation.role };
  });
}

export async function updateWorkspaceMemberRole(
  actorId: string,
  workspaceId: string,
  memberId: string,
  role: Exclude<WorkspaceRole, "owner">
): Promise<void> {
  await inTransaction(async (client) => {
    const manager = await requireWorkspaceManager(client, actorId, workspaceId);
    const memberResult = await client.query<{ role: WorkspaceRole }>(
      `SELECT role
       FROM workspace_members
       WHERE workspace_id = $1 AND user_id = $2
       FOR UPDATE`,
      [workspaceId, memberId]
    );
    const member = memberResult.rows[0];
    if (!member || member.role === "owner") {
      throw new HttpError(404, "MEMBER_NOT_FOUND", "Workspace member not found");
    }
    if (
      manager.role !== "owner" &&
      (member.role === "admin" || role === "admin")
    ) {
      throw new HttpError(
        403,
        "WORKSPACE_PERMISSION_DENIED",
        "Only the workspace owner can manage admin roles"
      );
    }
    await client.query(
      `UPDATE workspace_members
       SET role = $3
       WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, memberId, role]
    );
  });
}

export async function removeWorkspaceMember(
  actorId: string,
  workspaceId: string,
  memberId: string
): Promise<void> {
  await inTransaction(async (client) => {
    const manager = await requireWorkspaceManager(client, actorId, workspaceId);
    const memberResult = await client.query<{ role: WorkspaceRole }>(
      `SELECT role
       FROM workspace_members
       WHERE workspace_id = $1 AND user_id = $2
       FOR UPDATE`,
      [workspaceId, memberId]
    );
    const member = memberResult.rows[0];
    if (!member || member.role === "owner") {
      throw new HttpError(404, "MEMBER_NOT_FOUND", "Workspace member not found");
    }
    if (manager.role !== "owner" && member.role === "admin") {
      throw new HttpError(
        403,
        "WORKSPACE_PERMISSION_DENIED",
        "Only the workspace owner can remove an admin"
      );
    }
    await client.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [workspaceId, memberId]
    );
  });
}

export async function listProjectMembers(
  userId: string,
  projectId: string
): Promise<Record<string, unknown>[]> {
  return inTransaction(async (client) => {
    const { workspaceId } = await requireProjectManager(client, userId, projectId);
    const result = await client.query(
      `SELECT u.id, u.email, u.display_name, wm.role AS workspace_role,
              COALESCE(pm.role, wm.role) AS project_role,
              pm.role IS NOT NULL AS has_project_override
       FROM workspace_members AS wm
       JOIN users AS u ON u.id = wm.user_id
       LEFT JOIN project_members AS pm
         ON pm.workspace_id = wm.workspace_id
        AND pm.project_id = $2
        AND pm.user_id = wm.user_id
       WHERE wm.workspace_id = $1
       ORDER BY lower(u.email)`,
      [workspaceId, projectId]
    );
    return result.rows;
  });
}

export async function setProjectMemberRole(
  actorId: string,
  projectId: string,
  memberId: string,
  role: CollaboratorRole | null
): Promise<void> {
  await inTransaction(async (client) => {
    const { workspaceId } = await requireProjectManager(client, actorId, projectId);
    const memberResult = await client.query<{ role: WorkspaceRole }>(
      `SELECT role FROM workspace_members
       WHERE workspace_id = $1 AND user_id = $2
       FOR UPDATE`,
      [workspaceId, memberId]
    );
    const member = memberResult.rows[0];
    if (!member) {
      throw new HttpError(404, "MEMBER_NOT_FOUND", "Workspace member not found");
    }
    if (member.role === "owner" || member.role === "admin") {
      throw new HttpError(
        409,
        "PROJECT_ROLE_INHERITED",
        "Workspace owners and admins always retain project management access"
      );
    }
    if (role === null) {
      await client.query(
        `DELETE FROM project_members
         WHERE workspace_id = $1 AND project_id = $2 AND user_id = $3`,
        [workspaceId, projectId, memberId]
      );
      return;
    }
    await client.query(
      `INSERT INTO project_members
         (workspace_id, project_id, user_id, role, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (workspace_id, project_id, user_id)
       DO UPDATE SET role = EXCLUDED.role, created_by = EXCLUDED.created_by,
                     updated_at = NOW()`,
      [workspaceId, projectId, memberId, role, actorId]
    );
  });
}
