import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import { getAuthorizedProjectScope, isUuid } from "./authorizationService.js";
import { getProjectTimeline } from "./timelineService.js";

export interface ProjectComment {
  id: string;
  content: string;
  timelineSeconds: number | null;
  authorName: string;
  authorId: string;
  createdAt: string;
}

export function normalizeComment(
  contentValue: unknown,
  secondsValue: unknown
): { content: string; timelineSeconds: number | null } {
  if (typeof contentValue !== "string") {
    throw new HttpError(400, "INVALID_COMMENT", "content must be a string");
  }
  const content = contentValue.trim();
  if (content.length < 1 || content.length > 2000) {
    throw new HttpError(400, "INVALID_COMMENT", "content must be 1 to 2000 characters");
  }
  if (secondsValue === undefined || secondsValue === null) {
    return { content, timelineSeconds: null };
  }
  if (
    typeof secondsValue !== "number" ||
    !Number.isFinite(secondsValue) ||
    secondsValue < 0 ||
    secondsValue > 14400
  ) {
    throw new HttpError(400, "INVALID_COMMENT", "timelineSeconds must be between 0 and 14400");
  }
  return { content, timelineSeconds: Math.round(secondsValue * 100) / 100 };
}

interface CommentRow {
  id: string;
  content: string;
  timeline_seconds: string | null;
  user_id: string;
  author_name: string;
  created_at: Date;
}

function toComment(row: CommentRow): ProjectComment {
  return {
    id: row.id,
    content: row.content,
    timelineSeconds: row.timeline_seconds === null ? null : Number(row.timeline_seconds),
    authorId: row.user_id,
    authorName: row.author_name,
    createdAt: row.created_at.toISOString(),
  };
}

const selectComment = `
  SELECT c.id, c.content, c.timeline_seconds, c.user_id, c.created_at,
         COALESCE(NULLIF(u.display_name, ''), split_part(u.email, '@', 1)) AS author_name
  FROM project_comments AS c
  JOIN users AS u ON u.id = c.user_id`;

export async function listProjectComments(
  userId: string,
  projectId: string
): Promise<ProjectComment[]> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const result = await pool.query<CommentRow>(
    `${selectComment}
     WHERE c.workspace_id = $1 AND c.project_id = $2
     ORDER BY c.created_at DESC LIMIT 100`,
    [scope.workspaceId, projectId]
  );
  return result.rows.map(toComment);
}

export async function addProjectComment(
  userId: string,
  projectId: string,
  body: { content?: unknown; timelineSeconds?: unknown }
): Promise<ProjectComment> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const { content, timelineSeconds } = normalizeComment(body.content, body.timelineSeconds);
  const inserted = await pool.query<{ id: string }>(
    `INSERT INTO project_comments (workspace_id, project_id, user_id, content, timeline_seconds)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [scope.workspaceId, projectId, userId, content, timelineSeconds]
  );
  const result = await pool.query<CommentRow>(`${selectComment} WHERE c.id = $1`, [
    inserted.rows[0]!.id,
  ]);
  return toComment(result.rows[0]!);
}

export async function deleteProjectComment(
  userId: string,
  projectId: string,
  commentId: string
): Promise<void> {
  if (!isUuid(commentId)) {
    throw new HttpError(400, "INVALID_COMMENT_ID", "Comment ID must be a valid UUID");
  }
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const canModerate = scope.role === "owner" || scope.role === "admin";
  const result = await pool.query(
    `DELETE FROM project_comments
     WHERE id = $1 AND project_id = $2 AND workspace_id = $3 AND ($4::boolean OR user_id = $5)`,
    [commentId, projectId, scope.workspaceId, canModerate, userId]
  );
  if (result.rowCount === 0) {
    throw new HttpError(404, "COMMENT_NOT_FOUND", "Comment not found, or you can only delete your own");
  }
}

export async function getProjectLiveState(
  userId: string,
  projectId: string
): Promise<{ revision: number; commentCount: number }> {
  const scope = await getAuthorizedProjectScope(userId, projectId, "read");
  const [timeline, comments] = await Promise.all([
    getProjectTimeline(userId, projectId),
    pool.query<{ total: string }>(
      "SELECT count(*) AS total FROM project_comments WHERE workspace_id = $1 AND project_id = $2",
      [scope.workspaceId, projectId]
    ),
  ]);
  return { revision: timeline.revision, commentCount: Number(comments.rows[0]?.total ?? 0) };
}
