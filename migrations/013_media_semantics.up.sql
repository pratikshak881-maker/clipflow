CREATE TABLE IF NOT EXISTS media_semantic_segments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id UUID NOT NULL,
  project_id UUID NOT NULL,
  media_asset_id UUID NOT NULL REFERENCES media_assets(id) ON DELETE CASCADE,
  start_seconds DOUBLE PRECISION NOT NULL CHECK (start_seconds >= 0),
  end_seconds DOUBLE PRECISION NOT NULL CHECK (end_seconds > start_seconds),
  content TEXT NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000),
  embedding DOUBLE PRECISION[] NOT NULL,
  provider_model TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS media_semantic_segments_project_asset_idx
  ON media_semantic_segments (workspace_id, project_id, media_asset_id, start_seconds);
