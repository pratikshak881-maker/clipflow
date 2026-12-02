ALTER TABLE video_jobs
  DROP CONSTRAINT IF EXISTS video_jobs_workspace_fk,
  DROP CONSTRAINT IF EXISTS video_jobs_project_fk,
  DROP CONSTRAINT IF EXISTS video_jobs_media_asset_fk,
  DROP CONSTRAINT IF EXISTS video_jobs_requested_by_fk,
  DROP CONSTRAINT IF EXISTS video_jobs_project_requires_workspace_check,
  DROP CONSTRAINT IF EXISTS video_jobs_asset_requires_workspace_check;

DROP TRIGGER IF EXISTS set_updated_at ON video_jobs;
ALTER TABLE video_jobs
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS workspace_id,
  DROP COLUMN IF EXISTS project_id,
  DROP COLUMN IF EXISTS media_asset_id,
  DROP COLUMN IF EXISTS requested_by,
  DROP COLUMN IF EXISTS idempotency_key;

DROP TABLE IF EXISTS api_integrations;
DROP TABLE IF EXISTS subscription_plans;
DROP TABLE IF EXISTS usage_records;
DROP TABLE IF EXISTS activity_logs;
DROP TABLE IF EXISTS comments;
DROP TABLE IF EXISTS project_branches;
DROP TABLE IF EXISTS project_versions;
DROP TABLE IF EXISTS export_jobs;
DROP TABLE IF EXISTS generated_assets;
DROP TABLE IF EXISTS captions;
DROP TABLE IF EXISTS style_references;
DROP TABLE IF EXISTS creator_memory;
DROP TABLE IF EXISTS creator_preferences;
DROP TABLE IF EXISTS ai_workflow_steps;
DROP TABLE IF EXISTS ai_workflows;
DROP TABLE IF EXISTS prompts;
DROP TABLE IF EXISTS editing_operations;
DROP TABLE IF EXISTS timeline_clips;
DROP TABLE IF EXISTS timeline_tracks;
DROP TABLE IF EXISTS editing_sessions;
DROP TABLE IF EXISTS video_metadata;
DROP TABLE IF EXISTS media_assets;
DROP TABLE IF EXISTS projects;
DROP TABLE IF EXISTS workspace_members;
DROP TABLE IF EXISTS auth_sessions;
DROP TABLE IF EXISTS workspaces;
DROP TABLE IF EXISTS users;

DROP FUNCTION IF EXISTS set_updated_at();
