// The world is a projection of the committed public Call Book. Its readers cannot add calls.
const CALL_PLACE = 'call-book';
const PLACES = new Set([CALL_PLACE, 'stage-door', 'bank', 'gig-board', 'holders', 'bull-square']);
const BATCH = 100, MAX_BACKLOG = 3, FLUSH = 125, WINDOW = 1000, POLL = 15_000, ACK = 2000, LEASE = 60_000, MAX_WATCHERS = 200;
const headers = {'cache-control': 'no-store'};
const json = (body, status = 200) => Response.json(body, {status, headers});
const catNumber = n => Number.isInteger(n) && n >= 1 && n <= 5678;
const dbRows = async (db, after) => {
  try {
    const {results} = await db.prepare('SELECT n, cat, received_at AS at FROM njc_callouts WHERE n > ? ORDER BY n LIMIT ?').bind(after, BATCH).all();
    return results;
  } catch (error) {
    if (/no such table: (?:main\.)?njc_callouts/.test(error.message)) return [];
    throw error;
  }
};

const stub = env => env.CITY_LIVE.get(env.CITY_LIVE.idFromName('city'));

// A wake can be lost without losing the event. The cursor advances only after projection commits.
export async function wakeCityLive(env) {
  if (env.CITY_LIVE) await stub(env).fetch('https://city-live.local/wake', {method: 'POST'});
}

export async function cityLiveSwitch(req, env) {
  if (!env.CITY_LIVE || !env.CITY_LIVE_CONTROL || env.CITY_LIVE_CONTROL.length < 32 || req.method !== 'POST') return json(null, 404);
  const action = /^\/_city-live\/(start|stop)$/.exec(new URL(req.url).pathname)?.[1];
  if (!action) return json(null, 404);
  const expected = 'Bearer ' + env.CITY_LIVE_CONTROL;
  const supplied = req.headers.get('authorization') || '';
  if (supplied.length !== expected.length) return json(null, 403);
  // Use native verification for a constant-time comparison of the supplied credential.
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(expected), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
  const check = await crypto.subtle.sign('HMAC', key, enc.encode(expected));
  if (!await crypto.subtle.verify('HMAC', key, check, enc.encode(supplied))) return json(null, 403);
  return stub(env).fetch('https://city-live.local/' + action, {method: 'POST'});
}

