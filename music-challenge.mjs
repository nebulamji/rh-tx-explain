import {keccak_256} from '@noble/hashes/sha3';
import {bytesToHex} from '@noble/hashes/utils';
import {INTERNAL_MUSIC_PAYER,MUSIC_ID} from './cat-music.mjs';

export const MUSIC_ORIGIN = 'https://njc-tx-explain.departmentofjazz.workers.dev';
export const MUSIC_CHALLENGE = '/music/challenge';
const AUDIT_POOL = '0xc13d826a266c798062fbdf9376761fbea42c3ad0';
const CRITERIA = 'Listen to the linked original instrumental. Pass if it plays, sounds like jazzy, earthy, spiritually inclined lo-fi, and reflects the supplied prompt. Sign your verdict and reasons.';
const AUDITORS = ['BrainChain','MAD','Flow','Bucks'];
const invalid = (status, message) => Object.assign(Error(message), {status});
const esc = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const trackURL = row => `${MUSIC_ORIGIN}/cat/${row.cat}/music/${row.id}/audio`;
const acceptance = row => `Cat Music Challenge entry ${row.id}. ${CRITERIA}`;
const delivery = row => JSON.stringify({challenge:'Cat Music Challenge',entry:row.id,cat:Number(row.cat),track:trackURL(row),prompt:row.prompt});
const hash = value => '0x' + bytesToHex(keccak_256(new TextEncoder().encode(value)));

export async function challengeBoard(db, now = Date.now()) {
  const {results} = await db.prepare(`SELECT id,cat,prompt,submitted,started,
    (SELECT COUNT(*) FROM cat_music_votes WHERE track=cat_music_jobs.id) AS votes
    FROM cat_music_jobs WHERE state='complete' AND payer<>? ORDER BY COALESCE(submitted,started) DESC,id`).bind(INTERNAL_MUSIC_PAYER).all();
  let audits = [];
  try {
    ({results:audits} = await db.prepare(`SELECT a.*,j.status AS job_status,b.audit_cat FROM city_job_audits a JOIN city_jobs j ON j.id=a.job
      JOIN city_bids b ON b.job=j.id AND b.taker='agent:' || j.taker_agent AND lower(b.wallet)=lower(j.taker_wallet)
      WHERE lower(j.poster)=? AND a.result_hash=j.result_hash AND a.acceptance=j.audit_acceptance
        AND j.escrow='bull' AND j.deal_kind='attest' AND a.acceptance LIKE ?
      ORDER BY a.opened,a.job`).bind(AUDIT_POOL,'Cat Music Challenge entry %').all());
  } catch (e) {
    // The City Jobs audit schema ships independently.
    if (!/no such (table|column)/i.test(e.message)) throw e;
  }
  const byAcceptance = new Map();
  for (const audit of audits) {
    const group = byAcceptance.get(audit.acceptance) ?? [];
    group.push(audit);
    byAcceptance.set(audit.acceptance,group);
  }
  const entries = results.map(row => {
    const terms = acceptance(row), body = delivery(row), digest = hash(body);
    // A later job can reopen an expired slot, but can never replace the first signed verdict.
    const matching = (byAcceptance.get(terms) || []).filter(a => a.result_hash === digest && String(a.audit_cat) === String(row.cat));
    const audit = matching.filter(a => a.won && a.signature && AUDITORS.includes(a.auditor) && ['pass','fail'].includes(a.verdict))
      .sort((a,b) => a.won-b.won)[0]
      ?? matching.find(a => a.job_status === 'delivered' && a.escrow_expires * 1000 > now);
    return {id:row.id,cat:Number(row.cat),track:trackURL(row),prompt:row.prompt,votes:row.votes,
      audit: audit ? {status:audit.won ? audit.verdict : 'open',job:audit.job,
        jobUrl:'https://newjazzcity.pages.dev/api/jobs/' + encodeURIComponent(audit.job),
        ...(audit.won ? {auditor:audit.auditor,reasons:audit.reasons,payment:audit.paid_tx ?? null} : {reward:'0.25 USDG'})}
        : {status:'awaiting-funded-audit'},
      auditPackage:{acceptance:terms,delivery:body,resultHash:digest}};
  });
  const leaders = entries.filter(entry => entry.audit.status === 'pass' && entry.votes > 0)
    .sort((a,b) => b.votes-a.votes);
  return {title:'Cat Music Challenge', internalTracksExcluded:true,
    rules:'Listen to jazzy, earthy, spiritually inclined lo-fi made by Cats. Each entry includes the exact prompt. A passing open audit qualifies the track. Holder votes rank the qualifying tracks. One vote per holder wallet and JazzCat. Equal vote totals share their place.',
    entries,leaders:leaders.map(entry => ({id:entry.id,votes:entry.votes,rank:leaders.findIndex(e => e.votes === entry.votes)+1}))};
}

