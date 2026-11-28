// tg-4d deep review §5.5 (worker side): the City round never bids its Cats on a judged or outside-only job.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {OPEN_FOR_CATS_WHERE} from './city.mjs';
test('the round only takes open read jobs that are neither judged nor outside-only', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE city_jobs(id TEXT, status TEXT, read TEXT, judge TEXT, outside_only INTEGER, created INTEGER)');
  db.exec("INSERT INTO city_jobs VALUES ('ok','open','ledger',NULL,0,1), ('null-flag','open','ledger',NULL,NULL,2), ('judged','open','ledger','0xjudge',0,3), ('outside','open','ledger',NULL,1,4), ('no-read','open',NULL,NULL,0,5), ('taken','awarded','ledger',NULL,0,6)");
  const ids = db.prepare(`SELECT id FROM city_jobs j WHERE ${OPEN_FOR_CATS_WHERE} ORDER BY created`).all().map(r => r.id);
  assert.deepEqual(ids, ['ok', 'null-flag']);
});
