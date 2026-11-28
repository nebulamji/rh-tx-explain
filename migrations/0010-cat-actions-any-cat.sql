-- njc_cat_actions for ANY Cat (plan 2026-11-27 P1-8): one transaction can be on more than one Cat's record (Cat-to-Cat
-- work, a release where one Cat pays another), so the key becomes (tx, cat). New columns: place (where in the City, see
-- places.mjs), block and facts (what the receipt proved, decoded once when the row is written), via (house | verified).
-- A table rebuild, because SQLite can't change a primary key in place. Existing rows keep their tx, cat, kind, note, at.
-- Apply with: wrangler d1 execute njc-quest --remote --file migrations/0010-cat-actions-any-cat.sql (never d1 migrations apply).
-- Idempotent only in the sense that it fails loudly if njc_cat_actions_v2 already exists: run it once.
CREATE TABLE IF NOT EXISTS njc_cat_actions (tx TEXT PRIMARY KEY, cat INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT, at INTEGER NOT NULL);
CREATE TABLE njc_cat_actions_v2 (tx TEXT NOT NULL, cat INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT, at INTEGER NOT NULL,
  place TEXT, block INTEGER, facts TEXT, via TEXT NOT NULL DEFAULT 'house', PRIMARY KEY (tx, cat));
INSERT INTO njc_cat_actions_v2 (tx, cat, kind, note, at, via) SELECT tx, cat, kind, note, at, 'house' FROM njc_cat_actions;
DROP TABLE njc_cat_actions;
ALTER TABLE njc_cat_actions_v2 RENAME TO njc_cat_actions;
CREATE INDEX IF NOT EXISTS njc_cat_actions_cat ON njc_cat_actions(cat, at);
