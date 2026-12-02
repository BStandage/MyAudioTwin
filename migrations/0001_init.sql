CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  contact TEXT NOT NULL,
  -- "How we're connected" card (identical for both twins)
  bridge_artist_a TEXT NOT NULL,
  bridge_artist_b TEXT NOT NULL,
  shared_artist_count INTEGER NOT NULL,
  connected_song TEXT NOT NULL,
  connected_song_plays INTEGER NOT NULL,
  -- normalized match keys
  bridge_key TEXT NOT NULL,
  song_key TEXT NOT NULL,
  -- "My Audio Twin" card: what my card says about my twin
  twin_city TEXT NOT NULL DEFAULT '',
  twin_age INTEGER NOT NULL,
  twin_sign TEXT NOT NULL,
  -- the same facts about me: private, only ever compared, never returned
  my_city TEXT NOT NULL DEFAULT '',
  my_age INTEGER NOT NULL,
  my_sign TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_profiles_bridge ON profiles (bridge_key);
CREATE INDEX idx_profiles_song ON profiles (song_key);

-- from_id has agreed to show their contact to to_id. Contact appears once both directions exist.
CREATE TABLE shares (
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id)
);
CREATE INDEX idx_shares_to ON shares (to_id);

-- Write rate limiting: one row per (hashed IP, time window).
CREATE TABLE rate (
  k TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
