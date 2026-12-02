CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  password_hash text NOT NULL,
  display_name text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique
  ON users (lower(email));

CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  rotated_from_id uuid REFERENCES auth_sessions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS auth_sessions_user_expiry_idx
  ON auth_sessions (user_id, expires_at);

CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  invited_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS workspace_members_user_idx
  ON workspace_members (user_id, workspace_id);

CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'archived', 'deleted')),
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);
CREATE INDEX IF NOT EXISTS projects_workspace_updated_idx
  ON projects (workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS media_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid,
  uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
  original_filename text NOT NULL,
  storage_provider text NOT NULL DEFAULT 'local'
    CHECK (storage_provider IN ('local', 's3')),
  storage_key text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  checksum_sha256 text,
  status text NOT NULL DEFAULT 'ready'
    CHECK (status IN ('uploading', 'processing', 'ready', 'failed', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, storage_key),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS media_assets_workspace_checksum_unique
  ON media_assets (workspace_id, checksum_sha256)
  WHERE checksum_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS media_assets_project_created_idx
  ON media_assets (workspace_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS video_metadata (
  media_asset_id uuid PRIMARY KEY REFERENCES media_assets(id) ON DELETE CASCADE,
  duration_seconds numeric CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  width integer CHECK (width IS NULL OR width > 0),
  height integer CHECK (height IS NULL OR height > 0),
  frame_rate numeric CHECK (frame_rate IS NULL OR frame_rate > 0),
  video_codec text,
  audio_codec text,
  has_audio boolean,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS video_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  filename text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  video_info jsonb,
  thumbnail text,
  error text,
  current_stage text NOT NULL DEFAULT 'Queued',
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  locked_at timestamptz,
  next_attempt_at timestamptz
);

ALTER TABLE video_jobs
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS workspace_id uuid,
  ADD COLUMN IF NOT EXISTS project_id uuid,
  ADD COLUMN IF NOT EXISTS media_asset_id uuid,
  ADD COLUMN IF NOT EXISTS requested_by uuid,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE video_jobs
  ADD CONSTRAINT video_jobs_workspace_fk
    FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
  ADD CONSTRAINT video_jobs_project_fk
    FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT video_jobs_media_asset_fk
    FOREIGN KEY (workspace_id, media_asset_id)
    REFERENCES media_assets(workspace_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT video_jobs_requested_by_fk
    FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT video_jobs_project_requires_workspace_check
    CHECK (project_id IS NULL OR workspace_id IS NOT NULL),
  ADD CONSTRAINT video_jobs_asset_requires_workspace_check
    CHECK (media_asset_id IS NULL OR workspace_id IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS video_jobs_idempotency_unique
  ON video_jobs (idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS video_jobs_status_created_idx
  ON video_jobs (status, created_at);
CREATE INDEX IF NOT EXISTS video_jobs_stale_lock_idx
  ON video_jobs (locked_at)
  WHERE status = 'processing';
CREATE INDEX IF NOT EXISTS video_jobs_workspace_created_idx
  ON video_jobs (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS editing_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT 'Untitled session',
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'closed', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS editing_sessions_project_updated_idx
  ON editing_sessions (workspace_id, project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS timeline_tracks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  session_id uuid NOT NULL,
  track_type text NOT NULL
    CHECK (track_type IN ('video', 'audio', 'image', 'text', 'overlay')),
  name text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  muted boolean NOT NULL DEFAULT false,
  hidden boolean NOT NULL DEFAULT false,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, id),
  UNIQUE (session_id, position),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, session_id)
    REFERENCES editing_sessions(workspace_id, project_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS timeline_clips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  track_id uuid NOT NULL,
  media_asset_id uuid,
  clip_type text NOT NULL
    CHECK (clip_type IN ('video', 'audio', 'image', 'text', 'generated')),
  timeline_start_seconds numeric NOT NULL DEFAULT 0
    CHECK (timeline_start_seconds >= 0),
  source_start_seconds numeric NOT NULL DEFAULT 0
    CHECK (source_start_seconds >= 0),
  source_end_seconds numeric
    CHECK (source_end_seconds IS NULL OR source_end_seconds > source_start_seconds),
  playback_rate numeric NOT NULL DEFAULT 1 CHECK (playback_rate > 0),
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, track_id)
    REFERENCES timeline_tracks(workspace_id, project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, media_asset_id)
    REFERENCES media_assets(workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS timeline_clips_track_start_idx
  ON timeline_clips (track_id, timeline_start_seconds);

CREATE TABLE IF NOT EXISTS editing_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  session_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  operation_type text NOT NULL,
  payload jsonb NOT NULL,
  inverse_payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, session_id)
    REFERENCES editing_sessions(workspace_id, project_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS editing_operations_project_created_idx
  ON editing_operations (workspace_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS prompts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  session_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  prompt_text text NOT NULL,
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'planned', 'running', 'completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, session_id)
    REFERENCES editing_sessions(workspace_id, project_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS prompts_project_created_idx
  ON prompts (workspace_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  prompt_id uuid REFERENCES prompts(id) ON DELETE SET NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  provider text NOT NULL,
  model text,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'planning', 'running', 'completed', 'failed', 'cancelled')),
  plan jsonb,
  error text,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_workflows_idempotency_unique
  ON ai_workflows (workspace_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ai_workflows_project_created_idx
  ON ai_workflows (workspace_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ai_workflow_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id uuid NOT NULL REFERENCES ai_workflows(id) ON DELETE CASCADE,
  step_order integer NOT NULL CHECK (step_order >= 0),
  tool_name text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'skipped')),
  input jsonb NOT NULL DEFAULT '{}'::jsonb,
  output jsonb,
  error text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, step_order)
);

CREATE TABLE IF NOT EXISTS creator_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS creator_preferences_user_global_unique
  ON creator_preferences (user_id) WHERE workspace_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS creator_preferences_user_workspace_unique
  ON creator_preferences (user_id, workspace_id) WHERE workspace_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS creator_memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  memory_key text NOT NULL,
  memory_value jsonb NOT NULL,
  source text NOT NULL DEFAULT 'user',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS creator_memory_user_global_key_unique
  ON creator_memory (user_id, memory_key) WHERE workspace_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS creator_memory_user_workspace_key_unique
  ON creator_memory (user_id, workspace_id, memory_key) WHERE workspace_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS style_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid,
  media_asset_id uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  reference_type text NOT NULL CHECK (reference_type IN ('image', 'video')),
  style_attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, media_asset_id)
    REFERENCES media_assets(workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS style_references_workspace_created_idx
  ON style_references (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS captions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid,
  media_asset_id uuid,
  language text NOT NULL DEFAULT 'und',
  source text NOT NULL DEFAULT 'generated',
  content jsonb NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, media_asset_id)
    REFERENCES media_assets(workspace_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS captions_project_created_idx
  ON captions (workspace_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS generated_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid,
  source_job_id uuid REFERENCES video_jobs(id) ON DELETE SET NULL,
  asset_type text NOT NULL,
  storage_provider text NOT NULL DEFAULT 'local'
    CHECK (storage_provider IN ('local', 's3')),
  storage_key text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  UNIQUE (workspace_id, storage_key)
);

CREATE TABLE IF NOT EXISTS export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  requested_by uuid REFERENCES users(id) ON DELETE SET NULL,
  video_job_id uuid REFERENCES video_jobs(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed', 'cancelled')),
  export_settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_asset_id uuid REFERENCES generated_assets(id) ON DELETE SET NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS export_jobs_project_created_idx
  ON export_jobs (workspace_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS project_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number > 0),
  parent_version_id uuid,
  snapshot jsonb NOT NULL,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, id),
  UNIQUE (project_id, version_number),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, parent_version_id)
    REFERENCES project_versions(workspace_id, project_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS project_versions_project_created_idx
  ON project_versions (project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS project_branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  name text NOT NULL,
  head_version_id uuid,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, head_version_id)
    REFERENCES project_versions(workspace_id, project_id, id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  parent_comment_id uuid,
  body text NOT NULL,
  timestamp_seconds numeric CHECK (timestamp_seconds IS NULL OR timestamp_seconds >= 0),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, parent_comment_id)
    REFERENCES comments(workspace_id, project_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS comments_project_created_idx
  ON comments (workspace_id, project_id, created_at);

CREATE TABLE IF NOT EXISTS activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS activity_logs_workspace_created_idx
  ON activity_logs (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activity_logs_project_created_idx
  ON activity_logs (workspace_id, project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id uuid,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  operation text NOT NULL,
  units numeric NOT NULL CHECK (units >= 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS usage_records_workspace_created_idx
  ON usage_records (workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  limits jsonb NOT NULL DEFAULT '{}'::jsonb,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  provider text NOT NULL,
  status text NOT NULL DEFAULT 'configured'
    CHECK (status IN ('configured', 'disabled', 'error')),
  credential_ref text,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider)
);

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'users', 'workspaces', 'projects', 'media_assets', 'video_metadata',
    'video_jobs', 'editing_sessions', 'timeline_tracks', 'timeline_clips',
    'prompts', 'ai_workflows', 'creator_preferences', 'creator_memory',
    'style_references', 'captions', 'export_jobs', 'project_branches',
    'comments', 'subscription_plans', 'api_integrations'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS set_updated_at ON %I', table_name);
    EXECUTE format(
      'CREATE TRIGGER set_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
      table_name
    );
  END LOOP;
END;
$$;
