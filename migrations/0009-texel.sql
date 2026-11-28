-- cat_texel (texel.mjs): Texel pieces a holder pays for, kept on the Cat's record. The worker creates the same table lazily; idempotent.
-- Apply with: wrangler d1 execute njc-quest --remote --file migrations/0009-texel.sql (never d1 migrations apply).
CREATE TABLE IF NOT EXISTS njc_texel_works(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, epoch TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL, body TEXT NOT NULL, terms TEXT, amount INTEGER NOT NULL, auth TEXT, status TEXT NOT NULL, via TEXT NOT NULL, output_id TEXT, pay_tx TEXT, payer TEXT, sha256 TEXT, bytes INTEGER, content_type TEXT, proof_id TEXT, paid_at TEXT, why TEXT, at INTEGER NOT NULL, done_at INTEGER, checked_at INTEGER, pay_checked INTEGER, tie_tries INTEGER);
CREATE INDEX IF NOT EXISTS njc_texel_works_cat ON njc_texel_works(cat, status, at);
CREATE UNIQUE INDEX IF NOT EXISTS njc_texel_works_output ON njc_texel_works(output_id);
