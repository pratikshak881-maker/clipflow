CREATE TABLE project_timelines (
  project_id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  current_revision bigint NOT NULL DEFAULT 0 CHECK (current_revision >= 0),
  timeline jsonb NOT NULL DEFAULT
    '{"schemaVersion":1,"width":1280,"height":720,"frameRate":30,"tracks":[]}'::jsonb
    CHECK (jsonb_typeof(timeline) = 'object'),
  undo_stack bigint[] NOT NULL DEFAULT '{}',
  redo_stack bigint[] NOT NULL DEFAULT '{}',
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE project_timeline_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision >= 0),
  parent_revision bigint,
  action_type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(payload) = 'object'),
  timeline jsonb NOT NULL CHECK (jsonb_typeof(timeline) = 'object'),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, revision),
  UNIQUE (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, parent_revision)
    REFERENCES project_timeline_history(workspace_id, project_id, revision)
    ON DELETE RESTRICT
);

ALTER TABLE project_timelines
  ADD CONSTRAINT project_timelines_current_history_fk
  FOREIGN KEY (workspace_id, project_id, current_revision)
  REFERENCES project_timeline_history(workspace_id, project_id, revision)
  DEFERRABLE INITIALLY DEFERRED;

CREATE INDEX project_timeline_history_project_created_idx
  ON project_timeline_history (workspace_id, project_id, created_at DESC);

ALTER TABLE generated_assets
  ADD CONSTRAINT generated_assets_workspace_project_id_unique
  UNIQUE (workspace_id, project_id, id);

ALTER TABLE export_jobs
  ADD COLUMN progress integer NOT NULL DEFAULT 0
    CHECK (progress BETWEEN 0 AND 100),
  ADD COLUMN current_stage text NOT NULL DEFAULT 'Queued',
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  ADD COLUMN max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  ADD COLUMN locked_at timestamptz,
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN cancel_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN timeline_revision bigint,
  ADD COLUMN timeline_snapshot jsonb,
  ADD COLUMN output_filename text,
  ADD COLUMN output_mime_type text,
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN idempotency_key text,
  ADD CONSTRAINT export_jobs_workspace_project_id_unique
    UNIQUE (workspace_id, project_id, id),
  ADD CONSTRAINT export_jobs_timeline_snapshot_object_check
    CHECK (timeline_snapshot IS NULL OR jsonb_typeof(timeline_snapshot) = 'object'),
  ADD CONSTRAINT export_jobs_output_asset_scope_fk
    FOREIGN KEY (workspace_id, project_id, output_asset_id)
    REFERENCES generated_assets(workspace_id, project_id, id)
    ON DELETE NO ACTION;

CREATE UNIQUE INDEX export_jobs_project_idempotency_unique
  ON export_jobs (workspace_id, project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX export_jobs_queue_idx
  ON export_jobs (status, next_attempt_at, created_at)
  WHERE status IN ('queued', 'processing');
CREATE INDEX export_jobs_project_created_v2_idx
  ON export_jobs (workspace_id, project_id, created_at DESC);

