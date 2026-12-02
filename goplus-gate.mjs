// goplus-gate.mjs: R1 (KB 12-02 "there is no later"): GoPlus token security as a HARD gate before every Cat buy, beside
// QHooks' QProof (qproof-gate.mjs). Read 12-02: GoPlus covers Robinhood Chain (4663), Base, Ethereum, Arbitrum, BNB Chain and
// Arc for free with no key; Solana goes through RugCheck (rugcheck-summary below). Not Elysium (no coverage: refused).
// What GoPlus can't see: a Uniswap v4 hook that taxes or blocks sells (it read $JAZZ's hooked pool as 0% tax, 12-02), so the
// buy->sell round-trip simulation is the other half of R1; this gate is the first.
// Hard refusals: a honeypot, can't sell all, can't buy, buy or sell tax over 10%, the owner can change balances or take
// back ownership, a hidden owner, selfdestruct, an airdrop scam or a fake token. Warnings (the buy goes on, the plan says
// them): a blacklist or whitelist, pausable transfers, a modifiable tax, a trading cooldown, mintable, a proxy, an external
// call, unverified source. Fail closed: no answer, an unknown chain, or a token GoPlus doesn't know is a refusal.
// Only buys are gated: a Cat can always sell. The City's own tokens ($JAZZ, USDG, WETH) are exempt, as for QProof.
import {QPROOF_EXEMPT} from './qproof-gate.mjs';

export const GOPLUS = 'https://api.gopluslabs.io/api/v1/token_security/';
export const RUGCHECK = 'https://api.rugcheck.xyz/v1/tokens/';
export const GOPLUS_CHAINS = new Set([4663, 8453, 1, 42161, 56, 5042]);
export const MAX_TAX = 0.10;
const HARD = {is_honeypot: 'it is a honeypot (buys work, sells do not)', cannot_sell_all: 'a holder cannot sell all of it', cannot_buy: 'it cannot be bought',
  owner_change_balance: 'its owner can change holders\' balances', can_take_back_ownership: 'its owner can take back ownership', hidden_owner: 'it has a hidden owner',
  selfdestruct: 'its contract can self-destruct', is_airdrop_scam: 'it is an airdrop scam'};
const WARN = {is_blacklisted: 'it can blacklist holders', is_whitelisted: 'only whitelisted wallets may trade it', transfer_pausable: 'its transfers can be paused',
  slippage_modifiable: 'its tax can be changed', personal_slippage_modifiable: 'a tax can be set per holder', trading_cooldown: 'it has a trading cooldown',
  is_mintable: 'more can be minted', is_proxy: 'its code can be upgraded (a proxy)', external_call: 'its transfers call another contract', anti_whale_modifiable: 'its buy limit can be changed'};
const yes = v => v === '1' || v === 1 || v === true;

// GoPlus' answer for one token -> {hard: [...], warnings: [...], taxes}. Pure (tested on saved answers).
export function goplusVerdict(t) {
  const hard = Object.entries(HARD).filter(([k]) => yes(t[k])).map(([, w]) => w);
  const warnings = Object.entries(WARN).filter(([k]) => yes(t[k])).map(([, w]) => w);
  if (t.is_open_source === '0') warnings.push('its source is not verified');
  if (t.fake_token && typeof t.fake_token === 'object' && yes(t.fake_token.value)) hard.push('it is a fake copy of another token');
  const tax = k => (t[k] === '' || t[k] == null ? null : Number(t[k]));
  const taxes = {buy: tax('buy_tax'), sell: tax('sell_tax'), transfer: tax('transfer_tax')};
  for (const [k, v] of Object.entries(taxes)) if (v != null && Number.isFinite(v) && v > MAX_TAX) hard.push(`its ${k} tax is ${Math.round(v * 1000) / 10}% (over ${MAX_TAX * 100}%)`);
  // shell 2:13 P2: a pass needs GoPlus to have actually checked the sell side (it leaves these blank for tokens it hasn't
  // simulated, often brand-new ones: the riskiest). Not checked is a refusal, never a pass.
  const num = v => typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));
  if (!hard.length && !(t.is_honeypot === '0' && num(t.buy_tax) && num(t.sell_tax))) hard.push('GoPlus hasn\'t checked this token\'s buys and sells yet');
  return {hard, warnings, taxes};
}

