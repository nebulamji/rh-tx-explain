-- MCP usage telemetry, privacy-preserving (security audit 2026-11-27 step 5; telemetry.mjs).
-- Daily aggregates only. No IP, User-Agent or wallet is stored. Client hashes and their daily salt are deleted after 2 days.
CREATE TABLE IF NOT EXISTS mcp_usage (day TEXT NOT NULL, metric TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, metric, key));
CREATE TABLE IF NOT EXISTS mcp_clients (day TEXT NOT NULL, hid TEXT NOT NULL, PRIMARY KEY (day, hid));
CREATE TABLE IF NOT EXISTS mcp_salt (day TEXT PRIMARY KEY, salt TEXT NOT NULL);
