// The D1 side of poison.mjs's shared history store (P0 12-28): one row per wallet with the block its read reached, so a read
// finished in any isolate or colo (a 402's prewarm, an earlier check) serves the next one, which reads only the blocks since.
// D1 is one primary: a row written by the 402's isolate is there for the signed call's isolate at once (the Cache API does
// nothing on workers.dev, and isolate memory is per isolate). Rows are public chain data and expire after HISTORY_KEEP_MS.
const SQL = 'CREATE TABLE IF NOT EXISTS njc_history_reads(wallet TEXT PRIMARY KEY, to_block INTEGER NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL)';
const MARKS = 'CREATE TABLE IF NOT EXISTS njc_history_marks(wallet TEXT PRIMARY KEY, at INTEGER NOT NULL)';
export const HISTORY_KEEP_MS = 24 * 3600e3, READING_MS = 25_000;   // a mark older than READING_MS is a read that died: ignored
const ready = new WeakSet();

export function d1HistoryStore(db, {now = Date.now, sweep = () => Math.random() < 0.02} = {}) {
  if (!db?.prepare) return null;
  const ensure = async () => { if (!ready.has(db)) { await db.prepare(SQL).run(); await db.prepare(MARKS).run(); ready.add(db); } };
  return {
    async get(wallet) {
      await ensure();
      const row = await db.prepare('SELECT body FROM njc_history_reads WHERE wallet=? AND at>?').bind(String(wallet).toLowerCase(), now() - HISTORY_KEEP_MS).first();
      return row ? JSON.parse(row.body) : null;
    },
    // A whole read of this wallet started within READING_MS (any isolate); and marking one.
    async reading(wallet) {
      await ensure();
      return !!await db.prepare('SELECT 1 AS x FROM njc_history_marks WHERE wallet=? AND at>?').bind(String(wallet).toLowerCase(), now() - READING_MS).first();
    },
    async mark(wallet) {
      await ensure();
      await db.prepare('INSERT INTO njc_history_marks(wallet, at) VALUES (?, ?) ON CONFLICT(wallet) DO UPDATE SET at=excluded.at').bind(String(wallet).toLowerCase(), now()).run();
    },
    async unmark(wallet) {
      await ensure();
      await db.prepare('DELETE FROM njc_history_marks WHERE wallet=?').bind(String(wallet).toLowerCase()).run();
    },
    // Never moves a wallet's row back to an older block (two reads finishing out of order).
    async put(wallet, toBlock, body) {
      await ensure();
      await db.prepare('INSERT INTO njc_history_reads(wallet, to_block, at, body) VALUES (?, ?, ?, ?) ON CONFLICT(wallet) DO UPDATE SET ' +
        'to_block=excluded.to_block, at=excluded.at, body=excluded.body WHERE excluded.to_block >= njc_history_reads.to_block')
        .bind(String(wallet).toLowerCase(), Number(toBlock), now(), String(body)).run();
      await db.prepare('DELETE FROM njc_history_marks WHERE wallet=?').bind(String(wallet).toLowerCase()).run();
      if (sweep()) { await db.prepare('DELETE FROM njc_history_reads WHERE at<?').bind(now() - HISTORY_KEEP_MS).run(); await db.prepare('DELETE FROM njc_history_marks WHERE at<?').bind(now() - READING_MS).run(); }
    }
  };
}
