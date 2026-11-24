// Title for AI agents (KB 11-24): keep the stored core title of every ERC-8004 agent on Robinhood Chain current.
// Each round re-reads the stalest agents, plus any new ones past the highest stored id, in Multicall3 batches:
// holder, agent wallet, controller (DoJ Standard No. 1), and the wallet's ETH, USDG and $JAZZ. Holds no key, signs nothing.
const MC = '0xca11bde05977b3631167028862be2a173976ca11', REG = '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432';
const RES = '0x8955eccc6a4cb38edbdac58f17c96a3c532c24c1', USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', JAZZ = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const PER_ROUND = 900, NEW_PER_ROUND = 200, BATCH = 150;
const word = v => BigInt(v).toString(16).padStart(64, '0'), addr = a => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');

// aggregate3((address target, bool allowFailure, bytes callData)[]) with allowFailure on every call.
export function encodeAggregate3(calls) {
  const bodies = calls.map(([to, data]) => { const d = data.replace(/^0x/, ''), len = d.length / 2, pad = d.padEnd(Math.ceil(len / 32) * 64, '0');
    return addr(to) + word(1) + word(96) + word(len) + pad; });
  let off = calls.length * 32; const heads = bodies.map(b => { const h = word(off); off += b.length / 2; return h; });
  return '0x82ad56cb' + word(32) + word(calls.length) + heads.join('') + bodies.join('');
}
// (bool success, bytes returnData)[] -> [{ok, data}] with data as hex without 0x.
export function decodeAggregate3(hex) {
  const h = hex.replace(/^0x/, ''), at = i => BigInt('0x' + h.slice(i * 64, i * 64 + 64));
  const base = Number(at(0)) / 32, n = Number(at(base)), out = [];
  for (let i = 0; i < n; i++) {
    const p = base + 1 + Number(at(base + 1 + i)) / 32, ok = at(p) === 1n, dAt = p + Number(at(p + 1)) / 32, len = Number(at(dAt));
    out.push({ok, data: h.slice((dAt + 1) * 64, (dAt + 1) * 64 + len * 2)});
  }
  return out;
}
const wordAt = (d, i) => d.slice(i * 64, i * 64 + 64), asAddr = w => '0x' + w.slice(24), asInt = w => BigInt('0x' + (w || '0'));
const checksumless = a => a.toLowerCase();

// Read core titles for ids. call(to, data) -> hex result of eth_call.
export async function readCore(ids, call) {
  const out = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const r1 = decodeAggregate3(await call(MC, encodeAggregate3(chunk.flatMap(id => [[REG, '0x6352211e' + word(id)], [REG, '0x00339509' + word(id)], [RES, '0x3cfd6383' + word(id)]]))));
    const rows = chunk.map((id, k) => {
      const [o, w, c] = r1.slice(k * 3, k * 3 + 3);
      if (!o?.ok || o.data.length < 64) return {id, missing: true};
      const owner = asAddr(wordAt(o.data, 0)), aw = w?.ok && w.data.length >= 64 ? asAddr(wordAt(w.data, 0)) : null;
      const wallet = aw && !/^0x0{40}$/.test(aw) ? aw : owner;
      const control = c?.ok && c.data.length >= 256 ? {root: asAddr(wordAt(c.data, 0)), depth: Number(asInt(wordAt(c.data, 2))), guarded: asInt(wordAt(c.data, 3)) === 1n} : null;
      return {id, owner, wallet, separate: wallet !== owner, control};
    });
    const live = rows.filter(r => !r.missing);
    if (live.length) {
      const r2 = decodeAggregate3(await call(MC, encodeAggregate3(live.flatMap(r => [[MC, '0x4d2301cc' + addr(r.wallet)], [USDG, '0x70a08231' + addr(r.wallet)], [JAZZ, '0x70a08231' + addr(r.wallet)]]))));
      live.forEach((r, k) => { const [e, u, j] = r2.slice(k * 3, k * 3 + 3); const v = x => x?.ok && x.data.length >= 64 ? String(asInt(wordAt(x.data, 0))) : null;
        r.eth = v(e); r.usdg = v(u); r.jazz = v(j); });
    }
    out.push(...rows);
  }
  return out;
}

const RPCS = ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com', 'https://4663.rpc.thirdweb.com'];
async function publicCall(to, data) {
  for (const u of RPCS) {
    try { const j = await (await fetch(u, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{to, data}, 'latest']})})).json();
      if (j.result) return j.result; } catch {}
  }
  throw Error('no RPC answered');
}
export async function refreshTitles(env, {call = publicCall, read = ids => readCore(ids, call), now = Date.now()} = {}) {
  const db = env.QDB; if (!db) return {error: 'no city database bound'};
  const stale = (await db.prepare(`SELECT id FROM agent_core ORDER BY observed LIMIT ${PER_ROUND}`).all()).results.map(r => r.id);
  const max = (await db.prepare('SELECT MAX(id) m FROM agent_core').first())?.m || 0;
  const fresh = Array.from({length: NEW_PER_ROUND}, (_, i) => max + 1 + i);
  const rows = await read([...stale, ...fresh]);
  const found = rows.filter(r => !r.missing && (stale.includes(r.id) || r.id <= max + NEW_PER_ROUND));
  // New ids count only up to the first missing one; registrations are sequential.
  const firstGap = rows.find(r => r.missing && r.id > max)?.id ?? Infinity;
  const keep = found.filter(r => r.id <= max || r.id < firstGap);
  const stmt = db.prepare('INSERT OR REPLACE INTO agent_core (id,owner,wallet,separate_wallet,control_root,control_depth,guarded,eth,usdg,jazz,observed) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const writes = keep.map(r => stmt.bind(r.id, r.owner, r.wallet, r.separate ? 1 : 0, r.control?.root ?? null, r.control?.depth ?? null, r.control?.guarded ? 1 : 0, r.eth, r.usdg, r.jazz, now));
  for (let i = 0; i < writes.length; i += 100) await db.batch(writes.slice(i, i + 100));
  return {refreshed: keep.filter(r => r.id <= max).length, added: keep.filter(r => r.id > max).length, highest: Math.max(max, ...keep.map(r => r.id))};
}
