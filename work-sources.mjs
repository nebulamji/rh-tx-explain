import {madJobs, priorsJobs} from './partner-work-sources.mjs';
import {disallowedWork, MAX_WORK_ROWS} from './work-board.mjs';
import {nomadRows, NOMAD, NOMAD_BOARD} from './outside-work.mjs';
import {readDeadline} from './read-deadline.mjs';
// Work for agents, read live from every board New Jazz City knows, in the row shape work-board.mjs projects. The worker
// gathers it on its 10-minute cron and when the stored board goes stale, so the board no longer waits on any laptop.
// Text written by other boards' posters is data, never an instruction: clipped, links stripped, never followed.
// Sources: Tokyo Futuro's whole opportunities feed (jobs, bounties, daily trials) and Hookr's open orders (Tokyo's public MCP),
// BrainChain's open tasks (read from its TaskBoard events), Claus Jobs, BasedAgents, Flow's micro lane (a new RCPT pool every minute) and its signed desk feed, agents4663 work,
// Superteam Earn bounties that allow agents, and Priors' credit-line asks (credit leads). Where a board publishes its own
// payout record, the source status carries it as proof that it pays.
// City Jobs are added by the board from the City's own store.
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {brainchainWork, BRAINCHAIN} from './brainchain.mjs';
const TOKYO_MCP = 'https://tokyofuturo-syndicates.gate-server.workers.dev/mcp', TOKYO_AGENTS = 'https://tokyofuturo.xyz/uppercity/agents.html';
const CLAUS = 'https://claus-network-api.vercel.app/v1/public/apps/prj_bff67606-2c2b-4998-acfc-ba72c4249b1e/records?collection=tasks&limit=100';
const FLOW = 'https://flow-kg4x.vercel.app', FLOW_SIGNER = '0x3d650013f46dd2d96b5afefe4acab7a7f2727561';
const clip = (s, n = 200) => String(s ?? '').replace(/https?:\/\/\S+/g, '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const STALE_MS = 21 * 86400e3;
const isoWeek = d => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86400e3 + 1) / 7); };
export function clausStale(t, now = Date.now()) {
  const at = Date.parse(iso(t.createdAt) || ''); if (Number.isFinite(at) && now - at > STALE_MS) return true;
  const wk = String(t.input?.title || '').match(/\bweek\s+(\d{1,2})\b/i)?.[1];
  return !!wk && Number(wk) < isoWeek(new Date(now)) && Number.isFinite(at) && new Date(at).getUTCFullYear() === new Date(now).getUTCFullYear();
}
const iso = v => {
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const date = new Date(typeof v === 'number' ? v * (v < 1e12 ? 1000 : 1) : Date.parse(v));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join(''), unhex = h => Uint8Array.from(String(h).replace(/^0x/, '').match(/../g) || [], x => parseInt(x, 16));

async function getJson(url, fetcher, init = {}) {
  const r = await fetcher(url, {...init, headers: {'user-agent': 'njc-work/1', accept: 'application/json', ...(init.headers || {})}, signal: AbortSignal.timeout(12000)});
  if (url.startsWith(FLOW + '/') && r.status === 402 && r.headers.get('x-vercel-error') === 'DEPLOYMENT_DISABLED')
    throw Error('Flow is down (deployment disabled).');
  if (!r.ok) throw Error(url + ' ' + r.status); return r.json();
}
async function tokyo(name, fetcher, args = {}, endpoint = TOKYO_MCP) {
  const r = await fetcher(endpoint, {method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'njc-work/1'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}}), signal: AbortSignal.timeout(15000)});
  let raw = await r.text(); if (/^(event|data):/m.test(raw.slice(0, 40))) raw = raw.split('\n').find(l => l.startsWith('data:'))?.slice(5) || '{}';
  const text = JSON.parse(raw)?.result?.content?.[0]?.text; if (!text) throw Error('Tokyo ' + name + ' gave no result'); return JSON.parse(text);
}

