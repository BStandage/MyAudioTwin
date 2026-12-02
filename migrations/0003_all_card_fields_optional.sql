-- Cards don't always show every field (the connected card is a random subset of sentences), so
-- nothing from either card is mandatory any more. connected_song_plays and twin_age become
-- nullable (text fields simply store ''), which in SQLite means rebuilding the table.
-- Also adds shared_listening_age_decade: Wrapped's "listening age" decade for the pair. It is
-- NOT anyone's real age and is never compared with one.
CREATE TABLE profiles_new (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  contact TEXT NOT NULL,
  bridge_artist_a TEXT NOT NULL DEFAULT '',
  bridge_artist_b TEXT NOT NULL DEFAULT '',
  shared_artist_count INTEGER,
  shared_genre TEXT NOT NULL DEFAULT '',
  shared_listening_age_decade INTEGER,
  connected_song TEXT NOT NULL DEFAULT '',
  connected_song_plays INTEGER,
  bridge_key TEXT NOT NULL DEFAULT '',
  song_key TEXT NOT NULL DEFAULT '',
  twin_city TEXT NOT NULL DEFAULT '',
  twin_age INTEGER,
  twin_sign TEXT NOT NULL DEFAULT '',
  my_city TEXT NOT NULL DEFAULT '',
  my_age INTEGER NOT NULL,
  my_sign TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
INSERT INTO profiles_new (
  id, token_hash, display_name, contact, bridge_artist_a, bridge_artist_b, shared_artist_count, shared_genre,
  connected_song, connected_song_plays, bridge_key, song_key, twin_city, twin_age, twin_sign,
  my_city, my_age, my_sign, created_at, updated_at
)
SELECT
  id, token_hash, display_name, contact, bridge_artist_a, bridge_artist_b, shared_artist_count, shared_genre,
  connected_song, connected_song_plays, bridge_key, song_key, twin_city, twin_age, twin_sign,
  my_city, my_age, my_sign, created_at, updated_at
FROM profiles;
DROP TABLE profiles;
ALTER TABLE profiles_new RENAME TO profiles;
CREATE INDEX idx_profiles_bridge ON profiles (bridge_key);
CREATE INDEX idx_profiles_song ON profiles (song_key);
-- Profiles without a connected card are found through the twin-card facts.
CREATE INDEX idx_profiles_me ON profiles (my_sign, my_age);
CREATE INDEX idx_profiles_twin ON profiles (twin_sign, twin_age);
