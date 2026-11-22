-- Additive only. Apply to the existing qualified QDB before enabling this
-- release. Missing schema refuses the benefit; it never creates extra credit.
CREATE TABLE IF NOT EXISTS njc_holder_read_quota (
  wallet TEXT NOT NULL,
  day TEXT NOT NULL,
  used INTEGER NOT NULL CHECK (used >= 1),
  PRIMARY KEY (wallet, day)
);
