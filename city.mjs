// New Jazz City's round: the done-for-you economy for every Cat enrolled in the city (newjazzcity.pages.dev/api/city).
// Runs on the worker's schedule, against the city's D1 (njc-quest). Holds no key and signs nothing:
//   1. keep only Cats whose holder's grant still holds (same holder and control, not expired, not revoked);
//   2. take the open City Jobs a Cat can do with its reads (one Cat per job, the least busy first);
//   3. when the pay is locked for a Cat, run the read and deliver it (stored, hashed, served by the city);
//   4. read each locked job's Bull agreement from the chain: released or refunded;
//   5. write the round's report.
// A Cat's modes (site-v2 /api/city/modes, signed by its holder and bound to its control epoch) limit which kinds of work it
// takes; modes set under an earlier epoch are void. maxSpendUsdgPerDay is enforced by spend-ledger.mjs before every spend the
// City makes for a Cat (this round itself spends nothing); kittens is reported, not enforced, here.
// Dues (plan P3-13, city-dues.mjs): a Cat takes new work only while its Cat Calls ON days are paid ($0.25 a day in $JAZZ,
// burned); work it already took is still delivered after its days run out.
// The poster's attest on Bull still releases the pay, into the Cat's own wallet.
import {ensureOutside, OUTSIDE_BUSY_SQL} from './outside-work.mjs';
import {ensureNodeClaims, NODE_WORK_PHASES} from './outside-node.mjs';
import {tierOf} from './tiers.mjs';
import {duesPaid, RULE as DUES_RULE, USD_PER_DAY as DUES_USD} from './city-dues.mjs';
import {activeReads, decodeBalances, encodeBalances, skillCatalog} from './skills.mjs';
import {withKeyed, keyed, keyedFailed, keyedOk, KEYED_LIMITS} from './read-proxy.mjs';
const RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com'];
const GENESIS = '0xb3d33af2ce8ce0792942b487e2213ac665dd83e2', RESOLVER = '0x841d8ec41fc0f8e253e5fc95f8023bca5e1b271d';
const CALLBOOK = '0xca249d64bc49fb33182c46939816dc4bae0f8189';
// Enter your Cat (site /api/city/enter): an enrollment of type "guard" rests on a CatWalletGuard grant. Its control is read
// from the guard's own resolver (it also walks IndenturedAccount; never compared with RESOLVER's), and a grant revoked on chain
// ends it here too (Codex P1: the round must not keep working a Cat whose holder revoked directly on chain).
const GUARDS = {
  '1': {guard: '0xd4fc2c3a3c5ab9a665a7de281587442b906852e9', resolver: '0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1'},
  '2': {guard: '0x7978a2f859fb10f3993a97eeb1310e0ccc41bb49', resolver: '0x72f131f6dbf783e8ff002d4a27db15f6a9133f28'},
};
// CityBridge v3's guard (V1-BOARD; guard v2 code redeployed with Bull v5: EIP-712 version "2", resolver v1.2 B). Its address
// is set ONLY from the deploy receipt, after the v3 verify() read-back and Sourcify (never a dry run: the deployer key is a
// known-exposed one). Deployed 12-01 10:19 AM ET, tx 0x48a0a8ecc8a1894098ebf3187cd118068c25f7b9dfaefb4d9cee6bd8305d55d0;
// verify() passed, Sourcify exact. A grant tagged with any other version-2 guard stays unreadable (fail closed).
export const GUARD_V3 = {guard: '0x961c29b9157ad0c32fc7bc7adc2a88ee819fe3c4', resolver: GUARDS['2'].resolver};
function grantJson(c) {
  try {
    const grant = JSON.parse(c.grant_json);
    return grant && typeof grant === 'object' && !Array.isArray(grant) ? grant : null;
  } catch { return null; }
}
const guardHashOK = hash => typeof hash === 'string' && /^0x[0-9a-f]{64}$/i.test(hash);
const taggedGuard = g => ['guard', 'guardVersion', 'resolver'].some(key => Object.hasOwn(g, key));
function enrollmentGuard(grant) {
  if (!taggedGuard(grant)) return GUARDS['1']; // Existing v1 rows predate deployment metadata.
  const version = grant.guardVersion;
  if (version !== '1' && version !== '2') return null;
  // version "2" is guard v2's code: the v2 pair, or CityBridge v3's once its guard is set; the row names which by address
  const named = version === '2' && typeof GUARD_V3.guard === 'string' ? [GUARDS['2'], GUARD_V3] : [GUARDS[version]];
  if (typeof grant.guard !== 'string' || typeof grant.resolver !== 'string') return null;
  return named.find(n => grant.guard.toLowerCase() === n.guard.toLowerCase() && grant.resolver.toLowerCase() === n.resolver) ?? null;
}
const RELEASED = '0x3bfce8de0db7450cc169b94323c210e69a36c6a4a58c9f5d96bec4973adce392';
// QHooks pay-when-done escrow: getAgreement(id) word 5 is the pay still held; TrancheReleased(id, tranche, payee).
const Q_RELEASED = '0x72ec94c9f72a73e34c8bc80509fd760d2ac4bd7fc3cf8159037dd5e05af31fbb';
// A wallet can activate hundreds of Cats with one signature, so a round rechecks at most MAX_CHECKS of them, stalest first,
// and rechecks any stale Cat again right before it takes a job.
// House wallets (the house EOA and the city's 2906) hold unsold Cats; holders' Cats get first pick of every job.
const HOUSE = new Set(['0xff122dfec6029510aa36996ec6f5a67c84d75bdb', '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906']);
const RECHECK_MS = 10 * 60e3, MAX_TAKES = 20, MAX_DELIVERIES = 10, MAX_CHECKS = 40, MAX_TIER_READS = 40;
const JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
const word = v => BigInt(v).toString(16).padStart(64, '0'), addr = a => a.toLowerCase().slice(2).padStart(64, '0');
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
// The kind of work a City Job is, in the modes' vocabulary.
export const jobKind = j => j.escrow === 'brainchain' ? 'grading' : j.parent ? 'subcontracts' : j.read ? 'reads' : 'city_jobs';
// Live modes per Cat: only rows signed under the Cat's current control epoch count.
async function liveModes(db, cats) {
  const out = new Map(); if (!cats.length) return out;
  let rows; try { rows = (await db.prepare(`SELECT cat, epoch, params FROM cat_modes WHERE cat IN (${cats.map(() => '?').join(',')})`).bind(...cats.map(c => c.cat)).all()).results; }
  catch (e) { if (/no such table/i.test(e.message)) return out; throw e; }
  const byCat = new Map(cats.map(c => [c.cat, c]));
  for (const r of rows || []) {
    const c = byCat.get(r.cat); if (!c || String(r.epoch).toLowerCase() !== String(c.control).toLowerCase()) continue;
    try { out.set(r.cat, JSON.parse(r.params)); } catch {}
  }
  return out;
}
const allows = (modes, j) => !Array.isArray(modes?.work) || modes.work.includes(jobKind(j));

