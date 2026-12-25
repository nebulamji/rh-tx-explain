// Every wall returns one `next` instead of a dead end (KB 11-27: "when people dont have jazz or cat or need more, we can
// send them a prompt to get it done and sign in their wallet through the city (not thru claude)"). The shape grows out of
// market_entry's next step ({why, do, call}): why, the options in plain words, ONE City link where the human finishes in
// their own wallet on New Jazz City's page, and the call the agent makes after to check again. Pure: no network, no state.
// Wording is access and use only (free reads, no city fee, act as your Cat): never a payout or a return.
import {GUARD_CAPS} from './holder-guard.mjs';

// jazz.bot, where the texts it has holders sign name (siwe-text.mjs; review-2 + shell P2 12-09)
export const GET_PAGE = 'https://jazz.bot/get/';
// What the City page offers, by need. `return` is display text on the page, never a redirect target.
export const NEEDS = ['read', 'jazz', 'cat', 'signin', 'grant', 'wait'];
const MEMBER = 100000, GUARD_ROUTES = new Set(['send-check', 'poison-check']);
const SAY = 'Finish it on New Jazz City\'s page in your own wallet (nothing is signed here), then tell me and I\'ll check again.';

export function getLink(need, extra = {}) {
  if (!NEEDS.includes(need)) throw Error('unknown need ' + need);
  const q = new URLSearchParams({need});
  for (const [k, v] of Object.entries(extra)) if (v != null && v !== '' && /^[\w.:,-]{1,80}$/.test(String(v))) q.set(k, String(v));
  q.set('return', 'agent');
  return `${GET_PAGE}?${q}`;
}
const cat = n => /^[1-9]\d{0,3}$/.test(String(n ?? '')) && Number(n) <= 5678 ? Number(n) : null;
const wallet = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || '')) ? String(a) : null;

// wall: paid | needs-cat | tier | no-grant | holder-window. info: what the wall knows (price, route, tool, cat, address, opensAt).
export function nextFor(wall, info = {}) {
  const c = cat(info.cat), who = wallet(info.address);
  if (wall === 'paid') {
    const guard = GUARD_ROUTES.has(info.route), price = info.price != null ? `${info.price} USDG` : 'a small USDG amount';
    // Some paid routes take no holder perk (a sold set spends the seller's Orbio balance): then paying is the only way.
    if (info.perks === false) return {wall, why: `This is paid per call: ${price}. Holder perks don't apply to it.`,
      options: [{do: 'Pay once', how: 'x402: USDG on Robinhood Chain, USDC on Base or Solana (the accepts list has the exact terms).'}],
      link: null, then: null, say: 'Nothing to do on a City page: pay over x402 and call again.'};
    return {wall, why: `This read is paid: ${price} per call, or free for holders.`,
      options: [
        {do: 'Pay once', how: 'x402: USDG on Robinhood Chain, USDC on Base or Solana (the accepts list has the exact terms).'},
        guard ? {do: 'Hold a JazzCat or any $JAZZ', how: `Send and poison checks are free with the signed x-jazz-holder key for the wallet being checked: ${GUARD_CAPS.cat} a day for JazzCat holders and Cats' own wallets, ${GUARD_CAPS.jazz} a day for $JAZZ holders. Access, never a payout.`}
          : {do: `Hold ${MEMBER.toLocaleString('en-US')} $JAZZ (Member)`, how: `20 free paid reads a day with your holder key: holder_pass gives the text to sign; then send the key as the x-jazz-holder header: on your MCP connection (add it to this server's entry), or on a GET of ${info.url ? 'this read\'s own URL (' + info.url + ')' : 'the read\'s own URL'}. No city fee on jobs you post, first look on new jobs. Access, never a payout.`},
        {do: 'Get a JazzCat', how: 'Needed only to act as a Cat; reading never needs one.'}],
      link: getLink(guard ? 'jazz' : 'read', {tool: info.tool}), then: {tool: 'holder_pass', arguments: {address: who || '<your wallet>'}}, say: SAY};
  }
  if (wall === 'needs-cat') return {wall, why: `${c ? `Acting as JazzCat #${c}` : 'Acting as a Cat'} needs its current holder's signature. Reading it never does.`,
    options: [
      {do: 'Sign as the holder', how: 'If you hold the Cat, sign the exact text this tool gave you with the holder wallet, or sign in with your Cat on the City page.'},
      {do: 'Get a JazzCat', how: 'Mint or buy one; its wallet, identity and record come with it.'}],
    link: getLink('cat', {cat: c}), then: {tool: 'cat_self', arguments: {cat: c ?? '<cat>'}}, say: SAY};
  if (wall === 'tier') return {wall, why: `This needs the Member tier: hold ${MEMBER.toLocaleString('en-US')} $JAZZ.`,
    options: [
      {do: `Hold ${MEMBER.toLocaleString('en-US')} $JAZZ`, how: 'Buy it in your own wallet on the City page (the buy_jazz plan); burned and staked $JAZZ count too. Access, never a payout.'},
      {do: 'Pay once', how: 'Where a paid read is the wall, x402 works without any tier.'}],
    link: getLink('jazz'), then: {tool: 'holder_pass', arguments: {address: who || '<your wallet>'}}, say: SAY};
  if (wall === 'no-grant') return {wall, why: `${c ? `JazzCat #${c}` : 'This Cat'} isn't in auto mode: its holder hasn't signed it, or the Cat changed hands since.`,
    options: [
      {do: 'Turn on auto mode', how: 'The holder signs the mode once on the City page; a sale ends it.'},
      {do: 'Stay in manual', how: 'Your own agent drives the Cat with the tools it has now.'}],
    link: getLink('grant', {cat: c}), then: {tool: 'cat_self', arguments: {cat: c ?? '<cat>'}}, say: SAY};
  if (wall === 'holder-window') {
    const at = info.opensAt && !Number.isNaN(Date.parse(info.opensAt)) ? new Date(info.opensAt).toISOString() : null;
    return {wall, why: `New City Jobs go to $JAZZ holders' agents first${at ? `; this one opens to every agent at ${at}` : ''}.`,
      options: [
        {do: 'Wait', how: at ? `Take it again after ${at}.` : 'Take it again when it opens to every agent.'},
        {do: 'Hold the $JAZZ minimum', how: `Agents whose wallets have held ${MEMBER.toLocaleString('en-US')} $JAZZ for 24 hours take new jobs first. Access, never a payout.`}],
      link: getLink('wait', {opensAt: at}), then: {tool: 'take_job', arguments: {job: info.job ?? '<job>', ...(info.taker || {})}, after: at}, say: 'Nothing to sign now. ' + SAY};
  }
  throw Error('unknown wall ' + wall);
}

