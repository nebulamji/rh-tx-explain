-- Granted signers on JazzCat wallets (KB 12-04, pq-perm-d1): every PermissionUpdated(owner, caller, bool) a Cat wallet emitted
-- (Tokenbound setPermissions), written by the box sweep (scripts/perm-sweep.mjs), and how far each wallet has been read. The
-- worker reads candidates here and confirms each live with one eth_call (cat-permissions.mjs); it never reads logs for this.
CREATE TABLE IF NOT EXISTS njc_cat_permissions (wallet TEXT NOT NULL, cat INTEGER NOT NULL, owner TEXT NOT NULL, caller TEXT NOT NULL,
    granted INTEGER NOT NULL, block INTEGER NOT NULL, log_index INTEGER NOT NULL, tx TEXT NOT NULL, PRIMARY KEY (wallet, tx, log_index));
CREATE INDEX IF NOT EXISTS njc_cat_permissions_wallet ON njc_cat_permissions(wallet, block, log_index);
CREATE TABLE IF NOT EXISTS njc_cat_permission_sweep (wallet TEXT PRIMARY KEY, cat INTEGER NOT NULL, through_block INTEGER NOT NULL);
