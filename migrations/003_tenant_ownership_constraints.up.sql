ALTER TABLE media_assets
  ADD CONSTRAINT media_assets_workspace_project_id_unique
    UNIQUE (workspace_id, project_id, id);

ALTER TABLE media_assets
  ADD CONSTRAINT media_assets_uploader_membership_fk
    FOREIGN KEY (workspace_id, uploaded_by)
    REFERENCES workspace_members (workspace_id, user_id)
    DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE video_jobs
  ADD CONSTRAINT video_jobs_requester_membership_fk
    FOREIGN KEY (workspace_id, requested_by)
    REFERENCES workspace_members (workspace_id, user_id)
    DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT video_jobs_asset_project_fk
    FOREIGN KEY (workspace_id, project_id, media_asset_id)
    REFERENCES media_assets (workspace_id, project_id, id)
    DEFERRABLE INITIALLY DEFERRED;