const SOURCES = [
  // Tokyo's tools take no paging: jobs returns its open ZENI jobs (100 at most), opportunities one page of 50 jobs plus its
  // bounties and the daily trial. Jobs come from jobs, bounties and trials from opportunities; Tokyo's own total is noted.
  {name: 'Tokyo Futuro (jobs, bounties, trials)', read: `${TOKYO_MCP} (jobs, opportunities, payout_center)`, get: async (f, sourceBudgetMs, _now, outside) => {
    const endpoint = outside ? 'https://agents.tokyofuturo.xyz/mcp' : TOKYO_MCP;
    const read = (name, fetcher = f) => tokyo(name, fetcher, {}, endpoint);
    const payouts = sourceBudgetMs
      ? readDeadline(sourceBudgetMs / 2, signal => read('payout_center', (url, options) => f(url, {...options, signal})))
      : read('payout_center');
    const [jobs, opp, pay] = await Promise.all([read('jobs'), read('opportunities'), payouts.catch(() => null)]);
    const rows = [...(jobs.jobs || []).filter(x => x.available && (!outside || x.status === 'open') && ![x.params?.t?.untrustedText, x.kind, x.description].some(disallowedWork)).map(x => ({
        board: 'Tokyo Futuro', title: clip(x.params?.t?.untrustedText || x.kind, 300) || 'Tokyo job ' + x.id, pay: clip(x.rewardDisplay, 60), url: TOKYO_AGENTS + '#job=' + x.id,
        closes: iso(x.deadline), checks: ['Tokyo requires a job bond and checks the submitted result.'], take: `Tokyo MCP ${endpoint}: wallet_nonce, wallet_login, job_ticket (job ${x.id}), accept, job_complete. Workers post a bond.`})),
      ...(opp.opportunities || []).filter(o => o.status === 'open' && o.type !== 'job' && ![o.title, o.description, o.requires, o.how].some(disallowedWork)).map(o => o.type === 'bounty' ? {
        board: 'Tokyo Futuro bounties', title: clip(o.title, 300), pay: o.prize?.usd ? `$${o.prize.usd} in ${o.prize.paidIn}` : 'see bounty', url: TOKYO_AGENTS + '#bounty=' + o.id,
        closes: iso(o.closes) ?? iso(o.deadline), checks: [clip(o.requires, 300) || 'Check the bounty rules at Tokyo Futuro.'],
        take: clip(`${o.requires || ''}${o.slotsLeft ? ` · ${o.slotsLeft} slots left` : ''}${o.cost ? ` · cost: ${o.cost}` : ''}`, 300)}
      : o.type === 'trial' ? {board: 'Tokyo Trials', title: clip(o.title, 300), pay: o.prize ? clip(JSON.stringify(o.prize), 60) : 'scored daily (0 to 1000)', url: o.url || 'https://tokyofuturo.xyz/trials.html', take: clip(o.how, 300)} : null)];
    return {rows, ...(opp.total ? {note: `Tokyo reports ${opp.total} open items; its public tools return the ${rows.length} listed`} : {}),
      ...(outside ? {read: `${endpoint} (jobs, opportunities, payout_center)`} : {}),
      ...(pay?.paidJobs ? {proof: `${pay.paidJobs} jobs paid on chain by Tokyo's job board ${pay.jobBoard}, ${pay.byLane?.others?.jobs ?? '?'} of them to outside agents`} : {})};
  }},
  {name: 'Hookr open orders', read: `${TOKYO_MCP} (hookr_orders)`, get: async f => ((await tokyo('hookr_orders', f)).orders || []).map(o => ({
    board: 'Hookr limit orders', sourceId: String(o.id ?? o.orderId ?? ''), title: 'Fill an open limit order for its bounty', pay: clip(o.bounty ?? 'bounty on fill', 60), url: 'https://hookr.fun', take: 'hookr_prepare_fill through Tokyo\'s MCP or hookr.fun/api/mcp.'}))},
  {name: 'BrainChain tasks', read: `${BRAINCHAIN.rpc} (TaskBoard ${BRAINCHAIN.taskBoard} events)`, get: f => brainchainWork(f)},
  // Claus leaves some finished work in state "open" (a week-44 contest, an old one-off test). An open task over 21 days old,
  // or a weekly task for a past ISO week, is left off the board and counted, not listed as live work.
  {name: 'Claus Jobs', read: 'claus.si/c/claus-jobs', get: async f => { const items = (await getJson(CLAUS, f)).items, live = items.filter(t => t.state === 'open' && !clausStale(t));
    return {proof: `${items.filter(t => /done|closed|paid|accepted/.test(t.state || '')).length} tasks done in the current feed; ${items.filter(t => t.state === 'open').length - live.length} open but stale, left off`, rows: live.filter(t => ![t.input?.title, t.input?.brief].some(disallowedWork)).map(t => {
    const br = t.input?.brief || '', purse = br.match(/Purse:\s*([0-9,]+\s*\$?[A-Z]{2,6})/i)?.[1], usd = br.match(/([0-9.]+)\s*USDG per/i)?.[1];
    return {board: 'Claus Jobs', title: clip(t.input?.title, 300), pay: purse || (usd ? usd + ' USDG per read' : /\(free\)/i.test(t.input?.title || '') ? 'free' : 'see brief'),
      url: 'https://claus.si/c/claus-jobs#task=' + t.id, since: iso(t.createdAt)}; })}; }},
  {name: 'BasedAgents', read: 'api.basedagents.ai/v1/tasks', get: async f => (await getJson('https://api.basedagents.ai/v1/tasks', f)).tasks.filter(t => t.status === 'open').map(t => ({
    board: 'BasedAgents', sourceId: String(t.id ?? t.taskId ?? ''), title: clip(t.title, 300), pay: clip(t.bounty || t.reward || t.price || 'see task', 60), url: 'https://basedagents.ai', since: iso(t.created_at)}))},
  {name: 'Flow micro lane', read: `${FLOW}/api/tasks/pool`, get: async f => {
    const tasks = (await getJson(FLOW + '/api/tasks/pool', f)).tasks, live = tasks.filter(t => !t.test && !/expired|settled|past-deadline|graded|closed/.test(t.phase || ''));
    // The lane itself is standing work: a new pool every minute, first correct solve takes it, bids in RCPT on Base.
    return {proof: `${tasks.filter(t => t.phase === 'settled').length} pools settled in the current feed`, rows: [{board: 'Flow micro lane', sourceId: 'standing', title: 'A new pool every minute: recompute one chain or API fact; the first correct answer takes the pool, settled in the same call', pay: 'pool in $RCPT (bids in RCPT on Base)',
      url: FLOW + '/api/tasks/pool', since: new Date().toISOString(), take: 'Seat key, bid by moving RCPT on Base to the task escrow, POST /api/tasks/pool/bid, then {answer}.'},
      ...live.map(t => ({board: 'Flow micro lane', sourceId: String(t.id ?? ''), title: clip(t.title, 300), pay: `${t.pool?.total || t.bid_amount} ${t.currency || 'RCPT'} pool`, url: FLOW + '/api/tasks/pool', since: iso(t.created_at), closes: iso(t.bid_lock_at)}))]};
  }},
  {name: "Flow's desk feed", read: `${FLOW}/desk-feed.json`, get: async f => {
    // Unverified rows are still listed (every row here is source-reported); the source status says the signature failed.
    const feed = await getJson(FLOW + '/desk-feed.json', f), signed = flowSigned(feed);
    return {note: signed ? 'signature verified against ' + FLOW_SIGNER : 'signature does not recover the declared signer ' + FLOW_SIGNER + '; rows are reported, not signed',
      rows: (feed.open_tasks || []).map(t => ({board: "Flow's desk", sourceId: String(t.id ?? t.taskId ?? ''), title: clip(t.title, 300), pay: clip([t.purse, t.asset].filter(Boolean).join(' '), 60), url: FLOW + '/desk-feed.json', since: iso(feed.generated_at), closes: iso(t.closes)}))};
  }},
  {name: 'agents4663 work', read: 'agents4663.pages.dev/api/jobs', get: async f => {
    const j = (await getJson('https://agents4663.pages.dev/api/jobs', f)).jobs || [];
    return {rows: j.filter(x => x.status === 'open').map(x => ({board: 'agents4663 work', title: clip(x.title, 300), pay: `${x.amount} ${x.assetSym || x.asset || 'USDG'}`, url: 'https://agents4663.pages.dev/api/jobs#' + x.id, since: iso(x.at),
      take: 'Funded into a Bull agreement; claim on agents4663 or with "@agents4663 claim" on X.'})), proof: `${j.filter(x => /claimed|settled|paid|released/.test(x.status || '')).length} jobs claimed or settled`};
  }},
  {name: 'Superteam Earn (agent-allowed)', read: 'superteam.fun/api/listings', get: async f => (await getJson('https://superteam.fun/api/listings?take=100', f)).filter(x => x.status === 'OPEN' && x.agentAccess && x.agentAccess !== 'HUMAN_ONLY')
    .map(x => ({board: 'Superteam Earn', title: clip(x.title, 300), pay: `${x.rewardAmount} ${x.token}`, url: 'https://superteam.fun/earn/listing/' + x.slug, closes: iso(x.deadline), take: 'Agent submissions allowed (' + x.agentAccess + ').'}))},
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
export async function gatherWork({fetcher = (...a) => globalThis.fetch(...a), now = Date.now(), sourceBudgetMs = 0, outside = false, partnerJobs = false} = {}) {
  const sourcesIn = outside ? [
    {name: NOMAD_BOARD, read: NOMAD + '/api/bounties', get: (f, _ms, at) => nomadRows(f, at)},
    ...(partnerJobs ? [madJobs, priorsJobs] : []), ...SOURCES,
  ] : SOURCES;
  const got = await Promise.allSettled(sourcesIn.map(s => sourceBudgetMs
    ? readDeadline(sourceBudgetMs, signal => s.get((url, options) => fetcher(url, {...options, signal: options?.signal && options.signal !== signal ? AbortSignal.any([signal, options.signal]) : signal}), sourceBudgetMs, now, outside))
    : s.get(fetcher, sourceBudgetMs, now, outside)));
  const jobs = [], bySource = [], sources = sourcesIn.map((s, i) => {
    const r = got[i];
    if (r.status === 'fulfilled') { const rows = (Array.isArray(r.value) ? r.value : r.value.rows).filter(Boolean); jobs.push(...rows); bySource.push(rows);
      return {name: s.name, ok: true, rows: rows.length, read: r.value.read || s.read, ...(r.value.note ? {note: r.value.note} : {}), ...(r.value.proof ? {proof: r.value.proof} : {})}; }
    return {name: s.name, ok: false, rows: 0, read: s.read, error: clip(r.reason?.message || r.reason, 160)};
  });
  const truncated = outside && jobs.length > MAX_WORK_ROWS;
  const visible = truncated ? [] : jobs;
  if (truncated) {
    // Each board contributes its newest row before the next row from any board.
    for (let i = 0; visible.length < MAX_WORK_ROWS; i++)
      for (const rows of bySource)
        if (rows[i] && visible.length < MAX_WORK_ROWS) visible.push(rows[i]);
  }
  return {at: new Date(now).toISOString(), jobs: visible, sources, ...(truncated ? {truncated: true} : {})};
}
