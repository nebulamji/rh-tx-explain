-- Successful Orbio X publications with the Cat and the holder who authorized them.
CREATE TABLE IF NOT EXISTS growth_cat_social_posts (
  id TEXT PRIMARY KEY, cat INTEGER NOT NULL, holder TEXT NOT NULL, epoch TEXT NOT NULL
);
