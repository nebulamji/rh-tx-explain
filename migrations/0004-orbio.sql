-- Sign in with Orbio for JazzCats (orbio.mjs): pending sign-ins and sealed connections bound to the Cat's control fingerprint.
-- The worker also creates both tables on first use (CREATE TABLE IF NOT EXISTS), so applying this file is idempotent.
CREATE TABLE IF NOT EXISTS njc_orbio_states(state TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL,
 fingerprint TEXT NOT NULL, epoch TEXT NOT NULL, verifier TEXT NOT NULL, exp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS njc_orbio_grants(cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, fingerprint TEXT NOT NULL,
 epoch TEXT NOT NULL, wallet TEXT, scope TEXT, sealed TEXT NOT NULL, expires INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL);
