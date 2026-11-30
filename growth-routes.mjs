import {ownCatPiece} from './growth-piece.mjs';
import {contestEffort} from './growth-contest.mjs';
import {catInvites, normalizeEffort, scoreSeason, enrollEntrant, fileEffort, issueInvite, readSeason, recordConnection, resolveInvite, revokeInvite, SEASON, shareMessage} from './growth-loop.mjs';

const HEADERS = {'content-type':'application/json; charset=utf-8', 'cache-control':'private, no-store',
  'referrer-policy':'no-referrer', 'x-content-type-options':'nosniff'};
const json = (body, status = 200) => new Response(JSON.stringify(body), {status, headers:HEADERS});
const CITY = 'https://newjazzcity.pages.dev';
const bad = (status, message) => Object.assign(new Error(message), {status});

async function bodyOf(req) {
  if (!req.body) throw bad(400, 'Send JSON.');
  const chunks = [];
  const reader = req.body.getReader();
  let size = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) {
      await reader.cancel().catch(() => {});
      throw bad(413, 'This receipt is too large.');
    }
    chunks.push(value);
  }
  const decoder = new TextDecoder();
  const text = chunks.map(chunk => decoder.decode(chunk, {stream:true})).join('') + decoder.decode();
  try {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw bad(400, 'Send a JSON object.');
}

