const signedPath = '/internal/city/round';
const windowMs = 60_000;
const spacingMs = 600_000;
const encoder = new TextEncoder();
const reply = (body, status) => Response.json(body, {status, headers: {'cache-control': 'private, no-store'}});

export async function manualCityRound(request, env, run, now = Date.now()) {
  if (env.CITY_ROUND_MANUAL !== 'on' || !env.CITY_ROUND_MANUAL_SECRET || !env.QDB) {
    return reply({error: 'Not found.'}, 404);
  }
  if (request.method !== 'POST') return reply({error: 'Use POST.'}, 405);
  const proof = /^(\d{13})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(request.headers.get('x-city-round') || '');
  if (!proof || Math.abs(now - Number(proof[1])) > windowMs) return reply({error: 'Unauthorized.'}, 401);
  const [, at, nonce, mac] = proof;
  const signature = Uint8Array.from(mac.match(/../g), octet => parseInt(octet, 16));
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.CITY_ROUND_MANUAL_SECRET), {name: 'HMAC', hash: 'SHA-256'}, false, ['verify']);
  if (!await crypto.subtle.verify('HMAC', key, signature, encoder.encode(`POST\n${signedPath}\n${at}\n${nonce}`))) {
    return reply({error: 'Unauthorized.'}, 401);
  }

  const db = typeof env.QDB.withSession === 'function' ? env.QDB.withSession('first-primary') : env.QDB;
  await db.prepare('CREATE TABLE IF NOT EXISTS city_manual_round (id INTEGER PRIMARY KEY CHECK(id=1), started INTEGER NOT NULL)').run();
  const reserved = await db.prepare(`INSERT INTO city_manual_round (id,started) VALUES (1,?)
    ON CONFLICT(id) DO UPDATE SET started=excluded.started WHERE started<=?`).bind(now, now - spacingMs).run();
  if (!(reserved.meta?.changes ?? reserved.changes)) return reply({error: 'A manual round already started in this interval.'}, 409);
  const round = await run();
  return round === null ? reply({error: 'The scheduled round is in progress.'}, 409) : reply({round}, 200);
}

// Both production entry points share the lease. Workers stop a scheduled
// invocation after 15 minutes, so a dead invocation cannot retain the lock.
export async function withCityRoundLease(env, run, now = Date.now()) {
  if (env.CITY_ROUND_MANUAL !== 'on' && env.OUTSIDE_NODE_ENTRIES !== 'on') return run();
  if (!env.QDB) return null;
  const db = typeof env.QDB.withSession === 'function' ? env.QDB.withSession('first-primary') : env.QDB;
  await db.prepare('CREATE TABLE IF NOT EXISTS city_round_lease (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL, expires INTEGER NOT NULL)').run();
  const token = crypto.randomUUID();
  const reserved = await db.prepare(`INSERT INTO city_round_lease VALUES (1,?,?)
    ON CONFLICT(id) DO UPDATE SET token=excluded.token, expires=excluded.expires WHERE expires<=?`)
    .bind(token, now + 20 * 60_000, now).run();
  if (!(reserved.meta?.changes ?? reserved.changes)) return null;
  try {
    return await run();
  } finally {
    await db.prepare('DELETE FROM city_round_lease WHERE id=1 AND token=?').bind(token).run();
  }
}
