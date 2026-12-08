import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { WorkspaceRole } from "./authorizationService.js";
import { requireWorkspaceRole } from "./authorizationService.js";
import {
  assertProjectCapacity,
  logAccountActivity,
} from "./accountService.js";

const readableRoles: WorkspaceRole[] = ["owner", "admin", "editor", "viewer"];
const editableRoles: WorkspaceRole[] = ["owner", "admin", "editor"];

export interface ProjectRecord {
  id: string;
  workspace_id: string;
  title: string;
  description: string | null;
  role?: WorkspaceRole;
  status: "active" | "archived" | "deleted";
  created_at: Date;
  updated_at: Date;
}

export async function listWorkspaceProjects(
  userId: string,
  workspaceId: string
): Promise<Record<string, unknown>[]> {
  const result = await pool.query(
    `SELECT p.id, p.workspace_id, p.title, p.description, p.status,
            p.created_at, p.updated_at,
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
     WHERE p.workspace_id = $1 AND p.status != 'deleted'
     ORDER BY p.updated_at DESC, p.id`,
    [workspaceId, userId]
  );
  if (result.rowCount === 0) {
    await requireWorkspaceRole(userId, workspaceId, readableRoles);
  }
  return result.rows;
}

export async function createWorkspaceProject(
  userId: string,
  workspaceId: string,
  title: string
): Promise<Record<string, unknown>> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const membership = await client.query<{ role: WorkspaceRole }>(
      `SELECT role
       FROM workspace_members
       WHERE workspace_id = $1 AND user_id = $2
       FOR SHARE`,
      [workspaceId, userId]
    );
    const role = membership.rows[0]?.role;
    if (!role) {
      throw new HttpError(404, "WORKSPACE_NOT_FOUND", "Workspace not found");
    }
    if (!editableRoles.includes(role)) {
      throw new HttpError(
        403,
        "WORKSPACE_PERMISSION_DENIED",
        "Insufficient workspace permissions"
      );
    }
    await assertProjectCapacity(client, userId, workspaceId);

    const result = await client.query(
      `INSERT INTO projects (workspace_id, created_by, title)
       VALUES ($1, $2, $3)
       RETURNING id, workspace_id, title, description, status, created_at, updated_at`,
      [workspaceId, userId, title]
    );
    const project = result.rows[0];
    if (!project) throw new Error("Project creation returned no project");
    await logAccountActivity(client, userId, "project", "Created a project", {
      projectId: project.id,
      title: project.title,
    });
    await client.query("COMMIT");
    return project;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getProjectForUser(
  userId: string,
  projectId: string
): Promise<ProjectRecord> {
  const result = await pool.query<ProjectRecord>(
    `SELECT p.id, p.workspace_id, p.title, p.description, p.status,
            p.created_at, p.updated_at
     FROM projects AS p
     JOIN workspace_members AS wm
       ON wm.workspace_id = p.workspace_id
      AND wm.user_id = $2
     WHERE p.id = $1 AND p.status != 'deleted'`,
    [projectId, userId]
  );
  const project = result.rows[0];
  if (!project) {
    throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  return project;
}

export async function updateProject(
  userId: string,
  projectId: string,
  changes: { title?: string; description?: string | null }
): Promise<ProjectRecord> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const projectResult = await client.query<ProjectRecord & { role: WorkspaceRole }>(
      `SELECT p.id, p.workspace_id, p.title, p.description, p.status,
              p.created_at, p.updated_at,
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
       WHERE p.id = $1 AND p.status != 'deleted'
       FOR UPDATE OF p, wm`,
      [projectId, userId]
    );
    const project = projectResult.rows[0];
    if (!project) throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
    if (!editableRoles.includes(project.role)) {
      throw new HttpError(403, "PROJECT_PERMISSION_DENIED", "Insufficient project permissions");
    }
    if (project.status !== "active") {
      throw new HttpError(409, "PROJECT_NOT_ACTIVE", "Project is not active");
    }

    const result = await client.query<ProjectRecord>(
      `UPDATE projects
       SET title = COALESCE($3, title),
           description = CASE WHEN $4::boolean THEN $5::text ELSE description END,
           updated_at = NOW()
       WHERE id = $1 AND workspace_id = $2
       RETURNING id, workspace_id, title, description, status, created_at, updated_at`,
      [
        projectId,
        project.workspace_id,
        changes.title ?? null,
        Object.hasOwn(changes, "description"),
        changes.description ?? null,
      ]
    );
    const updated = result.rows[0];
    if (!updated) throw new Error("Project update returned no row");
    await client.query("COMMIT");
    return updated;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteProject(
  userId: string,
  projectId: string
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const projectResult = await client.query<{
      workspace_id: string;
      role: WorkspaceRole;
    }>(
      `SELECT p.workspace_id,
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
       WHERE p.id = $1 AND p.status != 'deleted'
       FOR UPDATE OF p, wm`,
      [projectId, userId]
    );
    const project = projectResult.rows[0];
    if (!project) throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
    if (!["owner", "admin"].includes(project.role)) {
      throw new HttpError(403, "PROJECT_PERMISSION_DENIED", "Insufficient project permissions");
    }
    await client.query(
      `UPDATE projects SET status = 'deleted', updated_at = NOW()
       WHERE id = $1 AND workspace_id = $2`,
      [projectId, project.workspace_id]
    );
    await client.query(
      `UPDATE export_jobs
       SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
           cancel_requested = CASE WHEN status = 'processing' THEN true ELSE cancel_requested END,
           updated_at = NOW()
       WHERE project_id = $1 AND workspace_id = $2
         AND status IN ('queued', 'processing')`,
      [projectId, project.workspace_id]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
