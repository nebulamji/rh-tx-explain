-- Group Lab: City-operated seats (a holder's entered Cat that the City runs for its holder). DARK until the worker's
-- LAB_CITY_SEATS=on. Apply before turning that flag on: with the flag off the worker never reads or writes these columns.
-- The flag also waits for the site to accept the 'lab' lane (claude-6) and a seat-fee pay path (tg-4d); see lab.mjs CITY_SEATS.
ALTER TABLE lab_seats ADD COLUMN city_operated INTEGER NOT NULL DEFAULT 0;
-- The holder the City entered the seat for: a sale ends the seat (the new holder's grant never inherits it).
ALTER TABLE lab_seats ADD COLUMN city_holder TEXT;
-- The Cat and the grant's control epoch it was entered under: a change of Cat or a sale and buy-back ends the seat.
ALTER TABLE lab_seats ADD COLUMN city_cat INTEGER;
ALTER TABLE lab_seats ADD COLUMN city_control TEXT;
-- When a job was first seen open with the flag on: the start of the outside-agents-first window.
ALTER TABLE lab_jobs ADD COLUMN opened_at INTEGER;