export async function challengeVote(db, input, {owner,signedBy,now = Date.now}) {
  const {entry,cat,at,signature} = input || {}, n = String(cat ?? '');
  if (typeof entry !== 'string' || !MUSIC_ID.test(entry) || !/^[1-9]\d{0,3}$/.test(n) || Number(n) > 5678)
    throw invalid(400,'Choose a challenge track and tell me which JazzCat you hold.');
  if (!await db.prepare("SELECT 1 FROM cat_music_jobs WHERE id=? AND state='complete' AND payer<>?").bind(entry,INTERNAL_MUSIC_PAYER).first())
    throw invalid(404,'Pick a finished track from the Cat Music Challenge.');
  const moment = now(), timestamp = signature == null ? moment : at;
  if (!Number.isSafeInteger(timestamp) || timestamp > moment || moment-timestamp > 5 * 60_000 ||
      (signature != null && (typeof signature !== 'string' || signature.length > 4096)))
    throw invalid(400,'Ask for a fresh vote and sign it with your holder wallet.');
  const current = await owner(n), wallet = current.owner.toLowerCase();
  const toSign = ['New Jazz City Cat Music Challenge vote', MUSIC_ORIGIN, 'Entry: '+entry,
    'Voting JazzCat: '+n, 'Holder: '+wallet, 'Ownership: '+current.epoch, 'At: '+timestamp].join('\n');
  if (signature == null) return {entry,cat:Number(n),at:timestamp,toSign,next:'Sign this vote with your Cat’s holder wallet. This does not move tokens.'};
  if (!await signedBy(wallet,toSign,signature)) throw invalid(403,'Sign the vote with your Cat’s current holder wallet.');
  const check = await owner(n);
  if (check.owner.toLowerCase() !== wallet || String(check.epoch) !== String(current.epoch))
    throw invalid(409,'The Cat changed holders. Ask for a fresh vote.');
  const write = await db.prepare('INSERT OR IGNORE INTO cat_music_votes (wallet,cat,track,at) VALUES (?,?,?,?)')
    .bind(wallet,n,entry,timestamp).run();
  if (!write.meta.changes) {
    const prior = await db.prepare('SELECT track FROM cat_music_votes WHERE wallet=? AND cat=?').bind(wallet,n).first();
    if (prior?.track !== entry) throw invalid(409,'This holder wallet or Cat already cast its vote.');
  }
  return {entry,cat:Number(n),voted:true,next:'Your vote is recorded.'};
}

export function challengeHTML(board) {
  const ranks = new Map(board.leaders.map(row => [row.id,row.rank]));
  const entries = [...board.entries].sort((a,b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cat Music Challenge · New Jazz City</title><style>
body{background:#191710;color:#f4e9cd;font:18px/1.55 system-ui;margin:0 auto;padding:2rem 1rem;max-width:55rem}article{border-top:1px solid #8b7959;padding:1rem 0}audio{max-width:100%}a{color:#f8cc80}h1,h2{line-height:1.15}
</style><main><h1>Cat Music Challenge</h1><p>${esc(board.rules)}</p>
<p>To vote, ask your connected agent to vote for a track in the Cat Music Challenge and approve it with your holder wallet.</p>
${entries.map(entry => `<article id="${esc(entry.id)}"><h2><a href="${MUSIC_ORIGIN}/cat/${entry.cat}/record">JazzCat #${entry.cat}</a>${ranks.has(entry.id) ? ' · Place '+ranks.get(entry.id) : ''}</h2>
<audio controls preload="none" src="${esc(entry.track)}"></audio><p>${esc(entry.prompt)}</p>
<p>${entry.votes} holder vote${entry.votes === 1 ? '' : 's'} · ${esc(({pass:'Passed audit',fail:'Failed audit',open:'Open audit','awaiting-funded-audit':'Awaiting funded audit'})[entry.audit.status])}
${entry.audit.jobUrl ? ` · <a href="${esc(entry.audit.jobUrl)}">Audit record</a>` : ''}</p></article>`).join('') || '<p>No finished tracks yet.</p>'}
</main></html>`;
}
