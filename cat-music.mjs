import {exactAuthorizationPayment, payTxByNonce} from './texel.mjs';

const API = 'https://udioapi.pro/api/v2/';
const MODEL = 'chirp-v6-mini';
const CDN = 'tempfile.aiquickdraw.com';
const MAX_BYTES = 16 * 1024 * 1024;
const BUDGET = 5000; // 100 credits per USD, including the key's prior usage.
const GENERATION = 20; // Budget for both returned clips at 10 credits each.
const DAILY = 3;
export const INTERNAL_MUSIC_PAYER = 'internal';
export const INTERNAL_MUSIC_ID = '2bc891f7-8e07-41a0-905a-93a186bd3f48';
const budgetAllows = `SELECT 1 FROM cat_music_budget WHERE singleton=1
  AND baseline_credits + (SELECT COALESCE(SUM(credits),0) FROM cat_music_jobs) + ? <= ?`;
const LIMIT_REACHED = 'Music has reached its total spending limit.';
const DAILY_REACHED = 'This Cat has made all the music it can today. Try again tomorrow.';
const publicHolder = (owner, deps) => owner.toLowerCase() !== deps.payTo.toLowerCase() && !deps.isHouse?.(owner);
const cityDay = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', dateStyle: 'short'});
const QUOTE_MS = 5 * 60_000;
export const MUSIC_PRICE = 250_000; // 0.25 USDG for one saved track.
export const MUSIC_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const choices = {
  style: ['bebop', 'hard bop', 'cool jazz', 'modal jazz', 'jazz blues'],
  feel: ['swing', 'straight'],
  harmony: ['ii–V–I turnarounds', 'modal vamps', 'jazz blues changes'],
  solo: ['tenor saxophone', 'alto saxophone', 'trumpet', 'piano', 'guitar', 'vibraphone', 'upright bass', 'flute', 'Rhodes', 'kalimba', 'harp'],
  voicings: ['rootless ninth and thirteenth voicings', 'quartal voicings', 'drop-2 voicings'],
};
const defaults = ['bebop', 'swing', 'ii–V–I turnarounds', 'tenor saxophone', 'rootless ninth and thirteenth voicings' ];
export const MUSIC_FIELDS = {
  key: {type: 'string', description: 'Musical key, such as F minor or Bb major.'},
  mode: {type: 'string', enum: ['Dorian', 'Mixolydian']},
  bpm: {type: 'integer', minimum: 40, maximum: 240},
  ...Object.fromEntries(Object.entries(choices).map(([key, e]) => [key, {type: 'string', enum: e}])),
};
const failure = (status, message) => Object.assign(Error(message), {status});
const enabled = deps => !!(deps.db && deps.key && deps.media && /^0x[0-9a-f]{40}$/i.test(deps.payTo || ''));
export async function musicPlaybackReady(deps) {
  if (!enabled(deps)) return false;
  try {
    await deps.media.head('cat-music/readiness');
    return true;
  } catch { return false; }
}
const checkCat = cat => {
  if (!/^[1-9]\d{0,3}$/.test(cat) || Number(cat) > 5678) throw failure(400, 'Choose a JazzCat number from 1 through 5678.');
};
export function musicPrompt(brief) {
  if (!brief || typeof brief !== 'object' || Array.isArray(brief)) throw failure(400, 'Describe the key, tempo, feel, harmony or solo you want.');
  const key = brief.key ?? 'F minor', bpm = brief.bpm ?? 84;
  if (typeof key !== 'string' || !/^[A-G][b#]? (major|minor)$/.test(key) || key.includes('\n') ||
      !Number.isInteger(bpm) || bpm < 40 || bpm > 240) throw failure(400, 'Choose a key like F minor and a tempo from 40 to 240 BPM.');
  const settings = Object.entries(choices).map(([field, values], i) => {
    const value = brief[field] ?? defaults[i];
    if (!values.includes(value)) throw failure(400, 'Describe the music using genre and instrument choices, without naming artists or songs.');
    return value;
  });
  if (Object.keys(brief).some(field => !(Object.hasOwn(MUSIC_FIELDS, field)))) throw failure(400, 'Describe the music using the provided musical choices.');
  const [style, feel, harmony, solo, voicings] = settings;
  const mode = brief.mode ?? (key.endsWith(' minor') ? 'Dorian' : 'Mixolydian');
  if (mode !== (key.endsWith(' minor') ? 'Dorian' : 'Mixolydian'))
    throw failure(400, 'Pair Dorian with a minor key or Mixolydian with a major key.');
  const progression = harmony === choices.harmony[0] && key.endsWith(' minor') ? 'iiø–V–i turnarounds' : harmony;
  return `Instrumental lo-fi jazz, inspired by ${style}. ${key}, ${bpm} BPM, ${feel} feel. ${progression} with ${voicings}. ${solo} improvises a soft solo using ${mode} and pentatonic lines. Earthy spiritual jazz with a quiet drone, upright bass, brushed drums, gentle hand percussion and warm tape with vinyl dust. No vocals.`;
}
const signingText = (cat, job, expires, owner, epoch, prompt) => [
  'New Jazz City — make one track', `JazzCat #${cat}`, `Holder: ${owner}`, `Ownership: ${epoch}`,
  `Request: ${job}`, `Expires: ${new Date(expires).toISOString()}`, 'Price: 0.25 USDG', prompt,
].join('\n');
const rowOf = (db, cat, id) => db.prepare('SELECT * FROM cat_music_jobs WHERE cat=? AND id=?').bind(cat, id).first();
const track = (row, origin) => ({
  job: row.id, status: row.state, prompt: row.prompt, ...(row.payer === INTERNAL_MUSIC_PAYER ? {internal: true} : {}), ...(row.payment ? {payment: row.payment} : {}),
  ...(row.state === 'complete' ? {track: `${origin}/cat/${row.cat}/music/${row.id}/audio`} : {}),
  next: row.payer === INTERNAL_MUSIC_PAYER ? (row.state === 'complete' ? 'Play the internal test track from its direct link.' :
    'Check the internal test from the operator CLI. No holder payment was taken.') : {
    paying: 'Payment is being checked. Check this request again before paying anything else.',
    paid: 'Your payment was recorded. Your Cat will start the track shortly.',
    sending: 'Your payment was recorded. Check this request again before paying anything else.',
    rendering: 'Your Cat is making the track. Check this request again in a minute.',
    complete: 'Play the track from your Cat’s record or find it in the Cat Music Challenge.',
    failed: 'The track could not be finished. Keep this request ID and ask New Jazz City for help with your payment.',
    unknown: 'The request needs a payment or generation check. Keep this request ID and ask New Jazz City for help before paying again.',
  }[row.state],
});
async function api(deps, path, body) {
  const response = await deps.fetch(API + path, {
    headers: {Authorization: 'Bearer ' + deps.key, Accept: 'application/json', 'User-Agent': 'NewJazzCity/1.0',
      ...(body ? {'Content-Type': 'application/json'} : {})},
    ...(body ? {method: 'POST', body: JSON.stringify(body)} : {}),
    redirect: 'manual', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw failure(503, 'The music service is unavailable. Check this request again later.');
  const data = await response.json();
  if (data?.code !== 200) throw failure(503, 'The music service is unavailable. Check this request again later.');
  return data;
}
async function baseline(deps) {
  if (await deps.db.prepare('SELECT baseline_credits FROM cat_music_budget WHERE singleton=1').first()) return;
  const used = (await api(deps, 'credits')).data?.used_credits;
  if (!Number.isSafeInteger(used) || used < 0) throw failure(503, 'The music budget could not be checked. Try again later.');
  await deps.db.prepare('INSERT OR IGNORE INTO cat_music_budget VALUES (1,?)').bind(used).run();
}

export async function musicQuote(cat, brief, deps, origin) {
  checkCat(cat);
  if (!enabled(deps)) throw failure(503, 'Music is unavailable right now. Try again later.');
  const prompt = musicPrompt(brief), {owner, epoch} = await deps.owner(cat);
  if (!publicHolder(owner, deps)) throw failure(403, 'Music payments are available to holders paying from their own wallets.');
  const job = crypto.randomUUID(), expires = deps.now() + QUOTE_MS;
  return {job, expires, prompt, brief, checkout: `${origin}/x402/cat-music/${cat}/${job}`, price: '0.25 USDG', toSign: signingText(cat, job, expires, owner, epoch, prompt),
    next: 'Ask the holder to approve this track and pay 0.25 USDG from the same wallet. The track and prompt go on the Cat’s public record and the Cat Music Challenge.'};
}

const proofOf = async signature => {
  if (typeof signature !== 'string' || signature.length > 4096) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2,'0')).join('');
};
// A public track ID allows status reads. Checkout receipt recovery requires the original approval.
const checkoutResult = (row, origin, proof) => Object.defineProperty(track(row, origin), 'receipt', {
  value: proof && proof === row.proof && row.payment
    ? row.payment_response || btoa(JSON.stringify({success:true,transaction:row.payment,network:'eip155:4663',payer:row.payer}))
    : null,
});

async function submit(deps, id, prompt) {
  // Claim only when ready to call the provider. A crash before this transition leaves the paid order recoverable.
  const claim = await deps.db.prepare("UPDATE cat_music_jobs SET state='sending',checked=?,submitted=? WHERE id=? AND state='paid'")
    .bind(deps.now(),deps.now(),id).run();
  if (!claim.meta.changes) return;
  try {
    const data = await api(deps, 'generate', {model: MODEL, gpt_description_prompt: prompt, make_instrumental: true});
    if (typeof data.workId !== 'string' || !/^[\w-]{1,100}$/.test(data.workId)) throw failure(503, 'The submitted track needs checking.');
    await deps.db.prepare("UPDATE cat_music_jobs SET state='rendering',work_id=?,checked=0 WHERE id=? AND state='sending'").bind(data.workId,id).run();
  } catch {
    // The provider may have accepted the POST. Automatic retries could buy another generation.
    await deps.db.prepare("UPDATE cat_music_jobs SET state='unknown' WHERE id=? AND state='sending'").bind(id).run();
  }
}

// CLI only. A fixed ID allows one internal proof across concurrent invocations and retries.
export async function runInternalMusic(cat, deps, origin) {
  checkCat(cat);
  const existing = await rowOf(deps.db,cat,INTERNAL_MUSIC_ID);
  if (existing) return track(existing,origin);
  await baseline(deps);
  const now = deps.now();
  const prompt = musicPrompt({style:'modal jazz',key:'F minor',bpm:76,solo:'flute',harmony:'modal vamps',voicings:'quartal voicings'});
  const reserved = await deps.db.prepare(`INSERT OR IGNORE INTO cat_music_jobs
    (id,cat,prompt,started,day,credits,proof,payer,state)
    SELECT ?,?,?,?,?,?,?,?,'paid' WHERE EXISTS (${budgetAllows})`)
    .bind(INTERNAL_MUSIC_ID,cat,prompt,now,cityDay.format(now),GENERATION,INTERNAL_MUSIC_PAYER,INTERNAL_MUSIC_PAYER,GENERATION,BUDGET).run();
  if (reserved.meta.changes) await submit(deps,INTERNAL_MUSIC_ID,prompt);
  const saved = await rowOf(deps.db,cat,INTERNAL_MUSIC_ID);
  if (!saved) throw failure(409, 'Internal proof is reserved for another Cat or the music cap is reached.');
  return track(saved,origin);
}

export async function musicOrder(cat, id, order, deps, {paying, charge, origin}) {
  checkCat(cat);
  if (id === INTERNAL_MUSIC_ID) throw failure(404, 'Use the request ID from your music quote.');
  if (typeof id !== 'string' || !MUSIC_ID.test(id)) throw failure(400, 'Use the request ID from your music quote.');
  if (!enabled(deps)) throw failure(503, 'Music is unavailable right now. Try again later.');
  const {expires, signature, brief} = order || {};
  const proof = await proofOf(signature);
  const existing = await rowOf(deps.db, cat, id);
  if (existing) {
    if (existing.state === 'paid' && proof === existing.proof) await submit(deps,id,existing.prompt).catch(() => {});
    return checkoutResult(await rowOf(deps.db, cat, id), origin, proof);
  }
  const now = deps.now();
  if (!Number.isSafeInteger(expires) || expires <= now || expires > now + QUOTE_MS ||
      !proof) throw failure(400, 'Ask for a fresh quote and approve it with the Cat holder’s wallet.');
  const {owner, epoch} = await deps.owner(cat), prompt = musicPrompt(brief);
  if (!publicHolder(owner, deps) || !await deps.signedBy(owner, signingText(cat, id, expires, owner, epoch, prompt), signature))
    throw failure(403, 'Approve this track with the Cat’s current holder wallet.');
  await baseline(deps);
  const day = cityDay.format(now);
  const budget = budgetAllows;
  const daily = 'SELECT 1 WHERE (SELECT COUNT(*) FROM cat_music_jobs WHERE cat=? AND day=? AND payer<>?) < ?';
  const quota = `SELECT 1 WHERE EXISTS (${budget}) AND EXISTS (${daily})`;
  const limits = [GENERATION, BUDGET, cat, day, INTERNAL_MUSIC_PAYER, DAILY];
  const limitError = async () => await deps.db.prepare(budget).bind(GENERATION,BUDGET).first()
    ? failure(429, DAILY_REACHED) : failure(429, LIMIT_REACHED);
  if (!paying) {
    if (!await deps.db.prepare(quota).bind(...limits).first()) throw await limitError();
    return charge({owner, epoch});
  }
  // D1 serializes this statement across requests. Paying, failed and uncertain sends all count until
  // we know no charge was attempted or definitively refused before settlement.
  const reservation = await deps.db.prepare(`INSERT OR IGNORE INTO cat_music_jobs (id,cat,prompt,started,day,credits,proof,payer,state)
    SELECT ?,?,?,?,?,?,?,?,'paying' WHERE EXISTS (${quota})`).bind(id,cat,prompt,now,day,GENERATION,proof,owner,...limits).run();
  if (!reservation.meta.changes) {
    const row = await rowOf(deps.db, cat, id);
    if (row) return checkoutResult(row, origin, proof);
    throw await limitError();
  }
  const current = await deps.owner(cat).catch(() => null);
  if (!current || current.owner !== owner || String(current.epoch) !== String(epoch)) {
    await deps.db.prepare('DELETE FROM cat_music_jobs WHERE id=?').bind(id).run();
    throw failure(409, 'The Cat’s holder could not be rechecked. No payment was taken. Ask for a new quote.');
  }
  try {
    const payment = await charge({owner, epoch});
    if (payment instanceof Response) {
      await deps.db.prepare('DELETE FROM cat_music_jobs WHERE id=?').bind(id).run();
      return payment;
    }
    if (!payment?.tx) throw failure(503, 'The payment needs checking.');
    await deps.db.prepare("UPDATE cat_music_jobs SET state='paid', payment=?, payment_response=? WHERE id=? AND state='paying'")
      .bind(payment.tx,payment.receipt ?? null,id).run();
  } catch {
    await deps.db.prepare("UPDATE cat_music_jobs SET state='unknown' WHERE id=? AND state='paying'").bind(id).run();
  }
  await submit(deps,id,prompt).catch(() => {}); // Cron will resume a settled order if this invocation stops before the claim.
  return checkoutResult(await rowOf(deps.db, cat, id), origin, proof);
}

async function saveAudio(deps, row, source) {
  const url = URL.parse(source);
  if (!url || url.protocol !== 'https:' || url.host !== CDN || url.username || url.password) return false;
  const response = await deps.fetch(url.href, {redirect: 'manual', signal: AbortSignal.timeout(20_000)});
  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim();
  const declared = response.headers.get('content-length');
  const length = declared === null ? null : Number(declared);
  if (!response.ok || !['audio/mpeg', 'audio/mp3'].includes(contentType) ||
      (length !== null && (!Number.isSafeInteger(length) || length <= 0 || length > MAX_BYTES))) {
    await response.body?.cancel().catch(() => {});
    return false;
  }
  const reader = response.body?.getReader();
  if (!reader) return false;
  const chunks = [];
  let count = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      count += value.length;
      if (count > (length ?? MAX_BYTES)) return false;
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (!count || (length !== null && count !== length)) return false;
  await deps.media.put('cat-music/' + row.id, new Blob(chunks), {
    onlyIf: new Headers({'if-none-match': '*'}), httpMetadata: {contentType: 'audio/mpeg'},
  });
  return true;
}

async function poll(deps, row) {
  const now = deps.now();
  const claim = await deps.db.prepare("UPDATE cat_music_jobs SET checked=? WHERE id=? AND state='rendering' AND checked<=?")
    .bind(now,row.id,now-90_000).run();
  if (!claim.meta.changes) return;
  const markComplete = async () => {
    const result = await deps.db.prepare("UPDATE cat_music_jobs SET state='complete' WHERE id=? AND state='rendering'").bind(row.id).run();
    if (result.meta.changes) await deps.invalidate(row.cat);
  };
  // A previous invocation may have stored the immutable object just before it stopped.
  if (await deps.media.head('cat-music/' + row.id)) {
    await markComplete();
    return;
  }
  if (now - (row.submitted ?? row.started) > 24 * 3600_000) {
    await deps.db.prepare("UPDATE cat_music_jobs SET state='failed' WHERE id=? AND state='rendering'").bind(row.id).run();
    return;
  }
  const raw = (await api(deps, 'feed?workId=' + encodeURIComponent(row.work_id))).data?.response_data;
  const clips = Array.isArray(raw) ? raw : [];
  const complete = clips.filter(c => c?.status === 'complete' && c.model_name === MODEL && typeof c.audio_url === 'string');
  for (const clip of complete.slice(0, 2)) {
    if (!await saveAudio(deps, row, clip.audio_url).catch(() => false)) continue;
    await markComplete();
    return;
  }
  if (clips.length && clips.every(c => String(c?.status).toLowerCase() === 'failed')) {
    await deps.db.prepare("UPDATE cat_music_jobs SET state='failed' WHERE id=? AND state='rendering'").bind(row.id).run();
  }
}

export async function musicStatus(cat, id, deps, origin, ctx) {
  checkCat(cat);
  if (typeof id !== 'string' || !MUSIC_ID.test(id)) throw failure(400, 'Use the request ID from your music quote.');
  const row = await rowOf(deps.db, cat, id);
  if (!row) throw failure(404, 'This Cat has no track request with that ID.');
  if (row.state === 'rendering' && enabled(deps)) ctx?.waitUntil(poll(deps, row).catch(() => {}));
  return track(row, origin);
}

async function reconcileMusicPayments(deps) {
  if (!deps.rpc) return;
  const {results} = await deps.db.prepare(`SELECT * FROM cat_music_jobs WHERE state='unknown' AND payment IS NULL
    AND auth_nonce IS NOT NULL AND scan_block IS NOT NULL ORDER BY payment_checked LIMIT 3`).all();
  if (!results.length) return;
  const [head] = await deps.rpc([['eth_getBlockByNumber', ['finalized', false]]]);
  const finalized = Number.parseInt(head?.number,16), finalizedTime = Number.parseInt(head?.timestamp,16);
  if (!Number.isSafeInteger(finalized)) return;
  for (const row of results) {
    if (row.scan_block > finalized) continue;
    const end = Math.min(finalized,row.scan_block + 9_999);
    const checked = deps.now();
    await deps.db.prepare("UPDATE cat_music_jobs SET payment_checked=? WHERE id=? AND state='unknown'").bind(checked,row.id).run();
    try {
      const block = n => '0x' + n.toString(16);
      const tx = await payTxByNonce(row.payer,row.auth_nonce,deps.rpc,{fromBlock:block(row.scan_block),toBlock:block(end)});
      if (!tx) {
        if (end === finalized && Number.isSafeInteger(finalizedTime) && row.auth_expires && finalizedTime >= row.auth_expires) {
          // The whole authorization window is finalized and contains no payment; return both reservations.
          await deps.db.prepare(`DELETE FROM cat_music_jobs WHERE id=? AND state='unknown' AND payment IS NULL
            AND EXISTS (SELECT 1 FROM x402_claims WHERE id=? AND path=? AND tx IS NULL)`)
            .bind(row.id,row.claim_id,'/x402/cat-music/' + row.cat + '/' + row.id).run();
        } else {
          await deps.db.prepare("UPDATE cat_music_jobs SET scan_block=MAX(scan_block,?) WHERE id=? AND state='unknown'").bind(end+1,row.id).run();
        }
      } else if (await exactAuthorizationPayment(tx,{payer:row.payer,to:row.auth_recipient,amount:MUSIC_PRICE,nonce:row.auth_nonce},deps.rpc)) {
        // Link the chain proof to the same payment claim. Never start settlement a second time.
        const path = '/x402/cat-music/' + row.cat + '/' + row.id;
        await deps.db.prepare("UPDATE x402_claims SET tx=? WHERE id=? AND path=? AND tx IS NULL").bind(tx,row.claim_id,path).run();
        await deps.db.prepare(`UPDATE cat_music_jobs SET state='paid',payment=? WHERE id=? AND state='unknown' AND payment IS NULL
          AND EXISTS (SELECT 1 FROM x402_claims WHERE id=? AND path=? AND tx=?)`).bind(tx,row.id,row.claim_id,path,tx).run();
      }
    } catch { /* Leave this range for a later round when the chain answers. */ }
  }
}

export async function finishMusic(deps) {
  if (!enabled(deps)) return;
  // If the checkout stopped after settlement, recover from its exact, already-settled payment claim.
  try {
    await deps.db.prepare(`WITH settled AS (
      SELECT job.id, claim.tx FROM cat_music_jobs AS job JOIN x402_claims AS claim ON claim.id=job.claim_id
      WHERE job.state IN ('paying','unknown') AND job.payment IS NULL AND job.started<?
        AND claim.path='/x402/cat-music/' || job.cat || '/' || job.id
        AND length(claim.tx)=66 AND substr(claim.tx,1,2)='0x'
    ) UPDATE cat_music_jobs SET state='paid',payment=(SELECT tx FROM settled WHERE settled.id=cat_music_jobs.id)
      WHERE id IN (SELECT id FROM settled)`).bind(deps.now() - 600_000).run();
  } catch {
    // The shared claim table is created on the first payment. No pending claims exist before then.
  }
  // Settlement starts only after claim linking succeeds, so a stale unlinked order never reached it.
  await deps.db.prepare(`DELETE FROM cat_music_jobs WHERE state IN ('paying','unknown')
    AND claim_id IS NULL AND payment IS NULL AND payer<>? AND started<?`).bind(INTERNAL_MUSIC_PAYER,deps.now()-600_000).run();
  await deps.db.prepare(`UPDATE cat_music_jobs SET state='unknown'
    WHERE (state='paying' AND started<?) OR (state='sending' AND checked<?)`)
    .bind(deps.now() - 600_000,deps.now() - 600_000).run();
  await reconcileMusicPayments(deps).catch(() => {});
  const ready = await deps.db.prepare("SELECT id,prompt FROM cat_music_jobs WHERE state='paid' ORDER BY started LIMIT 5").all();
  for (const row of ready.results) await submit(deps,row.id,row.prompt).catch(() => {});
  const {results} = await deps.db.prepare("SELECT * FROM cat_music_jobs WHERE state='rendering' ORDER BY checked,started LIMIT 5").all();
  for (const row of results) await poll(deps, row).catch(() => {});
}

export async function musicRecord(db, cat, origin) {
  if (!db) return [];
  // The lifetime budget bounds this list to at most 250 tracks, even if one Cat uses it all.
  const {results} = await db.prepare("SELECT * FROM cat_music_jobs WHERE cat=? AND state='complete' AND payer<>? ORDER BY started DESC,id").bind(cat,INTERNAL_MUSIC_PAYER).all();
  return results.map(row => track(row,origin));
}

function byteRange(value, size) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!parts || (!parts[1] && !parts[2])) return null;
  const offset = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1;
  if (!Number.isSafeInteger(offset) || offset > end || offset >= size) return null;
  return {offset, length: end - offset + 1};
}
export async function musicAudio(cat, id, deps, rangeHeader = null) {
  checkCat(cat);
  if (!MUSIC_ID.test(id) || (await rowOf(deps.db, cat, id))?.state !== 'complete') return new Response('Track not found', {status:404});
  const key = 'cat-music/' + id;
  const unavailable = () => new Response('This track is unavailable. Try again later.', {status:503});
  const headers = {'content-type':'audio/mpeg','x-content-type-options':'nosniff','cache-control':'public, max-age=86400','accept-ranges':'bytes'};
  if (rangeHeader) {
    const object = await deps.media.head(key);
    if (!object) return unavailable();
    const range = byteRange(rangeHeader, object.size);
    if (!range) return new Response(null, {status:416, headers:{'content-range': 'bytes */' + object.size, 'accept-ranges':'bytes'}});
    const audio = await deps.media.get(key, {range});
    if (!audio) return unavailable();
    const {offset,length} = range;
    return new Response(audio.body, {status:206, headers:{...headers, 'content-length':String(length),
      'content-range': `bytes ${offset}-${offset + length - 1}/${object.size}`}});
  }
  const audio = await deps.media.get(key);
  if (!audio) return unavailable();
  return new Response(audio.body, {headers:{...headers, 'content-length':String(audio.size)}});
}
