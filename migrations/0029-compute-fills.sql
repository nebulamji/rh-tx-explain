-- Compute exchange fills (KB 12-04): every booked result through the exchange; the fee transaction keys one fill.
CREATE TABLE IF NOT EXISTS njc_compute_fills(id TEXT PRIMARY KEY, kind TEXT NOT NULL, venue TEXT NOT NULL, provider TEXT, what TEXT, units REAL, price_micro INTEGER NOT NULL, fee_micro INTEGER NOT NULL, fee_asset TEXT NOT NULL, fee_amount TEXT NOT NULL, fee_tx TEXT NOT NULL UNIQUE, pay_tx TEXT NOT NULL, buyer TEXT NOT NULL, status TEXT NOT NULL, proof TEXT, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS njc_compute_fills_at ON njc_compute_fills(at);
