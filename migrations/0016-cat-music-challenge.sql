CREATE TABLE IF NOT EXISTS cat_music_votes (
  wallet TEXT PRIMARY KEY,
  cat TEXT NOT NULL UNIQUE,
  track TEXT NOT NULL REFERENCES cat_music_jobs(id),
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cat_music_votes_track ON cat_music_votes(track);
