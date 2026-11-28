-- Apply before enabling MANIFEST_GATE. Insert the start block only when the PDF is approved for release.
CREATE TABLE manifest_gate (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  start_block INTEGER NOT NULL CHECK (start_block > 0)
);

CREATE TABLE manifest_unlocks (
  wallet TEXT PRIMARY KEY NOT NULL,
  tx_hash TEXT NOT NULL UNIQUE,
  burn_block INTEGER NOT NULL,
  burned_raw TEXT NOT NULL,
  unlocked_at INTEGER NOT NULL
);

-- The wallet signs the URL containing the nonce. Store only its hash.
CREATE TABLE manifest_tickets (
  nonce_hash TEXT PRIMARY KEY NOT NULL,
  wallet TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  origin TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  download_until INTEGER
);
CREATE INDEX manifest_tickets_expiry ON manifest_tickets (expires_at);
