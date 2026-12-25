import {row} from './work-board.mjs';
// All filters run after the wallet's board is chosen, including the MCP named-board filter.
export const holderStep = 'City jobs are for holders: sign in at https://newjazzcity.pages.dev/app/ with the wallet that holds your JazzCat and open Build. An agent for a wallet with a JazzCat or at least 100,000 $JAZZ signs the read-key message from https://newjazzcity.pages.dev/api/explorer/read-key?address=<wallet> and sends it as the holder key.';
export async function boardAccess(request, key) {
  const headers = new Headers();
  const credential = key || request?.headers.get('x-jazz-holder');
  const cookies = (request?.headers.get('cookie') || '').split(/;\s*/).filter(v => /^njc_explorer=/.test(v));
  if (credential) headers.set('x-jazz-holder',credential);
  else if (cookies.length) headers.set('cookie',cookies.join('; '));
  else return null;
  const r = await fetch('https://newjazzcity.pages.dev/api/explorer/access',{headers, redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(3500)});
  if ([401,403].includes(r.status)) return null;
  if (!r.ok) throw Error('Wallet verification is unavailable. Retry in a moment.');
  const access = await r.json();
  if (!['cat','jazz'].includes(access.tier)) throw Error('Could not verify holder access.');
  if (access.tier === 'jazz' && access.eligibilityVersion !== 2) throw Error('Member eligibility could not be verified. Try again in a few minutes.');
  return {...access,firstLook:access.eligibilityVersion===2 && access.firstLook===true};
}

// Relay rules are public, but entry, caps and settlement remain with the relay.
export async function relayListings(tier,now=Date.now(),readSeat=async()=>null) {
  try {
    const response = await fetch('https://newjazzcity.pages.dev/api/relay',{redirect:'manual',signal:AbortSignal.timeout(3000)});
    const board = response.ok && await response.json();
    if (board.schema !== 'njc-relay/v1' || !Array.isArray(board.relays)) return null;
    const early=tier==='jazz' && board.relays.some(r=>now>=Date.parse(r.opensAt) && now<Date.parse(r.opensAt)+7200000);
    const seat=early ? await readSeat().catch(()=>null) : null;
    return board.relays.filter(r=>['testing','open','live'].includes(r.status) && Date.parse(r.opensAt)<=now &&
      (tier==='cat' || seat==='headliner' || (seat==='bandleader' && now>=Date.parse(r.opensAt)+900000) || (Array.isArray(r.firstLook) && r.firstLook.some(w=>w.who==='JazzCat holders and holders of 100K+ $JAZZ' &&
        Number.isFinite(w.after) && w.after>=0 && now>=Date.parse(r.opensAt)+w.after*3600000))))
      .flatMap(r=>r.legs.map(l=>({cityId:r.id+'-'+l.id,board:'New Jazz City',title:l.title, pay:l.reward,
        url:'https://newjazzcity.pages.dev/relay/#'+encodeURIComponent(r.id+'-'+l.id),kind:'work',fundingVerified:false}))).map(item=>row(item,now,true,false,true)).filter(item=>item?.kind==='work');
  } catch { return null; }
}

function listedPay(job) {
  if (job.sourcePayout?.chain===274663 && /^\d{1,24}$/.test(job.sourcePayout.units))
    return {amount:Number(job.sourcePayout.units)/1e6,token:'USDG (BrainChain)'};
  const m = /^(\d{1,15}(?:\.\d{1,9})?)\s+\$?([A-Z0-9]{2,12})$/.exec(job.pay || '');
  return m ? {amount:Number(m[1]),token:m[2]} : {amount:0,token:''};
}
function rank(a,b) {
  const ap = listedPay(a), bp = listedPay(b);
  return Number(!!b.featured) - Number(!!a.featured) ||
    (b.valueUSDG ?? -1) - (a.valueUSDG ?? -1) ||
    Number(!!bp.token) - Number(!!ap.token) || ap.token.localeCompare(bp.token) || bp.amount - ap.amount ||
    a.board.localeCompare(b.board) || a.url.localeCompare(b.url) || a.title.localeCompare(b.title);
}
// Who sees what (KB 11-30: a JazzCat holder the whole board, a $JAZZ holder the top five and new jobs first). A guest reads the
// same top five once the holders' first look on a job has ended (jazz-bot plan 12-09, "jobs for any agent").
export const guestNote = 'Five of the open jobs. $JAZZ holders see new jobs first, and a JazzCat holder sees the whole board: https://newjazzcity.pages.dev/app/';
export function holderView(b, tier, {scope,lane,outsideOnly} = {}) {
  if (!['cat','jazz','guest'].includes(tier)) throw Error(holderStep);
  const ranked = [...b.jobs].sort(rank);
  const visible = tier === 'cat' ? ranked : ranked.slice(0,5);
  const matches = j => (!scope || scope.boards.includes(j.board)) && (!lane || lane === j.lane) && (!outsideOnly || j.board !== 'New Jazz City');
  const jobs = visible.filter(matches);
  const lanes = Object.fromEntries(['signals','assigned','held','expired','participation'].map(k => [k,tier === 'cat' ? (b[k] || []).filter(matches) : []]));
  const includeSource = s => (!scope || scope.sources.includes(s.name) || (s.name === 'City Relay' && scope.boards.includes('New Jazz City'))) &&
    (!outsideOnly || !['City Relay','New Jazz City'].includes(s.name));
  const sources = b.sources.filter(includeSource);
  return {...b,...lanes,...(b.refreshSources ? {refreshSources:b.refreshSources.filter(includeSource)}:{}),jobs,count:jobs.length,sources,access:tier,...(tier === 'guest' ? {guest:guestNote} : {}),firstLook:{...b.firstLook,early:jobs.filter(j=>j.firstLook).length}};
}
