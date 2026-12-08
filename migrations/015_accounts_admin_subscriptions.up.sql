ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS profile JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(profile) = 'object');

CREATE TABLE IF NOT EXISTS account_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan TEXT NOT NULL CHECK (plan IN ('free', 'pro_monthly', 'pro_yearly')),
  status TEXT NOT NULL CHECK (status IN ('active', 'pending', 'cancelled')),
  amount_inr INTEGER NOT NULL CHECK (amount_inr >= 0),
  interval_text TEXT NOT NULL CHECK (interval_text IN ('free', 'month', 'year')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS account_subscriptions_active_unique
  ON account_subscriptions (user_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS account_subscriptions_user_created_idx
  ON account_subscriptions (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS account_activity (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activity_type TEXT NOT NULL CHECK (char_length(activity_type) BETWEEN 1 AND 80),
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS account_activity_user_created_idx
  ON account_activity (user_id, created_at DESC);
