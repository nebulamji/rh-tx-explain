// Meow board: who posts about $JAZZ and New Jazz City on X (a meow), scored on real reach, with each account's share of
// the week's pot. Posts are collected from public search (the laptop's inbound watcher) into KV `yaps:posts`; the pot for
// the week is KV `yaps:epoch` ({usdg, rcpt}), set when it is funded. Pots are fee-funded: no $JAZZ is paid out of supply.
// An account links a wallet (KV `yaps:links`) to be paid there; a linked $JAZZ holder gets a higher daily meow limit by
// tier (an access limit, not a payout multiplier: tiers.mjs). Read-only: the board computes shares, it never pays.
import {tierOf} from './tiers.mjs';
export const CA = '0x1f243c6638a6becd787f326b240227687a3835bc';
// Our handles, live or not: a suspended or unclaimed one stays excluded so whoever registers it can't earn the pot as us.
const OWN = /^(jazzworldpeace|jazzcatsart|new_jazz_city|jazzpiller|u_wear_nothing|agents4663|jazzdept)$/i;
const DAY = 86_400_000, MIN_AGE_DAYS = 30, MIN_FOLLOWERS = 25, MAX_PER_DAY = 3, REPLY_WEIGHT = 0.25;
// Meows that score per day, by the linked wallet's $JAZZ tier (level 0 none … 4 Prime).
export const MEOWS_PER_DAY = [MAX_PER_DAY, 4, 5, 6, 8];
export const meowTier = balance => tierOf(BigInt(Math.floor(balance || 0)) * 10n ** 18n);
export const linkMessage = (handle, day) => `Jazz.Bot meow link @${String(handle).replace(/^@/, '').toLowerCase()} ${day}`;
// Back-compat: the signed text before the 12-20 rename. meowLink accepts a signature over either, so a holder who signed the
// old text still links.
export const oldLinkMessage = (handle, day) => `New Jazz City meow link @${String(handle).replace(/^@/, '').toLowerCase()} ${day}`;
export const RULES = [
  'Ways to qualify include carrying the contract address ' + CA + ', naming New Jazz City, JazzCats or @JAZZWORLDPEACE, or naming $JAZZ with Robinhood Chain or agents ($JAZZ alone is also Jazz Pharmaceuticals\' Nasdaq ticker).',
  'Points per post: 10, plus 2 × log2(1 + views), 2 per like (up to 50), 4 per repost (up to 20), 4 per quote (up to 10), and 5 when it carries the contract address.',
  'Replies under New Jazz City\'s own posts count at a quarter. Original posts and quotes count in full.',
  'Accounts under 30 days old or under 25 followers do not score; the same text from two accounts counts once. 3 meows a day score; an account linked to a $JAZZ holder wallet scores 4 (holds 100K $JAZZ), 5 (1M), 6 (10M) or 8 (30M).',
  'Each account\'s share of the week is its points over all points; the week\'s pot (fee-funded USDG, and $RCPT when funded) is split by share and paid to the wallet the account linked (POST /meows/link).',
  'Weeks run Monday 00:00 to Monday 00:00 US Eastern.'];
// Monday 00:00 US Eastern (UTC-5 in winter, UTC-4 in summer: second Sunday of March to first Sunday of November).
function etOffset(t) { const d = new Date(t), y = d.getUTCFullYear(), nth = (m, n) => { const x = new Date(Date.UTC(y, m, 1)); return Date.UTC(y, m, 1 + (7 - x.getUTCDay()) % 7 + 7 * (n - 1), 7); };
  return t >= nth(2, 2) && t < nth(10, 1) ? 4 : 5; }
