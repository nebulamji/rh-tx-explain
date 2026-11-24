// Meow board scoring: what counts, what doesn't, how the week's pot splits, links and holder limits.
import test from 'node:test'; import assert from 'node:assert/strict';
import {projectMeows, weekOf, CA, linkMessage, MEOWS_PER_DAY} from './meows.mjs';
const now = Date.parse('2026-11-25T18:00:00Z'), old = 'Mon Jan 01 00:00:00 +0000 2024';
const post = (id, handle, extra) => ({id, handle, at: '2026-11-25T12:00:00Z', accountCreated: old, followers: 500, views: 0, likes: 0, reposts: 0, quotes: 0, text: 'Agents work in New Jazz City, $JAZZ', hasCashtag: true, hasCA: false, ...extra});
test('the week runs Monday 00:00 US Eastern', () => {
  assert.deepEqual(weekOf(now), {start: '2026-11-23T05:00:00.000Z', end: '2026-11-30T05:00:00.000Z'});
});
test('reach scores, replies under our posts count a quarter, farms and dupes do not score, the pot splits by share', () => {
  const posts = {
    a: post('a', 'alice', {views: 1023, likes: 10, text: 'New Jazz City pays agents ' + CA, hasCA: true}),
    b: post('b', 'bob', {replyTo: 'JAZZWORLDPEACE', text: 'love the $JAZZ agent desks'}),
    c: post('c', 'fresh', {accountCreated: 'Mon Nov 20 00:00:00 +0000 2026', text: 'fresh account shilling $JAZZ on Robinhood Chain'}),
    d: post('d', 'tiny', {followers: 3, text: 'tiny account talking $JAZZ agents today'}),
    e: post('e', 'copy', {text: 'New Jazz City pays agents ' + CA, hasCA: true, at: '2026-11-25T13:00:00Z'}),
    f: post('f', 'JAZZWORLDPEACE', {}),
    g: post('g', 'carol', {text: 'just a cat picture', hasCashtag: false}),
    h: post('h', 'alice', {at: '2026-11-10T00:00:00Z'}), // last week
    i: post('i', 'pharma', {text: '$JAZZ Jazz Pharmaceuticals beats on Xywav revenue'}), // the Nasdaq ticker, not us
  };
  const b = projectMeows({posts, at: '2026-11-25T18:00:00Z'}, {now, pot: {usdg: 100}});
  assert.equal(b.counted, 2);
  assert.deepEqual(b.excluded, {'account under 30 days old': 1, 'under 25 followers': 1, 'same text as an earlier post': 1, 'not about New Jazz City or its $JAZZ': 2});
  const [alice, bob] = b.rows;
  assert.equal(alice.handle, 'alice'); assert.equal(alice.points, 10 + 2 * 10 + 20 + 5); // views 1023 → 2·log2(1024)
  assert.equal(bob.points, 2.5); // 10 × ¼
  assert.equal(alice.payout.usdg + bob.payout.usdg, 100); assert.equal(b.pot.funded, true);
});
test('no pot yet: shares are still shown, payouts are zero', () => {
  const b = projectMeows({posts: {a: post('a', 'alice', {})}}, {now});
  assert.equal(b.rows[0].share, 100); assert.equal(b.rows[0].payout.usdg, 0); assert.equal(b.pot.funded, false);
});

test('a linked $JAZZ holder is paid at its wallet and scores more meows a day; an unlinked account is told how to link', () => {
  const wallet = '0x' + 'a'.repeat(40), posts = {};
  for (let i = 0; i < 6; i++) posts['m' + i] = post('m' + i, 'holder', {text: `meow ${i} from New Jazz City`, at: `2026-11-25T1${i}:00:00Z`});
  posts.u = post('u', 'plain', {text: 'unlinked New Jazz City meow'});
  const b = projectMeows({posts}, {now, links: {holder: {address: wallet}}, holders: [{address: wallet, balance: 1_500_000}]});
  const h = b.rows.find(r => r.handle === 'holder'), p = b.rows.find(r => r.handle === 'plain');
  assert.equal(h.tier, 'Player'); assert.equal(h.posts, MEOWS_PER_DAY[2]); assert.equal(h.payTo, wallet); assert.equal(h.link, undefined);
  assert.equal(p.payTo, null); assert.match(p.link, /meows\/link/);
  assert.equal(b.excluded["over the day's meow limit"], 6 - MEOWS_PER_DAY[2]);
  assert.equal(linkMessage('@Holder', '2026-11-25'), 'New Jazz City meow link @holder 2026-11-25');
});
