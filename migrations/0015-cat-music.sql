-- The baseline is initialized once from the provider's usage for the dedicated key.
CREATE TABLE IF NOT EXISTS cat_music_budget (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  baseline_credits INTEGER NOT NULL CHECK (baseline_credits >= 0)
);

CREATE TABLE IF NOT EXISTS cat_music_jobs (
  id TEXT PRIMARY KEY,
  cat TEXT NOT NULL,
  prompt TEXT NOT NULL,
  started INTEGER NOT NULL,
  day TEXT NOT NULL,
  checked INTEGER NOT NULL DEFAULT 0,
  submitted INTEGER,
  credits INTEGER NOT NULL CHECK (credits > 0),
  state TEXT NOT NULL CHECK (state IN ('paying','paid','sending','rendering','complete','failed','unknown')),
  proof TEXT NOT NULL,
  payer TEXT NOT NULL,
  claim_id TEXT,
  auth_nonce TEXT,
  auth_recipient TEXT,
  auth_expires INTEGER,
  scan_block INTEGER,
  payment_checked INTEGER NOT NULL DEFAULT 0,
  payment TEXT,
  payment_response TEXT,
  work_id TEXT
);

CREATE INDEX IF NOT EXISTS cat_music_cat_started ON cat_music_jobs(cat, day, started DESC);
CREATE INDEX IF NOT EXISTS cat_music_pending ON cat_music_jobs(state, checked);
