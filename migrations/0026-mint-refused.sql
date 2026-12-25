-- Mint jobs (mint-queue.mjs, KB 12-04): paying wallets whose fee could not be collected are refused future jobs; each mint
-- records its fee reason ("charge: ..." or "waive: ..."). The worker also makes both on first use. The ALTER fails if the
-- column is already there (the worker may have added it first): that error is harmless.
CREATE TABLE IF NOT EXISTS njc_mint_refused(payer TEXT PRIMARY KEY, reason TEXT NOT NULL, job TEXT NOT NULL, at INTEGER NOT NULL);
ALTER TABLE njc_mint_txs ADD COLUMN fee TEXT;
