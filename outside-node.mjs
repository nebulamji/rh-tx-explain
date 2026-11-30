import {FIRST_LOOK_MS} from './work-board.mjs';
import {NOMAD, NOMAD_BOARD, observeOutside, outsideKey} from './outside-work.mjs';
import {readDeadline} from './read-deadline.mjs';

const address = /^0x[0-9a-f]{40}$/i;
const hash = /^0x[0-9a-f]{64}$/i;
const termsHash = /^[a-f0-9]{64}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const prefix = NOMAD + '/bounties/';
const stages = ['claim', 'entry', 'work', 'hand-in', 'award', 'payment'];
const MIN_HAND_IN_TIME = 40 * 60_000;
const ACTIVE_PARTNER_JOBS = 2;
const SCAN_LIMIT = 8;
export const NODE_WORK_PHASES = "('claim','entry','work')";
const terminal = new Set(['not-awarded', 'canceled', 'expired']);
// These launch bounties already have a separate work or payment hold.
const assignedLaunch = new Set(['moving-day-take-your-agent-to-tokyo-kkt3', 'pay-a-stoa-agent-service-gaslessly-with--8whb',
  'give-your-agent-a-seatbelt-guard-it-with-98o7', 'get-money-past-venin-genes-2nl1']);
const schema = `CREATE TABLE IF NOT EXISTS city_node_jobs (
  listing TEXT PRIMARY KEY, terms TEXT NOT NULL, cat INTEGER NOT NULL, payee TEXT NOT NULL,
  holder TEXT NOT NULL, control TEXT NOT NULL, grant_json TEXT NOT NULL, expires INTEGER NOT NULL, closes INTEGER NOT NULL,
  phase TEXT NOT NULL, receipts TEXT NOT NULL, updated INTEGER NOT NULL
)`;

export const ensureNodeClaims = db => db.prepare(schema).run();

async function callOperator(operator, route, payload) {
  return readDeadline(6000, async signal => {
    const res = await operator.fetch('https://operator.internal/city-outside/' + route, {
      method: 'POST', redirect: 'manual', signal, headers: {'content-type': 'application/json'},
      body: JSON.stringify(payload),
    });
    return res.ok ? await res.json() : null;
  }).catch(() => null);
}

export const NOMAD_DESK = Object.freeze({id: 'nomad', title: 'Nomad', board: NOMAD_BOARD, reference: NOMAD + '/bounties'});

async function deskReady(env, desk) {
  if (env.OUTSIDE_NODE_ENTRIES !== 'on' || !env.OUTSIDE_NODE_OPERATOR) return false;
  const status = await callOperator(env.OUTSIDE_NODE_OPERATOR, 'ready', {nodeCat: 1, source: desk.id});
  return status?.capable === true && status.idempotent === true && status.revisionGuard === true && status.nodeCat === 1;
}

export async function publicDeskStatus(env, desk, feed) {
  const listed = feed?.sources?.some(source => source.name === desk.board && source.ok === true) ?? false;
  const taking = listed && await deskReady(env, desk);
  return {
    desk: desk.id, title: desk.title, reference: desk.reference, feed: listed ? 'live' : 'held',
    takingJobs: taking ? 'live' : 'held',
    text: taking ? 'Your Cat takes the job when it can do the work.' : listed ? 'Your Cat can see jobs. Taking jobs is held.' : 'The job list is held.',
    receipts: 'https://newjazzcity.pages.dev/api/city/rounds',
  };
}

export function prizeSplit(amount, bps) {
  if (typeof amount !== 'string' || !/^[1-9]\d{0,77}$/.test(amount) || !Number.isInteger(bps) || bps < 0 || bps > 2000) return null;
  const gross = BigInt(amount), fee = gross * BigInt(bps) / 10_000n;
  return {gross: String(gross), fee: String(fee), net: String(gross - fee)};
}

async function roundFee() {
  return readDeadline(6000, async signal => {
    const r = await fetch('https://newjazzcity.pages.dev/api/city/economics', {redirect: 'manual', signal});
    return r.ok ? (await r.json()).feeBps : null;
  }).catch(() => null);
}

