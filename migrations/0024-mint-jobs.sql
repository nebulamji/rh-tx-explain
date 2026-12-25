-- Mint jobs (mint-queue.mjs, KB 12-04 "hire a Cat to mint"): signed public SeaDrop mints waiting for the box sender.
-- The worker also creates these on first use (CREATE ... IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS njc_mint_jobs(id TEXT PRIMARY KEY, nft TEXT NOT NULL, start_time INTEGER NOT NULL, end_time INTEGER NOT NULL,
  cat INTEGER NOT NULL, payer TEXT NOT NULL, pay_to TEXT NOT NULL, fee_micro INTEGER NOT NULL, payment TEXT NOT NULL, price_wei TEXT NOT NULL,
  count INTEGER NOT NULL, nfts INTEGER NOT NULL, status TEXT NOT NULL, note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS njc_mint_txs(job TEXT NOT NULL, i INTEGER NOT NULL, sender TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, raw TEXT NOT NULL,
  quantity INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, block INTEGER, PRIMARY KEY(job, i));
CREATE INDEX IF NOT EXISTS njc_mint_jobs_due ON njc_mint_jobs(status, start_time);
CREATE INDEX IF NOT EXISTS njc_mint_txs_sender ON njc_mint_txs(sender, status);
