-- Mint job payments (mint-queue.mjs, KB 12-04 "pay on fire"): one row per signed USDG transfer authorization the buyer's main
-- wallet gave for a job, settled by the box sender only after at least one of the job's mints was sent. The worker also
-- creates this on first use (CREATE ... IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS njc_mint_pay(job TEXT NOT NULL, part INTEGER NOT NULL, payer TEXT NOT NULL, nonce TEXT NOT NULL, value_micro INTEGER NOT NULL,
  pay_to TEXT NOT NULL, valid_before INTEGER NOT NULL, auth TEXT NOT NULL, status TEXT NOT NULL, tx TEXT, error TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY(job, part), UNIQUE(payer, nonce));
