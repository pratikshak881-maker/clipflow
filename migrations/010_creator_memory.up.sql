CREATE TABLE IF NOT EXISTS creator_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS creator_memories_user_created_idx
  ON creator_memories (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS creator_memories_search_idx
  ON creator_memories USING gin (to_tsvector('simple', content));
