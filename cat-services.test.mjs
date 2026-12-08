// Cat services (KB 12-05, the whale room): a holder lists a Discord bot sold per server; each payment adds one period, once.
// Real signatures (noble), the City's own signedBy (legs.mjs), sqlite standing in for D1; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {secp256k1} from '@noble/curves/secp256k1';
import {keccak_256} from '@noble/hashes/sha3';
import {personalHash, signedBy} from './legs.mjs';
import {payeeOf} from './cat-intel.mjs';
import {parseInvite, parseListing, listingMessage, pullMessage, publishService, pullService, serviceInfo, listServices, passOf, buyService, catServices, CAT_SERVICES_TOOL, ordersOf, ordersMessage, orderOf, usd} from './cat-services.mjs';

globalThis.fetch = async u => { throw new TypeError('offline: ' + String(u)); };
const hex = b => '0x' + Buffer.from(b).toString('hex');
const wallet = byte => { const priv = Uint8Array.from(Buffer.alloc(32, byte)); return {address: hex(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12)),
  signMessage: async message => { const s = secp256k1.sign(personalHash(message), priv); return hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16); }}; };
const holderA = wallet(0x11), holderB = wallet(0x22);
const FP1 = '0x' + 'a1'.repeat(32), FP2 = '0x' + 'b2'.repeat(32), NOW = 1796200000, DAY = 86400, SERVER = '1577717018767917076';
const sig = (account, message, signature) => signedBy('rh', account, message, signature);
function d1(raw) {
  return {prepare(sql) { const run = args => { const r = raw.prepare(sql).run(...args); return {meta: {changes: Number(r.changes)}}; };
    return {bind: (...args) => ({first: async () => raw.prepare(sql).get(...args) ?? null, run: async () => run(args), all: async () => ({results: raw.prepare(sql).all(...args)})}),
      run: async () => { raw.exec(sql); return {meta: {changes: 0}}; }}; }};
}
const fresh = t => { const raw = new DatabaseSync(':memory:'); t.after(() => raw.close()); return {raw, db: d1(raw)}; };
const INVITE = 'https://discord.com/oauth2/authorize?client_id=1577718693910159401&permissions=2048&scope=bot';
const base = {id: 'calls-bot-589', cat: 589, title: 'Calls bot by JazzCat #589', about: 'Members post calls; the bot posts the token card and a peak-gain leaderboard.',
  invite: INVITE, price: '5', periodDays: 30, trialDays: 3};
async function signed(fields, acct, epoch, at) {
  const p = parseListing(fields); assert.ok(p.service, JSON.stringify(p));
  return {...fields, at, signature: await acct.signMessage(listingMessage(p.service, {holder: acct.address, epoch, at}))};
}
const ctlA = {root: holderA.address, fingerprint: FP1}, ctlB = {root: holderB.address, fingerprint: FP2};
const settledBy = tx => ({st: {payer: '0x' + 'ab'.repeat(20), transaction: tx}, paidTo: payeeOf(589), network: 'robinhood'});

test('invite links: a Discord bot invite only, never one asking for Administrator', () => {
  assert.equal(parseInvite(INVITE).clientId, '1577718693910159401');
  assert.ok(parseInvite('https://discord.com/api/oauth2/authorize?client_id=1577718693910159401&scope=bot').url);
  assert.match(parseInvite('https://discord.com/oauth2/authorize?client_id=1577718693910159401&permissions=8&scope=bot').error, /Administrator/);
  assert.match(parseInvite('https://discord.com/oauth2/authorize?client_id=1577718693910159401&permissions=2056').error, /Administrator/, '8 inside a larger mask');
  assert.ok(parseInvite('http://discord.com/oauth2/authorize?client_id=1577718693910159401').error);
  assert.ok(parseInvite('https://evil.example/oauth2/authorize?client_id=1577718693910159401').error);
  assert.ok(parseInvite('https://discord.com/oauth2/authorize?client_id=abc').error);
  assert.equal(parseListing({...base, periodDays: 12}).status, 400); assert.equal(parseListing({...base, trialDays: 30}).status, 400);
});

