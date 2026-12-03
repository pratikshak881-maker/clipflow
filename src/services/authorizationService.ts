import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";

export type WorkspaceRole = "owner" | "admin" | "editor" | "viewer";
export type ProjectPermission = "read" | "edit" | "manage";

const rolesByPermission: Record<ProjectPermission, WorkspaceRole[]> = {
  read: ["owner", "admin", "editor", "viewer"],
  edit: ["owner", "admin", "editor"],
  manage: ["owner", "admin"],
};

interface MembershipRow {
  role: WorkspaceRole;
  project_status?: "active" | "archived" | "deleted";
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value
    )
  );
}

export async function requireWorkspaceRole(
  userId: string,
  workspaceId: string,
  allowedRoles: WorkspaceRole[]
): Promise<WorkspaceRole> {
  const result = await pool.query<{ role: WorkspaceRole }>(
    `SELECT role
     FROM workspace_members
     WHERE workspace_id = $1 AND user_id = $2`,
    [workspaceId, userId]
  );
  const role = result.rows[0]?.role;
  if (!role) {
    throw new HttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found");
  }
  if (!allowedRoles.includes(role)) {
    throw new HttpError(403, "WORKSPACE_PERMISSION_DENIED", "Insufficient workspace permissions");
  }
  return role;
}

export async function requireProjectPermission(
  userId: string,
  workspaceId: string,
  projectId: string,
  permission: ProjectPermission
): Promise<WorkspaceRole> {
  const result = await pool.query<MembershipRow>(
    `SELECT CASE
              WHEN wm.role IN ('owner', 'admin') THEN wm.role
              ELSE COALESCE(pm.role, wm.role)
            END AS role,
            p.status AS project_status
     FROM workspace_members AS wm
     JOIN projects AS p
       ON p.workspace_id = wm.workspace_id
     LEFT JOIN project_members AS pm
       ON pm.workspace_id = p.workspace_id
      AND pm.project_id = p.id
      AND pm.user_id = wm.user_id
     WHERE wm.workspace_id = $1
       AND p.id = $2
       AND wm.user_id = $3
       AND p.status != 'deleted'`,
    [workspaceId, projectId, userId]
  );
  const membership = result.rows[0];
  if (!membership) {
    throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  if (!rolesByPermission[permission].includes(membership.role)) {
    throw new HttpError(403, "PROJECT_PERMISSION_DENIED", "Insufficient project permissions");
  }
  if (permission !== "read" && membership.project_status !== "active") {
    throw new HttpError(409, "PROJECT_NOT_ACTIVE", "Project is not active");
  }
  return membership.role;
}

export async function getAuthorizedProjectScope(
  userId: string,
  projectId: string,
  permission: ProjectPermission
): Promise<{ workspaceId: string; role: WorkspaceRole }> {
  const result = await pool.query<{
    workspace_id: string;
    role: WorkspaceRole;
    project_status: "active" | "archived" | "deleted";
  }>(
    `SELECT p.workspace_id, p.status AS project_status,
            CASE
              WHEN wm.role IN ('owner', 'admin') THEN wm.role
              ELSE COALESCE(pm.role, wm.role)
            END AS role
     FROM projects AS p
     JOIN workspace_members AS wm
       ON wm.workspace_id = p.workspace_id
      AND wm.user_id = $2
     LEFT JOIN project_members AS pm
       ON pm.workspace_id = p.workspace_id
      AND pm.project_id = p.id
      AND pm.user_id = wm.user_id
     WHERE p.id = $1 AND p.status != 'deleted'`,
    [projectId, userId]
  );
  const project = result.rows[0];
  if (!project) {
    throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  if (!rolesByPermission[permission].includes(project.role)) {
    throw new HttpError(
      403,
      "PROJECT_PERMISSION_DENIED",
      "Insufficient project permissions"
    );
  }
  if (permission !== "read" && project.project_status !== "active") {
    throw new HttpError(409, "PROJECT_NOT_ACTIVE", "Project is not active");
  }
  return { workspaceId: project.workspace_id, role: project.role };
}

export async function getReadableAsset(
  userId: string,
  storageKey: string
): Promise<{ workspaceId: string; projectId: string; storageKey: string } | undefined> {
  const result = await pool.query<{
    workspace_id: string;
    project_id: string;
    storage_key: string;
  }>(
    `SELECT ma.workspace_id, ma.project_id, ma.storage_key
     FROM media_assets AS ma
     JOIN workspace_members AS wm
       ON wm.workspace_id = ma.workspace_id
      AND wm.user_id = $1
     JOIN projects AS p
       ON p.workspace_id = ma.workspace_id
      AND p.id = ma.project_id
     WHERE ma.storage_key = $2
       AND ma.status != 'deleted'
       AND p.status != 'deleted'
     LIMIT 1`,
    [userId, storageKey]
  );
  const asset = result.rows[0];
  return asset
    ? {
        workspaceId: asset.workspace_id,
        projectId: asset.project_id,
        storageKey: asset.storage_key,
      }
    : undefined;
}
