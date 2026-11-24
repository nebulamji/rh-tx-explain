import test from 'node:test';
import assert from 'node:assert/strict';
import {partnerDoors, PARTNERS, REF} from './partner-doors.mjs';
test('every partner door carries ref=newjazzcity and the caller pays the partner directly', () => {
  const r = partnerDoors();
  assert.equal(r.custody, false); assert.equal(r.execution, false);
  const urls = r.partners.flatMap(p => p.doors.map(d => d.url));
  assert.ok(urls.length >= 4);
  for (const u of urls) { assert.equal(new URL(u).searchParams.get('ref'), REF); assert.ok(u.startsWith('https://')); }
  assert.equal(r.partners[0].payTo, PARTNERS[0].payTo);
});
test('caller values fill the example URLs; unknown partner is refused', () => {
  const r = partnerDoors({partner: 'bucks', ticker: 'TSLA', token: '0x1f243c6638a6becd787f326b240227687a3835bc'});
  const pools = r.partners[0].doors.find(d => d.url.includes('/stocks/pools')), holders = r.partners[0].doors.find(d => d.url.includes('/check/holders'));
  assert.equal(new URL(pools.url).searchParams.get('ticker'), 'TSLA');
  assert.equal(new URL(holders.url).searchParams.get('token'), '0x1f243c6638a6becd787f326b240227687a3835bc');
  assert.throws(() => partnerDoors({partner: 'nope'}), /partner is one of/);
});
test('a door with no value given leaves the parameter out and says what it needs', () => {
  const h = partnerDoors({partner: 'bucks'}).partners[0].doors.find(d => d.url.includes('/check/holders'));
  assert.equal(new URL(h.url).searchParams.get('token'), null); assert.deepEqual(h.needs, ['token']);
  assert.doesNotMatch(h.url, /%E2%80%A6/);
});
