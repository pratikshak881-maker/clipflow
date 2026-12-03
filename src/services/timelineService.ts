import type { PoolClient } from "pg";
import { pool } from "../config/database.js";
import { HttpError } from "../middleware/errorHandler.js";
import type { ProjectPermission, WorkspaceRole } from "./authorizationService.js";
import { applyTimelineOperation } from "./timelineOperations.js";
import {
  defaultTimeline,
  timelineAssetIds,
  validateTimeline,
  type EditingTimeline,
} from "./timelineValidator.js";

interface ProjectScope {
  workspaceId: string;
  projectId: string;
  role: WorkspaceRole;
}

interface TimelineRow {
  current_revision: string | number;
  timeline: unknown;
  undo_stack: (string | number)[];
  redo_stack: (string | number)[];
}

interface TimelineState {
  revision: number;
  timeline: EditingTimeline;
  undoStack: number[];
  redoStack: number[];
}

const rolesByPermission: Record<ProjectPermission, WorkspaceRole[]> = {
  read: ["owner", "admin", "editor", "viewer"],
  edit: ["owner", "admin", "editor"],
  manage: ["owner", "admin"],
};

function revisionNumber(value: string | number): number {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new Error("Timeline revision is outside the supported integer range");
  }
  return revision;
}

function stackNumbers(value: (string | number)[]): number[] {
  return value.map(revisionNumber);
}

async function authorizeProject(
  client: PoolClient,
  userId: string,
  projectId: string,
  permission: ProjectPermission,
  lock: "share" | "update" = "share"
): Promise<ProjectScope> {
  const result = await client.query<{
    workspace_id: string;
    status: "active" | "archived" | "deleted";
    role: WorkspaceRole;
  }>(
    `SELECT p.workspace_id, p.status,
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
     FOR ${lock.toUpperCase()} OF p, wm`,
    [projectId, userId]
  );
  const project = result.rows[0];
  if (!project) {
    throw new HttpError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  if (!rolesByPermission[permission].includes(project.role)) {
    throw new HttpError(403, "PROJECT_PERMISSION_DENIED", "Insufficient project permissions");
  }
  if (permission !== "read" && project.status !== "active") {
    throw new HttpError(409, "PROJECT_NOT_ACTIVE", "Project is not active");
  }
  return {
    workspaceId: project.workspace_id,
    projectId,
    role: project.role,
  };
}

async function ensureTimeline(
  client: PoolClient,
  scope: ProjectScope,
  userId: string
): Promise<TimelineState> {
  const createdTimeline = defaultTimeline();
  const inserted = await client.query<TimelineRow>(
    `INSERT INTO project_timelines
       (workspace_id, project_id, timeline, updated_by)
     VALUES ($1, $2, $3::jsonb, $4)
     ON CONFLICT (project_id) DO NOTHING
     RETURNING current_revision, timeline, undo_stack, redo_stack`,
    [
      scope.workspaceId,
      scope.projectId,
      JSON.stringify(createdTimeline),
      userId,
    ]
  );
  if (inserted.rows[0]) {
    await client.query(
      `INSERT INTO project_timeline_history
         (workspace_id, project_id, revision, action_type, payload, timeline, created_by)
       VALUES ($1, $2, 0, 'initialize', '{}'::jsonb, $3::jsonb, $4)`,
      [scope.workspaceId, scope.projectId, JSON.stringify(createdTimeline), userId]
    );
    return {
      revision: 0,
      timeline: createdTimeline,
      undoStack: [],
      redoStack: [],
    };
  }

  const result = await client.query<TimelineRow>(
    `SELECT current_revision, timeline, undo_stack, redo_stack
     FROM project_timelines
     WHERE workspace_id = $1 AND project_id = $2
     FOR UPDATE`,
    [scope.workspaceId, scope.projectId]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Project timeline could not be loaded");
  return {
    revision: revisionNumber(row.current_revision),
    timeline: validateTimeline(row.timeline),
    undoStack: stackNumbers(row.undo_stack),
    redoStack: stackNumbers(row.redo_stack),
  };
}

async function validateAssetReferences(
  client: PoolClient,
  scope: ProjectScope,
  timeline: EditingTimeline
): Promise<void> {
  const ids = timelineAssetIds(timeline);
  if (ids.length === 0) return;

  const result = await client.query<{
    id: string;
    mime_type: string;
    status: string;
  }>(
    `SELECT id, mime_type, status
     FROM media_assets
     WHERE workspace_id = $1
       AND project_id = $2
       AND id = ANY($3::uuid[])`,
    [scope.workspaceId, scope.projectId, ids]
  );
  if (result.rowCount !== ids.length) {
    throw new HttpError(404, "MEDIA_NOT_FOUND", "One or more timeline assets were not found");
  }
  const assets = new Map(result.rows.map((asset) => [asset.id, asset]));

  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      if (!clip.assetId) continue;
      const asset = assets.get(clip.assetId);
      if (!asset) throw new Error("Validated timeline asset disappeared");
      if (asset.status !== "ready") {
        throw new HttpError(409, "MEDIA_NOT_READY", "Timeline assets must finish processing first");
      }
      const validType =
        (clip.type === "video" && asset.mime_type.startsWith("video/")) ||
        (clip.type === "audio" &&
          (asset.mime_type.startsWith("audio/") || asset.mime_type.startsWith("video/"))) ||
        (clip.type === "image" && asset.mime_type.startsWith("image/"));
      if (!validType) {
        throw new HttpError(
          400,
          "MEDIA_TYPE_MISMATCH",
          `Asset type does not match ${clip.type} clip`
        );
      }
    }
  }
}

