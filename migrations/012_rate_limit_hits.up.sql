CREATE UNLOGGED TABLE IF NOT EXISTS rate_limit_hits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limit_hits_reset_at_idx
  ON rate_limit_hits (reset_at);