export class CityLive {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY, seq INTEGER NOT NULL, source INTEGER NOT NULL, sent INTEGER NOT NULL, prior INTEGER NOT NULL);
      INSERT OR IGNORE INTO clock VALUES (1, 0, 0, 0, 0);
      CREATE TABLE IF NOT EXISTS control (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL);
      INSERT OR IGNORE INTO control VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS sites (cat INTEGER PRIMARY KEY, place TEXT NOT NULL, moved INTEGER NOT NULL,
        move TEXT NOT NULL, call INTEGER, callAt INTEGER, version INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS site_versions ON sites(version);
      CREATE TABLE IF NOT EXISTS parks (id INTEGER PRIMARY KEY, cat INTEGER NOT NULL, place TEXT NOT NULL, at INTEGER NOT NULL);`);
  }

  active() { return this.sql.exec('SELECT enabled FROM control WHERE id=1').one().enabled === 1; }

  clock() { return this.sql.exec('SELECT seq, source, sent, prior FROM clock WHERE id=1').one(); }

  place(cat) { return this.sql.exec('SELECT * FROM sites WHERE cat=?', cat).toArray()[0]; }

  pull() {
    this.pulling ??= this.readCalls().finally(() => { this.pulling = null; });
    return this.pulling;
  }

  async readCalls() {
    const {source} = this.clock();
    const rows = await dbRows(this.env.QDB, source);
    if (!rows.length || !this.active()) return false;
    this.ctx.storage.transactionSync(() => {
      let {seq, source: cursor} = this.clock();
      for (const {n, cat, at} of rows) {
        if (n <= cursor) continue;
        cursor = n;
        if (!catNumber(cat) || !Number.isSafeInteger(at)) continue;
        const p = this.place(cat);
        // Receiving an older call after a park must preserve the park. Call IDs order calls.
        const move = !p || (p.move.startsWith('call-') || at > p.moved);
        this.sql.exec('INSERT OR REPLACE INTO sites VALUES (?,?,?,?,?,?,?)',
          cat, move ? CALL_PLACE : p.place, move ? at : p.moved, move ? 'call-' + n : p.move, n, at, ++seq);
      }
      this.sql.exec('UPDATE clock SET seq=?, source=? WHERE id=1', seq, cursor);
    });
    return rows.length === BATCH;
  }

  park({cat, place, version, until}, now) {
    if (!catNumber(cat) || !PLACES.has(place) || !Number.isSafeInteger(version) ||
        !Number.isSafeInteger(until) || until <= now || until > now + 30_000) return json({error: 'Ask to park again.'}, 400);
    return this.ctx.storage.transactionSync(() => {
      const p = this.place(cat);
      if (version !== (p?.version ?? 0) || (p?.move.startsWith('park-') && now - p.moved < 1000)) {
        return json({error: 'The place changed recently. Try again.'}, 409);
      }
      const seq = this.clock().seq + 1;
      this.sql.exec('INSERT INTO parks VALUES (?,?,?,?)', seq, cat, place, now);
      this.sql.exec('INSERT OR REPLACE INTO sites VALUES (?,?,?,?,?,?,?)',
        cat, place, now, 'park-' + seq, p?.call ?? null, p?.callAt ?? null, seq);
      this.sql.exec('UPDATE clock SET seq=? WHERE id=1', seq);
      return json({receipt: 'park-' + seq});
    });
  }

  async receipt(key) {
    const id = Number(key.split('-')[1]);
    if (!Number.isSafeInteger(id)) return json(null, 404);
    if (key.startsWith('park-')) {
      const row = this.sql.exec('SELECT cat, place, at FROM parks WHERE id=?', id).toArray()[0];
      return row ? json({...row, id: key}) : json(null, 404);
    }
    let row;
    try {
      row = await this.env.QDB.prepare('SELECT cat, received_at AS at, hash FROM njc_callouts WHERE n=?').bind(id).first();
    } catch (error) {
      if (!/no such table: (?:main\.)?njc_callouts/.test(error.message)) throw error;
    }
    return row && this.active() ? json({...row, id: key, place: CALL_PLACE}) : json(null, 404);
  }

  async schedule(at) {
    await this.ctx.blockConcurrencyWhile(async () => {
      const scheduled = await this.ctx.storage.getAlarm();
      if (scheduled === null || scheduled > at) await this.ctx.storage.setAlarm(at);
    });
  }

  async fetch(req) {
    const {pathname, searchParams} = new URL(req.url);
    if (req.method === 'POST' && (pathname === '/start' || pathname === '/stop')) {
      // Stop is durable and closes existing connections in the same object turn.
      const on = pathname === '/start';
      this.sql.exec('UPDATE control SET enabled=? WHERE id=1', Number(on));
      if (on) await this.schedule(Date.now() + FLUSH);
      else for (const ws of this.ctx.getWebSockets()) { try { ws.close(1001, 'Map is off'); } catch {} }
      return json({open: on});
    }
    if (!this.active()) return json(null, 404);
    if (req.method === 'GET' && pathname === '/enabled') return new Response(null, {status: 204, headers});
    if (req.method === 'POST' && pathname === '/wake') {
      await this.schedule(Date.now() + FLUSH);
      return new Response(null, {status: 204, headers});
    }
    if (req.method === 'POST' && pathname === '/park') {
      const args = await req.json();
      if (!this.active()) return json(null, 404);
      const response = this.park(args, Date.now());
      if (response.ok) await this.schedule(Date.now() + FLUSH);
      return response;
    }
    const match = /^\/receipt\/((?:park|call)-[1-9][0-9]{0,15})$/.exec(pathname);
    if (req.method === 'GET' && match) return this.receipt(match[1]);
    if (req.method === 'GET' && pathname === '/version') {
      const cat = Number(searchParams.get('cat'));
      return catNumber(cat) ? json({version: this.place(cat)?.version ?? 0}) : json(null, 400);
    }
    if (pathname !== '/watch' || req.method !== 'GET' || req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json(null, 404);
    const until = Number(searchParams.get('until'));
    if (!Number.isSafeInteger(until) || until <= Date.now() || until > Date.now() + LEASE) return json(null, 403);
    if (this.ctx.getWebSockets().length >= MAX_WATCHERS) return json(null, 503);
    const pair = new WebSocketPair(), [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const {seq} = this.clock();
    server.serializeAttachment({until, cursor: seq, pending: seq, ackBy: Date.now() + ACK});
    // Static recovery frames. The browser installs them together at the ready cursor.
    for (let cat = 1; cat <= 5678; cat += 128) {
      const rows = this.sql.exec('SELECT * FROM sites WHERE cat>=? AND cat<? ORDER BY cat', cat, cat + 128).toArray();
      if (rows.length) server.send(JSON.stringify({snapshot: rows}));
    }
    server.send(JSON.stringify({ready: seq}));
    await this.schedule(Math.min(until, Date.now() + FLUSH));
    return new Response(null, {status: 101, webSocket: client, headers});
  }

  async webSocketMessage(ws, message) {
    const state = ws.deserializeAttachment();
    if (!this.active() || !state || state.until <= Date.now() || state.ackBy < Date.now() ||
        typeof message !== 'string' || state.pending === null || String(state.pending) !== message) {
      ws.close(1008, 'Refresh the map');
      return;
    }
    ws.serializeAttachment({...state, pending: null});
    if (state.cursor < this.clock().seq) await this.schedule(Date.now() + FLUSH);
  }

  webSocketClose() {}
  webSocketError(ws) { try { ws.close(1011, 'Refresh the map'); } catch {} }

  async alarm() {
    if (!this.active()) return;
    // With no backlog the object can sleep. The slow poll repairs a lost producer wake.
    let more = false;
    try { more = await this.pull(); } catch { console.warn('City Live could not refresh the public Call Book.'); }
    if (!this.active()) return;
    const sockets = this.ctx.getWebSockets();
    const now = Date.now(), {seq, sent, prior} = this.clock();
    let next = more ? now + FLUSH : Infinity;
    const canSend = now >= prior + WINDOW;
    const byCursor = new Map();
    let sentAt = null;
    for (const ws of sockets) {
      try {
        const state = ws.deserializeAttachment();
        if (!state || state.until <= now) { ws.close(1000, 'Renew City pass'); continue; }
        next = Math.min(next, state.until, now + POLL);
        if (state.pending !== null) {
          if (state.ackBy <= now) ws.close(1013, 'Refresh the map');
          else next = Math.min(next, state.ackBy);
          continue;
        }
        if (state.cursor === seq) continue;
        if (!canSend) { next = Math.min(next, prior + WINDOW); continue; }
        if (!byCursor.has(state.cursor)) {
          byCursor.set(state.cursor, this.sql.exec('SELECT * FROM sites WHERE version>? ORDER BY version LIMIT ?',
            state.cursor, MAX_BACKLOG + 1).toArray());
        }
        const recent = byCursor.get(state.cursor);
        if (recent.length > MAX_BACKLOG) {
          ws.close(1013, 'Refresh the map');
          continue;
        }
        const row = recent[0];
        if (!row) { ws.close(1013, 'Refresh the map'); continue; }
        ws.send(JSON.stringify({row, cursor: row.version, sentAt: now}));
        const ackBy = now + ACK;
        ws.serializeAttachment({...state, cursor: row.version, pending: row.version, ackBy});
        next = Math.min(next, ackBy);
        sentAt = Date.now();
        if (row.version < seq) next = Math.min(next, Math.max(sentAt + FLUSH, sent + WINDOW));
      } catch { try { ws.close(1011, 'Refresh the map'); } catch {} }
    }
    if (sentAt !== null) this.sql.exec('UPDATE clock SET sent=?, prior=? WHERE id=1', sentAt, sent);
    if (next !== Infinity) await this.schedule(next);
  }
}
