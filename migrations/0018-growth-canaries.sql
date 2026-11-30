-- Private verified enrollment receipts for an explicitly authorized launch canary.
-- This table is never joined by public seasons, scoring, rewards, or entrant lookup.
CREATE TABLE IF NOT EXISTS growth_season_canaries (
  id TEXT PRIMARY KEY,
  verified_at INTEGER NOT NULL
);
