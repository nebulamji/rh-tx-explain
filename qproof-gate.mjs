// QProof before a buy: qHooks' free, stored token evidence (qproof_check with request:false, so it never runs or queues a
// scan, and never the paid qproof_scan). A buy of a token QProof marks Danger is refused; every other verdict, including
// "not checked yet", is passed through with the plan so the agent sees it. Sells are never gated: anyone can always exit.
// Official $JAZZ, USDG and WETH on Robinhood Chain are not sent to QProof at all: they're the City's own known tokens, and
// QProof's stored $JAZZ report (11-25) measured a dust USDG pool, not $JAZZ's live ETH pool.
import {chainIdOf, isSolana} from './trade-guard.mjs';

export const QPROOF_EXEMPT = new Set([
  '4663:0x1f243c6638a6becd787f326b240227687a3835bc', // $JAZZ
  '4663:0x5fc5360d0400a0fd4f2af552add042d716f1d168', // USDG
  '4663:0x0bd7d308f8e1639fab988df18a8011f41eacad73', // WETH
]);

const parse = res => {
  if (!res || res.isError) return null;
  if (res.structuredContent && typeof res.structuredContent === 'object') return res.structuredContent;
  try { return JSON.parse(res.content?.[0]?.text || ''); } catch { return null; }
};

/// {gate: 'refuse'|'pass', qproof: {...}} for one trade request. `qhooks(name, args)` calls qHooks' MCP.
export async function qproofGate(a, qhooks) {
  const side = String(a?.side || '').toLowerCase(), token = String(a?.token || '').toLowerCase();
  const chainId = chainIdOf(a?.chain);
  if (side !== 'buy' || isSolana(a?.chain) || !chainId || !/^0x[0-9a-f]{40}$/.test(token)) return {gate: 'pass', qproof: null};
  if (QPROOF_EXEMPT.has(`${chainId}:${token}`)) return {gate: 'pass', qproof: null};
  let r = null;
  try { r = parse(await qhooks('qproof_check', {chain: String(chainId), token, request: false})); } catch { r = null; }
  if (!r?.verdict) return {gate: 'pass', qproof: {level: 'unavailable', note: 'QProof did not answer; check the token yourself before you sign.'}};
  const v = r.verdict;
  const qproof = {level: v.level, label: v.label, headline: v.headline || v.reason || null, checkedAt: r.freshness?.checkedAt ?? r.checkedAt ?? null,
    stale: r.freshness?.stale ?? r.stale ?? null, report: r.links?.report || null, source: 'QProof by qHooks (stored evidence, not a guarantee)'};
  if (v.level === 'incomplete') qproof.note = 'Not fully checked yet: QProof has no complete stored report for this token.';
  if (v.level === 'danger') return {gate: 'refuse', qproof};
  return {gate: 'pass', qproof};
}

export const refusalText = q => `QProof marks this token Danger${q.headline ? ': ' + q.headline : ''}. New Jazz City won't prepare a buy of it; selling still works.${q.report ? ' Report: ' + q.report : ''}`;
