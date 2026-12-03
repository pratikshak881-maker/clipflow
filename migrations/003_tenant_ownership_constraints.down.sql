ALTER TABLE video_jobs
  DROP CONSTRAINT IF EXISTS video_jobs_asset_project_fk,
  DROP CONSTRAINT IF EXISTS video_jobs_requester_membership_fk;

ALTER TABLE media_assets
  DROP CONSTRAINT IF EXISTS media_assets_uploader_membership_fk,
  DROP CONSTRAINT IF EXISTS media_assets_workspace_project_id_unique;