async function advance(db, operator, job, feeBps, current, approved, now, noDues) {
  const i = stages.indexOf(job.phase);
  if (i < 0 || i >= stages.length - 1) return null;
  const target = stages[i + 1], receipts = JSON.parse(job.receipts);
  if (['entry', 'work', 'hand-in'].includes(target)) {
    const sameGrant = () => db.prepare(`SELECT 1 FROM city_cats WHERE cat=? AND holder=? AND control=?
      AND grant_json=? AND expires=? AND active=1 AND expires>CAST(strftime('%s','now') AS INTEGER)`)
      .bind(job.cat, job.holder, job.control, job.grant_json, job.expires).first();
    const close = () => db.prepare("UPDATE city_node_jobs SET phase='closed', updated=? WHERE listing=? AND phase=?")
      .bind(now, job.listing, job.phase).run();
    if (now >= job.closes || approved[job.listing] !== job.terms || !await sameGrant()) { await close(); return null; }
    const dues = target !== 'entry' || noDues || await db.prepare(`SELECT 1 FROM cat_calls_on WHERE cat=? AND paid_until>CAST(strftime('%s','now') AS INTEGER)`).bind(job.cat).first();
    if (!dues || !await current(job)) return null;
    if (!await sameGrant()) { await close(); return null; }
  }
  const prize = receipts.award;
  let split = target === 'payment' ? receipts.split : null;
  if (target === 'payment' && !split) {
    split = prizeSplit(prize?.amount, await feeBps());
    if (!split) return null;
    receipts.split = split;
    await db.prepare('UPDATE city_node_jobs SET receipts=? WHERE listing=? AND phase=?').bind(JSON.stringify(receipts), job.listing, job.phase).run();
  }
  const result = await callOperator(operator, target, {
    idempotencyKey: 'nomad:' + job.listing + ':' + target,
    nodeCat: 1, listing: job.listing, termsHash: job.terms, cat: job.cat, payee: job.payee, receipts,
    ...(split ? {split, feeDestination: prize.asset === 'JAZZ' ? 'burn' : 'city', rail: 'Bull'} : {}),
  });
  if (result?.confirmed !== true || result.phase !== target || !hash.test(result.receipt || '')) return null;
  if (target !== 'payment' && terminal.has(result.outcome)) {
    receipts.closed = {receipt: result.receipt, outcome: result.outcome};
    await db.prepare("UPDATE city_node_jobs SET phase='closed', receipts=?, updated=? WHERE listing=? AND phase=?")
      .bind(JSON.stringify(receipts), now, job.listing, job.phase).run();
    return null;
  }
  const receipt = {receipt: result.receipt};
  if (target === 'award') {
    if (!['USDG', 'JAZZ'].includes(result.asset) || !prizeSplit(result.amount, 0)) return null;
    Object.assign(receipt, {asset: result.asset, amount: result.amount});
  }
  if (target === 'payment') {
    if (result.rail !== 'Bull' || result.payee?.toLowerCase() !== job.payee || result.amount !== split.net ||
        result.fee !== split.fee || (split.fee !== '0' && !hash.test(result.feeReceipt || ''))) return null;
    Object.assign(receipt, {amount: result.amount, ...(split.fee === '0' ? {} : {feeReceipt: result.feeReceipt})});
  }
  receipts[target] = receipt;
  const update = await db.prepare('UPDATE city_node_jobs SET phase=?, receipts=?, updated=? WHERE listing=? AND phase=?')
    .bind(target, JSON.stringify(receipts), Date.now(), job.listing, job.phase).run();
  return (update.meta?.changes ?? update.changes) ? {cat: job.cat, phase: target, receipt: result.receipt} : null;
}

