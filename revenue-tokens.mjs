// Hookr revenue tokens: what each one's holders are paid, and how much of it the creator put in themselves. A revenue
// token recognizes income two ways (IncomeRecognized.sourceId): a sync, what its doors delivered (pool royalties, fee NFTs,
// positions, agent income), and a bonus, a depositBonus anyone can make. A bonus from the token's own creator
// (Tokenized.creator) is the creator topping up the income its holders see: flagged. Both Hookr tokenizer releases are read.
// Read-only, from Robinhood Chain.
export const TOKENIZERS = [
  // tokenized: Tokenized(token indexed, creator indexed, …) in each release's own shape; token and creator are always topics 1
  // and 2. One topic per query: the official RPC allows only 100K blocks when a filter lists several values in a position.
  {address: '0x08de138e558a9258c6b4077e8bdeb9ad1fb46a4b', fromBlock: 107_699_241, release: 'current', tokenized: '0xe47fe8349ccfd44d3c9720e517f1b375a6f8274104f8c71b419d4cba7873bd8b'},
  {address: '0xfb3c1501c727f30883cd7b36ec380381af7412ef', fromBlock: 92_671_598, release: 'previous', tokenized: '0x390180b05113cb1d9204d23bec3d33ba0e04a9eb637c5f43fd02ade9ecc864d6'}];
const INCOME = '0xdacbe98cd2d30ca5d448bc75018a7e771182393cfd3fe25b1aeb8804891617ba'; // IncomeRecognized(asset indexed, sourceId indexed, amount, streamEnd)
const BONUS = '0x6cd1d240f14a42b74728997435422a0ac5f57bea21d2ca312f7037927c577a61'; // BonusDeposited(from indexed, asset indexed, amount)
const WINDOW = 9_000_000n, ZERO = '0x0000000000000000000000000000000000000000';
const hx = n => '0x' + BigInt(n).toString(16), addr = w => '0x' + String(w).slice(-40).toLowerCase(), word = (d, i) => BigInt('0x' + (d.slice(2 + 64 * i, 66 + 64 * i) || '0'));
const str = r => { try { const h = r.slice(2), n = parseInt(h.slice(64, 128), 16); return new TextDecoder().decode(Uint8Array.from(h.slice(128, 128 + 2 * n).match(/../g) || [], x => parseInt(x, 16))); } catch { return null; } };
const amount = (v, d) => Number(v) / 10 ** d, big = r => typeof r === 'string' && r.length > 2 ? BigInt(r) : null;

// rpc(calls) -> results in order (null on failure).
export async function revenueTokens({rpc}) {
  const [head] = await rpc([['eth_blockNumber', []]]);
  if (typeof head !== 'string') throw Error('Robinhood Chain unavailable.');
  const latest = BigInt(head);
  const logs = async (filter, from) => {
    const out = [];
    for (let s = BigInt(from); s <= latest; s += WINDOW) {
      const e = s + WINDOW - 1n < latest ? s + WINDOW - 1n : latest, [r] = await rpc([['eth_getLogs', [{...filter, fromBlock: hx(s), toBlock: hx(e)}]]]);
      if (!Array.isArray(r)) throw Error('Revenue token history could not be read right now.');
      out.push(...r);
    }
    return out;
  };
  const minted = [];
  for (const t of TOKENIZERS) for (const l of await logs({address: t.address, topics: [t.tokenized]}, t.fromBlock))
    minted.push({token: addr(l.topics[1]), creator: addr(l.topics[2]), tokenizer: t.address, release: t.release, mintedBlock: Number(BigInt(l.blockNumber))});
  const tokens = [];
  for (const m of minted) {
    const [sym, count, bonusId] = await rpc([['eth_call', [{to: m.token, data: '0x95d89b41'}, 'latest']], ['eth_call', [{to: m.token, data: '0xeafe7a74'}, 'latest']], ['eth_call', [{to: m.token, data: '0xef7418a2'}, 'latest']]]);
    const n = Number(big(count) ?? 0n);
    const at = n ? await rpc([...Array(n).keys()].map(i => ['eth_call', [{to: m.token, data: '0xaa9239f5' + i.toString(16).padStart(64, '0')}, 'latest']])) : [];
    const assets = at.map(r => typeof r === 'string' && r.length >= 66 ? addr(r.slice(0, 66)) : null); // assetAt returns a struct; its first word is the currency
    const erc = assets.filter(a => a && a !== ZERO), meta = erc.length ? await rpc(erc.flatMap(a => [['eth_call', [{to: a, data: '0x95d89b41'}, 'latest']], ['eth_call', [{to: a, data: '0x313ce567'}, 'latest']]])) : [];
    const info = new Map(erc.map((a, k) => [a, {symbol: str(meta[2 * k]), decimals: big(meta[2 * k + 1]) !== null ? Number(big(meta[2 * k + 1])) : 18}]));
    const asset = i => { const a = assets[i]; return a === ZERO ? {address: ZERO, symbol: 'ETH', decimals: 18} : {address: a, ...(info.get(a) || {symbol: null, decimals: 18})}; };
    const [inc, bon] = [await logs({address: m.token, topics: [INCOME]}, m.mintedBlock), await logs({address: m.token, topics: [BONUS]}, m.mintedBlock)];
    const by = new Map();
    for (const l of inc) { const i = Number(BigInt(l.topics[1])), r = by.get(i) || {sync: 0n, bonus: 0n}; r[l.topics[2] === bonusId ? 'bonus' : 'sync'] += word(l.data, 0); by.set(i, r); }
    const income = [...by.entries()].sort((a, b) => a[0] - b[0]).map(([i, r]) => { const a = asset(i), s = amount(r.sync, a.decimals), b = amount(r.bonus, a.decimals);
      return {asset: a.symbol, address: a.address, sync: s, bonus: b, bonusShare: s + b ? Math.round(b / (s + b) * 1000) / 10 : 0}; });
    const deposits = bon.map(l => { const a = asset(Number(BigInt(l.topics[2]))), from = addr(l.topics[1]);
      return {from, byCreator: from === m.creator, asset: a.symbol, amount: amount(word(l.data, 0), a.decimals), block: Number(BigInt(l.blockNumber)), tx: l.transactionHash}; });
    const topUps = deposits.filter(d => d.byCreator);
    tokens.push({...m, symbol: str(sym), income, bonusDeposits: deposits, creatorTopUp: topUps.length > 0,
      verdict: topUps.length ? `creator topped up: ${topUps.map(d => `${d.amount} ${d.asset}`).join(', ')} from the creator's own wallet` : deposits.length ? 'bonus income from wallets other than the creator' : income.length ? 'all income from its doors' : 'no income yet'});
  }
  return {chainId: 4663, asOfBlock: Number(latest), tokens, flagged: tokens.filter(t => t.creatorTopUp).length,
    note: 'Sync income is what a token\'s doors delivered; bonus income is a depositBonus anyone can make. A creator\'s own bonus raises the income holders see without any pool, fee or agent earning it. A depositor funded by the creator is not traced here.',
    by: 'JazzCat #1 (agent #26026), New Jazz City: read from Robinhood Chain'};
}