test('list: signed by the holder, then buyable; each settled payment adds one period, once per payment', async t => {
  const {db} = fresh(t);
  const unsigned = await publishService(db, {...base, at: NOW, signature: '0x' + '00'.repeat(65)}, {control: ctlA, signedBy: sig, now: NOW});
  assert.equal(unsigned.status, 401);
  const r = await publishService(db, await signed(base, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.service.buyable, true); assert.equal(r.service.payee, payeeOf(589)); assert.equal(r.service.trialDays, 3);
  assert.equal((await listServices(db)).services[0].id, 'calls-bot-589');
  assert.deepEqual(await passOf(db, 'calls-bot-589', SERVER, {now: NOW}), {status: 200, service: 'calls-bot-589', server: SERVER, active: false, until: null}, 'paid time only: no pass yet');
  const calls = [];
  const charge = tx => async x => { calls.push(x); return settledBy(tx); };
  const b1 = await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlA, charge: charge('0x' + '01'.repeat(32)), now: NOW + 10});
  assert.equal(b1.status, 200, JSON.stringify(b1)); assert.equal(b1.body.until, new Date((NOW + 10 + 30 * DAY) * 1000).toISOString());
  assert.equal(calls[0].micro, 5_000_000); assert.equal(calls[0].payTo, payeeOf(589));
  const again = await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlA, charge: charge('0x' + '01'.repeat(32)), now: NOW + 20});
  assert.equal(again.body.until, b1.body.until, 'the same payment never adds time twice');
  const b2 = await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlA, charge: charge('0x' + '02'.repeat(32)), now: NOW + 30});
  assert.equal(b2.body.until, new Date((NOW + 10 + 60 * DAY) * 1000).toISOString(), 'a second payment stacks on the time left');
  assert.equal((await passOf(db, 'calls-bot-589', SERVER, {now: NOW + 59 * DAY})).active, true);
  assert.equal((await passOf(db, 'calls-bot-589', SERVER, {now: NOW + 61 * DAY})).active, false);
  assert.equal((await serviceInfo(db, 'calls-bot-589', {now: NOW + 40})).serversActive, 1);
  const offer = new Response('{}', {status: 402});
  assert.equal((await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlA, charge: async () => offer, now: NOW + 40})).response, offer, 'unpaid asks get the offer');
  assert.equal((await buyService({db, id: 'calls-bot-589', server: 'abc', control: ctlA, charge: charge('0x03'), now: NOW + 40})).status, 400);
});

test('a sale stops new sales but never the time already paid; pull does the same; the new holder lists again', async t => {
  const {db} = fresh(t);
  await publishService(db, await signed(base, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlA, charge: async () => settledBy('0x' + '01'.repeat(32)), now: NOW + 10});
  let charged = false;
  const sold = await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlB, charge: async () => { charged = true; return settledBy('0x09'); }, now: NOW + 20});
  assert.equal(sold.status, 409); assert.equal(charged, false, 'never charged after the Cat changed hands');
  assert.equal((await serviceInfo(db, 'calls-bot-589', {control: ctlB, now: NOW + 20})).buyable, false);
  assert.equal((await passOf(db, 'calls-bot-589', SERVER, {now: NOW + 20 * DAY})).active, true, 'paid time outlives the sale');
  const relist = await publishService(db, await signed({...base, price: '6'}, holderB, FP2, NOW + 30), {control: ctlB, signedBy: sig, now: NOW + 30});
  assert.equal(relist.status, 200); assert.equal(relist.service.price, 6); assert.equal(relist.service.buyable, true);
  const pullAt = NOW + 40, pulled = await pullService(db, 'calls-bot-589', {at: pullAt, signature: await holderB.signMessage(pullMessage({id: 'calls-bot-589', cat: 589}, {holder: holderB.address, epoch: FP2, at: pullAt}))}, {control: ctlB, signedBy: sig, now: pullAt});
  assert.equal(pulled.status, 200);
  assert.equal((await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlB, charge: async () => settledBy('0x0a'), now: NOW + 50})).status, 404);
  assert.equal((await passOf(db, 'calls-bot-589', SERVER, {now: NOW + 50})).active, true, 'and pulling keeps paid time too');
  assert.equal((await listServices(db)).count, 0);
  const other = await publishService(db, await signed({...base, cat: 590}, holderB, FP2, NOW + 60), {control: ctlB, signedBy: sig, now: NOW + 60});
  assert.equal(other.status, 409, 'a service id belongs to one Cat');
});