async function replaceTimelineAssetReferences(
  client: PoolClient,
  scope: ProjectScope,
  timeline: EditingTimeline
): Promise<void> {
  await client.query(
    `DELETE FROM project_timeline_assets
     WHERE workspace_id = $1 AND project_id = $2`,
    [scope.workspaceId, scope.projectId]
  );
  for (const assetId of timelineAssetIds(timeline)) {
    await client.query(
      `INSERT INTO project_timeline_assets (workspace_id, project_id, media_asset_id)
       VALUES ($1, $2, $3)`,
      [scope.workspaceId, scope.projectId, assetId]
    );
  }
}

async function appendRevision(
  client: PoolClient,
  scope: ProjectScope,
  userId: string,
  current: TimelineState,
  timeline: EditingTimeline,
  actionType: string,
  payload: unknown
): Promise<TimelineState> {
  const normalized = validateTimeline(timeline);
  await validateAssetReferences(client, scope, normalized);
  await replaceTimelineAssetReferences(client, scope, normalized);

  const revision = current.revision + 1;
  const payloadJson = JSON.stringify(payload);
  const timelineJson = JSON.stringify(normalized);
  await client.query(
    `INSERT INTO project_timeline_history
       (workspace_id, project_id, revision, parent_revision,
        action_type, payload, timeline, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
    [
      scope.workspaceId,
      scope.projectId,
      revision,
      current.revision,
      actionType,
      payloadJson,
      timelineJson,
      userId,
    ]
  );
  for (const assetId of timelineAssetIds(normalized)) {
    await client.query(
      `INSERT INTO project_timeline_history_assets
         (workspace_id, project_id, revision, media_asset_id)
       VALUES ($1, $2, $3, $4)`,
      [scope.workspaceId, scope.projectId, revision, assetId]
    );
  }
  await client.query(
    `UPDATE project_timelines
     SET current_revision = $3,
         timeline = $4::jsonb,
         undo_stack = $5::bigint[],
         redo_stack = '{}',
         updated_by = $6,
         updated_at = NOW()
     WHERE workspace_id = $1 AND project_id = $2`,
    [
      scope.workspaceId,
      scope.projectId,
      revision,
      timelineJson,
      [...current.undoStack, current.revision],
      userId,
    ]
  );
  await client.query(
    `INSERT INTO editing_operations
       (workspace_id, project_id, user_id, operation_type, payload, inverse_payload)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
    [
      scope.workspaceId,
      scope.projectId,
      userId,
      actionType,
      payloadJson,
      JSON.stringify({ revision: current.revision }),
    ]
  );
  await client.query(
    `UPDATE projects SET updated_at = NOW()
     WHERE workspace_id = $1 AND id = $2`,
    [scope.workspaceId, scope.projectId]
  );
  return {
    revision,
    timeline: normalized,
    undoStack: [...current.undoStack, current.revision],
    redoStack: [],
  };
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

export async function getProjectTimeline(
  userId: string,
  projectId: string
): Promise<TimelineState> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "read");
    return ensureTimeline(client, scope, userId);
  });
}

export async function saveProjectTimeline(
  userId: string,
  projectId: string,
  expectedRevision: number,
  value: unknown
): Promise<TimelineState> {
  const timeline = validateTimeline(value);
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "edit", "update");
    const current = await ensureTimeline(client, scope, userId);
    if (current.revision !== expectedRevision) {
      throw new HttpError(
        409,
        "TIMELINE_REVISION_CONFLICT",
        "The timeline changed; reload it before saving"
      );
    }
    return appendRevision(
      client,
      scope,
      userId,
      current,
      timeline,
      "autosave",
      { expectedRevision }
    );
  });
}

