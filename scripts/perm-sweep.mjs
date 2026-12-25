try { const {readFileSync: mlr, realpathSync: mlp} = await import('node:fs'), {pathToFileURL: mlu} = await import('node:url'); if (mlu(mlp(process.argv[1])).href === import.meta.url && JSON.parse(mlr(process.env.MINT_OPEN_LOCK || '/srv/njc/run/mint-open.lock', 'utf8')).until > Date.now()) process.exit(0); } catch {} // mint-open lock (mint sender, 12-04): a mint open is firing, stay off the RPC
// Granted-signers sweep (KB 12-04, pq-perm-d1). Every PermissionUpdated(owner, caller, bool) a JazzCat wallet emits (Tokenbound
// setPermissions) goes into D1 (njc_cat_permissions, migrations/0027), with how far each wallet has been read
// (njc_cat_permission_sweep), so the worker never reads logs for it (cat-permissions.mjs). Run by the approvals sweep every 10
// minutes, after it has listed the Cat wallets (/srv/njc/state/approvals-sweep.json). Read-only on chain:
//   - backfill, once per wallet: the wallet's own logs (one address, one topic: the official node serves 10M-block windows) from
//     its creation to where the forward read began;
//   - forward: every PermissionUpdated on the chain in 5,000-block windows (one topic, no address), kept for Cat wallets.
// Rows not yet written (the table missing until 0027 is applied, or D1 down) stay in the state and go with the next run.
// Usage: node scripts/perm-sweep.mjs [--dry] [--state path] [--wallets path]
import {readFileSync, writeFileSync, renameSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PERMISSION_UPDATED, permissionRows, permissionSql} from '../cat-permissions.mjs';

const RPC = 'https://rpc.mainnet.chain.robinhood.com', WINDOW = 10_000_000, SCAN = 5_000, FORWARD_PER_RUN = 60;
const hexN = n => '0x' + n.toString(16), sleep = ms => new Promise(r => setTimeout(r, ms));

async function rpcCall(method, params) {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(RPC, {method: 'POST', headers: {'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (NewJazzCity permissions sweep)'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    if (j && !j.error) return j.result;
    if (j?.error && j.error.code !== 429 && !/rate|limit|timeout/i.test(j.error.message || '')) throw Error('Robinhood Chain RPC: ' + String(j.error.message).slice(0, 200));
    await sleep(1500 * (i + 1));
  }
  throw Error('Robinhood Chain RPC did not answer');
}

/// One run. state: {backfilled: {wallet: cat}, forward, pending: [rows], added: [{wallet, cat}]} (changed in place); wallets:
/// {address: {cat, created}}; rpc(method, params); write(sqlText) throws when D1 refuses. Returns what it did.
export async function sweep({state, wallets, rpc, write, dry = false, pause = 300}) {
  state.backfilled ||= {}; state.pending ||= []; state.added ||= [];
  const head = Number(BigInt(await rpc('eth_blockNumber', [])));
  if (state.forward == null) state.forward = head + 1;
  const logs = async (filter, from, to, step) => { const out = [];
    for (let a = from; a <= to; a += step) { out.push(...await rpc('eth_getLogs', [{...filter, fromBlock: hexN(a), toBlock: hexN(Math.min(to, a + step - 1))}])); if (pause) await sleep(pause); }
    return out; };
  // backfill: each wallet not yet read, from its creation to just before the forward read began
  let backfilled = 0, found = 0;
  for (const [wallet, w] of Object.entries(wallets)) { if (state.backfilled[wallet] != null) continue;
    const rows = permissionRows(await logs({address: wallet, topics: [PERMISSION_UPDATED]}, w.created, state.forward - 1, WINDOW), wallets);
    state.pending.push(...rows); found += rows.length; state.backfilled[wallet] = w.cat; state.added.push({wallet, cat: w.cat}); backfilled++; }
  // forward: the chain since then, every PermissionUpdated, kept for Cat wallets
  let windows = 0;
  while (state.forward <= head && windows < FORWARD_PER_RUN) { const to = Math.min(head, state.forward + SCAN - 1);
    const rows = permissionRows(await rpc('eth_getLogs', [{topics: [PERMISSION_UPDATED], fromBlock: hexN(state.forward), toBlock: hexN(to)}]), wallets);
    state.pending.push(...rows); found += rows.length; state.forward = to + 1; windows++; if (pause) await sleep(pause); }
  const through = state.forward - 1, sql = permissionSql(state.pending, {added: state.added, through});
  let written = false, waiting = null;
  if (!dry) { try { await write(sql.join(';\n') + ';\n'); written = true; } catch (e) { waiting = String(e?.stderr || e?.message || e).replace(/\s+/g, ' ').slice(0, 240); } }
  const out = {head, through, wallets: Object.keys(wallets).length, backfilled, windows, found, pending: state.pending.length, events: state.pending.slice(), written, ...(waiting ? {waiting} : {})};
  if (written) { state.pending = []; state.added = []; state.written = (state.written || 0) + out.pending; }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2), arg = k => args.includes(k) ? args[args.indexOf(k) + 1] : null, dry = args.includes('--dry');
  const STATE = arg('--state') || '/srv/njc/state/perm-sweep.json', WALLETS = arg('--wallets') || '/srv/njc/state/approvals-sweep.json';
  const state = (() => { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return {}; } })();
  const wallets = JSON.parse(readFileSync(WALLETS, 'utf8')).wallets || {};
  // As plain queries (--command): a --file import makes D1 unavailable while it runs (wrangler says so), and this writes every
  // run. Only a write too large for one argument (the first backfill of many events) goes as a file.
  const write = text => { const wr = args => execFileSync('npx', ['--no-install', 'wrangler', 'd1', 'execute', 'njc-quest', '--remote', ...args, '--yes'], {cwd: '/srv/njc/integration/rh-tx-explain', stdio: ['ignore', 'ignore', 'pipe']});
    if (text.length < 100_000) return wr(['--command', text]);
    writeFileSync('/tmp/perm-sweep.sql', text); return wr(['--file', '/tmp/perm-sweep.sql']); };
  const r = await sweep({state, wallets, rpc: rpcCall, write, dry});
  if (!dry) { writeFileSync(STATE + '.tmp', JSON.stringify(state)); renameSync(STATE + '.tmp', STATE); }
  console.log(JSON.stringify({at: new Date().toISOString(), ...r, events: r.events.slice(0, 20)}));
}