test('the MCP tool: list, info, buy link, pass and the text to sign; it moves no money', async t => {
  const {db} = fresh(t), origin = 'https://example.test', controlOf = async () => ctlA;
  await publishService(db, await signed(base, holderA, FP1, Math.floor(Date.now() / 1000)), {control: ctlA, signedBy: sig});
  assert.equal(CAT_SERVICES_TOOL.annotations.readOnlyHint, true);
  assert.equal((await catServices({}, {db, controlOf, origin})).count, 1);
  assert.equal((await catServices({action: 'info', service: 'calls-bot-589'}, {db, controlOf, origin})).buyable, true);
  assert.equal((await catServices({action: 'buy', service: 'calls-bot-589', server: SERVER}, {db, controlOf, origin})).buy, `${origin}/x402/service/calls-bot-589?server=${SERVER}`);
  assert.match((await catServices({action: 'buy', service: 'calls-bot-589', server: 'x'}, {db, controlOf, origin})).error, /server/);
  assert.equal((await catServices({action: 'pass', service: 'calls-bot-589', server: SERVER}, {db, controlOf, origin})).active, false);
  const sell = await catServices({action: 'sell', ...base, id: 'calls-bot-589b'}, {db, controlOf, origin});
  assert.match(sell.message, /^New Jazz City: list a service from my JazzCat/); assert.equal(sell.signWith, holderA.address.toLowerCase());
  assert.match((await catServices({action: 'sell', ...base, invite: INVITE.replace('2048', '8')}, {db, controlOf, origin})).error, /Administrator/);
});

// Tasks (box-catpage 12-08, the My Cat page): a name, a price in USDG and a description, signed; each payment is one order.
const task = {id: 'logo-589', cat: 589, kind: 'task', title: 'A logo by JazzCat #589', about: 'One square logo for your project, delivered within a day.', price: '2.5'};

