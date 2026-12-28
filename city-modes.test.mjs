// The city round honors a Cat's modes: only modes signed under the Cat's current control epoch count, and a Cat whose
// modes list the work it does never takes another kind; and only Cats whose dues are paid (Cat Calls ON days, plan P3-13)
// take new work. In-memory D1; no chain or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {cityRound, jobKind} from './city.mjs';

const NOW = Date.now(), E1 = '0x' + '1'.repeat(64), E2 = '0x' + '2'.repeat(64);
function fakeDb({cats, modes, jobs, paid = cats.map(c => c.cat)}) {
  const bids = [], rounds = [];
  const db = {bids, rounds, prepare(sql) {
    const q = {args: [], bind(...a) { this.args = a; return this; },
      async all() {
        if (/FROM city_cats WHERE active=1/.test(sql)) return {results: cats};
        if (/FROM cat_modes/.test(sql)) { if (!modes) throw Error('no such table: cat_modes'); return {results: modes.filter(m => this.args.includes(m.cat))}; }
        if (/FROM city_bids b JOIN/.test(sql)) return {results: []};
        if (/FROM cat_calls_on WHERE paid_until > \?/.test(sql)) { if (paid === null) throw Error('no such table: cat_calls_on'); if (paid === 'down') throw Error('D1 is down');
          return {results: paid.filter(c => this.args.slice(1).includes(c)).map(c => ({cat: c}))}; }
        if (/WHERE status='open'/.test(sql)) return {results: jobs};
        return {results: []};
      },
      async run() { if (/INSERT OR IGNORE INTO city_bids/.test(sql)) bids.push({job: this.args[0], cat: this.args[3]}); if (/INSERT INTO city_rounds/.test(sql)) rounds.push(JSON.parse(this.args[1])); return {}; },
      async first() {
        if (!/^SELECT 1 FROM city_cats/.test(sql)) return null;
        const c = cats.find(c => c.cat === this.args[0]);
        return c && [c.cat, c.expires, c.holder, c.control, c.grant_json].every((value, i) => this.args[i] === value) ? {ok: 1} : null;
      }};
    return q;
  }, async batch() { return []; }};
  return db;
}
const cat = (n, control, holder = '0x' + String(n).repeat(40).slice(0, 40)) => ({cat: n, holder, control, expires: NOW / 1000 + 86400, checked: NOW, grant_json: '{}'});
const env = db => ({QDB: db});
const deps = {run: {}, catWallet: async n => '0x' + 'c'.repeat(39) + n % 10, jazzOf: async () => '0x0', skillsOf: async () => new Set()};

test('job kinds in the modes vocabulary', () => {
  assert.equal(jobKind({read: 'money-trail'}), 'reads');
  assert.equal(jobKind({read: 'money-trail', parent: 'abc'}), 'subcontracts');
  assert.equal(jobKind({escrow: 'brainchain'}), 'grading');
  assert.equal(jobKind({}), 'city_jobs');
});

test('a Cat whose live modes exclude reads never takes a read job; another Cat does', async () => {
  const db = fakeDb({cats: [cat(5, E1), cat(6, E1)], modes: [{cat: 5, epoch: E1, params: JSON.stringify({work: ['city_jobs'], maxSpendUsdgPerDay: 5, kittens: 'off'})}],
    jobs: [{id: 'j1', read: 'money-trail'}, {id: 'j2', read: 'income-read', hire_cat: 5}]});
  const r = await cityRound(env(db), deps);
  assert.deepEqual(db.bids, [{job: 'j1', cat: 6}]);
  assert.deepEqual(r.skippedByModes, [{job: 'j2', cat: 5, kind: 'reads'}]);
  assert.deepEqual(r.modes, [{cat: 5, work: ['city_jobs'], maxSpendUsdgPerDay: 5, kittens: 'off', enforced: ['work']}]);
  assert.deepEqual(db.rounds[0].modes, r.modes);
});

test('modes signed under an earlier control epoch are void, and a missing table changes nothing', async () => {
  const db = fakeDb({cats: [cat(5, E2)], modes: [{cat: 5, epoch: E1, params: JSON.stringify({work: ['grading']})}], jobs: [{id: 'j1', read: 'money-trail'}]});
  const r = await cityRound(env(db), deps);
  assert.deepEqual(db.bids, [{job: 'j1', cat: 5}]); assert.equal(r.modes, undefined);
  const db2 = fakeDb({cats: [cat(5, E1)], modes: null, jobs: [{id: 'j1', read: 'money-trail'}]});
  const r2 = await cityRound(env(db2), deps);
  assert.deepEqual(db2.bids, [{job: 'j1', cat: 5}]); assert.deepEqual(r2.errors, []);
});

