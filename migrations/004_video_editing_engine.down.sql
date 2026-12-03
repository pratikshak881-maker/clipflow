DROP TABLE project_timelines;
DROP TABLE project_timeline_history;

DROP INDEX export_jobs_project_created_v2_idx;
DROP INDEX export_jobs_queue_idx;
DROP INDEX export_jobs_project_idempotency_unique;

ALTER TABLE export_jobs
  DROP CONSTRAINT export_jobs_output_asset_scope_fk,
  DROP CONSTRAINT export_jobs_timeline_snapshot_object_check,
  DROP CONSTRAINT export_jobs_workspace_project_id_unique,
  DROP COLUMN idempotency_key,
  DROP COLUMN completed_at,
  DROP COLUMN output_mime_type,
  DROP COLUMN output_filename,
  DROP COLUMN timeline_snapshot,
  DROP COLUMN timeline_revision,
  DROP COLUMN cancel_requested,
  DROP COLUMN next_attempt_at,
  DROP COLUMN locked_at,
  DROP COLUMN max_attempts,
  DROP COLUMN attempts,
  DROP COLUMN current_stage,
  DROP COLUMN progress;

ALTER TABLE generated_assets
  DROP CONSTRAINT generated_assets_workspace_project_id_unique;
