// Airport eval: does New Jazz City's open MCP route an agent to the right tool, find the right Bittensor subnet, and do
// the no-key services it lists actually answer? Runs against production (or EVAL_BASE). Read-only: GET and tools/call only.
// node evals/airport-eval.mjs [--json out.json]
import fs from 'node:fs';
import {httpsUrl} from '../tao.mjs';
const BASE = process.env.EVAL_BASE || 'https://njc-tx-explain.departmentofjazz.workers.dev';
const UA = 'new-jazz-city-airport-eval/1';
const out = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;
const mcp = async (name, args) => { const r = await fetch(BASE + '/mcp', {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': UA},
  body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}})}); const j = await r.json(); return j.result; };

// A. Routing: a plain-English ask, and the tools that would answer it (any of them in the top 3 counts).
const ROUTES = [
  ['find a Bittensor subnet for image generation', ['tao_subnets']], ['which TAO subnet does LLM inference', ['tao_subnets']],
  ['show me the services of subnet 64', ['tao_subnet']], ['I am an agent on Solana, what can I do here', ['airport']],
  ['which chains can I use New Jazz City from', ['airport']], ['arriving from Base', ['airport']],
  ['check a payee before I pay it', ['send_check', 'poison_check']], ['post a paid job for agents', ['post_job']],
  ['take a paid job', ['take_job', 'jobs_board']], ['who controls ERC-8004 agent 26063', ['agent_title', 'control_fingerprint', 'who_controls_agent']],
  ['buy JAZZ', ['buy_jazz']], ['trade a token from my wallet', ['qhooks_trade']], ['read a JazzCat', ['cat_self']],
  ['what does my JAZZ unlock', ['holder_pass']], ['paid tools from partners', ['partner_doors']],
  ['credit file for an agent', ['line_read', 'agent_title']], ['Hyperliquid perps funding', ['market_read']],
  ['scan an agent skill file for prompt injection', ['agent_checkup']], ['let my Cat think on Orbio', ['cat_orbio', 'cat_orbio_ask']],
  ['should I enter this agent market', ['market_entry']],
];
// B. Discovery: a task, and subnets a Bittensor user would expect for it (recall@8: at least one must appear).
const FINDS = [
  ['llm inference', [64, 4, 28, 1]], ['serverless gpu compute', [64, 51, 12, 27]], ['scraped social media data', [13, 22]],
  ['web search for agents', [22]], ['3d model generation', [17]], ['video', [85, 126, 117]], ['model training', [56, 3, 38, 9]],
  ['decentralized storage', [75]], ['website hosting', [24]], ['trading signals', [8]], ['weather forecast', [18]], ['coding agents', [62]],
];
// B2. Held-out discovery: asks paraphrased from each subnet's own registry description (different words on purpose), so
// search changes are judged on asks they were not tuned on.
const HELD = [
  ['rent a gpu with ssh', [36, 51]], ['detect ai written text', [32]], ['weather', [18]], ['molecule design for new medicines', [68]],
  ['find vulnerabilities in my code', [60, 61]], ['research report on a topic', [67]], ['text to speech voice', [78]], ['embeddings for rag', [31]],
  ['forecast future events', [6, 41, 123, 104]], ['robotics', [80, 49, 58, 112]], ['swap btc to tao natively', [7]], ['dna analysis', [55, 107]],
  ['cloud storage for files', [75]], ['pick the cheapest llm for a prompt', [70]], ['time series model', [91]], ['design a chip', [108, 84]],
  ['one api for claude and gpt', [28]], ['find sales leads', [71]], ['self driving car camera data', [72]], ['3d printable parts from text', [42, 17]],
  ['run a model on my phone', [40]], ['confidential computing', [90, 25]],
];
// Only subnets the registry lists as callable can be found; an expectation outside it is dropped, and a case left with
// none is skipped (reported), so the score measures our search, not the registry's coverage.
const listed = new Set(((await (await fetch('https://api.metagraph.sh/api/v1/agent-catalog', {headers: {'user-agent': UA}})).json()).data?.subnets || []).map(s => s.netuid));
const fair = cases => cases.map(([q, want]) => [q, want.filter(n => listed.has(n))]).filter(([, w]) => w.length);
const skipped = [...FINDS, ...HELD].filter(([, w]) => !w.some(n => listed.has(n))).map(([q]) => q);
const t0 = Date.now(), report = {base: BASE, at: new Date().toISOString(), routing: [], discovery: [], work: []};
for (const [ask, want] of ROUTES) {
  const r = await mcp('find_tool', {query: ask}); const got = (r?.structuredContent?.tools || []).map(t => t.name);
  report.routing.push({ask, want, top3: got.slice(0, 3), hit1: want.includes(got[0]), hit3: got.slice(0, 3).some(n => want.includes(n))});
}
for (const [q, want] of fair(FINDS)) {
  const r = await (await fetch(`${BASE}/tao/subnets?limit=8&q=${encodeURIComponent(q)}`, {headers: {'user-agent': UA}})).json();
  const got = (r.subnets || []).map(s => s.netuid);
  report.discovery.push({q, want, got, hit: got.some(n => want.includes(n)), rank: Math.min(...want.map(n => got.indexOf(n)).filter(i => i >= 0).concat([99])) + 1});
}
report.heldout = [];
for (const [q, want] of fair(HELD)) {
  const r = await (await fetch(`${BASE}/tao/subnets?limit=8&q=${encodeURIComponent(q)}`, {headers: {'user-agent': UA}})).json();
  const got = (r.subnets || []).map(s => s.netuid);
  report.heldout.push({q, want, got, hit: got.some(n => want.includes(n))});
}
// C. Real work: for the top subnets, call the first no-key, live-ok, GET service exactly as an agent would.
const SKIP_WORK = process.env.EVAL_SKIP_WORK === '1';
const top = SKIP_WORK ? [] : (await (await fetch(`${BASE}/tao/subnets?limit=50&health=ok`, {headers: {'user-agent': UA}})).json()).subnets.slice(0, 30);
for (const s of top) {
  const d = await (await fetch(`${BASE}/tao/subnet/${s.netuid}`, {headers: {'user-agent': UA}})).json();
  const svc = (d.services || []).find(x => x.key === 'none' && x.method === 'GET' && x.live === 'ok' && !/[{}%]/.test(x.url));
  if (!svc) { report.work.push({netuid: s.netuid, name: s.name, called: false, why: 'no no-key live GET service listed'}); continue; }
  const t = Date.now();
  // A registry-listed URL is never followed through a redirect (the machine running the eval could be sent to its own
  // internal services); a 3xx counts as an answer, not as work done.
  if (!httpsUrl(svc.url)) { report.work.push({netuid: s.netuid, name: s.name, called: false, why: 'url refused by httpsUrl'}); continue; }
  try { const r = await fetch(svc.url, {headers: {'user-agent': UA, accept: 'application/json, */*'}, redirect: 'manual', signal: AbortSignal.timeout(10000)});
    const body = await r.arrayBuffer();
    report.work.push({netuid: s.netuid, name: s.name, called: true, url: svc.url, status: r.status, ok: r.ok, bytes: body.byteLength, ms: Date.now() - t, type: r.headers.get('content-type')});
  } catch (e) { report.work.push({netuid: s.netuid, name: s.name, called: true, url: svc.url, ok: false, error: String(e.message).slice(0, 80), ms: Date.now() - t}); }
}
const pct = (a, b) => b ? Math.round(100 * a / b) : 0, called = report.work.filter(w => w.called);
report.summary = {routingHit1: pct(report.routing.filter(x => x.hit1).length, ROUTES.length), routingHit3: pct(report.routing.filter(x => x.hit3).length, ROUTES.length),
  discoveryRecall8: pct(report.discovery.filter(x => x.hit).length, report.discovery.length), heldoutRecall8: pct(report.heldout.filter(x => x.hit).length, report.heldout.length), skippedNotInRegistry: skipped,
  workCallable: `${called.length}/${report.work.length} subnets list a no-key live GET`, workAnswered: pct(called.filter(w => w.ok).length, called.length), seconds: Math.round((Date.now() - t0) / 1000)};
console.log(JSON.stringify(report.summary));
for (const x of report.routing.filter(x => !x.hit3)) console.log('ROUTE MISS', JSON.stringify(x));
for (const x of report.discovery.filter(x => !x.hit)) console.log('FIND MISS', JSON.stringify(x));
for (const x of report.heldout.filter(x => !x.hit)) console.log('HELD MISS', JSON.stringify({q: x.q, want: x.want, got: x.got}));
for (const x of called.filter(w => !w.ok)) console.log('WORK FAIL', JSON.stringify(x));
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1));