export async function performProjectTimelineOperation(
  userId: string,
  projectId: string,
  expectedRevision: number,
  operation: unknown
): Promise<TimelineState> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "edit", "update");
    const current = await ensureTimeline(client, scope, userId);
    if (current.revision !== expectedRevision) {
      throw new HttpError(
        409,
        "TIMELINE_REVISION_CONFLICT",
        "The timeline changed; reload it before applying this operation"
      );
    }
    const result = applyTimelineOperation(current.timeline, operation);
    return appendRevision(
      client,
      scope,
      userId,
      current,
      result.timeline,
      result.type,
      operation
    );
  });
}

export async function performAssistantTimelineOperations(
  userId: string,
  projectId: string,
  expectedRevision: number,
  workflowId: string,
  operations: Record<string, unknown>[],
  completeWorkflow = true
): Promise<TimelineState> {
  if (operations.length === 0) {
    throw new Error("Assistant timeline execution requires at least one operation");
  }
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "edit", "update");
    const workflow = await client.query(
      `SELECT id
       FROM ai_workflows
       WHERE id = $1 AND workspace_id = $2 AND project_id = $3
         AND user_id = $4 AND status = 'running'
       FOR UPDATE`,
      [workflowId, scope.workspaceId, projectId, userId]
    );
    if (workflow.rowCount !== 1) {
      throw new HttpError(409, "AI_WORKFLOW_NOT_RUNNING", "Assistant workflow is no longer active");
    }

    let current = await ensureTimeline(client, scope, userId);
    if (current.revision !== expectedRevision) {
      throw new HttpError(
        409,
        "TIMELINE_REVISION_CONFLICT",
        "The timeline changed while the assistant was preparing edits"
      );
    }

    for (const [stepOrder, operation] of operations.entries()) {
      const result = applyTimelineOperation(current.timeline, operation);
      current = await appendRevision(
        client,
        scope,
        userId,
        current,
        result.timeline,
        `ai_${result.type}`,
        { workflowId, operation }
      );
      const step = await client.query(
        `UPDATE ai_workflow_steps
         SET status = 'completed', output = $3::jsonb,
             completed_at = NOW(), error = NULL
         WHERE workflow_id = $1 AND step_order = $2`,
        [workflowId, stepOrder, JSON.stringify({ revision: current.revision })]
      );
      if (step.rowCount !== 1) {
        throw new Error("Assistant workflow step could not be completed");
      }
    }
    if (!completeWorkflow) return current;

    const completedWorkflow = await client.query(
      `UPDATE ai_workflows
       SET status = 'completed', error = NULL, updated_at = NOW()
       WHERE id = $1 AND workspace_id = $2 AND project_id = $3`,
      [workflowId, scope.workspaceId, projectId]
    );
    if (completedWorkflow.rowCount !== 1) {
      throw new Error("Assistant workflow could not be completed");
    }
    await client.query(
      `UPDATE prompts
       SET status = 'completed', updated_at = NOW()
       WHERE id = (
         SELECT prompt_id FROM ai_workflows
         WHERE id = $1 AND workspace_id = $2 AND project_id = $3
       )`,
      [workflowId, scope.workspaceId, projectId]
    );
    return current;
  });
}

export async function changeProjectTimelineHistory(
  userId: string,
  projectId: string,
  expectedRevision: number,
  direction: "undo" | "redo"
): Promise<TimelineState> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "edit", "update");
    const current = await ensureTimeline(client, scope, userId);
    if (current.revision !== expectedRevision) {
      throw new HttpError(
        409,
        "TIMELINE_REVISION_CONFLICT",
        "The timeline changed; reload it before changing history"
      );
    }
    const sourceStack = direction === "undo" ? current.undoStack : current.redoStack;
    const targetRevision = sourceStack.at(-1);
    if (targetRevision === undefined) {
      throw new HttpError(409, "NO_HISTORY", `There is no timeline state to ${direction}`);
    }
    const historyResult = await client.query<{ timeline: unknown }>(
      `SELECT timeline
       FROM project_timeline_history
       WHERE workspace_id = $1 AND project_id = $2 AND revision = $3`,
      [scope.workspaceId, projectId, targetRevision]
    );
    const target = historyResult.rows[0];
    if (!target) throw new Error("Timeline history stack refers to a missing snapshot");
    const timeline = validateTimeline(target.timeline);
    await validateAssetReferences(client, scope, timeline);
    await replaceTimelineAssetReferences(client, scope, timeline);

    const nextUndo =
      direction === "undo"
        ? current.undoStack.slice(0, -1)
        : [...current.undoStack, current.revision];
    const nextRedo =
      direction === "undo"
        ? [...current.redoStack, current.revision]
        : current.redoStack.slice(0, -1);
    await client.query(
      `UPDATE project_timelines
       SET current_revision = $3,
           timeline = $4::jsonb,
           undo_stack = $5::bigint[],
           redo_stack = $6::bigint[],
           updated_by = $7,
           updated_at = NOW()
       WHERE workspace_id = $1 AND project_id = $2`,
      [
        scope.workspaceId,
        projectId,
        targetRevision,
        JSON.stringify(timeline),
        nextUndo,
        nextRedo,
        userId,
      ]
    );
    await client.query(
      `INSERT INTO editing_operations
         (workspace_id, project_id, user_id, operation_type, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [
        scope.workspaceId,
        projectId,
        userId,
        direction,
        JSON.stringify({ fromRevision: current.revision, toRevision: targetRevision }),
      ]
    );
    return {
      revision: targetRevision,
      timeline,
      undoStack: nextUndo,
      redoStack: nextRedo,
    };
  });
}

export async function listProjectOperations(
  userId: string,
  projectId: string,
  limit: number
): Promise<Record<string, unknown>[]> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "read");
    const result = await client.query(
      `SELECT id, operation_type, payload, user_id, created_at
       FROM editing_operations
       WHERE workspace_id = $1 AND project_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
      [scope.workspaceId, projectId, limit]
    );
    return result.rows;
  });
}

