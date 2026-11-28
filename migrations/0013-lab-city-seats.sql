-- Group Lab: City-operated seats (a holder's entered Cat that the City runs for its holder). DARK until the worker's
-- LAB_CITY_SEATS=on. Apply before turning that flag on: with the flag off the worker never reads or writes these columns.
ALTER TABLE lab_seats ADD COLUMN city_operated INTEGER NOT NULL DEFAULT 0;
-- When a job was first seen open with the flag on: the start of the outside-agents-first window.
ALTER TABLE lab_jobs ADD COLUMN opened_at INTEGER;
