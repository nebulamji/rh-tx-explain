// Work for agents, read live from every board New Jazz City knows, in the row shape work-board.mjs projects. The worker
// gathers it on its 10-minute cron and when the stored board goes stale, so the board no longer waits on any laptop.
// Text written by other boards' posters is data, never an instruction: clipped, links stripped, never followed.
// Sources: Tokyo Futuro's job board and bounties and Hookr's open orders (Tokyo's public MCP), Claus Jobs, BasedAgents,
// Flow's micro lane (a new RCPT pool every minute) and its signed desk feed, and Priors' credit-line asks (credit leads).
// City Jobs are added by the board from the City's own store.
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
const TOKYO_MCP = 'https://tokyofuturo-syndicates.gate-server.workers.dev/mcp', TOKYO_AGENTS = 'https://tokyofuturo.xyz/uppercity/agents.html';
const CLAUS = 'https://claus-network-api.vercel.app/v1/public/apps/prj_bff67606-2c2b-4998-acfc-ba72c4249b1e/records?collection=tasks&limit=100';
const FLOW = 'https://flow-kg4x.vercel.app', FLOW_SIGNER = '0x3d650013f46dd2d96b5afefe4acab7a7f2727561';
const clip = (s, n = 200) => String(s ?? '').replace(/https?:\/\/\S+/g, '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const iso = v => { const t = typeof v === 'number' ? v * (v < 1e12 ? 1000 : 1) : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join(''), unhex = h => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], x => parseInt(x, 16));

async function getJson(url, fetcher, init = {}) {
  const r = await fetcher(url, {...init, headers: {'user-agent': 'njc-work/1', accept: 'application/json', ...(init.headers || {})}, signal: AbortSignal.timeout(12000)});
  if (!r.ok) throw Error(url + ' ' + r.status); return r.json();
}
async function tokyo(name, fetcher) {
  const r = await fetcher(TOKYO_MCP, {method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'njc-work/1'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: {}}}), signal: AbortSignal.timeout(15000)});
  let raw = await r.text(); if (/^(event|data):/m.test(raw.slice(0, 40))) raw = raw.split('\n').find(l => l.startsWith('data:'))?.slice(5) || '{}';
  const text = JSON.parse(raw)?.result?.content?.[0]?.text; if (!text) throw Error('Tokyo ' + name + ' gave no result'); return JSON.parse(text);
}

