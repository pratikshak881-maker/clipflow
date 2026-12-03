CREATE INDEX IF NOT EXISTS video_jobs_project_created_idx
  ON video_jobs (workspace_id, project_id, created_at DESC)
  WHERE workspace_id IS NOT NULL AND project_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS media_assets_uploader_created_idx
  ON media_assets (uploaded_by, created_at DESC)
  WHERE uploaded_by IS NOT NULL;
