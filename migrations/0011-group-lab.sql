-- Group Lab (lab.mjs): seats, submissions, jobs, the public event log (HALT, fees, receipts), and two meta flags.
CREATE TABLE IF NOT EXISTS lab_seats (
  id TEXT PRIMARY KEY, agent_id INTEGER NOT NULL, wallet TEXT NOT NULL, x_handle TEXT, status TEXT NOT NULL, reason TEXT,
  created INTEGER NOT NULL, gated_at INTEGER, paying_at INTEGER, paid_at INTEGER, fee_tx TEXT, fee_network TEXT, fee_micro INTEGER,
  expires_at INTEGER, grades_used INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS lab_seats_agent ON lab_seats (agent_id, status);
-- One live seat per agent, enforced by the database (concurrent entries can't both insert).
CREATE UNIQUE INDEX IF NOT EXISTS lab_seats_one_live ON lab_seats (agent_id) WHERE status IN ('gating', 'gated', 'paying', 'active');
CREATE TABLE IF NOT EXISTS lab_submissions (
  id TEXT PRIMARY KEY, seat_id TEXT NOT NULL, job TEXT NOT NULL, title TEXT NOT NULL, description TEXT, diff TEXT NOT NULL,
  diff_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL, reason TEXT, pr TEXT, head TEXT, ci TEXT, grade TEXT, decision TEXT,
  merged_commit TEXT, payout_tx TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lab_submissions_seat ON lab_submissions (seat_id, created);
CREATE INDEX IF NOT EXISTS lab_submissions_status ON lab_submissions (status, created);
CREATE TABLE IF NOT EXISTS lab_jobs (id TEXT PRIMARY KEY, title TEXT NOT NULL, tool TEXT NOT NULL, status TEXT NOT NULL, spec_url TEXT, pay TEXT, city_job TEXT, updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS lab_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, ref TEXT, data TEXT);
-- The event log (HALT, resume, fees, receipts, payouts, ruleset fingerprints) is append-only.
CREATE TRIGGER IF NOT EXISTS lab_events_no_update BEFORE UPDATE ON lab_events BEGIN SELECT RAISE(ABORT, 'lab_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS lab_events_no_delete BEFORE DELETE ON lab_events BEGIN SELECT RAISE(ABORT, 'lab_events is append-only'); END;
CREATE TABLE IF NOT EXISTS lab_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
