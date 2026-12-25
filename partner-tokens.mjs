// What a JazzCat's partner tokens get it (KB 12-03: "what about $LTNS etc???"). The City runs partners' services for Cats
// (Latens GPUs, Zolva, Upoch, QHooks); each partner's own token makes that service cheaper or bigger for the wallet that holds
// it. This read says, for a Cat's own wallet (or any wallet), what it holds of each, the level that gives today, and the next
// level up. Free; reads Robinhood Chain and the partners' public pages; never moves anything. Levels are the partners' own
// published rules (12-03) and can change on their side; Latens's level is read from Latens itself.
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const low = a => String(a).toLowerCase();
const word = a => low(a).replace(/^0x/, '').padStart(64, '0');
const units = (raw, decimals = 18) => Number(BigInt(raw || 0) / 10n ** BigInt(decimals - 6)) / 1e6;

export const PARTNER_TOKENS = Object.freeze({
  LTNS: {partner: 'Latens', token: '0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9', staking: '0xea3e54770d126c114be3f092a250c12f7585baf9',
    stakedSel: '16765391', x: '@LatensCompute', site: 'https://latens.trade', uses: 'GPU rentals for your Cat (gpu_rent)'},
  ZOLVA: {partner: 'Zolva', token: '0x8e04549484d0612be8373a0263b11928a5f7681f', site: 'https://zolvaagent.app',
    uses: 'your Cat\'s Zolva trading agent (cat_zolva, autoportfolio)'},
  UPOCH: {partner: 'Upoch', token: '0xdafaa1ed0b9f5746a0cfa2be80371cf06a986977', staking: '0x35867795fe657f2007eb3b4efb15c511323ede6a',
    stakedSel: 'af500ba3', x: '@upochtech', site: 'https://upoch.tech', uses: 'your Cat\'s Upoch agent (cat_upoch)'},
  QHOOKS: {partner: 'QHooks', token: '0x20429af7ca3b0ce4d99edbaa0693f26c5df05195', site: 'https://qhooks.com',
    uses: 'trades your Cat makes (cat_trade)'},
});

// Levels by amount held (and staked, where the partner counts it). ZOLVA's are in dollars (Zolva values them at a 7-day average
// price; this read uses today's price, so near a line it is approximate).
const LEVELS = {
  ZOLVA: [{min: 0, label: 'Free'}, {minUsd: 25, label: 'Holder: free AI reviews, more agents, higher daily limits'},
    {minUsd: 150, label: 'Pro: the most agents and limits'}],
  UPOCH: [{min: 0, label: 'Free'}, {min: 1_000_000, label: 'Tier 1 (held or staked): state inspector, sandbox, AI reviews, 50 credits a month'},
    {min: 10_000_000, staked: true, label: 'Tier 2 (staked): batch simulation, security scans, hosted agents, 1,000 credits a month'}],
  QHOOKS: [{min: 0, label: '30% swap cashback'}, {min: 100_000, label: '40% swap cashback on Robinhood Chain'}],
};

async function price(token, fetcher) {
  const r = await fetcher(`https://api.dexscreener.com/latest/dex/tokens/${token}`, {headers: {accept: 'application/json'}}).catch(() => null);
  const j = r?.ok ? await r.json().catch(() => null) : null;
  const best = (j?.pairs || []).filter(p => p.chainId === 'robinhood' && low(p.baseToken?.address) === low(token))
    .sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
  return best ? Number(best.priceUsd) || null : null;
}

function level(levels, held, staked, usd) {
  let at = levels[0], next = null;
  for (const l of levels.slice(1)) {
    const amount = l.staked ? staked : held + staked;
    const ok = l.minUsd != null ? usd != null && amount * usd >= l.minUsd : amount >= l.min;
    if (ok) at = l; else { next = l; break; }
  }
  return {level: at.label, next: next && {level: next.label, ...(next.minUsd != null ? {needUsd: next.minUsd} : {need: next.min, ...(next.staked ? {staked: true} : {})})}};
}

