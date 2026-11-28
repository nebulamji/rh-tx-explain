-- A JazzCat's content graph (cat-graph.mjs, plan P6): one row per Cat, written by the box's corpus run (jc-jobs cat-corpus
-- publish) after each hourly read, read by GET /cat/{N}/graph and cat_graph. body is the Cat's edges only (njc-cat-graph/v0).
-- head is the last edge hash of the box's graph.jsonl chain for this Cat at publish time.
CREATE TABLE IF NOT EXISTS njc_cat_graph (cat INTEGER PRIMARY KEY, body TEXT NOT NULL, head TEXT, edges INTEGER NOT NULL, updated_at INTEGER NOT NULL);
