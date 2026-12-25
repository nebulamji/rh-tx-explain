#!/usr/bin/env node
// Installs the mint-open lock guard (mint-sender.mjs LOCK_GUARDS) at the top of the box's RPC-heavy timer scripts, so that while
// a mint open is firing (the sender's lock, 10 s before to 20 s after) they exit quietly and the official node's request window
// is spent on the mints (KB 12-04). For each file: .mjs, .py or .sh; the guard goes after the shebang (and, in Python, after any
// encoding or __future__ lines); a file that already has it is left alone.
// Usage: node scripts/mint-lock-guard.mjs [--apply] file...
//   without --apply it only says what it would do. With --apply, each file is first copied to <file>.bak-20261204 (an existing
//   backup is kept), then rewritten with its mode kept, then syntax-checked (node --check, Python's ast, bash -n); a file that
//   fails its check is restored from the backup. Prints the diff of each change.
import {readFileSync, writeFileSync, copyFileSync, existsSync, statSync, chmodSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
import {withGuard} from '../mint-sender.mjs';

const args = process.argv.slice(2), APPLY = args.includes('--apply'), files = args.filter(a => a !== '--apply');
const SUFFIX = '.bak-20261204';
const langOf = f => f.endsWith('.mjs') ? 'js' : f.endsWith('.py') ? 'py' : f.endsWith('.sh') ? 'sh' : null;

const check = (f, lang) => lang === 'js' ? spawnSync('node', ['--check', f], {encoding: 'utf8'})
  : lang === 'py' ? spawnSync('python3', ['-I', '-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read(), sys.argv[1])', f], {encoding: 'utf8'})
  : spawnSync('bash', ['-n', f], {encoding: 'utf8'});

for (const f of files) {
  const lang = langOf(f);
  if (!lang || !existsSync(f)) { console.log(`skip ${f}: ${lang ? 'missing' : 'not .mjs, .py or .sh'}`); continue; }
  const src = readFileSync(f, 'utf8'), next = withGuard(src, lang);
  if (next == null) { console.log(`ok   ${f}: already guarded`); continue; }
  if (!APPLY) { console.log(`would guard ${f} (${lang})`); continue; }
  const bak = f + SUFFIX;
  if (!existsSync(bak)) copyFileSync(f, bak);
  const mode = statSync(f).mode;
  writeFileSync(f, next); chmodSync(f, mode);
  const c = check(f, lang);
  if (c.status !== 0) { copyFileSync(bak, f); chmodSync(f, mode); console.log(`FAIL ${f}: syntax check failed, restored from ${bak}\n${(c.stderr || '').slice(0, 400)}`); continue; }
  console.log(`guarded ${f} (${lang}); backup ${bak}`);
  try { execFileSync('diff', ['-u', bak, f], {encoding: 'utf8'}); } catch (e) { process.stdout.write(e.stdout || ''); }
}
