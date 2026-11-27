-- A2A rate counters (ADR 2026-11-27 D6). KV reads are edge-cached for ~60 s, so a KV counter never tripped; D1 is consistent.
CREATE TABLE IF NOT EXISTS a2a_rate (k TEXT PRIMARY KEY, n INTEGER NOT NULL, exp INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS a2a_rate_exp ON a2a_rate(exp);
