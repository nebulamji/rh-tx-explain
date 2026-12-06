#!/usr/bin/env node
// The box side of a Cat market's model-text orders (cat-market.mjs chatFill). The City's AntSeed gateway listens on the
// box only (127.0.0.1:8379), so the Worker can't call it: it queues each paid-and-verified order in D1
// (njc_router_box_jobs) and waits. This loop, on the box:
//   - checks in every 30 s (njc_router_box 'antseed'), only while the gateway answers with its key; the Worker offers model
//     text only while that check-in is fresh (and ROUTER_CHAT = on);
//   - takes queued orders (one claim each), asks the gateway with the seller the Worker priced pinned
//     (x-antseed-pin-peer), and writes the answer back; the Worker reads it, deletes it, and settles the payment;
//   - never takes an order older than the Worker's wait (it would be charged to no one).
// D1 is reached through Cloudflare's API with the box's wrangler token (as compute-fulfill does); no public hostname.
// Not a Worker module: nothing in worker.mjs imports it. Run: node router-box.mjs (systemd njc-router-box, off until
// JWP funds the AntSeed buyer wallet).
import {readFileSync} from 'node:fs';

export const POLL_MS = 2_000, BEAT_MS = 30_000, MAX_AGE_S = 70, PARALLEL = 4, GATEWAY = 'http://127.0.0.1:8379/v1';
const DB_ID = 'ff31497b-b3aa-4922-ae89-470350bc5ab6';
const sec = ms => Math.floor(ms / 1000);
const PEER = /^[0-9a-f]{40}$/;

export function envFile(path) {
  const out = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim()); if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, ''); }
  return out;
}
// One D1 statement over Cloudflare's API: {results, changes}.
export function d1Rest({token, account, db = DB_ID, fetcher = fetch}) {
  return async (sql, params = []) => {
    const r = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${db}/query`, {method: 'POST',
      headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'}, body: JSON.stringify({sql, params}), signal: AbortSignal.timeout(20_000)});
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.success) throw Error(`D1 answered ${r.status}`);
    const first = j.result?.[0] || {};
    return {results: first.results || [], changes: Number(first.meta?.changes || 0)};
  };
}
export async function gatewayUp({key, fetcher = fetch, gateway = GATEWAY}) {
  const r = await fetcher(gateway + '/models', {headers: {authorization: 'Bearer ' + key}, signal: AbortSignal.timeout(10_000)}).catch(() => null);
  return !!r?.ok;
}
export async function ask(job, {key, fetcher = fetch, gateway = GATEWAY}) {
  if (!PEER.test(String(job.peer || ''))) throw Error('bad seller id');
  let req; try { req = JSON.parse(job.request); } catch { throw Error('bad request'); }
  // Only the fields the Worker allowed through (cat-market.mjs chatRequest), and never a stream.
  const body = {model: job.model, messages: req.messages, max_tokens: req.max_tokens, stream: false,
    ...(req.temperature != null ? {temperature: req.temperature} : {}), ...(req.top_p != null ? {top_p: req.top_p} : {}), ...(req.stop ? {stop: req.stop} : {})};
  const r = await fetcher(gateway + '/chat/completions', {method: 'POST', signal: AbortSignal.timeout(60_000),
    headers: {authorization: 'Bearer ' + key, 'content-type': 'application/json', 'x-antseed-pin-peer': job.peer}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => null);
  if (!r.ok || typeof j?.choices?.[0]?.message?.content !== 'string') throw Error(`gateway answered ${r.status}`);
  return JSON.stringify({id: j.id, choices: [{message: {content: j.choices[0].message.content}, finish_reason: j.choices[0].finish_reason}], usage: j.usage || null});
}

// One pass: check in (when the gateway is up), expire stale orders, fill what's queued.
export async function tick({d1, key, fetcher = fetch, now = Date.now(), beat = true, log = () => {}, gateway = GATEWAY}) {
  const t = sec(now), out = {beat: false, filled: 0, failed: 0, expired: 0};
  if (beat && await gatewayUp({key, fetcher, gateway})) {
    await d1("INSERT INTO njc_router_box(name,at,info) VALUES ('antseed',?,?) ON CONFLICT(name) DO UPDATE SET at=excluded.at, info=excluded.info", [t, JSON.stringify({gateway: 'up'})]);
    out.beat = true;
  }
  out.expired = (await d1("UPDATE njc_router_box_jobs SET status='expired', request=NULL, done_at=? WHERE status='queued' AND at<?", [t, t - MAX_AGE_S])).changes;
  const jobs = (await d1("SELECT id, peer, model, request, at FROM njc_router_box_jobs WHERE status='queued' AND at>=? ORDER BY at LIMIT ?", [t - MAX_AGE_S, PARALLEL])).results;
  await Promise.all(jobs.map(async job => {
    if ((await d1("UPDATE njc_router_box_jobs SET status='taken', taken_at=? WHERE id=? AND status='queued'", [t, job.id])).changes !== 1) return;
    try {
      const answer = await ask(job, {key, fetcher, gateway});
      await d1("UPDATE njc_router_box_jobs SET status='done', answer=?, request=NULL, done_at=? WHERE id=? AND status='taken'", [answer, sec(Date.now()), job.id]);
      out.filled++;
    } catch (e) {
      await d1("UPDATE njc_router_box_jobs SET status='failed', why=?, request=NULL, done_at=? WHERE id=? AND status='taken'", [String(e.message).slice(0, 200), sec(Date.now()), job.id]);
      out.failed++; log(`order ${job.id} failed: ${String(e.message).slice(0, 120)}`);
    }
  }));
  return out;
}

async function main() {
  const cf = envFile('/srv/njc/private/ops/cf-wrangler.env'), an = envFile('/srv/njc/private/ops/antseed.env');
  if (!cf.CLOUDFLARE_API_TOKEN || !cf.CLOUDFLARE_ACCOUNT_ID || !an.ANTSEED_API_KEY) { console.error('router-box: the key store is locked or incomplete'); process.exit(2); }
  const d1 = d1Rest({token: cf.CLOUDFLARE_API_TOKEN, account: cf.CLOUDFLARE_ACCOUNT_ID}), key = an.ANTSEED_API_KEY;
  let lastBeat = 0;
  for (;;) {
    const now = Date.now(), beat = now - lastBeat >= BEAT_MS;
    try { const r = await tick({d1, key, now, beat, log: m => console.log(new Date().toISOString(), m)}); if (r.beat) lastBeat = now;
      if (r.filled || r.failed || r.expired) console.log(new Date().toISOString(), JSON.stringify(r)); }
    catch (e) { console.error(new Date().toISOString(), 'router-box:', String(e.message).slice(0, 200)); }
    await new Promise(r => setTimeout(r, POLL_MS));
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main();