// {gate: 'pass' | 'refuse', goplus} for a buy; sells always pass.
// `cache` (goplus-cache.mjs goplusKv): the box reads GoPlus and pushes rows here, because the worker's own call often gets
// no answer from Cloudflare's egress (4:47 AM ET 12-02). A fresh cached row (<= 30 min) is used first; else the worker
// tries GoPlus itself (and caches what it gets); else the token is marked wanted, the box checks it within minutes, and
// the buy is refused for now (still fail closed).
export async function goplusGate({chainId, token, side}, {fetcher = globalThis.fetch, now = Date.now, cache = null} = {}) {
  const t = String(token || '').toLowerCase(), id = Number(chainId);
  if (String(side || '').toLowerCase() !== 'buy') return {gate: 'pass', goplus: null};
  if (QPROOF_EXEMPT.has(`${id}:${t}`)) return {gate: 'pass', goplus: null};
  const source = 'GoPlus token security (a live read, not a guarantee)';
  if (!GOPLUS_CHAINS.has(id)) return {gate: 'refuse', goplus: {source, why: 'GoPlus does not cover this chain, so a Cat\'s buy is not prepared here'}};
  if (!/^0x[0-9a-f]{40}$/.test(t)) return {gate: 'refuse', goplus: {source, why: 'not a token address'}};
  const hit = cache ? await cache.get(id, t).catch(() => null) : null;
  let row = hit?.row ?? null, checkedAt = hit?.checkedAt ?? null, direct = null; // direct: what the worker's own call got (for the record)
  if (!row && cache && await cache.unknown(id, t).catch(() => false)) {
    return {gate: 'refuse', goplus: {source, why: 'GoPlus has no record of this token (or it is not a token contract), so no buy is prepared'}};
  }
  if (!row) {
    let j = null;
    try {
      const r = await fetcher(`${GOPLUS}${id}?contract_addresses=${t}`, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(10_000)});
      direct = String(r.status);
      j = r.ok ? await r.json() : null;
      if (j && j.code !== 1) direct += ` code ${String(j.code).slice(0, 8)}`;
    } catch (e) { direct = e?.name === 'TimeoutError' ? 'timeout' : 'error'; j = null; }
    row = j?.code === 1 ? j.result?.[t] : null;
    if (row && typeof row === 'object') { checkedAt = new Date(now()).toISOString(); if (cache) await cache.put(id, t, row, checkedAt).catch(() => {}); }
  }
  if (!row || typeof row !== 'object') {
    if (cache) await cache.want(id, t).catch(() => {});
    return {gate: 'refuse', goplus: {source, why: cache
      ? 'GoPlus has no fresh answer for this token yet; it is being checked now (a hard gate: no answer, no buy). Try again in two minutes'
      : 'GoPlus did not answer for this token just now (a hard gate: no answer, no buy). Try again in a minute', direct}};
  }
  const v = goplusVerdict(row);
  // real holders (not contracts, not locked) for the round-trip simulation's test sell (roundtrip.mjs)
  const donors = (Array.isArray(row.holders) ? row.holders : []).filter(h => h && h.is_contract === 0 && !h.is_locked && /^0x[0-9a-fA-F]{40}$/.test(h.address || '')).slice(0, 5).map(h => ({address: h.address.toLowerCase()}));
  const goplus = {source: hit ? 'GoPlus token security, checked by GoPlus in the last 30 minutes (a live read, not a guarantee)' : source,
    checkedAt: checkedAt || new Date(now()).toISOString(), symbol: typeof row.token_symbol === 'string' ? row.token_symbol.slice(0, 16) : null, ...v, donors};
  return {gate: v.hard.length ? 'refuse' : 'pass', goplus};
}

// Solana: RugCheck's summary (free, no key). Any "danger"-level risk refuses (the score is shown, not used); fail closed.
export async function rugcheckGate({mint, side}, {fetcher = globalThis.fetch} = {}) {
  if (String(side || '').toLowerCase() !== 'buy') return {gate: 'pass', rugcheck: null};
  const source = 'RugCheck summary (a live read, not a guarantee)';
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(mint || ''))) return {gate: 'refuse', rugcheck: {source, why: 'not a Solana mint address'}};
  let j = null;
  try { const r = await fetcher(`${RUGCHECK}${mint}/report/summary`, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(10_000)}); j = r.ok ? await r.json() : null; } catch { j = null; }
  if (!j || !Array.isArray(j.risks)) return {gate: 'refuse', rugcheck: {source, why: 'RugCheck did not answer for this mint just now (a hard gate). Try again in a minute'}};
  const danger = j.risks.filter(r => String(r?.level).toLowerCase() === 'danger').map(r => String(r.name || r.description || 'danger').slice(0, 80));
  const warnings = j.risks.filter(r => String(r?.level).toLowerCase() === 'warn').map(r => String(r.name || r.description || 'warning').slice(0, 80));
  return {gate: danger.length ? 'refuse' : 'pass', rugcheck: {source, score: Number.isFinite(Number(j.score_normalised ?? j.score)) ? Number(j.score_normalised ?? j.score) : null, hard: danger, warnings}};
}

export const goplusRefusalText = g => `GoPlus: ${g.hard?.length ? g.hard.join('; ') : g.why}. New Jazz City won't prepare a buy of it; selling still works.`;
