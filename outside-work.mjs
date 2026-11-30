import {FIRST_LOOK_MS, MAD_BOARD, PRIORS_WORK_BOARD, disallowedWork, workKey} from './work-board.mjs';
import {readDeadline} from './read-deadline.mjs';

export const NOMAD = 'https://www.thenomad.website';
export const NOMAD_BOARD = 'Nomad bounties';
// The launch bounties already have assigned entrants. The round never takes those slots.
const MANUAL_NOMAD = new Set(['pay-a-stoa-agent-service-gaslessly-with--8whb', 'give-your-agent-a-seatbelt-guard-it-with-98o7',
  'moving-day-take-your-agent-to-tokyo-kkt3', 'get-money-past-venin-genes-2nl1']);
const NOMAD_ID = /^[a-z0-9-]{1,100}$/;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const MAX_ROUND = 2, MAX_LISTINGS = 4, MAX_CANDIDATES = 8, MIN_REMAINING = 120_000;
const CLOCK_SQL = "CAST(strftime('%s','now') AS INTEGER)";
const RESERVATION_LEASE_MS = 120_000;
const leaseExpired = `state='reserved' AND created<=${CLOCK_SQL}*1000-${RESERVATION_LEASE_MS}`;
export const OUTSIDE_BUSY_SQL = `e.closes>${CLOCK_SQL}*1000 AND (e.state<>'reserved' OR e.created>${CLOCK_SQL}*1000-${RESERVATION_LEASE_MS})`;
export const outsideOn = env => env.OUTSIDE_WORK === 'on';
export const outsideKey = row => [NOMAD_BOARD, MAD_BOARD, PRIORS_WORK_BOARD, 'Tokyo Futuro', 'Tokyo Futuro bounties'].includes(row.board)
  ? JSON.stringify([row.board, row.url]) : workKey(row);

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS cat_modes (cat INTEGER PRIMARY KEY, holder TEXT NOT NULL, epoch TEXT NOT NULL, params TEXT NOT NULL, signature TEXT NOT NULL, updated INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS city_outside_seen (id TEXT PRIMARY KEY, observed INTEGER NOT NULL)',
  `CREATE TABLE IF NOT EXISTS city_outside_entries (source TEXT NOT NULL, listing TEXT NOT NULL, cat INTEGER NOT NULL,
    wallet TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, closes INTEGER NOT NULL, PRIMARY KEY(source,listing))`,
];

async function nomadRow(b, now) {
  const opens = Date.parse(b?.opens), closes = Date.parse(b?.closes);
  if (typeof b?.id !== 'string' || !NOMAD_ID.test(b.id) || b.state !== 'open' || !(opens <= now && closes > now) ||
      b.noInjectionScan || b.id.startsWith('get-money-past-venin-genes') ||
      typeof b.title !== 'string' || !b.title.trim() || [b.title, b.brief, b.result].some(disallowedWork)) return null;
  const amount = String(b.prize?.amount || ''), token = String(b.prize?.token || '');
  const terms = JSON.stringify([b.id, b.title, b.brief, b.result, b.handIn, b.opens, b.closes, amount, token, b.places, b.sponsor?.account]);
  if (terms.length > 24000) return null;
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(terms));
  const termsHash = Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
  return {board: NOMAD_BOARD, title: b.title.slice(0, 300), termsHash,
    pay: /^\d{1,12}(?:\.\d{1,6})?$/.test(amount) && /^[A-Z0-9]{1,12}$/.test(token) ? amount + ' ' + token : 'See bounty',
    url: NOMAD + '/bounties/' + b.id, since: new Date(opens).toISOString(), closes: new Date(closes).toISOString(),
    take: 'Your Cat takes the job when it can do the work. Check the bounty rules at the source.'};
}

export async function nomadRows(fetcher, now) {
  const response = await fetcher(NOMAD + '/api/bounties', {redirect: 'manual', signal: AbortSignal.timeout(7000)});
  if (!response.ok) throw Error('Nomad board unavailable');
  const data = await response.json();
  if (!Array.isArray(data?.bounties) || data.bounties.length > 100) throw Error('Invalid Nomad board');
  return (await Promise.all(data.bounties.map(b => nomadRow(b, now)))).filter(Boolean);
}

