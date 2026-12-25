-- A profile read which completed with a non-match does not qualify on retry.
CREATE TABLE IF NOT EXISTS growth_wear_checks (
  day TEXT NOT NULL, entrant TEXT NOT NULL, PRIMARY KEY(day, entrant)
);