// P0 12-27 + review 12-28 P2 (check-hold.mjs): a job naming a held read is not taken (no bid), so no Cat is tied to work the
// round won't deliver; other read jobs are taken as before, and with nothing held the same job is taken.
test('held reads are never taken: no bid, the job stays open and is reported; other reads still are', async () => {
  const jobs = [{id: 'p1', read: 'poison-check'}, {id: 'f1', read: 'full-check', hire_cat: 6}, {id: 'm1', read: 'money-trail'}];
  const db = fakeDb({cats: [cat(5, E1), cat(6, E1)], modes: [], jobs});
  const r = await cityRound(env(db), {...deps, held: new Set(['poison-check', 'send-check', 'full-check'])});
  assert.deepEqual(db.bids.map(b => b.job), ['m1']);
  assert.deepEqual(r.heldReads, [{job: 'p1', read: 'poison-check'}, {job: 'f1', read: 'full-check'}]);
  const db2 = fakeDb({cats: [cat(5, E1), cat(6, E1)], modes: [], jobs});
  await cityRound(env(db2), {...deps, held: new Set()});
  assert.deepEqual(db2.bids.map(b => b.job).sort(), ['f1', 'm1', 'p1']);
});

test('when no live Cat may do a job, it is left open and reported', async () => {
  const db = fakeDb({cats: [cat(5, E1)], modes: [{cat: 5, epoch: E1, params: JSON.stringify({work: ['verify']})}], jobs: [{id: 'j1', read: 'money-trail'}]});
  const r = await cityRound(env(db), deps);
  assert.deepEqual(db.bids, []); assert.deepEqual(r.skippedByModes, [{job: 'j1', kind: 'reads'}]);
});

test('tiers: among holders\' Cats, the one holding more $JAZZ in its own wallet takes the job first', async () => {
  const db = fakeDb({cats: [cat(7, E1), cat(8, E1)], jobs: [{id: 'j1', read: 'money-trail'}]});
  const wallets = {7: '0x' + 'c'.repeat(39) + '7', 8: '0x' + 'c'.repeat(39) + '8'};
  const bandleader = '0x' + (10_000_000n * 10n ** 18n).toString(16);
  await cityRound(env(db), {...deps, jazzOf: async w => w === wallets[8] ? bandleader : '0x0'});
  assert.deepEqual(db.bids, [{job: 'j1', cat: 8}]);
});

test('skills: a Cat with the job\'s skill equipped takes it before a higher-tier Cat without it', async () => {
  const db = fakeDb({cats: [cat(7, E1), cat(8, E1)], jobs: [{id: 'j1', read: 'money-trail'}, {id: 'j2', read: 'poison-check'}]});
  const wallets = {7: '0x' + 'c'.repeat(39) + '7', 8: '0x' + 'c'.repeat(39) + '8'};
  const bandleader = '0x' + (10_000_000n * 10n ** 18n).toString(16);
  const r = await cityRound(env(db), {...deps, jazzOf: async w => w === wallets[8] ? bandleader : '0x0', skillsOf: async w => new Set(w === wallets[7] ? ['money-trail'] : [])});
  assert.deepEqual(db.bids, [{job: 'j1', cat: 7}, {job: 'j2', cat: 8}]);
  assert.deepEqual(r.took, [{job: 'j1', cat: 7, skill: 'money-trail'}, {job: 'j2', cat: 8}]);
});

test('dues: only Cats with paid Cat Calls ON days take new work; the round says who and why', async () => {
  const db = fakeDb({cats: [cat(5, E1), cat(6, E1)], paid: [6], jobs: [{id: 'j1', read: 'money-trail'}, {id: 'j2', read: 'income-read', hire_cat: 5}]});
  const r = await cityRound(env(db), deps);
  assert.deepEqual(db.bids, [{job: 'j1', cat: 6}], 'the unpaid Cat takes nothing, even the job that hires it');
  assert.deepEqual(r.waiting, [{job: 'j2', cat: 5, why: 'dues unpaid'}]);
  assert.deepEqual(r.dues.paid, [6]); assert.deepEqual(r.dues.unpaid, [5]); assert.equal(r.dues.usdPerDay, 0.25);
  assert.match(r.dues.rule, /\$0\.25 a day in \$JAZZ, sent to JazzFeeFlow and burned/);
  assert.deepEqual(db.rounds[0].dues, r.dues, 'in the stored round report');
});