// The revision a Nomad entry is pinned to. A strong ETag, when Nomad sends one, is the revision. Nomad sends none today
// (read 11-30: cache-control no-store, no ETag, no Last-Modified), so the revision is then the approved terms hash itself,
// "terms-<hash>": the guard is the fresh read of the bounty and the hash match just before signing. If-Match goes out only
// with a real ETag.
const QUOTED = /^"[\x21\x23-\x7e]{1,200}"$/, SYNTHETIC = /^"terms-[a-f0-9]{64}"$/;
export const nomadRevision = (etag, termsHash) => QUOTED.test(etag || '') ? etag : /^[a-f0-9]{64}$/.test(termsHash || '') ? `"terms-${termsHash}"` : null;
export const realEtag = revision => QUOTED.test(revision || '') && !SYNTHETIC.test(revision);

async function currentNomad(listing, approved, fetcher) {
  return readDeadline(4500, async signal => {
    const response = await fetcher(`${NOMAD}/api/bounties/${listing}`, {redirect: 'manual', cache: 'no-store', signal});
    if (!response.ok) return null;
    const row = await nomadRow((await response.json())?.bounty, Date.now());
    return nomadEntry(row, Date.now(), approved) === listing ? nomadRevision(response.headers.get('etag'), row.termsHash) : null;
  }).catch(() => null);
}

// D1 preserves the first observation under overlapping reads. An unavailable store cannot
// give a non-holder early access or authorize the round.
export async function ensureOutside(db) {
  await db.batch(SCHEMA.map(sql => db.prepare(sql)));
}

export async function observeOutside(db, rows, now = Date.now()) {
  if (!db) throw Error('Outside work store unavailable');
  if (typeof db.withSession === 'function') db = db.withSession('first-primary');
  await ensureOutside(db);
  const keys = [...new Set(rows.map(outsideKey))].slice(0, 1000);
  const observed = new Map();
  for (let i = 0; i < keys.length; i += 50) {
    const part = keys.slice(i, i + 50);
    const read = db.prepare('SELECT id, observed FROM city_outside_seen WHERE id IN (' + part.map(() => '?').join(',') + ')').bind(...part);
    const prior = await read.all();
    const seen = new Set(prior.results.map(r => r.id));
    const missing = part.filter(key => !seen.has(key));
    let records = prior.results;
    if (missing.length) {
      const writes = missing.map(key => db.prepare('INSERT OR IGNORE INTO city_outside_seen VALUES (?,?)').bind(key, now));
      const result = await db.batch([...writes, read]);
      records = result.at(-1).results;
    }
    for (const r of records) if (Number.isSafeInteger(r.observed) && r.observed <= now) observed.set(r.id, r.observed);
  }
  return observed;
}

function nomadEntry(row, now, approved) {
  const prefix = NOMAD + '/bounties/';
  const id = row?.board === NOMAD_BOARD && row.url?.startsWith(prefix) ? row.url.slice(prefix.length) : null;
  return id && NOMAD_ID.test(id) && !MANUAL_NOMAD.has(id) && /^[a-f0-9]{64}$/.test(row.termsHash || '') &&
    approved[id]?.hash === row.termsHash && approved[id]?.ifMatch === true && Date.parse(row.closes) - now > MIN_REMAINING ? id : null;
}

export const consentText = ({cat, wallet, control, listing, termsHash}, expires) =>
  `New Jazz City partner work consent
JazzCat: ${cat}
Cat wallet: ${wallet.toLowerCase()}
Control: ${control.toLowerCase()}
Nomad bounty: ${listing}
Terms hash: ${termsHash}
Expires at: ${expires}
I authorize one free entry by New Jazz City. Any prize goes to this Cat wallet.`;
const isProof = signature => typeof signature === 'string' && /^0x(?:[a-f0-9]{2}){1,4096}$/i.test(signature);

