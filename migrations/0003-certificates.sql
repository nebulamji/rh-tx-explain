-- Certified credit files issued by New Jazz City (credit-cert.mjs). saveCert also creates this on first use.
CREATE TABLE IF NOT EXISTS njc_certificates (id TEXT PRIMARY KEY, subject_kind TEXT NOT NULL, subject TEXT NOT NULL,
  file_hash TEXT NOT NULL, issued_at INTEGER NOT NULL, signer TEXT NOT NULL, signature TEXT NOT NULL, file TEXT NOT NULL,
  network TEXT, pay_tx TEXT, payer TEXT, price_micro INTEGER NOT NULL);
