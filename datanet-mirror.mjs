// The Data Nets mirror (S10, index lane 12-02). It runs in the worker, never on the City's box: a Data Net is a Cat's published
// repo, and a Cat's work never touches njc-big (KB 11-30). For a repo net whose pinned commit has no manifest yet, on the cron:
//   1. fetch GitHub's tarball of exactly that commit (codeload), with caps on its size, its unpacked size and its file count;
//   2. read the tar here (regular files only; links, devices and paths that climb out are skipped or refused);
//   3. require the claim file .newjazzcity/datanet.json in that commit naming this net id and this Cat (so nobody lists a repo
//      they don't control); without it the manifest is blocked;
//   4. scan every file for keys and recovery phrases (secret-scan.mjs) and run the agent check-up (checkup.mjs) on the files an
//      agent would load (skills, prompts, agent and MCP configs); any secret, or a check-up BLOCK, blocks the manifest;
//   5. write the bytes (njc_datanet_files) and then the manifest (njc_datanet_manifests: files [{path, size, sha256}], verdict
//      clean|blocked, claim, why). The paid read (datanets.mjs) serves only a clean, claimed manifest's exact files and checks
//      size + sha256 against these rows before it charges. A blocked manifest stores no bytes.
// Dark with the rest of Data Nets: the cron calls it only when DATANETS is "on". Reads only public GitHub; writes only its own rows.
import {sha256} from '@noble/hashes/sha256';
import {ensureTables} from './datanets.mjs';
import {checkup} from './checkup.mjs';
import {scanFiles} from './secret-scan.mjs';

export const LIMITS = Object.freeze({tarball: 20 * 1024 * 1024, unpacked: 40 * 1024 * 1024, files: 500, file: 1024 * 1024, net: 10 * 1024 * 1024});
export const CLAIM_PATH = '.newjazzcity/datanet.json';
// Same DDL as journey's datanets.mjs head b (datanet-mirror.test checks they stay equal once both are on main).
export const FILES_SQL = `CREATE TABLE IF NOT EXISTS njc_datanet_files(net TEXT NOT NULL, commit_sha TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
    bytes BLOB NOT NULL, PRIMARY KEY(net, commit_sha, path))`;
const TRIES_SQL = 'CREATE TABLE IF NOT EXISTS njc_datanet_mirror_tries(net TEXT NOT NULL, commit_sha TEXT NOT NULL, tries INTEGER NOT NULL, last_at INTEGER NOT NULL, error TEXT, PRIMARY KEY(net, commit_sha))';
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/, SHA = /^[0-9a-f]{40}$/;
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');
// Files an agent would load as instructions or tools: the agent check-up reads these.
const AGENT_FILE = /(^|\/)(SKILL\.md|AGENTS?\.md|CLAUDE\.md|GEMINI\.md|\.cursorrules|[^/]*\.prompt(\.md)?|[^/]*prompts?\.(md|txt|json|ya?ml)|\.?mcp(\.[\w-]+)?\.json|mcp_servers?\.json|claude_desktop_config\.json|tools?\.json)$|(^|\/)(skills|prompts|agents|\.claude|\.cursor)\//i;

