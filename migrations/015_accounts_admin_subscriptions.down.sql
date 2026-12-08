DROP TABLE IF EXISTS account_activity;
DROP TABLE IF EXISTS account_subscriptions;
ALTER TABLE users
  DROP COLUMN IF EXISTS profile,
  DROP COLUMN IF EXISTS is_admin;
