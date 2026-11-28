import {readDeadline} from './read-deadline.mjs';

export const SNAPSHOT_RESPONSE_MS = 2200;
const inFlight = new Map();

// This cache is for public observations only. Authority-bearing callers put their live scope in
// the key, and supply a validator for the read and the stored observation.
export async function readSnapshot({key, read, next, waitUntil, cachedFor = 60_000, freshFor = cachedFor, retainIncompleteFor = 0,
  deadline = Date.now() + SNAPSHOT_RESPONSE_MS, clock = Date.now, cache = globalThis.caches?.default,
  validate = () => true, complete = () => true, staleView = value => value}) {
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

  try {
    const result = await readDeadline(Math.max(0, deadline - Date.now()), refresh);
    return decorate(result.value, result.at, complete(result.value) ? 'live' : 'incomplete');
  } catch (error) {
    if (error?.status === 400 || error?.status === 404) throw error;
    return pending(error?.name === 'TimeoutError' ? 'pending' : 'unavailable');
  }
}
