-- Sets (orbio-sets.mjs): deliverables, autoplay schedules, offers and sale claims. The worker creates the same tables lazily; idempotent.
-- Apply with: wrangler d1 execute njc-quest --remote --file migrations/0006-orbio-sets.sql (never d1 migrations apply).
CREATE TABLE IF NOT EXISTS njc_orbio_sets(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, via TEXT NOT NULL, charged INTEGER NOT NULL, receipts TEXT NOT NULL, status TEXT NOT NULL, digest TEXT NOT NULL, sealed TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS njc_orbio_sets_cat ON njc_orbio_sets(cat, holder, at);
CREATE TABLE IF NOT EXISTS njc_orbio_autoplay(id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, name TEXT NOT NULL, args TEXT NOT NULL, every INTEGER NOT NULL, next_at INTEGER NOT NULL, last_at INTEGER, last TEXT, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS njc_orbio_offers(cat INTEGER NOT NULL, name TEXT NOT NULL, holder TEXT NOT NULL, fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, price INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(cat, name));
CREATE TABLE IF NOT EXISTS njc_orbio_sale_claims(cat INTEGER NOT NULL, payer TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(cat, payer));
