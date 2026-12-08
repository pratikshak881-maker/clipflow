CREATE TABLE IF NOT EXISTS learned_creator_preferences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  preference_key TEXT NOT NULL CHECK (char_length(preference_key) BETWEEN 1 AND 80),
  preference_value JSONB NOT NULL,
  evidence_count INTEGER NOT NULL DEFAULT 1 CHECK (evidence_count > 0),
  confidence DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (confidence BETWEEN 0 AND 1),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, preference_key)
);

CREATE INDEX IF NOT EXISTS learned_creator_preferences_user_confidence_idx
  ON learned_creator_preferences (user_id, confidence DESC, evidence_count DESC);
