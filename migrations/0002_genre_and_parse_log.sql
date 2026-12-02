-- Cards vary: some show "N of our top artists are the same", others "You share <genre> as a top genre".
-- So shared_artist_count becomes optional and shared_genre is added. SQLite cannot drop NOT NULL in
-- place, so the table is rebuilt.
CREATE TABLE profiles_new (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  contact TEXT NOT NULL,
  bridge_artist_a TEXT NOT NULL,
  bridge_artist_b TEXT NOT NULL,
  shared_artist_count INTEGER,
  shared_genre TEXT NOT NULL DEFAULT '',
  connected_song TEXT NOT NULL,
  connected_song_plays INTEGER NOT NULL,
  bridge_key TEXT NOT NULL,
  song_key TEXT NOT NULL,
  twin_city TEXT NOT NULL DEFAULT '',
  twin_age INTEGER NOT NULL,
  twin_sign TEXT NOT NULL,
  my_city TEXT NOT NULL DEFAULT '',
  my_age INTEGER NOT NULL,
  my_sign TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO profiles_new (
  id, token_hash, display_name, contact, bridge_artist_a, bridge_artist_b, shared_artist_count,
  connected_song, connected_song_plays, bridge_key, song_key, twin_city, twin_age, twin_sign,
  my_city, my_age, my_sign, created_at, updated_at
)
SELECT
  id, token_hash, display_name, contact, bridge_artist_a, bridge_artist_b, shared_artist_count,
  connected_song, connected_song_plays, bridge_key, song_key, twin_city, twin_age, twin_sign,
  my_city, my_age, my_sign, created_at, updated_at
FROM profiles;
DROP TABLE profiles;
ALTER TABLE profiles_new RENAME TO profiles;
CREATE INDEX idx_profiles_bridge ON profiles (bridge_key);
CREATE INDEX idx_profiles_song ON profiles (song_key);

-- Screenshot reads that came back incomplete. No images: only which fields were missing
-- and the text the reader produced.
CREATE TABLE parse_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  source TEXT NOT NULL,   -- 'ai' (server vision model) or 'ocr' (on-device fallback)
  missing TEXT NOT NULL,  -- comma-separated field names
  detail TEXT NOT NULL DEFAULT ''
);
