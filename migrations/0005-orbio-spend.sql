-- Orbio app v2 (orbio-budget.mjs): every Orbio call a Cat makes on its holder's balance (a sequenced receipt), the holder's
-- signed budget, and the last balance Orbio reported. Amounts are integer micro-USD. The worker also creates these on first
-- use (CREATE ... IF NOT EXISTS, the same statements), so applying this file is idempotent.
CREATE TABLE IF NOT EXISTS njc_orbio_spend(seq INTEGER PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, at INTEGER NOT NULL,
 kind TEXT NOT NULL, name TEXT NOT NULL, max_cost INTEGER NOT NULL, cost INTEGER, ok INTEGER, fee_bps INTEGER NOT NULL, via TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS njc_orbio_spend_cat ON njc_orbio_spend(cat, holder, at);
CREATE TABLE IF NOT EXISTS njc_orbio_budgets(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, daily INTEGER NOT NULL, monthly INTEGER NOT NULL, per_call INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS njc_orbio_balance(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, available INTEGER,
 used INTEGER, fee_bps INTEGER, at INTEGER NOT NULL);