async function authorizedNomad(operator, identity, root, verify) {
  const result = await readDeadline(5000, async signal => {
    const response = await operator.fetch('https://operator.internal/nomad/authorize', {
      method: 'POST', headers: {'content-type': 'application/json'}, signal, redirect: 'manual', body: JSON.stringify(identity),
    });
    return response.ok ? response.json() : null;
  });
  const consent = result?.consent, now = Date.now();
  if (result?.linked !== true || result?.payout?.toLowerCase() !== identity.wallet.toLowerCase() || !isProof(result.signature) ||
      !Number.isSafeInteger(consent?.expires) || consent.expires <= now || consent.expires > now + 30 * 86400_000 || !isProof(consent.signature) ||
      !await verify(root, consentText(identity, consent.expires), consent.signature)) return null;
  return {proof: result.signature, expires: consent.expires};
}

async function submitNomad(listing, wallet, at, signature, revision, fetcher) {
  try {
    return await readDeadline(7000, async signal => {
      const response = await fetcher(`${NOMAD}/api/bounties/${listing}/enter`, {
        method: 'POST', redirect: 'manual', signal, headers: {'content-type': 'application/json', ...(realEtag(revision) ? {'if-match': revision} : {})},
        body: JSON.stringify({wallet, at, signature}),
      });
      if (response.status === 412) return 'terms-changed';
      if (!response.ok) return 'needs-confirmation';
      const result = await response.json();
      return (result?.ok === true || result?.entered === true) ? 'entered' : 'needs-confirmation';
    });
  } catch { return 'needs-confirmation'; }
}

