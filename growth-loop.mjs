const HOUR = 3600000;
const DAY = 24 * HOUR;
const LIFETIME = 30 * DAY;
const OPEN = Date.parse('2026-11-30T17:20:00Z');
const CLOSE = Date.parse('2026-12-21T00:00:00Z');
const CONTEST_CLOSE = Date.parse('2026-12-18T05:00:00Z');
export const SEASON = Object.freeze({id: 1, opensAt: new Date(OPEN).toISOString(), closesAt: new Date(CLOSE).toISOString(), timezone: 'America/New_York', lateHours: 48});
const LANES = Object.freeze({piece: [10, Infinity], remix: [5, Infinity], invite: [15, 5], wear: [1, 7], contest: [5, 3], raid: [2, 10]});
const JUDGES = ['KB', 'JazzCat #1', 'MAD', 'Flow', 'Bucks'];
const CRITERIA = ['craft', 'originality', 'fit', 'results'];
const ID = /^[a-zA-Z0-9_-]{1,96}$/;
const HASH = /^[0-9a-f]{64}$/;
const CODE = /^[0-9a-f]{32}$/;
const ACCOUNT = /^0x[0-9a-f]{40}$/i;
const ET = new Intl.DateTimeFormat('en-CA', {timeZone: SEASON.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23'});
const enc = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const digest = async input => hex(await crypto.subtle.digest('SHA-256', enc.encode(input)));
const handoffOf = async code => (await digest('NJC connect handoff\n' + code)).slice(0, 32);
const fail = (status, message) => Object.assign(new Error(message), {status});
const catOk = n => Number.isInteger(n) && n > 0 && n <= 5678;
const instant = n => Number.isSafeInteger(n) && n > 0 && n < 8e15;
const text = (s, max) => typeof s === 'string' && s.trim() && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s);
const source = s => typeof s === 'string' && /^[a-z0-9:_-]{1,120}$/.test(s);
const label = s => typeof s === 'string' && /^@?[A-Za-z0-9_]{1,15}$/.test(s);
const receiptLink = cat => 'https://njc-tx-explain.departmentofjazz.workers.dev/cat/' + cat + '/record';

function etParts(at) {
  const parts = Object.fromEntries(ET.formatToParts(at).map(p => [p.type, p.value]));
  const day = [parts.year, parts.month, parts.day].join('-');
  const monday = new Date(day + 'T00:00:00Z');
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return {day, week: monday.toISOString().slice(0, 10), hour: Number(parts.hour)};
}

export function shareMessage({cat, receipt, nonce, at, epoch}) {
  return 'New Jazz City receipt share\nJazzCat: ' + cat + '\nOwnership epoch: ' + epoch + '\nReceipt: ' + receipt + '\nNonce: ' + nonce + '\nAt: ' + at
    + '\nCreate one public invite card for this receipt. This signature cannot move funds.';
}

export async function issueInvite(db, body, {controlOf, signedBy, readReceipt, now = Date.now()}) {
  const {cat, receipt, nonce, at, signature, epoch} = body;
  if (!catOk(cat) || !source(receipt) || !CODE.test(nonce) || !instant(at) || at > now || now - at > 10 * 60000
    || typeof epoch !== 'string' || !/^\d{1,30}$/.test(epoch) || typeof signature !== 'string' || !/^0x(?:[\da-f]{2}){1,2048}$/i.test(signature)) {
    throw fail(400, 'Use a recent signed receipt share request.');
  }
  const before = await controlOf(cat);
  const holder = before?.owner;
  const message = shareMessage({cat, receipt, nonce, at, epoch});
  if (before?.epoch !== epoch || !ACCOUNT.test(holder) || !await signedBy(holder, message, signature)) throw fail(403, 'Only the current holder can share this receipt.');
  const card = await readReceipt(cat, receipt);
  if (!['paid-job', 'track', 'scored-call', 'piece', 'meme', 'public-record'].includes(card?.kind)) throw fail(404, 'This Cat receipt has no shareable public card.');
  const after = await controlOf(cat);
  if (after?.owner?.toLowerCase() !== holder.toLowerCase() || after.epoch !== epoch) throw fail(409, 'This Cat changed hands. Start a new share.');
  const code = random();
  const authorization = await digest(holder.toLowerCase() + '\n' + message);
  const expires = now + LIFETIME;
  const row = await db.prepare('INSERT INTO growth_invites (digest,handoff,authorization,cat,receipt,kind,issuer,issued,expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(authorization) DO NOTHING RETURNING digest')
    .bind(await digest(code), await digest(await handoffOf(code)), authorization, cat, receipt, card.kind, await digest(holder.toLowerCase()), now, expires).first();
  if (!row) throw fail(409, 'This share signature was used. Sign a new share request.');
  return {url:'https://newjazzcity.pages.dev/guide/?invite=' + code, cat, kind:card.kind, record:receiptLink(cat), expiresAt:new Date(expires).toISOString()};
}

export async function resolveInvite(db, code, now = Date.now()) {
  if (!CODE.test(code)) return null;
  const row = await db.prepare('SELECT cat, kind, receipt FROM growth_invites WHERE digest=? AND issued<=? AND expires>? AND revoked_at IS NULL')
    .bind(await digest(code), now, now).first();
  return row ? {...row, handoff:await handoffOf(code)} : null;
}

// The caller is the separately keyed connector, which attests stable identity, historical eligibility and completed connection.
export async function recordConnection(db, body, now = Date.now()) {
  if (!HASH.test(body.principal) || !ACCOUNT.test(body.holder) || typeof body.first !== 'boolean'
    || !instant(body.at) || body.at > now || (body.handoff != null && !CODE.test(body.handoff))) {
    throw fail(400, 'A verified connection receipt is required.');
  }
  const key = body.handoff ? await digest(body.handoff) : null;
  const owner = body.control?.owner;
  const epoch = body.control?.epoch;
  const earnedBy = body.control?.entrant ?? null;
  // The authenticated connector supplies a control snapshot from the connection event, including its verified X enrollment.
  if (body.first && key && (!catOk(body.control?.cat) || !ACCOUNT.test(owner) || typeof epoch !== 'string' || !/^\d{1,30}$/.test(epoch)
    || (earnedBy !== null && !HASH.test(earnedBy)))) throw fail(400, 'Attach verified Cat control from the connection time.');
  const holder = await digest(body.holder.toLowerCase());
  const credit = random();
  const attach = body.first && owner?.toLowerCase() !== body.holder.toLowerCase() ? key : null;
  const result = await db.prepare(`INSERT INTO growth_connections (principal,at,credit,cat,receipt,invite,earned_by,epoch)
    SELECT ?,?,CASE WHEN i.cat IS NOT NULL THEN ? END,i.cat,i.receipt,i.digest,
      CASE WHEN i.cat IS NOT NULL THEN ? END, CASE WHEN i.cat IS NOT NULL THEN ? END
    FROM (SELECT 1) LEFT JOIN growth_invites i ON i.handoff=? AND i.cat=? AND i.issued<=? AND i.expires>? AND (i.revoked_at IS NULL OR i.revoked_at>?) AND i.issuer<>?
    ON CONFLICT(principal) DO NOTHING RETURNING credit`)
    .bind(body.principal, body.at, credit, earnedBy, epoch ?? null, attach, body.control?.cat ?? null, body.at, body.at, body.at, holder).first();
  return {recorded: !!result, credited: !!result?.credit};
}

export async function revokeInvite(db, body, {controlOf, signedBy, now=Date.now()}) {
  const {cat, code, epoch, at, signature} = body;
  if (!catOk(cat) || !CODE.test(code) || typeof epoch !== 'string' || !/^\d{1,30}$/.test(epoch)
    || !instant(at) || at > now || now-at > 10*60000 || typeof signature !== 'string' || !/^0x(?:[\da-f]{2}){1,2048}$/i.test(signature)) {
    throw fail(400, 'Send a current holder signature to revoke this invite.');
  }
  const key = await digest(code);
  const owner = await controlOf(cat);
  const message = ['New Jazz City: revoke receipt invite', 'JazzCat: '+cat, 'Ownership epoch: '+epoch,
    'Code digest: '+key, 'At: '+at, 'This signature cannot move funds.'].join('\n');
  if (owner?.epoch !== epoch || !ACCOUNT.test(owner.owner) || !await signedBy(owner.owner, message, signature)) {
    throw fail(403, 'Only the current Cat holder may revoke this invite.');
  }
  const current = await controlOf(cat);
  if (current?.epoch !== epoch || current.owner !== owner.owner) throw fail(409, 'This Cat changed hands.');
  const row = await db.prepare('UPDATE growth_invites SET revoked_at=COALESCE(revoked_at,?) WHERE cat=? AND digest=? RETURNING digest')
    .bind(now,cat,key).first();
  if (!row) throw fail(404, 'No matching Cat invite.');
  return {revoked:true};
}

export async function catInvites(db, cat) {
  const out = await db.prepare('SELECT credit,receipt,at FROM growth_connections WHERE cat=? ORDER BY at DESC, credit LIMIT 50').bind(cat).all();
  return (out.results || []).map(row => ({id: row.credit, receipt: row.receipt, at: new Date(row.at).toISOString()}));
}

function judgmentsOf(input) {
  if (!Array.isArray(input) || input.length > JUDGES.length) throw fail(400, 'Provide authorized public judging receipts.');
  const seen = new Set();
  return input.map(row => {
    if (!JUDGES.includes(row?.judge) || seen.has(row.judge) || typeof row.attestation !== 'string' || !ID.test(row.attestation) || !text(row.reason, 500)
      || !CRITERIA.every(k => Number.isInteger(row.scores?.[k]) && row.scores[k] >= 1 && row.scores[k] <= 5)) {
      throw fail(400, 'Each authorized judge needs one attestation, four scores from 1 to 5 and a reason.');
    }
    seen.add(row.judge);
    return {judge: row.judge, attestation: row.attestation, reason: row.reason,
      scores: Object.fromEntries(CRITERIA.map(k => [k, row.scores[k]]))};
  });
}

export function contestQuality(judgments) {
  const total = row => CRITERIA.reduce((sum, k) => sum + row.scores[k], 0);
  return judgments.length < 3 ? null : {
    average: judgments.reduce((sum, row) => sum + total(row), 0) / judgments.length / CRITERIA.length,
    kb: judgments.some(row => row.judge === 'KB') ? total(judgments.find(row => row.judge === 'KB')) / CRITERIA.length : null
  };
}

export function normalizeEffort(body, now, {allowBeforeOpen = false, opensAt = OPEN} = {}) {
  const {lane, entrant, receipt, cat, at} = body;
  if (!Object.hasOwn(LANES, lane) || !HASH.test(entrant) || !source(receipt) || !catOk(cat) || !instant(at) || at > now
    || typeof body.eligible !== 'boolean' || !text(body.reason, 300)) throw fail(400, 'A verified effort receipt and public decision reason are required.');
  const end = lane === 'contest' && body.contest === 'dec20' ? CONTEST_CLOSE : CLOSE;
  if ((!allowBeforeOpen && at < opensAt) || at >= end || now >= end + 48 * HOUR) throw fail(409, 'This receipt is outside the season or filing window.');
  const judgments = judgmentsOf(body.judgments ?? []);
  const {day, week, hour} = etParts(at);
  let id = lane + ':' + receipt;
  let work = null;
  if (['piece','remix','contest'].includes(lane)) {
    if (!HASH.test(body.media)) throw fail(400, 'Work needs its verified media fingerprint.');
    work = body.media;
    if (lane === 'contest') {
      if (typeof body.contest !== 'string' || !ID.test(body.contest)) throw fail(400, 'Contest entry needs a contest identifier.');
      id = 'contest:' + body.contest + ':' + receipt;
    }
  } else if (lane === 'wear') {
    if (hour !== 15 || new Date(at).getUTCMinutes() !== 0) throw fail(409, 'Use the scheduled 3 PM ET wear receipt.');
    id = 'wear:' + entrant + ':' + day;
  } else if (lane === 'raid') {
    if (typeof body.raid !== 'string' || !ID.test(body.raid) || (body.eligible && (body.joined !== true || body.liked !== true || (body.reposted !== true && body.replied !== true)))) {
      throw fail(400, 'A raid needs its verified Telegram join and X actions.');
    }
    id = 'raid:' + entrant + ':' + body.raid;
  }
  if (!body.eligible) id = 'rejected:' + entrant + ':' + lane + ':' + receipt;
  return {id, entrant, receipt, cat, lane, at, day, week, work, contest: lane === 'contest' ? body.contest : null,
    eligible: body.eligible, reason: body.reason, judgments,
    ...(['piece','remix'].includes(lane) && typeof body.postId === 'string' ? {postId:body.postId} : {}),
    ...(lane === 'remix' && typeof body.sourceReceipt === 'string' ? {sourceReceipt:body.sourceReceipt} : {})};
}

export async function enrollEntrant(db, body) {
  if (!HASH.test(body.entrant) || !label(body.label)) throw fail(400, 'Use the public label from a verified X enrollment.');
  await db.prepare('INSERT INTO growth_entrants VALUES (?,?) ON CONFLICT(id) DO UPDATE SET label=excluded.label').bind(body.entrant, body.label).run();
  return {enrolled:true};
}

// This endpoint accepts attested City receipts from an authorized scorer only, never public payloads.
export async function fileEffort(db, body, now = Date.now(), {opensAt = OPEN} = {}) {
  const row = normalizeEffort(body, now, {opensAt});
  if (row.lane === 'invite') {
    const credit = await db.prepare('SELECT cat,at,earned_by,epoch FROM growth_connections WHERE credit=?').bind(row.receipt).first();
    if (!credit || credit.cat !== row.cat || credit.at !== row.at || credit.earned_by !== row.entrant || !credit.epoch) throw fail(409, 'This first-connect credit was not verified.');
  }
  const {judgments, ...effort} = row;
  const encoded = JSON.stringify(effort);
  const saved = await db.prepare(`INSERT INTO growth_effort SELECT ?,?,?,? WHERE EXISTS
    (SELECT 1 FROM growth_entrants WHERE id=?) ON CONFLICT(id) DO NOTHING RETURNING id`)
    .bind(row.id, row.entrant, row.at, encoded, row.entrant).first();
  if (!saved && !await db.prepare('SELECT id FROM growth_entrants WHERE id=?').bind(row.entrant).first()) {
    throw fail(409, 'This entrant has no verified enrollment. Enroll them and retry the receipt.');
  }
  if (judgments.length) {
    const original = await db.prepare('SELECT body FROM growth_effort WHERE id=?').bind(row.id).first();
    if (original?.body !== encoded) throw fail(409, 'Judging receipt must match the original effort.');
    const payload = JSON.stringify(judgments);
    // All inserts are one D1 statement. Any conflict in the submitted batch suppresses every new score.
    await db.prepare(`WITH submitted AS (
      SELECT json_extract(value, '$.judge') AS judge, value AS body FROM json_each(?)
    )
    INSERT INTO growth_judgments SELECT ?,judge,body FROM submitted WHERE NOT EXISTS (
      SELECT 1 FROM submitted s JOIN growth_judgments j ON j.effort=? AND j.judge=s.judge WHERE j.body<>s.body
    ) ON CONFLICT(effort,judge) DO NOTHING`).bind(payload,row.id,row.id).run();
    const stored = await db.prepare('SELECT judge,body FROM growth_judgments WHERE effort=?').bind(row.id).all();
    const known = new Map((stored.results || []).map(item => [item.judge,item.body]));
    if (judgments.some(judge => known.get(judge.judge) !== JSON.stringify(judge))) {
      throw fail(409, 'A different attestation from this judge is already recorded.');
    }
  }
  return {recorded:!!saved};
}

export function scoreSeason(rows) {
  const cap = new Map(), total = new Map();
  const ordered = [...rows].sort((a,b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seen = new Set(), workSeen = new Set();
  const decisions = [];
  for (const row of ordered) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const [weight, limit] = LANES[row.lane];
    const period = row.lane === 'wear' ? row.week : row.lane === 'contest' ? row.contest : row.day;
    const key = row.entrant + ':' + row.lane + ':' + period;
    const used = cap.get(key) || 0;
    const duplicate = row.work && workSeen.has(row.work);
    const counts = row.eligible && !duplicate;
    const points = counts && used < limit ? weight : 0;
    const reason = !row.eligible ? row.reason : duplicate ? 'This work already appears on the board.' : used >= limit ? 'This effort category reached its cap.' : row.reason;
    if (counts) {
      cap.set(key, used + 1);
      if (row.work) workSeen.add(row.work);
    }
    if (points) total.set(row.entrant, (total.get(row.entrant) || 0) + points);
    decisions.push({entrant:row.entrant, lane:row.lane, receipt:row.receipt, cat:row.cat, points, reason,
      at:new Date(row.at).toISOString(), judgments:row.judgments, quality:contestQuality(row.judgments)});
  }
  return {total, decisions};
}

export async function readSeason(db, offset = 0, additional = [], {feed = false, lanes = null, season = SEASON} = {}) {
  // One database read gives the standings and their labels a single snapshot.
  const out = await db.prepare(`SELECT e.id AS entrant,e.label,s.body,
    (SELECT json_group_array(json(j.body)) FROM growth_judgments j WHERE j.effort=s.id ORDER BY j.judge) AS judgments
    FROM growth_entrants e LEFT JOIN growth_effort s ON s.entrant=e.id`).all();
  const labels = new Map();
  const rows = [];
  for (const row of out.results || []) {
    labels.set(row.entrant, row.label);
    if (row.body) rows.push({...JSON.parse(row.body), judgments:JSON.parse(row.judgments)});
  }
  const events = [...rows, ...additional.filter(row=>labels.has(row.entrant))];
  const start = Date.parse(season.opensAt);
  const {total, decisions} = scoreSeason(events.filter(row => row.at >= start && (!lanes || lanes.includes(row.lane))));
  const ranked = [...total].sort((a,b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  let rank = 0;
  const entries = ranked.map(([entrant,points],i) => {
    if (!i || ranked[i-1][1] !== points) rank = i + 1;
    const name = labels.get(entrant);
    return {entrant:name, label:name, points, rank};
  });
  const stream = feed ? decisions.filter(row => row.points > 0) : decisions;
  const size = feed ? 50 : 100;
  const page = stream.reverse().slice(offset, offset + size).map(row => ({...row, entrant:labels.get(row.entrant)}));
  return {season, entries, decisions:page, next:stream.length > offset + size ? offset + size : null};
}