async function latensStanding(wallet, fetcher) {
  const r = await fetcher(`https://latens.trade/api/token/standing?address=${wallet}`, {headers: {accept: 'application/json', 'user-agent': 'NewJazzCity/1'}}).catch(() => null);
  const s = r?.ok ? (await r.json().catch(() => null))?.standing : null;
  if (!s?.tier) return null;
  return {held: s.walletBalanceTokens, staked: s.stakedBalanceTokens, level: `${s.tier.label}: Latens fee ${(s.tier.deskFeeBps / 100).toFixed(2)}%, ${s.tier.brokerLimit15m} broker reads per 15 minutes`,
    feeBps: s.tier.deskFeeBps, next: s.nextTier ? {level: `${s.nextTier.label}: fee ${(s.nextTier.deskFeeBps / 100).toFixed(2)}%`, need: s.nextTier.minTokens, more: s.tokensToNextTier} : null,
    payIn: 'Paying a rental in $LTNS takes another 0.15% off (gpu_rent asset "LTNS").'};
}

export const PARTNER_STANDING_TOOL = {name: 'partner_standing', title: 'What your Cat\'s partner tokens get it ($LTNS, ZOLVA, Upoch, $QHOOKS)',
  description: 'Free. For a JazzCat\'s own wallet (or any Robinhood Chain wallet): how much it holds of each partner\'s token ($LTNS for Latens GPUs, ZOLVA for Zolva, Upoch, $QHOOKS for QHooks trades), the level that gives it on that partner today (fees, limits, cashback), and the next level up. Read from Robinhood Chain and the partners\' public pages; nothing moves.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    cat: {type: 'integer', minimum: 1, maximum: 5678, description: 'a JazzCat number: reads the Cat\'s own wallet'},
    wallet: {type: 'string', description: 'or any Robinhood Chain wallet address'}}}};

/// deps: {rpc(calls) -> results (eth_call batch), catWallet(cat) -> address, fetcher}
export async function partnerStanding(a = {}, {rpc, catWallet, fetcher = fetch} = {}) {
  let wallet = a.wallet, cat = null;
  if (a.cat != null) {
    cat = Number(a.cat);
    if (!Number.isInteger(cat) || cat < 1 || cat > 5678) throw Object.assign(Error('cat is a JazzCat number, 1 to 5678'), {code: 400});
    wallet = catWallet ? await catWallet(String(cat)).catch(() => null) : null;
    if (!ADDR.test(wallet || '')) throw Object.assign(Error(`JazzCat #${cat} has no wallet yet`), {code: 400});
  }
  if (!ADDR.test(String(wallet || ''))) throw Object.assign(Error('give a cat number or a wallet address'), {code: 400});
  const names = ['ZOLVA', 'UPOCH', 'QHOOKS'];
  const calls = [];
  for (const n of names) {
    const t = PARTNER_TOKENS[n];
    calls.push(['eth_call', [{to: t.token, data: '0x70a08231' + word(wallet)}, 'latest']]);
    calls.push(t.staking ? ['eth_call', [{to: t.staking, data: '0x' + t.stakedSel + word(wallet)}, 'latest']] : null);
  }
  const live = calls.filter(Boolean);
  const [res, ltns, prices] = await Promise.all([rpc(live), latensStanding(wallet, fetcher), Promise.all(names.map(n => price(PARTNER_TOKENS[n].token, fetcher)))]);
  let i = 0;
  const partners = [];
  const t = PARTNER_TOKENS.LTNS;
  partners.push({token: '$LTNS', partner: t.partner, uses: t.uses, contract: t.token, ...(ltns || {error: 'Latens did not answer; try again in a minute'}), buy: 'https://ponsfamily.com/launchpad/' + t.token});
  names.forEach((n, k) => {
    const p = PARTNER_TOKENS[n];
    const raw = res[i++], staked = p.staking ? res[i++] : null;
    const held = typeof raw === 'string' && raw.length >= 3 ? units(BigInt(raw)) : null;
    const st = typeof staked === 'string' && staked.length >= 3 ? units(BigInt(staked)) : 0;
    const usd = prices[k];
    partners.push({token: n === 'UPOCH' ? 'Upoch' : n === 'QHOOKS' ? '$QHOOKS' : n, partner: p.partner, uses: p.uses, contract: p.token,
      held, ...(p.staking ? {staked: st} : {}), priceUsd: usd,
      ...(held == null ? {error: 'balance read failed; try again'} : level(LEVELS[n], held, st, usd))});
  });
  return {schema: 'njc-partner-standing/v1', ...(cat ? {cat: `JazzCat #${cat}`} : {}), wallet: low(wallet), partners,
    note: 'Levels are each partner\'s own published rules and can change on their side. Holding a partner\'s token is for using that partner\'s service; it is not a payout.'};
}