test('dues: nobody paid (no table yet) or an unreadable table means no new work, said plainly', async () => {
  const db = fakeDb({cats: [cat(5, E1)], paid: null, jobs: [{id: 'j1', read: 'money-trail'}]});
  const r = await cityRound(env(db), deps);
  assert.deepEqual(db.bids, []); assert.deepEqual(r.dues.unpaid, [5]); assert.match(r.dues.note, /No Cat in the city has paid its dues/); assert.deepEqual(r.errors, []);
  const db2 = fakeDb({cats: [cat(5, E1)], paid: 'down', jobs: [{id: 'j1', read: 'money-trail'}]});
  const r2 = await cityRound(env(db2), deps);
  assert.deepEqual(db2.bids, [], 'fail closed'); assert.deepEqual(r2.errors, [{dues: 'D1 is down'}]);
});

test('an expired enrollment never takes new work, even when it was checked moments ago (the /enter end date)', async () => {
  const gone = {...cat(5, E1), expires: NOW / 1000 - 60, checked: NOW};   // ended a minute ago, checked just now
  const db = fakeDb({cats: [gone, cat(6, E1)], modes: [], jobs: [{id: 'j1', read: 'money-trail'}, {id: 'j2', read: 'income-read', hire_cat: 5}]});
  const updates = []; const prep = db.prepare.bind(db);
  db.prepare = sql => { const q = prep(sql); const run = q.run.bind(q); q.run = async () => { if (/UPDATE city_cats SET active=0/.test(sql)) { updates.push(q.args); await run(); return {meta: {changes: 1}}; } return run(); }; return q; };
  const r = await cityRound(env(db), deps);
  assert.deepEqual(db.bids, [{job: 'j1', cat: 6}], 'only the live Cat bids; the expired one takes nothing, not even a job that hires it');
  assert.ok(updates.length === 1, 'one guarded switch-off statement');
  assert.ok(r.dropped.some(d => d.cat === 5 && d.why === 'expired'));
  assert.ok(updates.some(a => a[1] === 5), 'the expired enrollment is switched off');
});

test('past its end date, a Cat that owes taken work still delivers it, and bids on nothing new (Codex P1)', async () => {
  const owing = {...cat(5, E1), expires: NOW / 1000 - 60, checked: NOW};
  const db = fakeDb({cats: [owing, cat(6, E1)], modes: [], jobs: [{id: 'j1', read: 'money-trail', hire_cat: 5}]});
  const prep = db.prepare.bind(db), updates = [];
  db.prepare = sql => { const q = prep(sql);
    if (/WHERE \(status='funded'/.test(sql)) q.all = async () => {
      assert.match(sql, /taker_cat IN \(SELECT value FROM json_each\(\?\)\) LIMIT/);
      assert.deepEqual(JSON.parse(q.args[0]), [5, 6]);
      return {results: [{id: 'f1', taker_cat: 5, read: 'money-trail', read_args: '{}', status: 'funded'}]};
    };
    // it owes a funded job, so the guarded switch-off changes nothing
    const run = q.run.bind(q); q.run = async () => { if (/UPDATE city_cats SET active=0/.test(sql)) { assert.match(sql, /NOT EXISTS \(SELECT 1 FROM city_jobs WHERE taker_cat=\? AND status IN \('awarded','funded'\)\)/); updates.push(q.args); return {meta: {changes: 0}}; } return run(); };
    return q; };
  const r = await cityRound(env(db), {...deps, run: {'money-trail': [async () => ({ok: true})]}});
  assert.deepEqual(db.bids, [], 'no new bid for the Cat past its end (j1 hires it)');
  assert.deepEqual(r.delivered.map(d => [d.job, d.cat]), [['f1', 5]], 'the funded job it took is delivered');
  assert.deepEqual(r.finishing, [5]); assert.equal(updates.length, 1, 'tried once; the guarded statement kept it on while it owes work');
});

test('a bid whose guarded insert lands nothing (enrollment ended mid-round) is not counted as taken (Codex P2)', async () => {
  const db = fakeDb({cats: [cat(6, E1)], modes: [], jobs: [{id: 'j1', read: 'money-trail'}]});
  const prep = db.prepare.bind(db);
  db.prepare = sql => { const q = prep(sql); if (/INSERT OR IGNORE INTO city_bids/.test(sql)) { assert.match(sql, /WHERE EXISTS \(SELECT 1 FROM city_cats WHERE cat=\? AND active=1 AND expires=\? AND holder=\? AND control=\? AND grant_json=\? AND expires > CAST\(strftime\('%s','now'\) AS INTEGER\)/); q.run = async () => ({meta: {changes: 0}}); } return q; };
  const r = await cityRound(env(db), deps);
  assert.deepEqual(r.took, [], 'nothing reported as taken');
  assert.deepEqual(r.errors, []);
});
