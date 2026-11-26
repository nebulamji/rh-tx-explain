// Last-good copies for the slow chain replays: $JAZZ holders, top holders, burns.
// Why (11-26 22:00Z): the read proxy answered 429 "upstream busy" after ~10.7 s on some requests, so a cold replay took
// 80-150 s or failed, and every reader timed out (the sealed-calls runner at 20 s, the site's first-pick gate at 8 s).
//
// A reader gets the last good copy at once. The copy keeps its own observedAt and block and adds ageSeconds and stale
// (true once older than STALE_S). A copy older than FRESH_S starts one refresh in the background; a failed refresh keeps
// the copy and backs off. A reader waits on the replay only when there is no copy, or when the copy is older than its
// maxAgeS (top holders read burns this way, so a fresh top-holders list never carries old burns).
export const FRESH_S = 300, STALE_S = 900, BACKOFF_MS = 120_000;
export const KEY_PREFIX = 'lastgood:';

const recent = new Map(), inflight = new Map(), failedAt = new Map();
const seenAt = v => Date.parse(v?.observedAt);
const ageOf = (v, now) => Number.isFinite(seenAt(v)) ? Math.max(0, Math.round((now - seenAt(v)) / 1000)) : null;

/** The copy as served: its own observedAt and block, plus ageSeconds and stale. */
export function decorate(v, now = Date.now()) {
  const ageSeconds = ageOf(v, now);
  return {...v, ageSeconds, stale: ageSeconds == null || ageSeconds > STALE_S};
}

/** One refresh per key per isolate at a time. Writes the copy only on success. */
export function refresh({kv, name, compute, now = () => Date.now()}) {
  const key = KEY_PREFIX + name;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const v = await compute();
      recent.set(key, v); failedAt.delete(key);
      if (kv) await kv.put(key, JSON.stringify(v)).catch(() => {});
      return v;
    } catch (e) { failedAt.set(key, now()); throw e; }
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Serve the newest copy (this isolate's or KV's); refresh in the background when it is older than FRESH_S. */
export async function lastGood({kv, name, compute, waitUntil, maxAgeS = Infinity, now = () => Date.now()}) {
  const key = KEY_PREFIX + name, t = now();
  const stored = kv ? await kv.get(key, {type: 'json'}).catch(() => null) : null, mine = recent.get(key) || null;
  const best = [mine, stored].filter(Boolean).sort((a, b) => (seenAt(b) || 0) - (seenAt(a) || 0))[0] || null;
  const age = best ? ageOf(best, t) : null;
  if (!best || age == null || age > maxAgeS) return decorate(await refresh({kv, name, compute, now}), now());
  const backingOff = failedAt.has(key) && t - failedAt.get(key) < BACKOFF_MS;
  if (age > FRESH_S && !backingOff && !inflight.has(key)) waitUntil?.(refresh({kv, name, compute, now}).catch(() => {}));
  return decorate(best, t);
}

/**
 * The rpc for a replay. Block times are immutable: they come from memo first, then the public nodes, then the official
 * node for any block a public node does not have yet (or answers for the wrong block). Everything else (head, the log
 * windows, state reads at the head) goes to the official node exactly as before. used collects every block time the
 * replay asked for, so the caller can save just those as the next memo.
 */
export function blockTimesRpc({memo, used, publicBatch, officialBatch, publicTimeoutMs = 8000}) {
  const same = (a, b) => { try { return BigInt(a) === BigInt(b); } catch { return false; } };
  return async calls => {
    if (!calls.length || !calls.every(([m]) => m === 'eth_getBlockByNumber')) return officialBatch(calls);
    const out = new Array(calls.length), miss = [];
    calls.forEach(([, [h]], i) => { const ts = memo.get(h); if (ts) out[i] = {number: h, timestamp: ts}; else miss.push(i); });
    if (miss.length) {
      let timer;
      const pub = await Promise.race([publicBatch(miss.map(i => calls[i])).catch(() => null),
        new Promise(res => { timer = setTimeout(() => res(null), publicTimeoutMs); })]).finally(() => clearTimeout(timer));
      const still = [];
      miss.forEach((i, k) => { const b = pub?.[k]; if (b?.timestamp && same(b.number, calls[i][1][0])) out[i] = b; else still.push(i); });
      if (still.length) { const off = await officialBatch(still.map(i => calls[i])); still.forEach((i, k) => { out[i] = off?.[k] ?? null; }); }
    }
    calls.forEach(([, [h]], i) => { if (out[i]?.timestamp) used.set(h, out[i].timestamp); });
    return out;
  };
}

/** Test hook: forget this isolate's copies, refreshes in flight and back-offs. */
export function _reset() { recent.clear(); inflight.clear(); failedAt.clear(); }
