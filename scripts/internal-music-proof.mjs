// Operator CLI. Load the approved Cloudflare admin credentials into the environment first.
// Readback: node scripts/internal-music-proof.mjs 1
// Run once: node scripts/internal-music-proof.mjs 1 --run
import {readFile} from 'node:fs/promises';
import {INTERNAL_MUSIC_ID, INTERNAL_MUSIC_PAYER, runInternalMusic} from '../cat-music.mjs';
import {MUSIC_ORIGIN} from '../music-challenge.mjs';

const [cat, flag, ...extra] = process.argv.slice(2);
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const database = 'ff31497b-b3aa-4922-ae89-470350bc5ab6';
const request = (url, options = {}) => fetch(url,{...options,redirect:'manual',signal:AbortSignal.timeout(12000)});
async function query(sql, params = []) {
  const response = await request(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`, {
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({sql,params}),
  });
  if (!response.ok) throw Error(`D1 admin query failed (HTTP ${response.status}).`);
  const data = await response.json();
  if (!data?.success || !data.result?.[0]?.success) throw Error('D1 admin query failed. Verify the music schema and admin scope.');
  return data.result[0];
}
const db = {prepare(sql) {
  const bound = params => ({
    run: () => query(sql,params),
    first: async () => (await query(sql,params)).results[0] ?? null,
  });
  return {...bound([]),bind:(...params)=>bound(params)};
}};

try {
  if (!/^[1-9]\d{0,3}$/.test(cat ?? '') || Number(cat) > 5678 || (flag && flag !== '--run') || extra.length)
    throw Error('Supply the Cat number and optionally --run.');
  if (!token || !/^[a-f0-9]{32}$/i.test(account ?? '')) throw Error('Load the approved Cloudflare admin credentials.');
  if (flag === '--run') {
    const board = await request(MUSIC_ORIGIN + '/music/challenge?format=json');
    const ready = board.ok ? await board.json() : null;
    if (ready?.internalTracksExcluded !== true || ready?.playbackReady !== true)
      throw Error('The production music Worker is not ready for internal testing.');
    const key = (await readFile('/run/njc-private/ops/UDIO_API_KEY','utf8')).trim();
    if (!key) throw Error('The sealed music key is unavailable.');
    await runInternalMusic(cat,{db,key,fetch,now:Date.now},MUSIC_ORIGIN);
  }
  // Status GET also nudges the same deployed Worker poller used by holder orders.
  const row = await db.prepare(`SELECT cat,state,credits FROM cat_music_jobs WHERE id=? AND payer=?`)
    .bind(INTERNAL_MUSIC_ID, INTERNAL_MUSIC_PAYER).first();
  const budget = await db.prepare(`SELECT baseline_credits + (SELECT COALESCE(SUM(credits),0) FROM cat_music_jobs) AS reserved
    FROM cat_music_budget WHERE singleton=1`).first();
  if (!row) throw Error('No internal music job exists yet.');
  if (String(row.cat) !== cat) throw Error('The internal music proof belongs to a different Cat.');
  const link = MUSIC_ORIGIN + '/cat/' + row.cat + '/music/' + INTERNAL_MUSIC_ID;
  const res = await request(link);
  const status = res.ok ? await res.json() : null;
  if (status?.internal !== true) throw Error('The Worker did not confirm the internal marker.');
  let playback = null;
  if (status.track) {
    if (status.track !== link + '/audio') throw Error('The track link does not match the internal job.');
    const audio = await request(status.track,{headers:{range:'bytes=0-31'}});
    playback = {http:audio.status,contentRange:audio.headers.get('content-range'),bytes:(await audio.arrayBuffer()).byteLength};
    if (playback.http !== 206 || playback.bytes !== 32 || audio.headers.get('content-type') !== 'audio/mpeg')
      throw Error('The internal audio did not play through the production Worker.');
  }
  console.log(JSON.stringify({job:INTERNAL_MUSIC_ID,internal:true,status:status.status,
    ...(status.track ? {track:status.track,playback} : {}),counter:{reserved:budget?.reserved ?? null,limit:5000,jobCredits:row.credits}}));
} catch (error) {
  // Fetch and provider errors can carry request details. Never dump a stack or a response body.
  console.error(error?.message?.startsWith('D1 admin query failed') || error?.message?.startsWith('The ') ||
    error?.message?.startsWith('No ') || error?.message?.startsWith('Load ') || error?.message?.startsWith('Supply ') ||
    error?.message?.startsWith('Internal proof ') ? error.message : 'Internal music proof could not be checked.');
  process.exitCode = 1;
}