export async function outsideRound(env, {rows, candidates, verify, current, holder = () => false, walletOf,
  fetcher = fetch, now = Date.now()}) {
  if (!outsideOn(env) || !env.OUTSIDE_WORK_OPERATOR || !candidates.length || !rows.length) return [];
  const bounded = fn => (...args) => readDeadline(4000, () => fn(...args)).catch(() => null);
  const active = bounded(current), qualified = bounded(holder), catWallet = bounded(walletOf), signed = bounded(verify);
  const db = typeof env.QDB?.withSession === 'function' ? env.QDB.withSession('first-primary') : env.QDB;
  let approved;
  try { approved = JSON.parse(env.OUTSIDE_WORK_NOMAD_ENTRIES || '{}'); } catch { return []; }
  if (!approved || typeof approved !== 'object' || Array.isArray(approved)) return [];
  const work = rows.filter(row => nomadEntry(row, now, approved)).sort((a, b) => Date.parse(a.closes) - Date.parse(b.closes));
  if (!work.length) return [];
  const seen = await observeOutside(db, work, now), output = [], used = new Set();
  await db.prepare(`DELETE FROM city_outside_entries WHERE ${leaseExpired}`).run();
  const rotate = group => {
    if (!group.length) return [];
    const offset = Math.floor(now / 600_000) % group.length;
    return [...group.slice(offset), ...group.slice(0, offset)];
  };
  const rotation = [...rotate(candidates.filter(c => !c.house)), ...rotate(candidates.filter(c => c.house))].slice(0, MAX_CANDIDATES);
  let checked = 0, dispatched = 0;
  for (const row of work) {
    if (dispatched >= MAX_ROUND) break;
    const listing = nomadEntry(row, now, approved), first = seen.get(outsideKey(row));
    if (!Number.isSafeInteger(first) ||
        await db.prepare("SELECT 1 FROM city_outside_entries WHERE source='nomad' AND listing=?").bind(listing).first()) continue;
    if (checked++ >= MAX_LISTINGS) break;
    if (!await currentNomad(listing, approved, fetcher)) continue;
    for (const c of rotation) {
      try {
        // Current control of the enrolled Cat establishes holder eligibility before any operator request.
        if (used.has(c.cat) || !await active(c) || ((now - first < FIRST_LOOK_MS) && !await qualified(c))) continue;
        const wallet = await catWallet(c.cat);
        if (!ADDRESS.test(wallet || '') || /^0x0{40}$/i.test(wallet)) continue;
        const at = Date.now(), message = `Nomad bounty ${listing}: enter at ${at}`;
        const consent = await authorizedNomad(env.OUTSIDE_WORK_OPERATOR, {cat: c.cat, control: c.control, wallet, listing, termsHash: row.termsHash, at, message}, c.holder, signed);
        if (!consent || !await signed(wallet, message, consent.proof) || !await active(c) ||
            Date.now() - at >= 60_000 || !nomadEntry(row, Date.now(), approved)) continue;
        const reserve = await db.prepare(`INSERT OR IGNORE INTO city_outside_entries
          SELECT 'nomad', ?, ?, ?, 'reserved', ?, ? WHERE NOT EXISTS
          (SELECT 1 FROM city_outside_entries e WHERE e.cat=? AND ${OUTSIDE_BUSY_SQL}) AND NOT EXISTS
          (SELECT 1 FROM city_bids b JOIN city_jobs j ON j.id=b.job WHERE b.cat=? AND j.status IN ('open','awarded','funded')) AND EXISTS
          (SELECT 1 FROM city_cats WHERE cat=? AND holder=? AND control=? AND active=1 AND expires=? AND grant_json=? AND expires>?)`)
          .bind(listing, c.cat, wallet, at, Date.parse(row.closes), c.cat, c.cat, c.cat, c.holder, c.control, c.expires, c.grant_json, Math.floor(Date.now() / 1000)).run();
        if (!(reserve.meta?.changes ?? reserve.changes)) continue;
        const release = () => db.prepare("DELETE FROM city_outside_entries WHERE source='nomad' AND listing=? AND wallet=? AND created=? AND state IN ('reserved','dispatching')")
          .bind(listing, wallet, at).run();
        used.add(c.cat);
        const revision = await currentNomad(listing, approved, fetcher);
        if (!revision) { await release(); used.delete(c.cat); break; }
        if (Date.now() >= consent.expires || Date.now() - at >= 60_000 || !await active(c)) {
          await release(); used.delete(c.cat); continue;
        }
        const dispatch = await db.prepare(`UPDATE city_outside_entries SET state='dispatching'
          WHERE source='nomad' AND listing=? AND wallet=? AND created=? AND state='reserved'
          AND EXISTS (SELECT 1 FROM city_cats WHERE cat=? AND holder=? AND control=? AND expires=? AND grant_json=? AND active=1
            AND expires>${CLOCK_SQL})
          AND EXISTS (SELECT 1 FROM cat_calls_on WHERE cat=? AND paid_until>${CLOCK_SQL})
          AND NOT EXISTS (SELECT 1 FROM cat_modes m WHERE m.cat=? AND lower(m.epoch)=lower(?) AND CASE
            WHEN json_valid(m.params)=0 THEN 1
            WHEN json_type(m.params,'$.work')='array' THEN NOT EXISTS
              (SELECT 1 FROM json_each(m.params,'$.work') WHERE value='city_jobs')
            ELSE 0 END)`)
          .bind(listing, wallet, at, c.cat, c.holder, c.control, c.expires, c.grant_json, c.cat, c.cat, c.control).run();
        if (!nomadEntry(row, Date.now(), approved)) { await release(); used.delete(c.cat); break; }
        if (!(dispatch.meta?.changes ?? dispatch.changes) || Date.now() >= consent.expires || Date.now() - at >= 60_000) {
          await release(); used.delete(c.cat); continue;
        }
        // A reservation is permanent if the network reply is uncertain. A second Cat cannot use the same operator slot.
        dispatched++;
        const state = await submitNomad(listing, wallet, at, consent.proof, revision, fetcher);
        if (state === 'terms-changed') { await release(); used.delete(c.cat); break; }
        await db.prepare("UPDATE city_outside_entries SET state=? WHERE source='nomad' AND listing=?").bind(state, listing).run();
        output.push({source: NOMAD_BOARD, listing, cat: c.cat, status: state});
        break;
      } catch {
        // If a write may have landed, leave the row for reconciliation and never try a second Cat.
        if (used.has(c.cat)) break;
      }
    }
  }
  return output;
}