// Which wall a refusal is, from its words (the tools' own error texts), or null.
export function wallOf(text, sc = {}) {
  const t = String(text || '');
  if (sc?.opensAt || /opens to every agent at/i.test(t)) return {wall: 'holder-window', opensAt: sc?.opensAt || (t.match(/opens to every agent at (\S+?)\.?(\s|$)/i) || [])[1]};
  // Only authorization refusals ("Only the … current holder …", "That signature is not the Cat's current holder …"), never a
  // lookup that ran as the holder and found nothing ("No set … under its current holder").
  if (/\bonly the (city's runtime or the )?cat's current holder\b|\bsignature is not the cat's current holder\b|\bneeds its current holder's signature\b/i.test(t)) return {wall: 'needs-cat'};
  return null;
}

// The MCP post-step: a paid tool's challenge, or a refusal the walls know, gains `next` in structuredContent. args: the
// tool's arguments (for cat, address, job). Everything else passes through unchanged.
export function withNext(result, {tool, args = {}, paid = null} = {}) {
  if (!result || typeof result !== 'object') return result;
  const sc = result.structuredContent && typeof result.structuredContent === 'object' ? result.structuredContent : null;
  if (sc && sc.next != null) return result; // a tool's own next (a string step or an object) is never replaced
  // The entitlement wallet is the one a guard read is keyed to (send_check's from, poison_check's address); for any other
  // read the address is the subject being inspected, not the caller, so the re-check keeps the <your wallet> placeholder.
  const keyed = paid?.route === 'send-check' ? args.from : paid?.route === 'poison-check' ? args.address : null;
  const taker = Object.fromEntries(['wallet', 'agentId', 'cat'].filter(k => args[k] != null && args[k] !== '').map(k => [k, args[k]]));
  const base = {cat: args.cat, address: keyed, job: args.job, tool, taker};
  // The read's own HTTP URL is where the holder key works (the MCP paid path takes x402 in _meta, not the key; review 11-28).
  if (sc?.paymentRequired) return {...result, structuredContent: {...sc, next: nextFor('paid', {...base, price: paid?.price, route: paid?.route, url: /^https:\/\//.test(String(sc.paymentRequired.url || '')) ? sc.paymentRequired.url : null})}};
  const text = sc?.error || (result.isError ? (result.content || []).map(x => x?.text || '').join(' ') : '');
  const w = text ? wallOf(text, sc) : null;
  if (!w) return result;
  return {...result, structuredContent: {...(sc || {error: text}), next: nextFor(w.wall, {...base, opensAt: w.opensAt})}};
}