export async function outsideNodeRound(env, {rows, candidates, current, holder, walletOf, feeBps = roundFee, now = Date.now()}) {
  const operator = env.OUTSIDE_NODE_OPERATOR;
  if (env.OUTSIDE_NODE_ENTRIES !== 'on' || !operator || !env.QDB) return [];
  const db = typeof env.QDB.withSession === 'function' ? env.QDB.withSession('first-primary') : env.QDB;
  if (!await deskReady(env, NOMAD_DESK)) return [];
  let approved;
  try { approved = JSON.parse(env.OUTSIDE_NODE_TERMS || '{}'); } catch { return []; }
  if (!approved || typeof approved !== 'object' || Array.isArray(approved)) return [];
  await ensureNodeClaims(db);
  const report = [];
  const active = (await db.prepare(`SELECT * FROM city_node_jobs WHERE phase IN ${NODE_WORK_PHASES} ORDER BY closes LIMIT ?`)
    .bind(ACTIVE_PARTNER_JOBS).all()).results;
  const pendingPay = (await db.prepare("SELECT * FROM city_node_jobs WHERE phase IN ('hand-in','award') ORDER BY updated LIMIT 2").all()).results;
  for (const job of [...active, ...pendingPay]) {
    const result = await advance(db, operator, job, feeBps, current, approved, now, env.OUTSIDE_WORK_NO_DUES === 'on').catch(() => null);
    if (result) report.push(result);
    else await db.prepare('UPDATE city_node_jobs SET updated=? WHERE listing=? AND phase=?').bind(Date.now(), job.listing, job.phase).run();
  }
  const slots = ACTIVE_PARTNER_JOBS - active.length;
  if (!slots) return report;
  const ready = rows.filter(row => row.board === NOMAD_BOARD && row.url?.startsWith(prefix) &&
    termsHash.test(row.termsHash || '') && approved[row.url.slice(prefix.length)] === row.termsHash &&
    Date.parse(row.closes) > now + MIN_HAND_IN_TIME);
  if (!ready.length || !candidates.length) return report;
  const firstSeen = await observeOutside(db, ready, now);
  const ranked = candidates.filter(c => !c.house && ![1, 2, 3].includes(c.cat))
    .sort((a, b) => (b.priorityTier ?? 0) - (a.priorityTier ?? 0) || (a.created ?? 0) - (b.created ?? 0) || a.cat - b.cat);
  let scanned = 0, claimed = 0;
  const turn = Math.floor(now / 600_000) % ready.length;
  for (const row of [...ready.slice(turn), ...ready.slice(0, turn)]) {
    const listing = row.url.slice(prefix.length), first = firstSeen.get(outsideKey(row));
    if (!slug.test(listing) || assignedLaunch.has(listing) || !Number.isSafeInteger(first) || await db.prepare('SELECT 1 FROM city_node_jobs WHERE listing=?').bind(listing).first()) continue;
    if (claimed >= slots || scanned++ >= SCAN_LIMIT) break;
    if (await db.prepare("SELECT 1 FROM city_outside_entries WHERE source='nomad' AND listing=?").bind(listing).first()) continue;
    for (const candidate of ranked) {
      const qualifies = now - first >= FIRST_LOOK_MS || await holder(candidate);
      if (!qualifies || !await current(candidate)) continue;
      const payee = await walletOf(candidate.cat);
      if (!address.test(payee || '') || /^0x0{40}$/i.test(payee)) continue;
      const ready = await callOperator(operator, 'capability', {nodeCat: 1, listing, termsHash: row.termsHash, cat: candidate.cat, payee});
      if (ready?.capable !== true || ready.alreadyEntered !== false || !/^"[!#-~]{1,200}"$/.test(ready.revision || '') || !await current(candidate)) continue;
      const result = await db.prepare(`INSERT OR IGNORE INTO city_node_jobs
        SELECT ?,?,?,?,?,?,?,?,?,'claim',?,? WHERE EXISTS (
          SELECT 1 FROM city_cats WHERE cat=? AND holder=? AND control=? AND grant_json=? AND expires=? AND active=1
        ) AND NOT EXISTS (SELECT 1 FROM city_node_jobs WHERE cat=? AND phase IN ${NODE_WORK_PHASES})
          AND NOT EXISTS (SELECT 1 FROM city_bids b JOIN city_jobs j ON j.id=b.job
            WHERE b.cat=? AND j.status IN ('open','awarded','funded'))
          AND NOT EXISTS (SELECT 1 FROM city_outside_entries WHERE source='nomad' AND listing=?)`)
        .bind(listing, row.termsHash, candidate.cat, payee.toLowerCase(), candidate.holder, candidate.control, candidate.grant_json, candidate.expires, Date.parse(row.closes),
          JSON.stringify({revision: ready.revision}), now, candidate.cat, candidate.holder,
          candidate.control, candidate.grant_json, candidate.expires, candidate.cat, candidate.cat, listing).run();
      if (result.meta?.changes ?? result.changes) {
        claimed++;
        report.push({cat: candidate.cat, phase: 'claim', text: 'Your Cat takes the job.'});
        break;
      }
      if (await db.prepare('SELECT 1 FROM city_node_jobs WHERE listing=?').bind(listing).first()) break;
    }
  }
  return report;
}