export async function createProjectVersion(
  userId: string,
  projectId: string,
  description: string | null
): Promise<Record<string, unknown>> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "edit", "update");
    await client.query(
      "SELECT id FROM projects WHERE workspace_id = $1 AND id = $2 FOR UPDATE",
      [scope.workspaceId, projectId]
    );
    const current = await ensureTimeline(client, scope, userId);
    await validateAssetReferences(client, scope, current.timeline);
    const latestResult = await client.query<{
      id: string;
      version_number: number;
    }>(
      `SELECT id, version_number
       FROM project_versions
       WHERE workspace_id = $1 AND project_id = $2
       ORDER BY version_number DESC
       LIMIT 1`,
      [scope.workspaceId, projectId]
    );
    const parent = latestResult.rows[0];
    const versionNumber = (parent?.version_number ?? 0) + 1;
    const result = await client.query(
      `INSERT INTO project_versions
         (workspace_id, project_id, version_number, parent_version_id,
          snapshot, created_by, description)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
       RETURNING id, version_number, description, created_by, created_at`,
      [
        scope.workspaceId,
        projectId,
        versionNumber,
        parent?.id ?? null,
        JSON.stringify({ timeline: current.timeline, revision: current.revision }),
        userId,
        description,
      ]
    );
    const version = result.rows[0];
    if (!version) throw new Error("Project version creation returned no row");
    for (const assetId of timelineAssetIds(current.timeline)) {
      await client.query(
        `INSERT INTO project_version_assets
           (workspace_id, project_id, version_id, media_asset_id)
         VALUES ($1, $2, $3, $4)`,
        [scope.workspaceId, projectId, version.id, assetId]
      );
    }
    return version;
  });
}

export async function listProjectVersions(
  userId: string,
  projectId: string
): Promise<Record<string, unknown>[]> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "read");
    const result = await client.query(
      `SELECT id, version_number, parent_version_id, description,
              created_by, created_at
       FROM project_versions
       WHERE workspace_id = $1 AND project_id = $2
       ORDER BY version_number DESC`,
      [scope.workspaceId, projectId]
    );
    return result.rows;
  });
}

export async function getProjectVersion(
  userId: string,
  projectId: string,
  versionId: string
): Promise<Record<string, unknown>> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "read");
    const result = await client.query(
      `SELECT id, version_number, parent_version_id, snapshot,
              description, created_by, created_at
       FROM project_versions
       WHERE workspace_id = $1 AND project_id = $2 AND id = $3`,
      [scope.workspaceId, projectId, versionId]
    );
    const version = result.rows[0];
    if (!version) throw new HttpError(404, "VERSION_NOT_FOUND", "Project version not found");
    return version;
  });
}

export async function restoreProjectVersion(
  userId: string,
  projectId: string,
  versionId: string,
  expectedRevision: number
): Promise<TimelineState> {
  return inTransaction(async (client) => {
    const scope = await authorizeProject(client, userId, projectId, "edit", "update");
    const current = await ensureTimeline(client, scope, userId);
    if (current.revision !== expectedRevision) {
      throw new HttpError(
        409,
        "TIMELINE_REVISION_CONFLICT",
        "The timeline changed; reload it before restoring a version"
      );
    }
    const result = await client.query<{ snapshot: { timeline?: unknown } }>(
      `SELECT snapshot
       FROM project_versions
       WHERE workspace_id = $1 AND project_id = $2 AND id = $3`,
      [scope.workspaceId, projectId, versionId]
    );
    const snapshot = result.rows[0]?.snapshot;
    if (!snapshot || snapshot.timeline === undefined) {
      throw new HttpError(404, "VERSION_NOT_FOUND", "Project version not found");
    }
    return appendRevision(
      client,
      scope,
      userId,
      current,
      validateTimeline(snapshot.timeline),
      "restore_version",
      { versionId }
    );
  });
}
