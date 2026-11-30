-- Exactly one immutable operator-confirmed launch timestamp per season.
CREATE TABLE IF NOT EXISTS growth_season_launch (
  season INTEGER PRIMARY KEY, opens_at INTEGER NOT NULL, post_id TEXT NOT NULL UNIQUE
);
