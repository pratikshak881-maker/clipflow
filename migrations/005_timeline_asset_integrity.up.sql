CREATE TABLE project_timeline_assets (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  media_asset_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, project_id, media_asset_id),
  FOREIGN KEY (workspace_id, project_id)
    REFERENCES projects(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, media_asset_id)
    REFERENCES media_assets(workspace_id, project_id, id) ON DELETE RESTRICT
);

CREATE TABLE export_job_assets (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  export_job_id uuid NOT NULL,
  media_asset_id uuid NOT NULL,
  PRIMARY KEY (export_job_id, media_asset_id),
  FOREIGN KEY (workspace_id, project_id, export_job_id)
    REFERENCES export_jobs(workspace_id, project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, media_asset_id)
    REFERENCES media_assets(workspace_id, project_id, id) ON DELETE RESTRICT
);