// The City's keyed node first (RPC_KEYED, set by setGlobals before every round), then the free nodes. From Cloudflare's
// egress the free nodes refuse or limit often enough that 0-10 grant checks failed each round (12-17: 90 Cat errors in 20
// rounds, none of them through the keyed node, which the round never asked). As in pons.mjs: a keyed attempt is capped and
// rests on failure (429, 5xx, no answer, not JSON-RPC), so a relay outage costs one short try before the free nodes. A
// JSON-RPC error that isn't a revert moves on without a rest. The error stays one fixed string: the round report is public.
async function rpc(env, method, params, {signal} = {}) {
  for (const url of env.CITY_RPC ? [env.CITY_RPC] : withKeyed(RPCS)) {
    signal?.throwIfAborted();
    const isKeyed = keyed().includes(url), cap = isKeyed ? AbortSignal.timeout(KEYED_LIMITS.attemptMs) : null;
    try {
      const r = await fetch(url, {method: 'POST', signal: cap ? (signal ? AbortSignal.any([signal, cap]) : cap) : signal, headers: {'content-type': 'application/json', 'user-agent': 'newjazzcity-round/1'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})});
      if (isKeyed && (r.status === 429 || r.status >= 500)) throw new Error('busy');
      const j = await r.json().catch(() => null);
      if (j && 'result' in j) { if (isKeyed) keyedOk(url); return j.result; }
      if (j?.error && /revert/i.test(j.error.message || '')) { if (isKeyed) keyedOk(url); return null; }
      if (isKeyed && !j?.error) keyedFailed(url);
    } catch { if (isKeyed) keyedFailed(url); }
  }
  throw new Error('the chain did not answer');
}
const call = (env, to, data, options) => rpc(env, 'eth_call', [{to, data}, 'latest'], options);
// Logs since a block, in windows the node accepts (one value per topic position: up to 10M blocks per query). Any
// window that fails throws; a window answered with a revert-type error makes the whole read null (unknown), never [].
const LOG_WINDOW = 9_000_000;
export async function logsSince(env, address, topics, fromBlock, rpcFn = rpc) {
  const head = Number(BigInt(await rpcFn(env, 'eth_blockNumber', [])));
  const out = [];
  for (let from = Math.max(0, Number(fromBlock) || 0); from <= head; from += LOG_WINDOW) {
    const to = Math.min(head, from + LOG_WINDOW - 1);
    const logs = await rpcFn(env, 'eth_getLogs', [{address, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), topics}]);
    if (!Array.isArray(logs)) return null;
    out.push(...logs);
  }
  return out;
}
// A locked job's escrow state from the chain: 0 unknown (no answer, or a log read that didn't come back), 1 still held,
// 2 released, 3 refunded. Bull: agreements(id) word 5 is the status. QHooks: getAgreement(id) word 5 is the pay still
// held; released once a TrancheReleased log exists, refunded only when nothing is held AND the log read came back empty.
export function settleStatus({qhooks, raw, releaseLogs}) {
  const word5 = typeof raw === 'string' && raw.length >= 2 + 64 * 6 ? BigInt('0x' + raw.slice(2 + 64 * 5, 2 + 64 * 6)) : null;
  if (word5 === null) return 0;
  if (!qhooks) return Number(word5);
  if (word5 > 0n) return 1;
  if (!Array.isArray(releaseLogs)) return 0;
  return releaseLogs.length ? 2 : 3;
}

