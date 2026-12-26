// MIRAI credit line (MiraiFi's inbound DM, 12-26). For any Robinhood Chain wallet, or a JazzCat's own wallet: the USDG credit
// line MIRAI gives ERC-8004 agents, what is used and free, the next loan due and its amount, and the agent's repayment
// record, so an agent can see before a paid check whether it could cover it on credit. MIRAI (MiraiFi) runs the lines;
// this only reads them.
// Free and read-only: eth_call and eth_getLogs on MIRAI's pool and lens (both Sourcify exact-match verified, neither a
// proxy). No keys, no writes, nothing signed. MIRAI keys a line by agent id, so a wallet's lines are those of the agents
// it owns or is the registered agent wallet of: the two that may borrow on it (MiraiPool._requireAgentActor). Every line
// is opened by vouch, so the pool's Vouched log lists every agent that ever had one. A read that fails, in whole or in
// part, answers with no numbers, never a guess.
import {encodeAggregate3, decodeAggregate3} from './title-refresh.mjs';

export const MIRAI = Object.freeze({
  pool: '0x59225f52d334e0c86ef6301e25cccf3ca56dd5e1',      // MiraiPool, deployed 2026-11-14 at block 114065491
  lens: '0xa06d5e45fcff119e858ef26c59181a0cefe45c8d',      // MiraiLens: creditReport(agentId)
  registry: '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432',  // the ERC-8004 identity registry the pool reads
  multicall: '0xca11bde05977b3631167028862be2a173976ca11',
  fromBlock: 114065491, site: 'https://miraifi.family'});
// The official node serves a filtered log query over at most 10M blocks; 9M keeps a margin.
export const LOG_WINDOW = 9_000_000;
const TOPIC = {vouched: '0xa8c32c8d41712c25f951dc34a8740489675d881c099b5a1641efdec4d7a957d9',   // Vouched(uint256 indexed sponsorId, uint256 indexed agentId, ...)
  borrowed: '0xb2c13c311115201067df774f06453476476f0bc8cd6c6f57e51df4d124779aee'};              // Borrowed(uint256 indexed loanId, uint256 indexed agentId, ...)
const SEL = {creditReport: 'fff59127', isBlocked: 'b0aa98c7', paused: '5c975abb', getParams: '5e615a6b', loans: 'e1ec3c68',
  sponsorInfo: 'be0eb5bc', ownerOf: '6352211e', getAgentWallet: '00339509'};
// The sponsor identity's owner, when it is one of MIRAI's own contracts (names from their Sourcify exact matches). Every
// line is backed by its sponsor's USDG stake in the pool; a vault line also has the agent owner's collateral behind it,
// and MIRAI lends on it only through that vault, which prices the collateral at each loan.
const SEAT = {says: 'a $MIRAI stake locked in MIRAI\'s seat vault', vault: true}, STOCK = {says: 'stock tokens locked in MIRAI\'s stock vault', vault: true};
export const BACKERS = new Map([
  ['0xcc02888c01198dcb93f020646dd2d3ef1a7752c0', {says: 'MIRAI\'s treasury'}],   // TreasurySponsor
  ['0xec73b5a132f5a17d9cb393777a52ab910299ae5c', SEAT], ['0x09e1a3c36c77ae1be9685710251299441c836c5e', SEAT],   // SeatVault2, SeatVault2Fix
  ['0xdf2492e22898643cf4fc6299033ede904f2d3378', STOCK], ['0x4bce4206a844ba477cd9d3a4c045b13e9cb43b49', STOCK],  // StockVault (two)
  ['0x336bf895688a796ec0fdabd3c5e9dd495f8ebf15', STOCK], ['0xe3c8c77dd229c8246edb5580cd9381d448f0cfac', STOCK]]); // StockVault3, StockVault3Fix