test('tasks: no invite, a price per order and a description, all in the signed text; a bot stays a bot', async t => {
  const {db} = fresh(t);
  const p = parseListing(task);
  assert.equal(p.service.kind, 'task'); assert.equal(p.service.invite, ''); assert.equal(p.service.micro, 2_500_000);
  const text = listingMessage(p.service, {holder: holderA.address, epoch: FP1, at: NOW});
  assert.match(text, /Price: \$2\.50 per order, in USDG on Robinhood Chain/); assert.match(text, /About: One square logo/);
  assert.match(text, new RegExp('Paid to: ' + payeeOf(589))); assert.match(text, /I deliver each paid order myself/); assert.doesNotMatch(text, /Invite|Discord/);
  assert.equal(parseListing({...task, about: ''}).status, 400, 'a task says what a buyer gets');
  assert.equal(parseListing({...task, price: '0'}).status, 400); assert.equal(parseListing({...task, price: '1001'}).status, 400);
  assert.equal(parseListing({...task, kind: 'nft'}).status, 400);
  assert.equal(parseListing({...base, kind: 'discord-bot'}).service.kind, 'discord-bot'); assert.equal(parseListing(base).service.kind, 'discord-bot', 'no kind: a bot, as before');
  const r = await publishService(db, await signed(task, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.service.kind, 'task'); assert.equal(r.service.per, 'order'); assert.equal(r.service.buyable, true);
  assert.equal(r.service.invite, undefined); assert.equal(r.service.ordersPaid, 0);
  const asBot = await publishService(db, await signed({...base, id: 'logo-589'}, holderA, FP1, NOW + 5), {control: ctlA, signedBy: sig, now: NOW + 5});
  assert.equal(asBot.status, 409, 'a task never turns into a bot under the same id');
  await publishService(db, await signed(base, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  const asTask = await publishService(db, await signed({...task, id: 'calls-bot-589'}, holderA, FP1, NOW + 6), {control: ctlA, signedBy: sig, now: NOW + 6});
  assert.equal(asTask.status, 409, 'nor a bot into a task (its servers keep the passes they paid for)');
  const list = await listServices(db, {now: NOW + 7});
  assert.deepEqual(list.services.map(s => s.kind).sort(), ['discord-bot', 'task']); assert.match(list.how, /task/);
  assert.equal((await passOf(db, 'logo-589', SERVER, {now: NOW})).status, 400, 'a task has no server passes');
});

test('tasks: each payment is one order for the revision the buyer read, once, with the terms it bought; a stale revision or a sale is never charged', async t => {
  const {db} = fresh(t);
  await publishService(db, await signed(task, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  const info = await serviceInfo(db, 'logo-589', {control: ctlA, now: NOW});
  assert.equal(info.rev, NOW); assert.equal(info.buy, `https://njc-tx-explain.departmentofjazz.workers.dev/x402/service/logo-589?rev=${NOW}`, 'nothing the buyer writes goes into the payment link');
  assert.equal(info.asset, '0x5fc5360d0400a0fd4f2af552add042d716f1d168'); assert.match(info.assetNote, /Fake USDG tokens exist/);
  let calls = 0; const charge = tx => async x => { calls++; assert.equal(x.micro, 2_500_000); assert.equal(x.payTo, payeeOf(589)); assert.equal(x.description, `"A logo by JazzCat #589", a service of JazzCat #589 (revision ${info.rev}): one order at $2.50. Paid to the Cat's payee: 90% to its wallet, 10% burns $JAZZ.`); return settledBy(tx); };
  const T1 = '0x' + '01'.repeat(32), T2 = '0x' + '02'.repeat(32), T3 = '0x' + '03'.repeat(32);
  const buy = (tx, now, rev = NOW, control = ctlA, ch = charge(tx)) => buyService({db, id: 'logo-589', rev, control, charge: ch, now});
  assert.equal((await buy(T1, NOW, null)).status, 409, 'no revision: refused'); assert.equal((await buy(T1, NOW, NOW - 1)).status, 409);
  assert.equal(calls, 0, 'refused before any charge');
  const o1 = await buy(T1, NOW + 10);
  assert.equal(o1.status, 200, JSON.stringify(o1)); assert.equal(o1.body.order.tx, T1); assert.equal(o1.body.order.revision, NOW); assert.deepEqual(o1.body.order.terms, {title: task.title, about: task.about});
  assert.equal(o1.body.receipt.asset, '0x5fc5360d0400a0fd4f2af552add042d716f1d168'); assert.match(o1.body.next, /Look it up any time at \/v1\/services\/logo-589\/orders\/0x01/);
  const replay = await buy(T1, NOW + 20);
  assert.equal(replay.status, 200); assert.equal(replay.body.order.at, o1.body.order.at, 'a payment already recorded is the same order, never a second one');
  // the holder changes the description: a buyer holding the old revision is refused before paying; the old order keeps its terms
  await publishService(db, await signed({...task, about: 'Two logos, delivered within a week.'}, holderA, FP1, NOW + 25), {control: ctlA, signedBy: sig, now: NOW + 25});
  const stale = await buy(T2, NOW + 30);
  assert.equal(stale.status, 409); assert.match(stale.error, /changed since you read it/); assert.equal(calls, 2, 'the stale buy was never charged');
  const o2 = await buy(T2, NOW + 31, NOW + 25, ctlA, async () => settledBy(T2));
  assert.equal(o2.status, 200); assert.equal(o2.body.order.terms.about, 'Two logos, delivered within a week.');
  // a buyer who lost the answer finds the order by its transaction
  const look = await orderOf(db, 'logo-589', T1.toUpperCase().replace('0X', '0x'));
  assert.equal(look.status, 200); assert.equal(look.order.terms.about, task.about, 'each order keeps the terms it bought'); assert.equal(look.order.payer, undefined, 'the lookup names no payer');
  assert.equal((await orderOf(db, 'calls-bot-589', T1)).status, 404); assert.equal((await orderOf(db, 'logo-589', '0x12')).status, 400);
  // the count is public; the list is the holder's, read with a signature
  assert.equal((await serviceInfo(db, 'logo-589', {now: NOW + 40})).ordersPaid, 2);
  const ask = await ordersOf(db, 'logo-589', {}, {control: ctlA, signedBy: sig, now: NOW + 40});
  assert.equal(ask.status, 200); assert.equal(ask.count, 2); assert.equal(ask.orders, undefined, 'no orders without the holder\'s signature');
  assert.equal(ask.signWith, holderA.address.toLowerCase()); assert.match(ask.sign, /^New Jazz City: read my JazzCat's orders/);
  const readAs = async (acct, epoch, control, at, extra = {}) => ordersOf(db, 'logo-589', {at, signature: await acct.signMessage(ordersMessage({id: 'logo-589', cat: 589}, {holder: acct.address, epoch, at})), ...extra}, {control, signedBy: sig, now: at});
  const mine = await readAs(holderA, FP1, ctlA, NOW + 41);
  assert.equal(mine.status, 200); assert.deepEqual(mine.orders.map(o => [o.tx, o.revision, o.terms.about]), [[T2, NOW + 25, 'Two logos, delivered within a week.'], [T1, NOW, task.about]]);
  assert.equal(mine.orders[0].payer, '0x' + 'ab'.repeat(20)); assert.equal(mine.orders[0].asset, '0x5fc5360d0400a0fd4f2af552add042d716f1d168');
  assert.equal((await readAs(holderB, FP1, ctlA, NOW + 41)).status, 401, 'only the Cat\'s current holder reads them');
  assert.equal((await ordersOf(db, 'logo-589', {at: NOW - 2000, signature: '0x00'}, {control: ctlA, signedBy: sig, now: NOW + 41})).status, 400, 'an old signature is refused');
  assert.equal((await ordersOf(db, 'nope-1', {}, {control: ctlA, signedBy: sig})).status, 404);
  await publishService(db, await signed(base, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  assert.equal((await ordersOf(db, 'calls-bot-589', {}, {control: ctlA, signedBy: sig})).status, 400, 'a bot answers with passes, not orders');
  // one payment is one order or one pass, never both, in either order
  await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlA, charge: async () => settledBy(T3), now: NOW + 50});
  assert.equal((await buy(T3, NOW + 60, NOW + 25, ctlA, async () => settledBy(T3))).status, 409, 'a bot payment never becomes an order');
  const asPass = await buyService({db, id: 'calls-bot-589', server: SERVER, control: ctlA, charge: async () => settledBy(T1), now: NOW + 61});
  assert.equal(asPass.status, 409, 'an order\'s payment never buys server time'); assert.equal((await serviceInfo(db, 'logo-589')).ordersPaid, 2);
  // a sale: no new orders, and the new holder never reads the old holder's orders
  let charged = false;
  const sold = await buyService({db, id: 'logo-589', rev: NOW + 25, control: ctlB, charge: async () => { charged = true; return settledBy('0x' + '09'.repeat(32)); }, now: NOW + 70});
  assert.equal(sold.status, 409); assert.equal(charged, false, 'never charged after the Cat changed hands');
  assert.equal((await serviceInfo(db, 'logo-589', {control: ctlB})).buyable, false);
  const theirs = await readAs(holderB, FP2, ctlB, NOW + 71);
  assert.equal(theirs.status, 200); assert.deepEqual(theirs.orders, [], 'orders paid in an earlier holder\'s epoch stay with that epoch');
});

test('tasks: the holder\'s pages of orders, newest first, 50 a page', async t => {
  const {db} = fresh(t);
  await publishService(db, await signed(task, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  for (let i = 0; i < 53; i++) await buyService({db, id: 'logo-589', rev: NOW, control: ctlA, charge: async () => settledBy('0x' + (i + 1).toString(16).padStart(64, '0')), now: NOW + 100 + Math.floor(i / 2)});
  const at = NOW + 200, sigOf = async () => holderA.signMessage(ordersMessage({id: 'logo-589', cat: 589}, {holder: holderA.address, epoch: FP1, at}));
  const p1 = await ordersOf(db, 'logo-589', {at, signature: await sigOf()}, {control: ctlA, signedBy: sig, now: at});
  assert.equal(p1.orders.length, 50); assert.equal(p1.count, 53); assert.ok(p1.before); assert.equal(p1.orders[0].tx, '0x' + (53).toString(16).padStart(64, '0'));
  const p2 = await ordersOf(db, 'logo-589', {at, signature: await sigOf(), before: p1.before}, {control: ctlA, signedBy: sig, now: at});
  assert.deepEqual(p2.orders.map(o => Number(BigInt(o.tx))), [3, 2, 1]); assert.equal(p2.before, undefined);
  assert.equal(new Set([...p1.orders, ...p2.orders].map(o => o.tx)).size, 53, 'every order once across pages, ties on time included');
});

test('the signed price is the exact price charged; a bot never becomes a task, even in a race', async t => {
  const {db, raw} = fresh(t);
  assert.equal(usd(14_000), '$0.014'); assert.equal(usd(5_000_000), '$5.00'); assert.equal(usd(2_500_000), '$2.50'); assert.equal(usd(1_000_000_000), '$1000.00'); assert.equal(usd(123_456), '$0.123456');
  const p = parseListing({...task, price: '0.014'}); assert.equal(p.service.micro, 14_000);
  assert.match(listingMessage(p.service, {holder: holderA.address, epoch: FP1, at: NOW}), /Price: \$0\.014 per order/, 'what the holder signs is what a buyer pays');
  assert.notEqual(listingMessage(parseListing({...task, price: '0.011'}).service, {holder: holderA.address, epoch: FP1, at: NOW}), listingMessage(parseListing({...task, price: '0.012'}).service, {holder: holderA.address, epoch: FP1, at: NOW}));
  assert.match(listingMessage(parseListing(base).service, {holder: holderA.address, epoch: FP1, at: NOW}), /Price: \$5\.00 per 30 days/, 'a bot\'s text is unchanged for whole-cent prices');
  // the race: a bot is stored between the task's read and its write; the database keeps the bot
  await publishService(db, await signed(base, holderA, FP1, NOW), {control: ctlA, signedBy: sig, now: NOW});
  const before = raw.prepare('SELECT invite, signed_at FROM njc_cat_services WHERE id=?').get('calls-bot-589');
  const fake = {prepare: sql => /SELECT cat, signed_at, invite/.test(sql) ? {bind: () => ({first: async () => null})} : db.prepare(sql)};
  const raced = await publishService(fake, await signed({...task, id: 'calls-bot-589'}, holderA, FP1, NOW + 5), {control: ctlA, signedBy: sig, now: NOW + 5});
  assert.equal(raced.status, 409); assert.deepEqual(raw.prepare('SELECT invite, signed_at FROM njc_cat_services WHERE id=?').get('calls-bot-589'), before);
});

test('the MCP tool sells and links tasks: the text to sign; the buy link only for the revision the buyer read', async t => {
  const {db} = fresh(t), origin = 'https://example.test', controlOf = async () => ctlA;
  await publishService(db, await signed(task, holderA, FP1, Math.floor(Date.now() / 1000)), {control: ctlA, signedBy: sig});
  assert.deepEqual(CAT_SERVICES_TOOL.inputSchema.properties.kind.enum, ['discord-bot', 'task']); assert.equal(CAT_SERVICES_TOOL.inputSchema.properties.order, undefined);
  const info = await catServices({action: 'info', service: 'logo-589'}, {db, controlOf, origin});
  const link = await catServices({action: 'buy', service: 'logo-589', rev: info.rev}, {db, controlOf, origin});
  assert.equal(link.buy, `${origin}/x402/service/logo-589?rev=${info.rev}`); assert.deepEqual(link.terms, {title: task.title, about: task.about});
  const none = await catServices({action: 'buy', service: 'logo-589'}, {db, controlOf, origin});
  assert.match(none.error, /rev is the listing revision/); assert.equal(none.buy, undefined);
  const old = await catServices({action: 'buy', service: 'logo-589', rev: info.rev - 5}, {db, controlOf, origin});
  assert.match(old.error, /changed since you read it/); assert.equal(old.buy, undefined, 'a changed listing gets no payment link');
  const sell = await catServices({action: 'sell', ...task, id: 'logo-589b'}, {db, controlOf, origin});
  assert.match(sell.message, /per order/); assert.equal(sell.signWith, holderA.address.toLowerCase());
});