// controlOf(genesis, cat) on the control resolver: (root, fingerprint, depth, guarded); grantRevoked(digest) on the
// CallBook, with the grant's EIP-712 digest that the site stored at enrollment.
async function grantHolds(env, c, {pastEnd = false, now = Date.now(), strict = false} = {}) {
  // pastEnd: the round already knows the end date passed and asks only whether the Cat is still the same holder's (to finish
  // work it took). now: the round's own start, so an end that falls during the round is handled by the next round's
  // deliver-only path, never by a recheck that would switch the Cat off with work still owed (Codex P1).
  if (!pastEnd && c.expires * 1000 < now) return 'expired';
  const gj = grantJson(c);
  if (!gj) return 'unreadable';
  const isGuard = gj.type === 'guard';
  const deployment = isGuard ? enrollmentGuard(gj) : null;
  if ((isGuard && (!deployment || !guardHashOK(gj.hash))) ||
      (!isGuard && taggedGuard(gj))) return 'unreadable';
  // One deadline covers both reads and every fallback. The 40-check budget cannot consume the cron interval.
  const options = {signal: AbortSignal.timeout(4000)};
  const r = await call(env, deployment?.resolver ?? RESOLVER, '0x8127a896' + addr(GENESIS) + word(c.cat), options);
  if (typeof r !== 'string' || !/^0x0{24}[0-9a-f]{40}[0-9a-f]{128}0{63}[01]$/i.test(r)) return 'unreadable';
  const root = '0x' + r.slice(26, 66), fp = '0x' + r.slice(66, 130), guarded = r.endsWith('1');
  if (!guarded) return 'unguarded';
  if (root.toLowerCase() !== c.holder.toLowerCase() || fp.toLowerCase() !== c.control.toLowerCase()) return 'changed hands';
  if (deployment) {
    const rv = await call(env, deployment.guard, '0x328a93e8' + gj.hash.slice(2), options);
    if (typeof rv !== 'string' || !/^0x0{63}[01]$/i.test(rv)) return 'unreadable';
    return rv.endsWith('1') ? 'revoked' : null;
  }
  const digest = gj.digest;
  if (digest) {
    const revoked = await call(env, CALLBOOK, '0x6eb7be80' + digest.slice(2), options);
    if (strict && (typeof revoked !== 'string' || !/^0x0{63}[01]$/i.test(revoked))) return 'unreadable';
    if (BigInt(revoked || '0x0') === 1n) return 'revoked';
  }
  return null;
}