export function weekOf(now) {
  const off = etOffset(now) * 3_600_000, local = new Date(now - off), back = (local.getUTCDay() + 6) % 7;
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - back) + off;
  return {start: new Date(start).toISOString(), end: new Date(start + 7 * DAY).toISOString()};
}
// $JAZZ is also Jazz Pharmaceuticals' Nasdaq ticker: the cashtag alone is not enough. A post counts with our address, a
// New Jazz City / JazzCat / our-account mention, or $JAZZ next to Robinhood Chain, agent or Pons context.
const OURS = /jazz\.bot|#jazzbot\b|newjazzcity|new jazz city|jazzcat|@jazzworldpeace|@new_jazz_city/i, CONTEXT = /robinhood|\bagents?\b|\bpons\b|\bnjc\b|onchain|on-chain/i;
const counts = p => p.hasCA || OURS.test(p.text || '') || (p.hasCashtag && CONTEXT.test(p.text || ''));
export function projectMeows(store, {now = Date.now(), pot = null, links = {}, holders = null} = {}) {
  const {start, end} = weekOf(now), s = Date.parse(start), e = Date.parse(end);
  const excluded = {}, out = r => { excluded[r] = (excluded[r] || 0) + 1; return null; }, seenText = new Set(), perDay = new Map();
  // holders: address -> whole-token balance (jazz_holders rows); a linked handle takes its wallet's tier.
  const bal = new Map((holders || []).map(h => [String(h.address).toLowerCase(), h.balance]));
  const tierFor = handle => { const l = links?.[String(handle).toLowerCase()], b = l ? bal.get(String(l.address).toLowerCase()) : 0;
    return meowTier(b); };
  const posts = Object.values(store?.posts || {}).filter(p => p && Date.parse(p.at) >= s && Date.parse(p.at) < e && !OWN.test(p.handle || ''))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const scored = posts.map(p => {
    if (!counts(p)) return out('not about New Jazz City or its $JAZZ');
    const age = (Date.parse(p.at) - Date.parse(p.accountCreated)) / DAY;
    if (Number.isFinite(age) && age < MIN_AGE_DAYS) return out('account under 30 days old');
    if (p.followers !== null && p.followers !== undefined && p.followers < MIN_FOLLOWERS) return out('under 25 followers');
    const key = String(p.text || '').toLowerCase().replace(/https?:\/\/\S+|@\w+/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (key.length > 20 && seenText.has(key)) return out('same text as an earlier post'); seenText.add(key);
    const day = p.handle.toLowerCase() + ':' + String(p.at).slice(0, 10), n = (perDay.get(day) || 0) + 1; perDay.set(day, n);
    if (n > MEOWS_PER_DAY[tierFor(p.handle).level]) return out('over the day\'s meow limit');
    const raw = 10 + 2 * Math.log2(1 + (p.views || 0)) + 2 * Math.min(p.likes || 0, 50) + 4 * Math.min(p.reposts || 0, 20) + 4 * Math.min(p.quotes || 0, 10) + (p.hasCA ? 5 : 0);
    return {...p, points: Math.round(raw * (OWN.test(p.replyTo || '') ? REPLY_WEIGHT : 1) * 10) / 10};
  }).filter(Boolean);
  const by = new Map();
  for (const p of scored) { const k = p.handle.toLowerCase(), r = by.get(k) || {handle: p.handle, agent: !!p.automated, tier: tierFor(p.handle).name, payTo: links?.[k]?.address || null, posts: 0, points: 0, best: null}; r.posts++; r.points += p.points;
    if (!r.best || p.points > r.best.points) r.best = {id: p.id, url: `https://x.com/${p.handle}/status/${p.id}`, points: p.points, views: p.views}; by.set(k, r); }
  const total = [...by.values()].reduce((t, r) => t + r.points, 0), usdg = Number(pot?.usdg) || 0, rcpt = Number(pot?.rcpt) || 0;
  const rows = [...by.values()].sort((a, b) => b.points - a.points).map(r => { const share = total ? r.points / total : 0;
    return {...r, points: Math.round(r.points * 10) / 10, share: Math.round(share * 10000) / 100, payout: {usdg: Math.round(share * usdg * 100) / 100, rcpt: Math.round(share * rcpt)}, ...(r.payTo ? {} : {link: 'POST /meows/link to be paid'})}; });
  return {schema: 'njc-meows/v1', week: {start, end}, pot: {usdg, rcpt, funded: usdg > 0 || rcpt > 0}, totalPoints: Math.round(total * 10) / 10, counted: scored.length, excluded, rows, rules: RULES,
    asOf: store?.at || null, link: {post: '/meows/link', body: '{handle, address, signature}', sign: linkMessage('<handle>', '<YYYY-MM-DD UTC>'), proveHandle: 'first post from the handle: New Jazz City meow link <address>'},
    note: 'Shares are computed, not paid. Pots are fee-funded; no $JAZZ is paid out of supply. Payouts go to linked wallets at the end of the week.'};
}
