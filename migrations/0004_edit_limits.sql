-- Limit how often the proof details on a profile can be changed, and flag profiles that keep trying.
ALTER TABLE profiles ADD COLUMN edit_day TEXT NOT NULL DEFAULT '';
ALTER TABLE profiles ADD COLUMN edit_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profiles ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0;
