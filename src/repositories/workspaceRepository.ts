import { pool } from "../config/database.js";

export interface WorkspaceMembership {
  id: string;
  name: string;
  slug: string;
  role: "owner" | "admin" | "editor" | "viewer";
  createdAt: Date;
}

interface WorkspaceMembershipRow {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceMembership["role"];
  created_at: Date;
}

export async function listWorkspacesForUser(
  userId: string
): Promise<WorkspaceMembership[]> {
  const result = await pool.query<WorkspaceMembershipRow>(
    `SELECT w.id, w.name, w.slug, wm.role, wm.created_at
     FROM workspace_members AS wm
     JOIN workspaces AS w ON w.id = wm.workspace_id
     WHERE wm.user_id = $1
     ORDER BY wm.created_at, w.id`,
    [userId]
  );

  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    role: row.role,
    createdAt: row.created_at,
  }));
}
