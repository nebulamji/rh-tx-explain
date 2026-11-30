import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {dirname, join} from 'node:path';
import {createHash} from 'node:crypto';
import {readX} from './read-x.mjs';

const ROOT = 'https://njc-tx-explain.departmentofjazz.workers.dev';
const CITY = 'https://newjazzcity.pages.dev';
const JOB = /^piece:(tx_[a-f0-9]{24})$/;
const MUSIC = /^track:([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const CAT = /^[1-9]\d{0,3}$/;
const XID = /^\d{1,25}$/;
const text = new TextEncoder();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export async function stampedReferences(path, {decode, fingerprint}) {
  if (!path) return [];
  const data = JSON.parse(await readFile(path,'utf8'));
  if (!Array.isArray(data) || data.length > 1000) throw Error('Invalid approved stamp manifest.');
  const refs = [];
  for (const image of data) {
    if (!/^[a-z0-9_-]+\.png$/i.test(image.file) || !/^[a-f0-9]{64}$/.test(image.stampedSha256))
      throw Error('Invalid approved stamp digest.');
    const bytes = await readFile(join(dirname(path),image.file));
    if (sha(bytes) !== image.stampedSha256) throw Error('Approved stamp file changed.');
    const rgb = decode(bytes);
    for (const circle of [false,true]) for (const zoom of [1,1.12]) refs.push({circle,value:fingerprint(rgb,{circle,zoom})});
  }
  return refs;
}

export async function entrantFor(key, author) {
  if (!XID.test(author) || typeof key !== 'string' || key.length < 32) throw Error('Missing verified author or scorer configuration.');
  const hmac = await crypto.subtle.importKey('raw',text.encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return Buffer.from(await crypto.subtle.sign('HMAC',hmac,text.encode('njc-growth-x-v1\n'+author))).toString('hex');
}

function linksPiece(url, cat, receipt, job, track) {
  try {
    const u = new URL(url);
    if (u.username || u.password) return false;
    return (track && u.origin === ROOT && u.pathname === '/cat/' + cat + '/music/' + track + '/audio') ||
      (job && u.origin === ROOT && u.pathname === '/cat/' + cat + '/texel' && u.searchParams.get('read') === job) ||
      (u.origin === CITY && u.pathname === '/guide/share/' && u.searchParams.get('cat') === String(cat) &&
        u.searchParams.get('receipt') === receipt);
  } catch { return false; }
}
function linksPost(url, id) {
  try {
    const u = new URL(url);
    return !u.username && !u.password && ['https://x.com','https://twitter.com'].includes(u.origin) &&
      u.pathname.split('/').at(-2) === 'status' && u.pathname.split('/').at(-1) === id;
  } catch { return false; }
}

export async function artEvidence({cat, receipt, post, sourceReceipt, sourcePost, linkedAuthor}, {key, reader = readX} = {}) {
  const job = JOB.exec(receipt || '')?.[1];
  const track = MUSIC.exec(receipt || '')?.[1];
  if (!(job || track) || !CAT.test(String(cat)) || Number(cat) > 5678 || !XID.test(post)) throw Error('Expected Cat number, piece receipt and X post ID.');
  const observed = await reader('post', post);
  const recordLink = observed.links?.some(url => linksPiece(url,cat,receipt,job,track));
  const orbioPointer = typeof linkedAuthor === 'string' && XID.test(linkedAuthor) &&
    observed.media === true && observed.text?.split(/\s+/).includes(receipt);
  if (observed.id !== post || (!recordLink && !orbioPointer))
    throw Error('The X post does not link this exact Cat piece.');
  if (sourceReceipt && (!(JOB.test(sourceReceipt) || MUSIC.test(sourceReceipt)) || !XID.test(sourcePost) || !(observed.quote === sourcePost || observed.replyTo === sourcePost || observed.links?.some(url => linksPost(url,sourcePost)))))
    throw Error('The remix post does not link the original X post.');
  const entrant = await entrantFor(key,linkedAuthor ?? observed.author);
  return {lane:sourceReceipt ? 'remix' : 'piece', entrant, cat:Number(cat), receipt, at:observed.at,
    eligible:true, reason:'Verified Cat art.', post:{id:post,author:observed.author,text:observed.text,at:observed.at,receipt,
      ...(linkedAuthor ? {orbio:true,linkedAuthor} : {}),
      ...(sourceReceipt ? {sourceReceipt,sourcePost} : {})}};
}

export async function fileScore(payload, credential, fetcher = (...a)=>globalThis.fetch(...a)) {
  if (typeof credential !== 'string' || credential.length < 32) throw Error('The approved scorer credential is unavailable.');
  const response = await fetcher(ROOT + '/growth/effort', {method:'POST',redirect:'manual',signal:AbortSignal.timeout(9000),
    headers:{authorization:'Bearer ' + credential,'content-type':'application/json'},body:JSON.stringify(payload)});
  if (!response.ok) throw Error('The Worker did not accept the score (HTTP ' + response.status + ').');
  return (await response.json()).recorded === true;
}

const TZ = 'America/New_York';
const timeParts = at => Object.fromEntries(new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',hourCycle:'h23',timeZone:TZ}).formatToParts(at).map(x=>[x.type,x.value]));
export async function wearDay({db, roster, catOf, match, reader = readX, key, file, now = Date.now, preview = false}) {
  const start = now(), local = timeParts(start), day = [local.year,local.month,local.day].join('-');
  // All of this season is on Eastern Standard Time. Only its scheduled check and same-day retries may file.
  const cutoff = Date.parse(day + 'T15:00:00-05:00');
  if (!preview && (start < cutoff || start >= cutoff+3*3600_000)) throw Error('Run the wear check between 3 and 6 PM ET.');
  const enrolled = new Set((await db('SELECT id FROM growth_entrants')).map(r=>r.id));
  const existing = new Set((await db(`SELECT entrant FROM growth_effort WHERE json_extract(body,'$.lane')='wear'
    AND json_extract(body,'$.day')=? UNION SELECT entrant FROM growth_wear_checks WHERE day=?`,[day,day])).map(r=>r.entrant));
  const report = {eligible:0, matched:0, recorded:0, unread:0};
  for (const link of await roster(cutoff)) {
    if (!XID.test(link.x_user_id || '') || !/^[A-Za-z0-9_]{1,15}$/.test(link.x_handle || '')) continue;
    const entrant = await entrantFor(key,link.x_user_id);
    if (!enrolled.has(entrant) || existing.has(entrant)) continue;
    report.eligible++;
    try {
      const profile = await reader('profile',link.x_user_id,link.x_handle);
      const observed = profile.id === link.x_user_id && profile.avatar && Number.isSafeInteger(profile.readAt) &&
        (preview || (profile.readAt >= cutoff && profile.readAt < cutoff+3*3600_000));
      if (!observed) { report.unread++; continue; }
      if (!await match(profile.avatar)) {
        if (!preview) await db('INSERT OR IGNORE INTO growth_wear_checks(day,entrant) VALUES (?,?)',[day,entrant]);
        continue;
      }
      const cat = await catOf(link);
      if (!CAT.test(String(cat)) || Number(cat) > 5678) continue;
      report.matched++;
      if (!preview && await file({lane:'wear',entrant,cat:Number(cat),receipt:'wear:' + sha('NJC wear receipt\n' + entrant + '\n' + day),
        at:cutoff,eligible:true,reason:'The linked X account wore verified Cat art at the daily check.'})) report.recorded++;
    } catch { report.unread++; }
  }
  return report;
}

async function liveWear(now) {
  const response = await fetch(ROOT + '/growth/season/1', {headers:{accept:'application/json'},signal:AbortSignal.timeout(6000)});
  const board = response.ok ? await response.json() : null;
  return !!(board?.activeLanes?.includes('wear') && Date.parse(board.season?.opensAt) <= now && Date.parse(board.season?.closesAt) > now);
}

async function main([kind, ...args]) {
  const secrets = process.env.NJC_GROWTH_SECRET_DIR || '/run/njc-private/ops/growth-season1';
  const key = (await readFile(join(secrets,'entrant-key'),'utf8')).trim();
  const preview = args.includes('--check');
  const file = async body => fileScore(body,(await readFile(join(secrets,'scorer-secret'),'utf8')).trim());
  if (kind === 'art') {
    const [cat,receipt,post,sourceReceipt,sourcePost] = args.filter(x=>x!=='--check' && !x.startsWith('--orbio-linked='));
    const linkedAuthor = args.find(x=>x.startsWith('--orbio-linked='))?.slice('--orbio-linked='.length);
    const evidence = await artEvidence({cat,receipt,post,sourceReceipt,sourcePost,linkedAuthor},{key});
    console.log(JSON.stringify({verified:true,lane:evidence.lane,recorded:preview ? false : await file(evidence)}));
  } else if (kind === 'wear') {
    if (!preview && !await liveWear(Date.now())) { console.log('The live wear lane is closed.'); return; }
    const site = process.env.NJC_GROWTH_SITE || '/srv/njc/integration/newjazzcity-site';
    const fromSite = path => import(pathToFileURL(join(site,path)));
    const [{d1}, {references,readAvatar,matchAvatar,decode,fingerprint}, {catsControlledBy}] = await Promise.all([
      fromSite('scripts/wear-cat/scan.mjs'), fromSite('scripts/wear-cat/match.mjs'), fromSite('functions/_lib/auth.js'),
    ]);
    const db = d1();
    const refs = [...references(process.env.NJC_GROWTH_APPROVED_ART),
      ...await stampedReferences(process.env.NJC_GROWTH_STAMP_MANIFEST,{decode,fingerprint})];
    const result = await wearDay({db, key, file, preview, match:async url=>matchAvatar(await readAvatar(url),refs),
      roster:cutoff=>db('SELECT x_user_id,x_handle,wallet,cat_holder FROM xlinks WHERE at<=? ORDER BY x_user_id',[cutoff]),
      catOf:async link=>{
        if (link.cat_holder) {
          const {catWallet} = await fromSite('functions/api/relay/[[path]].js');
          const cat = await catWallet({},link.wallet);
          return cat?.holder?.toLowerCase() === link.cat_holder.toLowerCase() ? cat.cat : null;
        }
        return Object.keys(await catsControlledBy('mainnet',link.wallet,{strict:true,complete:true}))[0];
      },
    });
    console.log(JSON.stringify(result));
  } else throw Error('Use art or wear.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