export const MIRAI_LINE_TOOL = {name: 'mirai_line', title: 'A wallet\'s MIRAI credit line (limit, used, free, next due, record)',
  description: 'Free. For a JazzCat\'s own wallet (or any Robinhood Chain wallet): the USDG credit line MIRAI (MiraiFi) gives its ERC-8004 agents, read live from Robinhood Chain: the line, how much is used and free, the next loan due with its date and amount, repayments on time and late, and whether it can borrow now. So an agent can see if it could pay a check on credit. Read-only; nothing moves. Lines are opened on MIRAI.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'a JazzCat number: reads the Cat\'s own wallet and its agent'},
    wallet: {type: 'string', description: 'or any Robinhood Chain wallet address'}}}};

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const low = a => String(a).toLowerCase();
const word = v => BigInt(v).toString(16).padStart(64, '0');
const words = h => { const s = typeof h === 'string' ? h.replace(/^0x/, '') : '', out = []; for (let i = 0; i + 64 <= s.length; i += 64) out.push(BigInt('0x' + s.slice(i, i + 64))); return out; };
const asAddr = n => '0x' + n.toString(16).padStart(40, '0');
const call = (to, sel, args = '') => ['eth_call', [{to, data: '0x' + sel + args}, 'latest']];
// USDG has 6 decimals: an exact decimal string, never a float.
const usdg = n => { const s = `${n / 1_000_000n}.${(n % 1_000_000n).toString().padStart(6, '0')}`.replace(/0+$/, '').replace(/\.$/, ''); return s; };
const num = n => Number(usdg(n));
const et = ms => new Date(ms).toLocaleString('en-US', {timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'}) + ' ET';
const span = s => s % 86400n === 0n ? `${s / 86400n} day${s === 86400n ? '' : 's'}` : `${Number(s) / 3600} hours`;

export const READ_FAILED = 'Could not read MIRAI\'s credit lines on Robinhood Chain right now, so no numbers are shown. Try again in a minute.';
const fail = why => Object.assign(new Error(READ_FAILED), {code: 502, why});
const need = (ok, why) => { if (!ok) throw fail(why); };

export const logWindows = head => { const out = []; for (let f = MIRAI.fromBlock; f <= head; f += LOG_WINDOW) out.push([f, Math.min(head, f + LOG_WINDOW - 1)]); return out; };
// Every window must answer with a list: a window that errors or answers nothing fails the whole read (an error is never
// an empty log).
async function scan(logs, wins, topics) {
  const res = await logs(wins.map(([f, t]) => ['eth_getLogs', [{address: MIRAI.pool, fromBlock: '0x' + f.toString(16), toBlock: '0x' + t.toString(16), topics}]]));
  need(Array.isArray(res) && res.length === wins.length && res.every(Array.isArray), 'a log window did not answer');
  return res.flat();
}

/// deps: {rpc(calls) -> results (eth_call batch), logs(calls) -> results (eth_getLogs batch, log-serving nodes),
///        catWallet(cat) -> address, catAgent(cat) -> the Cat's ERC-8004 agent id or null, now (ms)}
export async function miraiLine(a = {}, {rpc, logs = rpc, catWallet, catAgent, now = Date.now()} = {}) {
  let wallet = a.wallet, cat = null, catAgentId = null;
  if (a.cat != null) {
    cat = Number(a.cat);
    if (!Number.isInteger(cat) || cat < 1 || cat > 5678) throw Object.assign(Error('cat is a JazzCat number, 1 to 5678'), {code: 400});
    wallet = catWallet ? await catWallet(String(cat)).catch(() => null) : null;
    need(ADDR.test(wallet || ''), 'the Cat\'s wallet did not read');
    const id = catAgent ? await Promise.resolve(catAgent(String(cat))).catch(() => null) : null;
    if (Number.isInteger(Number(id)) && Number(id) > 0) catAgentId = BigInt(id);
  }
  if (!ADDR.test(String(wallet || ''))) throw Object.assign(Error('give a cat number or a wallet address'), {code: 400});
  wallet = low(wallet);
  try { return await read({wallet, cat, catAgentId, rpc, logs, now}); }
  catch (e) { throw e?.code === 502 ? e : fail(String(e?.message || e)); }
}

async function read({wallet, cat, catAgentId, rpc, logs, now}) {
  const [headHex, pausedHex, paramsHex] = await rpc([['eth_blockNumber', []], call(MIRAI.pool, SEL.paused), call(MIRAI.pool, SEL.getParams)]);
  const p = words(paramsHex), paused = words(pausedHex);
  need(typeof headHex === 'string' && /^0x[0-9a-f]+$/i.test(headHex) && p.length >= 15 && paused.length === 1, 'pool settings did not read');
  const head = Number(BigInt(headHex)), terms = {minLoan: p[0], maxLoan: p[1], minTerm: p[2], maxTerm: p[3], grace: p[4], feeBps: p[5]};
  const wins = logWindows(head);

  // Every agent that ever had a MIRAI line, then the owner and agent wallet of each, in one Multicall3 call.
  const candidates = [...new Set((await scan(logs, wins, [TOPIC.vouched])).map(l => BigInt(l.topics[2])))];
  const roles = new Map(catAgentId != null ? [[catAgentId, 'the Cat\'s agent']] : []);
  if (candidates.length) {
    const [agg] = await rpc([['eth_call', [{to: MIRAI.multicall, data: encodeAggregate3(candidates.flatMap(id =>
      [[MIRAI.registry, '0x' + SEL.ownerOf + word(id)], [MIRAI.registry, '0x' + SEL.getAgentWallet + word(id)]]))}, 'latest']]]);
    need(typeof agg === 'string' && agg.length > 2, 'agent owners did not read');
    const r = decodeAggregate3(agg); need(r.length === candidates.length * 2, 'agent owners did not read');
    candidates.forEach((id, k) => {
      const owner = r[2 * k].ok && r[2 * k].data.length >= 64 ? '0x' + r[2 * k].data.slice(24, 64) : null;
      const aw = r[2 * k + 1].ok && r[2 * k + 1].data.length >= 64 ? '0x' + r[2 * k + 1].data.slice(24, 64) : null;
      if (!roles.has(id) && owner === wallet) roles.set(id, 'owner');
      else if (!roles.has(id) && aw === wallet) roles.set(id, 'agent wallet');
    });
  }
  const ids = [...roles.keys()].sort((x, y) => (x === catAgentId ? -1 : y === catAgentId ? 1 : x < y ? -1 : 1));

  // Each agent's credit report from MIRAI's lens: line, used, free, record, score.
  const reps = ids.length ? await rpc(ids.map(id => call(MIRAI.lens, SEL.creditReport, word(id)))) : [];
  const rep = ids.map((id, k) => { const w = words(reps[k]); need(w.length >= 26 && w[0] === id, 'a credit report did not read');
    return {id, hasLine: w[2] === 1n, sponsorId: w[3], line: w[4], used: w[5], free: w[6], repaid: w[7], late: w[10], open: w[11],
      defaulted: w[16] === 1n, score: w[25]}; });

  // Open loans: the agent's Borrowed log, then each loan; the count found must match the lens's open-loan count.
  const lined = rep.filter(x => x.hasLine), owing = rep.filter(x => x.open > 0n);
  const [extra, borrowedLogs] = await Promise.all([
    lined.length ? rpc(lined.flatMap(x => [call(MIRAI.pool, SEL.isBlocked, word(x.id)), call(MIRAI.pool, SEL.sponsorInfo, word(x.sponsorId))])) : [],
    Promise.all(owing.map(x => scan(logs, wins, [TOPIC.borrowed, null, '0x' + word(x.id)])))]);
  lined.forEach((x, k) => { const b = words(extra[2 * k]), s = words(extra[2 * k + 1]);
    need(b.length === 1 && s.length >= 13, 'a line\'s backer did not read'); x.blocked = b[0] === 1n; x.backer = asAddr(s[1]); });
  const loanIds = owing.map((x, k) => [...new Set(borrowedLogs[k].map(l => BigInt(l.topics[1])))]);
  const flat = loanIds.flat(), got = flat.length ? await rpc(flat.map(id => call(MIRAI.pool, SEL.loans, word(id)))) : [];
  const byLoan = new Map(flat.map((id, k) => { const w = words(got[k]); need(w.length >= 13, 'a loan did not read');
    return [id, {loan: id, agent: w[0], status: w[5], principal: w[6], fee: w[7], premium: w[8], dueAt: w[4], defaultableAt: w[10]}]; }));
  owing.forEach((x, k) => {
    x.loans = loanIds[k].map(id => byLoan.get(id)).filter(l => l.status === 1n && l.agent === x.id).sort((u, v) => (u.dueAt < v.dueAt ? -1 : 1));
    need(BigInt(x.loans.length) === x.open, 'open loans did not match the record');
  });

  const lines = rep.map(x => entry(x, roles.get(x.id), terms, paused[0] === 1n, now));
  const who = cat ? `JazzCat #${cat}` : 'this wallet';
  const any = lines.some(l => l.hasLine);
  const answer = !lines.length ? `No MIRAI credit line for ${who}: none of the ${candidates.length} agents MIRAI has given a line is owned by it or names it as its agent wallet.`
    : !any && cat && lines.length === 1 && catAgentId != null ? `No MIRAI credit line for ${who}: its agent #${catAgentId} has none, and no other agent with a MIRAI line is owned by its wallet or names it as its agent wallet.`
    : lines.map(l => l.says).join(' ');
  return {schema: 'jazzbot-mirai-line/v1', source: 'MIRAI (MiraiFi), read live from Robinhood Chain', ...(cat ? {cat: `JazzCat #${cat}`} : {}), wallet,
    block: head, readAt: new Date(now).toISOString(), contracts: {pool: MIRAI.pool, lens: MIRAI.lens}, lines, answer,
    terms: `MIRAI loans: ${usdg(terms.minLoan)} to ${usdg(terms.maxLoan)} USDG for ${terms.minTerm % 86400n === 0n && terms.maxTerm % 86400n === 0n ? `${terms.minTerm / 86400n} to ${terms.maxTerm / 86400n} days` : `${span(terms.minTerm)} to ${span(terms.maxTerm)}`}, fee ${Number(terms.feeBps) / 100}% per 30 days, fixed when borrowed and due in full even if repaid early. After the due date there are ${span(terms.grace)} of grace; then anyone can mark the loan defaulted, and a default stays on the agent's record for good.`,
    ...(paused[0] === 1n ? {paused: 'MIRAI has paused new loans; repaying still works.'} : {}),
    note: `Read-only: Jazz.Bot reads MIRAI's contracts and moves nothing. MIRAI opens and runs the lines (${MIRAI.site}).`};
}

function entry(x, role, terms, paused, now) {
  const id = Number(x.id), rec = `${x.repaid - x.late} repaid on time, ${x.late} late, ${x.defaulted ? 'defaulted' : 'no default'}`;
  const standing = {repaidOnTime: Number(x.repaid - x.late), late: Number(x.late), defaulted: x.defaulted, ...(x.hasLine ? {blocked: x.blocked} : {}),
    score: Number(x.score), scoreOutOf: 1000};
  if (!x.hasLine) {
    const had = x.repaid > 0n || x.defaulted;
    return {agent: id, role, hasLine: false, standing, nextDue: null,
      says: had ? `Agent #${id}: no MIRAI line open now. Its record: ${rec}.` : `Agent #${id}: no MIRAI line.`};
  }
  const loans = (x.loans || []).map(l => {
    const due = Number(l.dueAt) * 1000, grace = Number(l.defaultableAt) * 1000;
    const state = now < due ? 'due' : now < grace ? 'overdue, in grace' : 'past grace: can be marked defaulted';
    return {loan: Number(l.loan), amountUsdg: usdg(l.principal + l.fee + l.premium), due: new Date(due).toISOString(), dueEt: et(due),
      graceEnds: new Date(grace).toISOString(), graceEndsEt: et(grace), state};
  });
  const next = loans[0] || null;
  const b = BACKERS.get(x.backer), backedBy = {sponsor: Number(x.sponsorId), says: b?.says ?? `backer #${x.sponsorId}'s own USDG stake in MIRAI's pool`,
    ...(b?.vault ? {note: 'MIRAI lends on this line only through its vault, which prices the collateral at each loan, so it can lend less than the free amount shown.'} : {})};
  const why = x.defaulted ? 'it defaulted on a MIRAI loan, so MIRAI blocks it for good'
    : x.blocked ? 'its owner defaulted on another MIRAI loan, so MIRAI blocks it'
    : paused ? 'MIRAI has paused new loans'
    : x.free === 0n ? 'nothing on the line is free'
    : x.free < terms.minLoan ? `${usdg(x.free)} USDG is free, under MIRAI's smallest loan of ${usdg(terms.minLoan)} USDG` : null;
  const canBorrowNow = why ? {answer: false, why} : {answer: true, upToUsdg: usdg(x.free < terms.maxLoan ? x.free : terms.maxLoan)};
  const dueWords = !next ? 'Nothing due.' : next.state === 'due' ? `Next due ${next.dueEt}: ${next.amountUsdg} USDG (loan #${next.loan}).`
    : next.state === 'overdue, in grace' ? `Overdue since ${next.dueEt}: ${next.amountUsdg} USDG (loan #${next.loan}); grace ends ${next.graceEndsEt}.`
    : `Past due and past grace since ${next.graceEndsEt}: ${next.amountUsdg} USDG (loan #${next.loan}) can be marked defaulted.`;
  const borrowWords = why ? `Can't borrow now: ${why}.` : `Can borrow up to ${canBorrowNow.upToUsdg} USDG now${b?.vault ? ', through MIRAI\'s vault' : ''}.`;
  return {agent: id, role, hasLine: true, lineUsdg: num(x.line), usedUsdg: num(x.used), availableUsdg: num(x.free), backedBy, standing,
    nextDue: next, openLoans: loans, canBorrowNow,
    says: `Agent #${id}: MIRAI line ${usdg(x.line)} USDG, ${usdg(x.used)} used, ${usdg(x.free)} free. ${dueWords} ${rec[0].toUpperCase() + rec.slice(1)}. ${borrowWords}`};
}