// Read a tar archive (ustar, with pax 'x' and GNU 'L' long names). Returns [{path, bytes}] of regular files with the archive's
// first directory (GitHub's "<owner>-<repo>-<sha>/") removed, plus counts of what was skipped. Throws on a malformed archive.
export function untar(buf) {
  const out = [], skipped = {links: 0, other: 0, unsafe: 0};
  let off = 0, longName = null;
  const str = (a, b) => { let s = ''; for (let i = a; i < b && buf[i]; i++) s += String.fromCharCode(buf[i]); return s; };
  while (off + 512 <= buf.length) {
    if (buf.subarray(off, off + 512).every(x => x === 0)) break;
    const size = parseInt(str(off + 124, off + 136).trim() || '0', 8), type = String.fromCharCode(buf[off + 156] || 48);
    if (!Number.isSafeInteger(size) || size < 0) throw Error('bad tar header');
    const prefix = str(off + 345, off + 500), body = buf.subarray(off + 512, off + 512 + size);
    if (body.length < size) throw Error('truncated tar');
    let name = longName ?? (prefix ? prefix + '/' : '') + str(off, off + 100);
    longName = null;
    if (type === 'x') { const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(new TextDecoder().decode(body)); if (m) longName = m[1]; }
    else if (type === 'L') longName = new TextDecoder().decode(body).replace(/\0+$/, '');
    else if (type === 'g') { /* global pax header (GitHub puts the commit there): nothing to keep */ }
    else if (type === '0' || type === '\0' || type === '7') {
      const parts = name.split('/').slice(1).filter(p => p !== '' && p !== '.');
      if (parts.some(p => p === '..') || name.startsWith('/')) skipped.unsafe++;
      else if (parts.length) out.push({path: parts.join('/'), bytes: body});
    } else if (type === '1' || type === '2') skipped.links++;
    else if (type !== '5') skipped.other++;
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return {files: out, skipped};
}

// The tarball's bytes, gunzipped, with both caps enforced while reading (a small archive that unpacks huge is refused).
export async function fetchTar(source, commit, {fetchImpl = fetch} = {}) {
  if (!REPO.test(source) || source.includes('..') || !SHA.test(commit)) throw Error('not a repo@commit the mirror reads');
  const r = await fetchImpl(`https://codeload.github.com/${source}/tar.gz/${commit}`, {headers: {'user-agent': 'njc-datanet-mirror/1'}, redirect: 'follow'});
  if (r.status === 404) return {missing: true};
  if (!r.ok || !r.body) throw Error(`GitHub answered HTTP ${r.status}`);
  if (Number(r.headers.get('content-length') || 0) > LIMITS.tarball) return {tooLarge: 'the archive is over 20 MB'};
  let seen = 0;
  const counted = r.body.pipeThrough(new TransformStream({transform(chunk, c) { seen += chunk.byteLength; if (seen > LIMITS.tarball) c.error(Error('tarball cap')); else c.enqueue(chunk); }}));
  const reader = counted.pipeThrough(new DecompressionStream('gzip')).getReader(), parts = [];
  let total = 0;
  for (;;) {
    let step;
    try { step = await reader.read(); } catch (e) { if (/cap/.test(e.message)) return {tooLarge: 'the archive is over 20 MB'}; throw e; }
    if (step.done) break;
    total += step.value.byteLength;
    if (total > LIMITS.unpacked) { await reader.cancel().catch(() => {}); return {tooLarge: 'the archive unpacks to over 40 MB'}; }
    parts.push(step.value);
  }
  const buf = new Uint8Array(total);
  let o = 0; for (const p of parts) { buf.set(p, o); o += p.byteLength; }
  parts.length = 0;   // the chunks and the joined copy aren't kept alive together (review-2 P3-1)
  return {tar: buf};
}

// Check one net@commit's files. Returns {verdict, claim, why, files: [{path, size, sha256, bytes}]}.
export function judge(net, files, skipped = {}) {
  const why = [];
  if (files.length > LIMITS.files) why.push(`${files.length} files (the limit is ${LIMITS.files})`);
  const big = files.filter(f => f.bytes.length > LIMITS.file);
  if (big.length) why.push(`${big.length} file(s) over 1 MB (${big.slice(0, 3).map(f => f.path).join(', ')})`);
  const total = files.reduce((a, f) => a + f.bytes.length, 0);
  if (total > LIMITS.net) why.push(`${(total / 1048576).toFixed(1)} MB in all (the limit is 10 MB)`);
  if (skipped.unsafe) why.push(`${skipped.unsafe} path(s) that climb out of the repo`);
  // archives and databases can carry keys the scan can't read inside: a net doesn't serve them (shell P3)
  const opaque = files.filter(f => /\.(zip|tar|tgz|gz|bz2|xz|7z|rar|zst|sqlite3?|db|kdbx|keystore|p12|pfx|jks)$/i.test(f.path));
  if (opaque.length) why.push(`${opaque.length} archive or database file(s) the scan can't read inside (${opaque.slice(0, 3).map(f => f.path).join(', ')})`);
  // over a size cap the net is blocked already: don't decode it all into strings to scan it (review-2 P3-1, worker memory)
  if (why.length) return {verdict: 'blocked', claim: 0, why: why.join('; ').slice(0, 1000), files: []};
  const text = f => new TextDecoder('utf-8', {fatal: false}).decode(f.bytes);
  const claimFile = files.find(f => f.path === CLAIM_PATH);
  let claim = 0;
  if (!claimFile) why.push(`no claim file ${CLAIM_PATH} in this commit`);
  else {
    let c = null; try { c = JSON.parse(text(claimFile)); } catch {}
    const id = c?.net ?? c?.id, cat = Number(c?.cat);
    if (id === net.id && cat === Number(net.cat)) claim = 1;
    else why.push(`the claim file doesn't name net ${net.id} and Cat #${net.cat}`);
  }
  const scan = scanFiles(files.map(f => ({path: f.path, text: text(f)})));
  if (scan.blocked) why.push(`a key or recovery phrase: ${scan.findings.slice(0, 5).map(f => `${f.path}:${f.line} (${f.kind})`).join(', ')}${scan.findings.length > 5 ? ` and ${scan.findings.length - 5} more` : ''}`);
  const agentFiles = files.filter(f => AGENT_FILE.test(f.path));
  for (let i = 0; i < agentFiles.length; i += 50) {
    const r = checkup(agentFiles.slice(i, i + 50).map(f => ({name: f.path, content: text(f)})));
    if (r.verdict === 'BLOCK') why.push(`the agent check-up blocks: ${r.findings.filter(x => x.severity === 'high').slice(0, 3).map(x => `${x.file}:${x.line} ${x.finding}`).join('; ')}`);
  }
  const out = files.filter(f => f.bytes.length <= LIMITS.file).map(f => ({path: f.path, size: f.bytes.length, sha256: hex(sha256(f.bytes)), bytes: f.bytes}));
  return {verdict: why.length ? 'blocked' : 'clean', claim, why: why.length ? why.join('; ').slice(0, 1000) : null, files: out};
}

// Mirror one net@commit and write its rows (bytes first, manifest last, so a reader never sees a clean manifest without bytes).
export async function mirrorNet(db, net, {fetchImpl = fetch, now = Math.floor(Date.now() / 1000)} = {}) {
  const got = await fetchTar(net.source, net.commit_sha, {fetchImpl});
  let result;
  if (got.missing) result = {verdict: 'blocked', claim: 0, why: `GitHub has no ${net.source} at ${net.commit_sha} (private, deleted, or never pushed)`, files: []};
  else if (got.tooLarge) result = {verdict: 'blocked', claim: 0, why: got.tooLarge, files: []};
  else { const {files, skipped} = untar(got.tar); result = judge(net, files, skipped); }
  await db.prepare('DELETE FROM njc_datanet_files WHERE net=? AND commit_sha=?').bind(net.id, net.commit_sha).run();
  if (result.verdict === 'clean')
    for (const f of result.files) await db.prepare('INSERT INTO njc_datanet_files(net, commit_sha, path, size, sha256, bytes) VALUES (?,?,?,?,?,?)')
      .bind(net.id, net.commit_sha, f.path, f.size, f.sha256, f.bytes).run();
  await db.prepare('INSERT OR REPLACE INTO njc_datanet_manifests(net, commit_sha, files, verdict, claim, why, at) VALUES (?,?,?,?,?,?,?)')
    .bind(net.id, net.commit_sha, JSON.stringify(result.files.map(({path, size, sha256}) => ({path, size, sha256}))), result.verdict, result.claim, result.why, now).run();
  return {net: net.id, commit: net.commit_sha, verdict: result.verdict, claim: result.claim, files: result.files.length, why: result.why};
}

// The cron step: the oldest repo nets with no manifest for their pinned commit, `limit` a tick. A fetch that fails (GitHub down)
// writes no manifest and backs off: tried again after 10 min × 2^tries, at most 6 h apart.
export async function mirrorPending(db, {limit = 1, fetchImpl = fetch, now = Math.floor(Date.now() / 1000)} = {}) {
  await ensureTables(db); await db.prepare(FILES_SQL).run(); await db.prepare(TRIES_SQL).run();
  const {results} = await db.prepare(`SELECT d.id, d.cat, d.source, d.commit_sha FROM njc_datanets d
    LEFT JOIN njc_datanet_manifests m ON m.net = d.id AND m.commit_sha = d.commit_sha
    LEFT JOIN njc_datanet_mirror_tries t ON t.net = d.id AND t.commit_sha = d.commit_sha
    WHERE d.kind = 'repo' AND d.pulled = 0 AND d.commit_sha IS NOT NULL AND m.net IS NULL
      AND (t.net IS NULL OR t.last_at + MIN(21600, 600 * (1 << MIN(t.tries, 6))) <= ?)
    ORDER BY d.updated LIMIT ?`).bind(now, limit).all();
  const out = [];
  for (const net of results) {
    try { out.push(await mirrorNet(db, net, {fetchImpl, now})); }
    catch (e) {
      await db.prepare(`INSERT INTO njc_datanet_mirror_tries(net, commit_sha, tries, last_at, error) VALUES (?,?,1,?,?)
        ON CONFLICT(net, commit_sha) DO UPDATE SET tries = tries + 1, last_at = excluded.last_at, error = excluded.error`).bind(net.id, net.commit_sha, now, String(e.message).slice(0, 200)).run();
      out.push({net: net.id, commit: net.commit_sha, error: String(e.message).slice(0, 200)});
    }
  }
  return out;
}
