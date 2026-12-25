import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('Worker source does not use the unsupported fetch redirect mode', async () => {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const ignored = new Set(['node_modules', 'audits', 'evals', 'examples', 'fixtures', 'qa', 'scripts']);
  const forbidden = /(?:\bredirect|["'`]redirect["'`])(?:\s*:\s*|\s*\]?\s*=\s*)(['"`])error\1/g;
  const violations = [];
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    for (const file of await readdir(directory, {withFileTypes: true})) {
      if (file.name.startsWith('.') || ignored.has(file.name)) continue;
      const path = join(directory, file.name);
      if (file.isDirectory()) pending.push(path);
      if (!file.isFile() || !/\.(?:[cm]?js|tsx?)$/.test(file.name) || /\.(?:test|spec)\.[^.]+$/.test(file.name)) continue;
      const source = await readFile(path, 'utf8');
      for (const match of source.matchAll(forbidden)) {
        violations.push(path.slice(root.length) + ':' + source.slice(0, match.index).split('\n').length);
      }
    }
  }
  assert.deepEqual(violations, [], 'Use manual redirect mode and reject 3xx explicitly.');
});
