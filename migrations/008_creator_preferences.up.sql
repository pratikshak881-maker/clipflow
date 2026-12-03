CREATE TABLE IF NOT EXISTS creator_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(preferences) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS creator_preferences_user_global_unique
  ON creator_preferences (user_id)
  WHERE workspace_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS creator_preferences_user_workspace_unique
  ON creator_preferences (user_id, workspace_id)
  WHERE workspace_id IS NOT NULL;
