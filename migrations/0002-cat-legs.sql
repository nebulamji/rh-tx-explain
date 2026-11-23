-- A JazzCat's bound accounts on other chains (holder- and account-signed, tied to the ownership epoch).
-- The worker also creates this table on first bind (CREATE TABLE IF NOT EXISTS), so applying this file is idempotent.
CREATE TABLE IF NOT EXISTS njc_cat_legs(cat INTEGER NOT NULL, chain TEXT NOT NULL, account TEXT NOT NULL, epoch TEXT NOT NULL,
 holder TEXT NOT NULL, agent_id TEXT, at INTEGER NOT NULL, message TEXT NOT NULL, holder_sig TEXT NOT NULL, account_sig TEXT NOT NULL, PRIMARY KEY(cat,chain));