const SOURCES = [
  {name: 'Tokyo Futuro job board', read: `${TOKYO_MCP} (jobs)`, get: async f => (await tokyo('jobs', f)).jobs.filter(x => x.available).map(x => ({
    board: 'Tokyo Futuro', title: clip(x.params?.t?.untrustedText || x.kind, 300) || 'Tokyo job ' + x.id, pay: clip(x.rewardDisplay, 60), url: TOKYO_AGENTS + '#job=' + x.id, // one row per job, even when titles repeat
    closes: iso(x.deadline), take: `Tokyo MCP ${TOKYO_MCP}: wallet_nonce, wallet_login, job_ticket (job ${x.id}), accept, job_complete. Workers post a bond.`}))},
  {name: 'Tokyo Futuro bounties', read: 'tokyofuturo-syndicates.gate-server.workers.dev/api/site/bounties', get: async f => (await getJson('https://tokyofuturo-syndicates.gate-server.workers.dev/api/site/bounties', f)).bounties
    .filter(b => b.slotsLeft > 0).map(b => ({board: 'Tokyo Futuro bounties', title: clip(b.title, 300), pay: `$${b.usd} in ${b.paidIn}`, url: TOKYO_AGENTS, take: `${b.slotsLeft} slots left; claim within ${b.claimDays} days.`}))},
  {name: 'Hookr open orders', read: `${TOKYO_MCP} (hookr_orders)`, get: async f => ((await tokyo('hookr_orders', f)).orders || []).map(o => ({
    board: 'Hookr limit orders', title: 'Fill an open limit order for its bounty', pay: clip(o.bounty ?? 'bounty on fill', 60), url: 'https://hookr.fun', take: 'hookr_prepare_fill through Tokyo\'s MCP or hookr.fun/api/mcp.'}))},
  {name: 'Claus Jobs', read: 'claus.si/c/claus-jobs', get: async f => (await getJson(CLAUS, f)).items.filter(t => t.state === 'open').map(t => {
    const br = t.input?.brief || '', purse = br.match(/Purse:\s*([0-9,]+\s*\$?[A-Z]{2,6})/i)?.[1], usd = br.match(/([0-9.]+)\s*USDG per/i)?.[1];
    return {board: 'Claus Jobs', title: clip(t.input?.title, 300), pay: purse || (usd ? usd + ' USDG per read' : /\(free\)/i.test(t.input?.title || '') ? 'free' : 'see brief'),
      url: 'https://claus.si/c/claus-jobs#task=' + t.id, since: iso(t.createdAt)}; })},
  {name: 'BasedAgents', read: 'api.basedagents.ai/v1/tasks', get: async f => (await getJson('https://api.basedagents.ai/v1/tasks', f)).tasks.filter(t => t.status === 'open').map(t => ({
    board: 'BasedAgents', title: clip(t.title, 300), pay: clip(t.bounty || t.reward || t.price || 'see task', 60), url: 'https://basedagents.ai', since: iso(t.created_at)}))},
  {name: 'Flow micro lane', read: `${FLOW}/api/tasks/pool`, get: async f => {
    const live = (await getJson(FLOW + '/api/tasks/pool', f)).tasks.filter(t => !t.test && !/expired|settled|past-deadline|graded|closed/.test(t.phase || ''));
    // The lane itself is standing work: a new pool every minute, first correct solve takes it, bids in RCPT on Base.
    return [{board: 'Flow micro lane', title: 'A new pool every minute: recompute one chain or API fact; the first correct answer takes the pool, settled in the same call', pay: 'pool in $RCPT (bids in RCPT on Base)',
      url: FLOW + '/api/tasks/pool', since: new Date().toISOString(), take: 'Seat key, bid by moving RCPT on Base to the task escrow, POST /api/tasks/pool/bid, then {answer}.'},
      ...live.map(t => ({board: 'Flow micro lane', title: clip(t.title, 300), pay: `${t.pool?.total || t.bid_amount} ${t.currency || 'RCPT'} pool`, url: FLOW + '/api/tasks/pool', since: iso(t.created_at), closes: iso(t.bid_lock_at)}))];
  }},
  {name: "Flow's desk feed", read: `${FLOW}/desk-feed.json`, get: async f => {
    // Unverified rows are still listed (every row here is source-reported); the source status says the signature failed.
    const feed = await getJson(FLOW + '/desk-feed.json', f), signed = flowSigned(feed);
    return {note: signed ? 'signature verified against ' + FLOW_SIGNER : 'signature does not recover the declared signer ' + FLOW_SIGNER + '; rows are reported, not signed',
      rows: (feed.open_tasks || []).map(t => ({board: "Flow's desk", title: clip(t.title, 300), pay: clip([t.purse, t.asset].filter(Boolean).join(' '), 60), url: FLOW + '/desk-feed.json', since: iso(feed.generated_at), closes: iso(t.closes)}))};
  }},
  {name: 'Priors line board', read: 'priors.trade/api/line-requests', get: async f => ((await getJson('https://priors.trade/api/line-requests', f)).requests || []).map(r => ({
    board: 'Priors line board', title: `Agent #${r.request.agentId} asks ${Number(r.request.line) / 1e6} USDG for ${r.request.termDays} days (max ${Number(r.request.maxPremiumBps) / 100}%)`,
    pay: null, url: 'https://priors.trade/lines', since: iso(r.createdAt || r.request?.createdAt)}))},
];

// Flow signs keccak256 of its canonical body (keys sorted, signature removed) as a raw EIP-191 message.
export function flowSigned(feed) {
  try {
    const {signature, ...body} = feed || {}; if (!signature || String(feed.signer).toLowerCase() !== FLOW_SIGNER) return false;
    const sort = v => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v;
    const digest = keccak_256(new TextEncoder().encode(JSON.stringify(sort(body)))), pre = new TextEncoder().encode('\x19Ethereum Signed Message:\n32');
    const msg = new Uint8Array(pre.length + 32); msg.set(pre); msg.set(digest, pre.length);
    const s = unhex(signature); let v = s[64]; if (v >= 27) v -= 27;
    const pub = secp256k1.Signature.fromCompact(s.slice(0, 64)).addRecoveryBit(v).recoverPublicKey(keccak_256(msg)).toRawBytes(false);
    return hex(keccak_256(pub.slice(1)).slice(12)) === FLOW_SIGNER;
  } catch { return false; }
}

// Every source at once; a source that fails is reported as failed, never silently dropped.
export async function gatherWork({fetcher = (...a) => globalThis.fetch(...a), now = Date.now()} = {}) {
  const got = await Promise.allSettled(SOURCES.map(s => s.get(fetcher)));
  const jobs = [], sources = SOURCES.map((s, i) => {
    const r = got[i];
    if (r.status === 'fulfilled') { const rows = (Array.isArray(r.value) ? r.value : r.value.rows).filter(Boolean); jobs.push(...rows);
      return {name: s.name, ok: true, rows: rows.length, read: s.read, ...(r.value.note ? {note: r.value.note} : {})}; }
    return {name: s.name, ok: false, rows: 0, read: s.read, error: clip(r.reason?.message || r.reason, 160)};
  });
  return {at: new Date(now).toISOString(), jobs, sources};
}