const trusted = async (req, token) => {
  if (typeof token !== 'string' || token.length < 32) return false;
  const encoder = new TextEncoder();
  const sum = s => crypto.subtle.digest('SHA-256', encoder.encode(s));
  const [a,b] = await Promise.all([sum(req.headers.get('authorization') || ''), sum('Bearer ' + token)]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i=0; i<x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
};

const SHARE_PATHS = new Set(['/growth/share','/growth/resolve','/growth/revoke','/growth/connection']);
const EFFORT_LANES = ['piece','remix','invite','wear','contest','raid'];
const activeLanes = env => EFFORT_LANES.filter(lane => String(env.GROWTH_LANES || '').split(',').map(x=>x.trim()).includes(lane)
  && (lane !== 'invite' || env.GROWTH_SHARE === '1'));

const LAUNCH_PENDING = 'Season 1 starts with the launch post.';
async function launchState(env) {
  const db = env.QDB?.withSession?.('first-primary') || env.QDB;
  const value = (await db.prepare('SELECT opens_at FROM growth_season_launch WHERE season=1').bind().first())?.opens_at;
  const at = Number.isSafeInteger(value) ? value : NaN;
  if (value != null && !(at >= Date.parse('2026-11-30T05:00:00Z') && at < Date.parse(SEASON.closesAt)))
    throw bad(503,'The Season 1 launch marker is invalid.');
  const open = Number.isSafeInteger(at) && Date.now() >= at;
  return {open, at, season:{...SEASON, opensAt:open ? new Date(at).toISOString() : null,
    ...(open ? {} : {status:'pending', message:LAUNCH_PENDING})}};
}

export async function growthRoute(req, env, deps) {
  const url = new URL(req.url);
  const boardOnly = env.GROWTH_BOARD_ONLY === '1';
  const feed = url.pathname === '/growth/season/1/feed';
  const seasonRead = req.method === 'GET' && (url.pathname === '/growth/season/1' || feed);
  const canary = env.GROWTH_CANARY === '1' && url.pathname === '/growth/canary';
  if (boardOnly && !canary && !seasonRead) {
    return json({error:'Not found.'}, 404);
  }
  if (!boardOnly && env.GROWTH_LOOP !== '1' && !canary) {
    return json({error:'Not found.'}, 404);
  }
  if (SHARE_PATHS.has(url.pathname) && env.GROWTH_SHARE !== '1') return json({error:'Not found.'},404);
  const db = env.QDB;
  const cors = res => {
    if (req.headers.get('origin') === CITY) {
      res.headers.set('access-control-allow-origin', CITY);
      res.headers.set('vary', 'Origin');
    }
    return res;
  };
  return cors(await dispatch().catch(e => json({error:e.status ? e.message : 'Growth receipts are unavailable. Try again.'}, e.status || 503)));

  async function dispatch() {
    if (seasonRead) {
      const launch = await launchState(env);
      if (!launch.open) return json({season:launch.season, activeLanes:[], next:null,
        ...(feed ? {receipts:[]} : {entries:[],decisions:[]})});
      const offset = Number(url.searchParams.get('offset') || 0);
      if (!Number.isSafeInteger(offset) || offset < 0) return json({error:'Use a whole nonnegative offset.'}, 400);
      const lanes = activeLanes(env).filter(lane => !boardOnly || lane !== 'invite');
      let rows = [], contestPending = false;
      if (lanes.includes('contest')) {
        try { rows = await contestEffort(db,env.GROWTH_ENTRANT_KEY,Date.now(),{opensAt:launch.at}); }
        catch (error) {
          if (!/no such table: (?:main\.)?(?:contest_entries|njc_texel_works)\b/i.test(error?.message || '')) throw error;
          contestPending = true;
        }
      }
      const available = contestPending ? lanes.filter(lane => lane !== 'contest') : lanes;
      const score = await readSeason(db, offset, rows, {feed, lanes:boardOnly ? available : null, season:launch.season});
      const state = {activeLanes:available, ...(contestPending ? {unavailableLanes:['contest']} : {})};
      if (feed) return json({season:score.season, receipts:score.decisions, next:score.next, ...state});
      return json({...score, ...state});
    }
    if (req.method === 'OPTIONS' && ['/growth/share','/growth/resolve','/growth/revoke'].includes(url.pathname) && req.headers.get('origin') === CITY) {
      return new Response(null, {status:204, headers:{...HEADERS,'access-control-allow-methods':'POST', 'access-control-allow-headers':'content-type'}});
    }
    if (req.method !== 'POST') return json({error:'Not found.'}, 404);
    if (url.pathname === '/growth/share') {
      const data = await bodyOf(req);
      if (!data.signature) {
        if (!Number.isInteger(data.cat) || data.cat < 1 || data.cat > 5678 || typeof data.receipt !== 'string'
          || !/^[a-z0-9:_-]{1,120}$/.test(data.receipt) || typeof data.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(data.nonce)) throw bad(400, 'Choose a Cat receipt and request a signing message.');
        const {epoch} = await deps.controlOf(data.cat);
        const at = Date.now();
        return json({at, epoch, message:shareMessage({...data, at, epoch})});
      }
      return json(await issueInvite(db, data, deps));
    }
    if (url.pathname === '/growth/revoke') return json(await revokeInvite(db, await bodyOf(req), deps));
    if (url.pathname === '/growth/resolve') {
      const data = await bodyOf(req);
      const invite = await resolveInvite(db, data.code);
      return invite ? json(invite) : json({error:'Invite unavailable.'}, 404);
    }
    if (url.pathname === '/growth/connection') {
      if (!await trusted(req, env.GROWTH_CONNECTOR_SECRET)) return json({error:'Not found.'}, 404);
      const body = await bodyOf(req);
      return json(await recordConnection(db, activeLanes(env).includes('invite') ? body : {...body,handoff:null}));
    }
    if (!await trusted(req, env.GROWTH_SCORER_SECRET)) return json({error:'Not found.'}, 404);
    if (url.pathname === '/growth/canary') {
      if (env.GROWTH_CANARY !== '1') return json({error:'Not found.'},404);
      const body = await bodyOf(req);
      if (typeof body.entrant !== 'string' || !/^[0-9a-f]{64}$/.test(body.entrant)) return json({error:'Expected a private canary identifier.'},400);
      const row = await db.prepare('SELECT verified_at FROM growth_season_canaries WHERE id=?').bind(body.entrant).first();
      if (!row) return json({error:'Verified canary enrollment is missing.'},409);
      if (!activeLanes(env).includes(body.lane)) return json({error:'This effort lane is not open yet.'},409);
      if (body.lane === 'invite') return json({error:'Invite proof requires its actual first-connect receipt.'},409);
      // Keep source timestamps and lane checks. Only the future season boundary is relaxed for this private dry run.
      const event = normalizeEffort(body, Date.now(), {allowBeforeOpen:true});
      const result = scoreSeason([event]).decisions[0];
      return json({verifiedCanary:true, dryRun:true, lane:result.lane, points:result.points});
    }
    if (url.pathname === '/growth/enroll') return json(await enrollEntrant(db, await bodyOf(req)));
    if (url.pathname === '/growth/effort') {
      const launch = await launchState(env);
      if (!launch.open) return json({error:LAUNCH_PENDING},409);
      const body = await bodyOf(req);
      if (!activeLanes(env).includes(body.lane)) return json({error:'This effort lane is not open yet.'},409);
      if (body.lane === 'contest') return json({error:'Contest points come from the verified City contest record.'},409);
      const effort = ['piece','remix'].includes(body.lane) ? await ownCatPiece(db, env.GROWTH_ENTRANT_KEY, body, deps, launch.at) : body;
      return json(await fileEffort(db, effort, Date.now(), {opensAt:launch.at}));
    }
    return json({error:'Not found.'}, 404);
  }
}

// A connector service authenticates its already-verified completion. Plain MCP clients
// can carry the invite alias but cannot claim credit by initializing or writing metadata.
export async function acceptConnectorCompletion(req, message, url, env) {
  if (env.GROWTH_BOARD_ONLY === '1' || env.GROWTH_LOOP !== '1' || env.GROWTH_SHARE !== '1' || message.method !== 'initialize') return null;
  const handoff = url.searchParams.get('join');
  const event = message.params?._meta?.['newjazzcity/verified-connection'];
  if (!event || typeof event !== 'object' || !await trusted(req, env.GROWTH_CONNECTOR_SECRET)) return null;
  if (handoff !== null && (url.searchParams.getAll('join').length !== 1 || !/^[a-f0-9]{32}$/.test(handoff))) {
    throw bad(400, 'The invite handoff is invalid.');
  }
  return recordConnection(env.QDB, {...event, handoff:activeLanes(env).includes('invite') ? handoff : null});
}

export async function growthRecord(env, cat) {
  if (env.GROWTH_BOARD_ONLY === '1' || env.GROWTH_LOOP !== '1' || env.GROWTH_SHARE !== '1') return {};
  const [invites, calls] = await Promise.allSettled([
    catInvites(env.QDB, cat),
    env.QDB.prepare('SELECT n FROM njc_callouts WHERE cat=? AND scored_at IS NOT NULL ORDER BY n DESC LIMIT 50').bind(cat).all(),
  ]);
  return {
    ...(invites.status === 'fulfilled' ? {invites:invites.value} : {invitesUnavailable:'Invite credits could not be read. Try again.'}),
    scoredReceiptShares: calls.status === 'fulfilled' ? (calls.value.results || []).map(row => shareTarget(cat,'call:'+row.n)) : [],
  };
}

function shareableReceipts(record) {
  const rows = (value, kind, prefix, key, check) => Array.isArray(value)
    ? value.filter(row => row && check(row)).map(row => ({receipt:prefix + row[key], kind}))
    : [];
  return [
    ...rows(record.cityJobs?.receipts, 'paid-job', 'job:', 'job', row => row.releaseTx),
    ...rows(record.cityJobs?.customerZero?.receipts, 'paid-job', 'job:', 'job', row => row.releaseTx),
    ...rows(record.music, 'track', 'track:', 'job', row => !row.internal && row.status === 'complete' && row.track),
    ...rows(record.works?.pieces, 'piece', 'piece:', 'job', row => row.status === 'proven' && row.proof?.id),
    ...rows(record.walletActions?.actions, 'public-record', 'action:', 'tx', row => row.verified && row.tx),
  ].filter(({receipt}) => /^[a-z0-9:_-]{1,120}$/.test(receipt) && !receipt.endsWith(':undefined'));
}

export function publicReceipt(record, receipt) {
  const row = shareableReceipts(record).find(item => item.receipt === receipt);
  return row ? {kind:row.kind} : null;
}

function shareTarget(cat, receipt) {
  return {receipt, share: CITY + '/guide/share/?cat=' + cat + '&receipt=' + encodeURIComponent(receipt)};
}

export function receiptShares(record, cat) {
  return [...new Set(shareableReceipts(record).map(row => row.receipt))].map(receipt => shareTarget(cat,receipt));
}
