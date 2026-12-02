-- Small precomputed results (front-page ticker, admin totals), so pages read one row
-- instead of scanning every profile.
CREATE TABLE IF NOT EXISTS snapshots (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  expires INTEGER NOT NULL
);
