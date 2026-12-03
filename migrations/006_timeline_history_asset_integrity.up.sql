CREATE TABLE project_timeline_history_assets (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  revision bigint NOT NULL,
  media_asset_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, project_id, revision, media_asset_id),
  FOREIGN KEY (workspace_id, project_id, revision)
    REFERENCES project_timeline_history(workspace_id, project_id, revision)
    ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, media_asset_id)
    REFERENCES media_assets(workspace_id, project_id, id)
    ON DELETE RESTRICT
);

CREATE TABLE project_version_assets (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  version_id uuid NOT NULL,
  media_asset_id uuid NOT NULL,
  PRIMARY KEY (version_id, media_asset_id),
  FOREIGN KEY (workspace_id, project_id, version_id)
    REFERENCES project_versions(workspace_id, project_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, project_id, media_asset_id)
    REFERENCES media_assets(workspace_id, project_id, id)
    ON DELETE RESTRICT
);