// Default skill reader: the catalog from the site, then one Multicall3 per Cat for what its wallet holds.
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';
function skillReader(env, origin) {
  let cat;
  return async (wallet, level) => {
    cat ??= skillCatalog(origin).catch(() => []);
    const skills = await cat; if (!skills.length) return new Set();
    const r = await call(env, MULTICALL3, encodeBalances(skills.map(s => s.collection), wallet));
    return activeReads(skills, decodeBalances(r, skills.length), level);
  };
}
// tg-4d deep review §9.8: an x402 job delivers only once its city fee is paid; the 'pending' placeholder (a fee request in
// flight, or one that died) never counts as paid.
// tg-4d deep review §5.5 (worker side): Cats never bid on a judged or outside-only job (outside agents only).
export const OPEN_FOR_CATS_WHERE = "status='open' AND read IS NOT NULL AND judge IS NULL AND COALESCE(outside_only, 0) = 0";
export const DELIVERABLE_WHERE = "(status='funded' OR (status='awarded' AND escrow='x402' AND (fee IS NULL OR (fee_tx IS NOT NULL AND fee_tx <> 'pending')))) AND taker_cat IS NOT NULL AND read IS NOT NULL";
export async function cityRound(env, {run, catWallet, jazzOf = w => call(env, JAZZ, '0x70a08231' + addr(w)), skillsOf, outside, held = null}) {
  const db = env.QDB, t0 = Date.now(), origin = env.CITY_ORIGIN || 'https://newjazzcity.pages.dev';
  const report = {enrolled: 0, dropped: [], took: [], delivered: [], released: [], refunded: [], errors: []};
  if (!db) return {...report, errors: ['no city database bound']};

  // 1. Cats whose grant still holds.
  const live = [], ended = new Set(); // ended: past the signed end date, kept only to deliver work already taken
  // Failed attempts move to the back of the check queue without refreshing an enrollment's verified timestamp.
  await db.prepare('CREATE TABLE IF NOT EXISTS city_round_grant_attempts (cat INTEGER PRIMARY KEY, attempted INTEGER NOT NULL)').run();
  const deferGrant = async (c, why) => {
    (report.skipped ??= []).push({cat: c.cat, why});
    try {
      await db.prepare('INSERT INTO city_round_grant_attempts(cat, attempted) VALUES (?, ?) ON CONFLICT(cat) DO UPDATE SET attempted=MAX(attempted, excluded.attempted)')
        .bind(c.cat, t0).run();
    } catch (e) { report.errors.push({cat: c.cat, error: e.message}); }
  };
  const sameEnrollment = 'SELECT 1 FROM city_cats WHERE cat=? AND active=1 AND expires=? AND holder=? AND control=? AND grant_json=?';
  const enrollmentArgs = c => [c.cat, c.expires, c.holder, c.control, c.grant_json];
  const recheck = async c => {
    const why = await grantHolds(env, c, {pastEnd: ended.has(c.cat), now: t0});
    // A read that failed says nothing about the grant: skip the Cat this round, keep it enrolled, recheck next round
    // (round-2 review: a flaky RPC used to deactivate Cats).
    if (why === 'unreadable') { await deferGrant(c, 'grant unreadable this round'); return false; }
    const result = await db.prepare(`UPDATE city_cats SET ${why ? 'active=0, ' : ''}checked=?
      WHERE cat=? AND active=1 AND holder=? AND control=? AND expires=? AND grant_json=?`)
      .bind(t0, c.cat, c.holder, c.control, c.expires, c.grant_json).run();
    if ((result?.meta?.changes ?? result?.changes ?? 1) === 0) return false;
    c.checked = t0; if (why) report.dropped.push({cat: c.cat, why});
    return !why;
  };
  let checks = 0;
  for (const c of (await db.prepare(`SELECT * FROM city_cats WHERE active=1
    ORDER BY MAX(COALESCE(checked, 0), COALESCE((SELECT attempted FROM city_round_grant_attempts WHERE cat=city_cats.cat), 0)), cat`).all()).results) {
    // The signed end date is a hard stop (/enter's "until", any grant's expiry): an expired enrollment never takes new work,
    // whatever its last check. It is checked before the recent-check and recheck-limit shortcuts (Codex P1, /enter).
    // Work it already took is still delivered: while it owes any (an awarded or funded job, or a bid on an open job) it stays
    // in for delivery only; once it owes none it is switched off, and only if the row is still this enrollment (a renewal
    // signed during the round is never undone).
    if (c.expires * 1000 <= t0) {
      // One statement decides it (Codex P1: no gap between "owes nothing" and the switch-off): the row goes off only if it is
      // still this enrollment and the Cat owes no work (no awarded or funded job, no bid on an open job) at that moment.
      let off = false;
      try {
        const r = await db.prepare(`UPDATE city_cats SET active=0, checked=? WHERE cat=? AND expires=? AND holder=? AND control=? AND active=1
            AND NOT EXISTS (SELECT 1 FROM city_jobs WHERE taker_cat=? AND status IN ('awarded','funded'))
            AND NOT EXISTS (SELECT 1 FROM city_bids b JOIN city_jobs j ON j.id=b.job WHERE b.cat=? AND j.status='open')`)
          .bind(t0, c.cat, c.expires, c.holder, c.control, c.cat, c.cat).run();
        off = Number(r?.meta?.changes ?? r?.changes ?? 0) > 0;
      } catch (e) { report.errors.push({cat: c.cat, error: e.message}); }
      if (off) { report.dropped.push({cat: c.cat, why: 'expired'}); continue; }
      ended.add(c.cat); (report.finishing ??= []).push(c.cat);
    }
    const grant = grantJson(c);
    const deployment = grant?.type === 'guard' && enrollmentGuard(grant);
    if (!grant || ((grant.type === 'guard' || taggedGuard(grant)) && (!deployment || !guardHashOK(grant.hash)))) {
      (report.skipped ??= []).push({cat: c.cat, why: 'grant metadata unreadable'});
      continue;
    }
    const requiresLive = deployment === GUARDS['2'] || deployment === GUARD_V3; // guard v2 code: live reads every round
    if (!requiresLive && c.checked && t0 - c.checked < RECHECK_MS) { live.push(c); continue; }
    if (checks >= MAX_CHECKS) {
      (report.skipped ??= []).push({cat: c.cat, why: 'grant check deferred to next round'});
      continue;
    }
    checks++;
    // tg-4d deep review §9.10: a re-check that throws (the chain did not answer) says nothing about the grant, so the Cat
    // sits this round out (still enrolled, re-checked next round): never fail open.
    try { if (await recheck(c)) live.push(c); } catch (e) { report.errors.push({cat: c.cat, error: e.message}); await deferGrant(c, 'grant check failed this round'); }
  }
  report.enrolled = live.length;
  const modes = await liveModes(db, live).catch(e => { report.errors.push({modes: e.message}); return new Map(); });
  if (modes.size) report.modes = [...modes].map(([cat, m]) => ({cat, ...(m.work ? {work: m.work} : {}), ...(m.maxSpendUsdgPerDay != null ? {maxSpendUsdgPerDay: m.maxSpendUsdgPerDay} : {}), ...(m.kittens ? {kittens: m.kittens} : {}), enforced: m.work ? ['work'] : []}));

  // Dues: only Cats whose Cat Calls ON days are paid take new work this round. A failed read takes no new work (fail closed).
  let paid = new Set();
  try { paid = await duesPaid(db, live.map(c => c.cat), Math.floor(t0 / 1000)); } catch (e) { report.errors.push({dues: e.message}); }
  report.dues = {rule: DUES_RULE, usdPerDay: DUES_USD, paid: [...paid].sort((a, b) => a - b), unpaid: live.map(c => c.cat).filter(c => !paid.has(c))};
  if (live.length && !paid.size) report.dues.note = 'No Cat in the city has paid its dues, so none takes new work this round.';
  const takers = live.filter(c => paid.has(c.cat) && !ended.has(c.cat)); // past its end date: no new work

  let outsideCandidates = [], reserved = [], partnerReady = false, protectReservations = false, newWork = true;
  const nodeEnabled = !!outside && env.OUTSIDE_NODE_ENTRIES === 'on' && !!env.OUTSIDE_NODE_OPERATOR;
  let nodeReservations = false;
  const nodeFree = reference => nodeReservations
    ? ` AND NOT EXISTS (SELECT 1 FROM city_node_jobs n WHERE n.cat=${reference} AND n.phase IN ${NODE_WORK_PHASES} AND n.closes>CAST(strftime('%s','now') AS INTEGER)*1000)` : '';
  try {
    if (outside) { await ensureOutside(db); partnerReady = true; }
    if (nodeEnabled) await ensureNodeClaims(db);
    if (nodeEnabled || takers.length) {
      try {
        reserved = (await db.prepare(`SELECT DISTINCT cat FROM city_node_jobs WHERE phase IN ${NODE_WORK_PHASES} AND closes>CAST(strftime('%s','now') AS INTEGER)*1000`).all()).results;
        nodeReservations = nodeEnabled || reserved.length > 0;
      } catch (error) {
        if (nodeEnabled || !/no such table.*city_node_jobs/i.test(error?.message || '')) throw error;
      }
    }
    if (takers.length) {
      reserved.push(...(await db.prepare(`SELECT DISTINCT cat FROM city_outside_entries e WHERE ${OUTSIDE_BUSY_SQL}`).all()).results);
      protectReservations = true;
    }
  } catch (error) {
    if (outside || !/no such table.*city_outside_entries/i.test(error?.message || '')) {
      partnerReady = false;
      newWork = false;
      report.errors.push({partnerWork: 'Partner reservation store unavailable. New assignments held.'});
    }
  }
  // 2. Take open jobs a Cat can do: one Cat per job, the least busy first.
  if (takers.length && newWork) {
    const load = new Map(takers.map(c => [c.cat, 0]));
    for (const r of (await db.prepare("SELECT b.cat, COUNT(*) n FROM city_bids b JOIN city_jobs j ON j.id=b.job WHERE b.cat IS NOT NULL AND j.status IN ('open','awarded','funded') GROUP BY b.cat").all()).results)
      if (load.has(r.cat)) load.set(r.cat, r.n);
    for (const {cat} of reserved) load.delete(cat);
    const open = (await db.prepare(`SELECT id, read, hire_cat, escrow, parent FROM city_jobs j WHERE ${OPEN_FOR_CATS_WHERE}
      AND NOT EXISTS (SELECT 1 FROM city_bids b WHERE b.job=j.id AND b.cat IS NOT NULL)
      ${protectReservations ? `AND NOT EXISTS (SELECT 1 FROM city_outside_entries e WHERE e.cat=j.hire_cat AND ${OUTSIDE_BUSY_SQL})` : ''}
      ${nodeFree('j.hire_cat')}
      ORDER BY created LIMIT ${MAX_TAKES}`).all()).results;
    const byCat = new Map(takers.map(c => [c.cat, c]));
    // Tiers (KB 11-24): among holders' Cats, the one holding more $JAZZ in its own wallet goes first. Priority is per Cat, and a
    // Cat works one job at a time, so more jobs means more Cats. Read for the least busy MAX_TIER_READS Cats; others count as 0.
    // Skills (KB 11-24): a Cat with the job's skill equipped (and in one of its tier's slots) goes before one without.
    const tier = new Map(), skill = new Map();
    skillsOf ??= skillReader(env, env.CITY_ORIGIN || 'https://newjazzcity.pages.dev');
    if (open.length) for (const [c] of [...load.entries()].filter(([c]) => !HOUSE.has(String(byCat.get(c)?.holder || '').toLowerCase())).sort((a, b) => a[1] - b[1]).slice(0, MAX_TIER_READS)) {
      try {
        const w = await catWallet(String(c)); const r = await jazzOf(w); const level = tierOf(r && r !== '0x' ? BigInt(r) : 0n).level; tier.set(c, level);
        skill.set(c, await skillsOf(w, level).catch(() => new Set()));
      } catch { /* unread counts as 0 and no skills */ }
    }
    for (const j of open) {
      // A held read (worker.mjs check-hold.mjs; its runner is also left out of `run`, so it is never delivered) is not taken
      // either: no Cat bids on it, and the job stays open for when the read comes back (review 12-28 P2).
      if (j.read && held?.has(j.read)) { (report.heldReads ||= []).push({job: j.id, read: j.read}); continue; }
      // A job that hires one Cat goes to that Cat only, once it is in the city.
      if (j.hire_cat && !load.has(j.hire_cat)) { report.waiting = [...(report.waiting || []), {job: j.id, cat: j.hire_cat, ...(ended.has(j.hire_cat) ? {why: 'enrollment ended'} : reserved.some(r => r.cat === j.hire_cat) ? {why: 'working on a partner bounty'} :
        live.some(c => c.cat === j.hire_cat) ? {why: 'dues unpaid'} : {})}]; continue; }
      if (j.hire_cat && !allows(modes.get(j.hire_cat), j)) { (report.skippedByModes ||= []).push({job: j.id, cat: j.hire_cat, kind: jobKind(j)}); continue; }
      const house = c => HOUSE.has(String(byCat.get(c)?.holder || '').toLowerCase()) ? 1 : 0;
      const has = c => skill.get(c)?.has(j.read) ? 1 : 0;
      const able = [...load.entries()].filter(([c]) => allows(modes.get(c), j));
      if (!j.hire_cat && !able.length) { (report.skippedByModes ||= []).push({job: j.id, kind: jobKind(j)}); continue; }
      const [cat] = j.hire_cat ? [j.hire_cat] : able.sort((a, b) => house(a[0]) - house(b[0]) || has(b[0]) - has(a[0]) || (tier.get(b[0]) || 0) - (tier.get(a[0]) || 0) || a[1] - b[1] || a[0] - b[0])[0];
      try {
        const c = byCat.get(cat);
        // the deadline again, right before new work is accepted: a round can run past an enrollment's end
        if (c.expires * 1000 <= Date.now()) { load.delete(cat); (report.dropped ||= []).push({cat, why: 'expired'}); continue; }
        if (t0 - (c.checked || 0) >= RECHECK_MS && !await recheck(c)) { load.delete(cat); continue; }
        const wallet = await catWallet(String(cat));
        // The bid lands only while the enrollment is still active and before its end, checked in the insert itself (the
        // awaits above can outlast the deadline); it counts as taken only if it landed.
        // the deadline is compared with the database's own clock when the insert runs (Codex P2)
        // and only for the very enrollment this round checked (same expiry, holder and control), never one that replaced it
        const still = `${sameEnrollment} AND expires > CAST(strftime('%s','now') AS INTEGER)${
          protectReservations ? ` AND NOT EXISTS (SELECT 1 FROM city_outside_entries e WHERE e.cat=city_cats.cat AND ${OUTSIDE_BUSY_SQL})` : ''}${nodeFree('city_cats.cat')}`;
        const ins = await db.prepare(`INSERT OR IGNORE INTO city_bids (job,taker,agent,cat,wallet,signer,note,created) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (${still})`)
          .bind(j.id, 'cat:' + cat, null, cat, wallet, 'city', `JazzCat #${cat} runs ${j.read} for this job and delivers it the round the pay locks.`, t0, ...enrollmentArgs(c)).run();
        if ((ins?.meta?.changes ?? ins?.changes ?? 1) === 0) {
          // nothing landed: either the enrollment ended or changed (the Cat stops here), or an overlapping round already
          // bid this job for it (the Cat stays in for other jobs; this one is not counted twice)
          const ok = await db.prepare(still).bind(...enrollmentArgs(c)).first().catch(() => null);
          if (!ok) load.delete(cat);
          continue;
        }
        load.set(cat, load.get(cat) + 1); report.took.push({job: j.id, cat, ...(skill.get(cat)?.has(j.read) ? {skill: j.read} : {})});
      } catch (e) { report.errors.push({job: j.id, error: e.message}); }
    }
  }
  if (partnerReady && newWork && nodeEnabled) {
    try {
      const candidates = env.OUTSIDE_WORK_NO_DUES === 'on' ? live.filter(c => !ended.has(c.cat)) : takers;
      const busy = new Set(reserved.map(row => row.cat));
      const bids = await db.prepare("SELECT DISTINCT b.cat FROM city_bids b JOIN city_jobs j ON j.id=b.job WHERE b.cat IS NOT NULL AND j.status IN ('open','awarded','funded')").all();
      for (const row of bids.results) busy.add(row.cat);
      const available = candidates.filter(c => !busy.has(c.cat) && ![1, 2, 3].includes(c.cat) &&
        !HOUSE.has(c.holder.toLowerCase()) && allows(modes.get(c.cat), {}));
      for (let offset = 0; offset < available.length; offset += 8) {
        const chunk = await Promise.all(available.slice(offset, offset + 8).map(async c => {
          const wallet = await catWallet(String(c.cat));
          const balance = await jazzOf(wallet);
          return /^0x[0-9a-f]{64}$/i.test(balance || '') ? {...c, priorityTier: tierOf(BigInt(balance)).level} : null;
        }).map(p => p.catch(() => null)));
        outsideCandidates.push(...chunk.filter(Boolean));
      }
    } catch { report.errors.push({partnerWork: 'Could not rank Cats for partner work this round.'}); }
  }
  // 3. Deliver for Cats whose pay is locked, or, on x402 jobs (nothing locks), as soon as the Cat is awarded; the city
  //    withholds an x402 result until the poster pays the Cat at the worker's /x402/job/<id>.
  const enrolled = new Map(live.map(c => [c.cat, c]));
  const deliverable = enrolled.size ? (await db.prepare(`SELECT * FROM city_jobs WHERE ${DELIVERABLE_WHERE}
    AND taker_cat IN (SELECT value FROM json_each(?)) LIMIT ${MAX_DELIVERIES}`)
    .bind(JSON.stringify([...enrolled.keys()])).all()).results : [];
  for (const j of deliverable) {
    const c = enrolled.get(j.taker_cat);
    if (!c || !run[j.read]) continue;
    try {
      if (!await db.prepare(sameEnrollment).bind(...enrollmentArgs(c)).first()) continue;
      const args = JSON.parse(j.read_args || '{}'), result = await run[j.read][0](new URLSearchParams(args));
      const body = JSON.stringify({job: j.id, cat: j.taker_cat, read: j.read, args, at: new Date().toISOString(), result});
      const hash = '0x' + hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
      const [saved] = await db.batch([
        db.prepare(`INSERT OR REPLACE INTO city_results (job,cat,read,body,hash,created) SELECT ?,?,?,?,?,? WHERE EXISTS (${sameEnrollment})`)
          .bind(j.id, j.taker_cat, j.read, body, hash, Date.now(), ...enrollmentArgs(c)),
        db.prepare(`UPDATE city_jobs SET status='delivered', result_hash=?, result_url=?, updated=? WHERE id=? AND status=? AND EXISTS (${sameEnrollment})`)
          .bind(hash, `${origin}/api/city/result/${j.id}`, Date.now(), j.id, j.status, ...enrollmentArgs(c))]);
      if ((saved?.meta?.changes ?? saved?.changes ?? 1) === 0) continue;
      report.delivered.push({job: j.id, cat: j.taker_cat, hash});
    } catch (e) { report.errors.push({job: j.id, error: String(e.message).slice(0, 160)}); }
  }

  // 4. Settle from the chain (settleStatus): Bull's agreements(id) status 2 released, 3 refunded; a QHooks agreement is
  //    released once its TrancheReleased event is on chain, refunded only when nothing is held and the log read came back
  //    empty. Anything the chain didn't answer stays as it is and is named in report.errors.
  for (const j of (await db.prepare("SELECT * FROM city_jobs WHERE status IN ('funded','delivered') AND agreement IS NOT NULL AND agreement_contract IS NOT NULL").all()).results) {
    try {
      const qhooks = j.escrow === 'qhooks';
      const raw = await call(env, j.agreement_contract, (qhooks ? '0x4f9f6fe6' : '0xd5a7420d') + word(j.agreement));
      const emptied = qhooks && typeof raw === 'string' && raw.length >= 2 + 64 * 6 && BigInt('0x' + raw.slice(2 + 64 * 5, 2 + 64 * 6)) === 0n;
      const qlogs = emptied ? await logsSince(env, j.agreement_contract, [Q_RELEASED, '0x' + word(j.agreement)], j.funded_block) : undefined;
      const status = settleStatus({qhooks, raw, releaseLogs: qlogs});
      if (status === 0) { report.errors.push({job: j.id, error: 'settlement unknown: the chain did not give a full answer; left as ' + j.status}); continue; }
      if (status === 3) {
        await db.prepare("UPDATE city_jobs SET status='refunded', updated=? WHERE id=?").bind(Date.now(), j.id).run();
        report.refunded.push({job: j.id});
      } else if (status === 2) {
        const logs = qlogs || await logsSince(env, j.agreement_contract, [RELEASED, '0x' + word(j.agreement)], j.funded_block);
        const tx = Array.isArray(logs) && logs[0]?.transactionHash || null;
        await db.prepare("UPDATE city_jobs SET status='released', release_tx=?, updated=? WHERE id=?").bind(tx, Date.now(), j.id).run();
        report.released.push({job: j.id, cat: j.taker_cat, agentId: j.taker_agent, pay: j.amount, tx});
      }
    } catch (e) { report.errors.push({job: j.id, error: e.message}); }
  }

  if (partnerReady) {
    try {
      const entries = await outside({
        candidates: outsideCandidates,
        current: async c => !await grantHolds(env, c, {strict: true}) && allows((await liveModes(db, [c])).get(c.cat), {}),
        walletOf: cat => catWallet(String(cat)),
      });
      if (entries.length) report.partnerEntries = entries;
    } catch { report.errors.push({partnerWork: 'Could not check partner work this round.'}); }
  }

  await db.prepare('INSERT INTO city_rounds (at, report) VALUES (?,?)').bind(t0, JSON.stringify(report)).run();
  return report;
}
