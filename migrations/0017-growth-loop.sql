CREATE TABLE IF NOT EXISTS growth_invites (
  digest TEXT PRIMARY KEY, handoff TEXT NOT NULL UNIQUE, authorization TEXT NOT NULL UNIQUE, cat INTEGER NOT NULL,
  receipt TEXT NOT NULL, kind TEXT NOT NULL, issuer TEXT NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL, revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS growth_connections (
  principal TEXT PRIMARY KEY, at INTEGER NOT NULL, credit TEXT UNIQUE,
  cat INTEGER, receipt TEXT, invite TEXT, earned_by TEXT, epoch TEXT
);
CREATE INDEX IF NOT EXISTS growth_connections_cat ON growth_connections(cat, at);
CREATE TABLE IF NOT EXISTS growth_entrants (
  id TEXT PRIMARY KEY, label TEXT NOT NULL COLLATE NOCASE UNIQUE
);
CREATE TABLE IF NOT EXISTS growth_effort (
  id TEXT PRIMARY KEY, entrant TEXT NOT NULL REFERENCES growth_entrants(id),
  at INTEGER NOT NULL, body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS growth_effort_order ON growth_effort(at, id);
CREATE TABLE IF NOT EXISTS growth_judgments (
  effort TEXT NOT NULL REFERENCES growth_effort(id), judge TEXT NOT NULL, body TEXT NOT NULL,
  PRIMARY KEY(effort, judge)
);
