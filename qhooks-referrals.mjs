// The City's qHooks referral credits, as qHooks reports them (agent_stats): final credits by chain and currency for the
// City wallet as referrer. qHooks says its coverage is partial: these are stored credits, not lifetime earnings, routed
// volume or what is claimable, so they are reported as such and never added to any revenue figure.
const SYMBOLS = {'0x0000000000000000000000000000000000000000': ['ETH', 18], '0x5fc5360d0400a0fd4f2af552add042d716f1d168': ['USDG', 6]};

export async function qhooksReferrals(qhooks, referrer) {
  let s = null;
  try {
    const res = await qhooks('agent_stats', {referrer});
    s = res?.structuredContent || JSON.parse(res?.content?.[0]?.text || 'null');
  } catch { s = null; }
  if (!s || !Array.isArray(s.credited)) return {referrer, error: 'qHooks did not answer'};
  const credited = s.credited.map(c => {
    const cur = String(c.currency || '').toLowerCase(), [sym, dec] = SYMBOLS[cur] || [c.symbol || null, c.decimals ?? null];
    const amount = dec == null ? null : Number(BigInt(c.creditedRaw || '0')) / 10 ** dec;
    return {chainId: String(c.chainId), currency: cur, symbol: sym, creditedRaw: String(c.creditedRaw), amount};
  });
  return {referrer, source: 'qHooks agent_stats', referralEvents: s.observedReferralEvents ?? null, credited,
    note: 'Stored final referral credits as qHooks reports them (coverage partial); not lifetime earnings, routed volume or a claimable balance.'};
}
