import {readDeadline} from './read-deadline.mjs';

export const SNAPSHOT_RESPONSE_MS = 2200;
const inFlight = new Map();

// This cache is for public observations only. Authority-bearing callers put their live scope in
// the key, and supply a validator for the read and the stored observation.
// lastKnown (optional): a durable copy of the last complete observation, kept beside the per-colo cache ({get(key) -> {value, at}
// | null, put(key, {value, at})}). A cold read that misses the response deadline answers with it as 'stale' (staleView applied,
// its age in freshness) for up to lastKnownFor, never 'pending', while the live read goes on in the background (demand 12-10,
// review-2's 35-set: a cold cat_legs answered pending, and the chat and the lab had nothing to say).
export async function readSnapshot({key, read, next, waitUntil, cachedFor = 60_000, freshFor = cachedFor, retainIncompleteFor = 0,
  deadline = Date.now() + SNAPSHOT_RESPONSE_MS, clock = Date.now, cache = globalThis.caches?.default,
  validate = () => true, complete = () => true, staleView = value => value, lastKnown = null, lastKnownFor = 0}) {
  const cacheKey = 'https://njc-public-snapshot.cache/v1/' + key, partialKey = cacheKey + '/incomplete';
  const decorate = (value, at, state) => ({...value,
    freshness: {status: state, observedAt: new Date(at).toISOString(), ageSeconds: Math.max(0, (clock() - at) / 1000)},
    ...(state === 'stale' || state === 'incomplete' ? {next} : {})});
  const pending = state => ({pending: true, freshness: {status: state, observedAt: null}, retryAfter: 10, next});
  const refresh = () => {
    let flight = inFlight.get(cacheKey);
    if (!flight) {
      flight = readDeadline(29_500, async () => {
        const value = await read();
        if (!validate(value)) throw Error('Snapshot did not match the requested scope.');
        const at = clock();
        const whole = complete(value), ttl = whole ? cachedFor : retainIncompleteFor;
        if (ttl > 0 && cache?.put) {
          await readDeadline(500, () => cache.put(whole ? cacheKey : partialKey, Response.json({value, at}, {
            headers: {'cache-control': 'public, max-age=' + Math.ceil(ttl / 1000)},
          }))).catch(() => {});
        }
        if (whole && lastKnownFor > 0 && lastKnown?.put) await readDeadline(1500, () => lastKnown.put(key, {value, at})).catch(() => {});
        return {value, at};
      }).finally(() => inFlight.delete(cacheKey));
      inFlight.set(cacheKey, flight);
    }
    waitUntil?.(flight.catch(() => {}));
    return flight;
  };

  const lookup = k => cache?.match ? readDeadline(Math.min(300, Math.max(0, deadline - Date.now())),
    async () => (await cache.match(k))?.json()).catch(() => null) : null;
  const [stored, partial] = await Promise.all([lookup(cacheKey), retainIncompleteFor ? lookup(partialKey) : null]);
  const age = clock() - stored?.at;
  if (Number.isFinite(age) && age >= 0 && age <= cachedFor && validate(stored.value) && complete(stored.value)) {
    if (age <= freshFor) return decorate(stored.value, stored.at, 'cached');
    if (waitUntil) refresh().catch(() => {});
    return decorate(staleView(stored.value), stored.at, 'stale');
  }
  const partialAge = clock() - partial?.at;
  if (Number.isFinite(partialAge) && partialAge >= 0 && partialAge < retainIncompleteFor && validate(partial.value)) {
    if (waitUntil && partialAge >= 5000) refresh().catch(() => {});
    return decorate(partial.value, partial.at, 'incomplete');
  }

  // the durable last-known copy, read beside the live attempt: used only if the live read misses the deadline or fails
  const last = lastKnownFor > 0 && lastKnown?.get ? readDeadline(Math.max(300, deadline - Date.now()), () => lastKnown.get(key)).catch(() => null) : null;
  try {
    const result = await readDeadline(Math.max(0, deadline - Date.now()), refresh);
    return decorate(result.value, result.at, complete(result.value) ? 'live' : 'incomplete');
  } catch (error) {
    if (error?.status === 400 || error?.status === 404) throw error;
    const known = await last, lastAge = clock() - known?.at;
    if (Number.isFinite(lastAge) && lastAge >= 0 && lastAge <= lastKnownFor && validate(known.value) && complete(known.value))
      return decorate(staleView(known.value), known.at, 'stale');
    return pending(error?.name === 'TimeoutError' ? 'pending' : 'unavailable');
  }
}
