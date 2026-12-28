// Paid-path lab (P0 12-28, tg/drafts/build-tickets/P0-paid-checks-must-finish.md). On the lab Worker only, a signed City check
// runs end to end with its settlement stubbed and a throwaway payer treated as funded, and every phase and outbound call is
// timed into an x-lab-trace header. Two locks, both needed: the lab var (LAB_PAID=on) and the lab hostname. Production carries
// neither, and a production hostname refuses the lab even with the var set (paid-lab.test.mjs).
export const LAB_HOST = 'njc-tx-explain-lab.departmentofjazz.workers.dev';
export const labOn = (env, url) => env?.LAB_PAID === 'on' && url?.hostname === LAB_HOST;

let trace = null, isolate = null, wrapped = false, served = 0;
export const labTrace = () => trace;
export const labCold = () => !!trace?.cold;
// x-lab-deadline-ms: a lab run's own paid-check deadline (1-30 s), to measure how long a read needs to complete.
export const labDeadlineMs = () => trace?.deadline || 0;
// x-lab-fresh: 1: a lab run that ignores the shared history store, to time a wallet's first read.
export const labFresh = () => !!trace?.fresh;
export const labMark = name => { if (trace) trace.phases.push([name, Date.now() - trace.t0]); };

// Hostnames only: a keyed node's path holds its key, so no path is ever recorded.
const hostOf = input => { try { const h = new URL(String(input?.url || input)).hostname; return h === 'rpc.artofficial.computer' ? 'relay' : h; } catch { return '?'; } };
function callsOf(init) {
  try {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null, list = Array.isArray(body) ? body : body ? [body] : [];
    const n = {};
    let span = 0;
    for (const c of list) {
      n[c.method] = (n[c.method] || 0) + 1;
      const f = c.method === 'eth_getLogs' && c.params?.[0];
      if (f && /^0x/.test(f.fromBlock || '') && /^0x/.test(f.toBlock || '')) span = Math.max(span, Number(BigInt(f.toBlock) - BigInt(f.fromBlock)));
    }
    return {m: Object.entries(n).map(([k, v]) => v > 1 ? k + 'x' + v : k).join(','), ...(span ? {span} : {})};
  } catch { return {m: 'GET'}; }
}

export function labStart(req, url) {
  isolate ??= Math.random().toString(36).slice(2, 10);
  served++;
  trace = {isolate, served, colo: req.cf?.colo || null, ray: req.headers.get('cf-ray'), path: url.pathname, t0: Date.now(),
    cold: req.headers.get('x-lab-cold') === '1', fresh: req.headers.get('x-lab-fresh') === '1', deadline: Math.min(30000, Math.max(0, Number(req.headers.get('x-lab-deadline-ms')) || 0)) || 0, phases: [], calls: []};
  if (!wrapped) {
    wrapped = true;
    const real = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const t = trace, at = Date.now(), entry = {host: hostOf(input), ...callsOf(init), at: t ? at - t.t0 : 0};
      try {
        const r = await real(input, init);
        // The body is read here so the time includes it; the caller gets the same bytes.
        const buf = await r.arrayBuffer();
        entry.s = r.status;
        if (buf.byteLength < 400_000) { try { const j = JSON.parse(new TextDecoder().decode(buf)); const e = (Array.isArray(j) ? j : [j]).filter(x => x?.error).length; if (e) entry.rpcErr = e; } catch {} }
        entry.kb = Math.round(buf.byteLength / 102.4) / 10;
        return new Response(buf, {status: r.status, statusText: r.statusText, headers: r.headers});
      } catch (e) { entry.s = 'err:' + (e?.name || 'Error'); throw e; }
      finally { entry.ms = Date.now() - at; if (t && t.calls.length < 150) t.calls.push(entry); }
    };
  }
  return trace;
}

// The response with the trace attached, then the trace cleared.
export function labFinish(res) {
  const t = trace; trace = null;
  if (!t) return res;
  t.total = Date.now() - t.t0;
  const out = new Response(res.body, res);
  out.headers.set('x-lab-trace', btoa(JSON.stringify(t)));
  out.headers.set('access-control-expose-headers', [res.headers.get('access-control-expose-headers'), 'x-lab-trace'].filter(Boolean).join(', '));
  return out;
}

// The lab's payer is a throwaway key with no USDG: the balance read still runs (and is timed), and reads as funded.
export function labFunded(calls, results, payer) {
  const want = '0x70a08231' + String(payer || '').toLowerCase().slice(2).padStart(64, '0');
  return results.map((r, i) => calls[i]?.[0] === 'eth_call' && String(calls[i][1]?.[0]?.data).toLowerCase() === want
    ? '0x' + (10n ** 12n).toString(16).padStart(64, '0') : r);
}
