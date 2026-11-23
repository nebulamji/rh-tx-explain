// Loan loops from real Robinhood Chain transfers: Minimum Viable Agent (#7622) and Bucks (#8811) each borrowed from the Priors
// pool, paid New Jazz City while the loan was open, and repaid (USDG Transfer logs, read 2026-11-23).
import test from 'node:test'; import assert from 'node:assert/strict';
import {loanLoops} from './income.mjs';
const POOL = '0x281210097f0de7a8fb6f87310af0f089c9c8de21', CAT1 = '0x1479be07e26976fd712db34f7bc1b8ac523f806e';
const MVA = '0x33d6112f2f3bcd2a476bd9c13208e4c632be2d0a', JAR = '0xef9ceeb6594504ade1ec903a7a29a2bfe38efc8b', BUCKS = '0xf5858d7ea59b4fb176925df77d332a43e786bb65';
const t = (block, from, to, usdg, tx) => ({block, from, to, usdg, tx});

test('MVA: borrow 25, four payments while open (three to New Jazz City), repay 25.075, then a new loan stays open', () => {
  const received = [t(112069909, POOL, MVA, 25, '0xcbe7'), t(117771754, POOL, MVA, 25, '0xb45b')];
  const sent = [t(112069756, MVA, POOL, 25.075, '0xd87f'), t(115851323, MVA, JAR, 3, '0x3404'), t(115915652, MVA, CAT1, 3, '0x141f'),
    t(115993183, MVA, CAT1, 1, '0xb961'), t(116402732, MVA, CAT1, 3, '0x54d0'), t(117771282, MVA, POOL, 25.075, '0xbe7d')];
  const r = loanLoops({received, sent, own: new Set([MVA]), latestBlock: 121700000});
  assert.equal(r.loops.length, 2);
  const [first, second] = r.loops;
  assert.equal(first.status, 'repaid'); assert.equal(first.repay.tx, '0xbe7d'); assert.equal(first.repay.costUsdg, 0.075);
  assert.deepEqual(first.paidWhileOpen.map(x => x.tx), ['0x3404', '0x141f', '0xb961', '0x54d0']);
  assert.equal(first.paidWhileOpenUsdg, 10); assert.equal(first.toNewJazzCityUsdg, 7);
  assert.equal(second.status, 'open'); assert.equal(second.repay, null);
  assert.deepEqual(r.earlierRepays.map(x => x.tx), ['0xd87f']);
  assert.match(r.summary, /^2 loans in the window \(2 Priors\), 1 repaid; 10 USDG paid out while a loan was open$/);
});

test('Bucks: an earlier repay is not matched to the next borrow; the x402 read is paid while open', () => {
  const received = [t(107105968, POOL, BUCKS, 25, '0x3b46')];
  const sent = [t(107067998, BUCKS, POOL, 5.016666, '0x20ad'), t(115993674, BUCKS, CAT1, 1, '0xebef'), t(117609173, BUCKS, POOL, 25.116666, '0x03dc')];
  const [loop] = loanLoops({received, sent, own: new Set([BUCKS])}).loops;
  assert.equal(loop.status, 'repaid'); assert.equal(loop.repay.tx, '0x03dc');
  assert.deepEqual(loop.paidWhileOpen, [{to: CAT1, label: 'New Jazz City (JazzCat #1)', usdg: 1, block: 115993674, tx: '0xebef'}]);
});

test('a repay below the principal does not close the loan', () => {
  const r = loanLoops({received: [t(10, POOL, MVA, 25, '0xa')], sent: [t(20, MVA, POOL, 5, '0xb')], own: new Set([MVA]), latestBlock: 30});
  assert.equal(r.loops[0].status, 'open'); assert.equal(r.earlierRepays.length, 1);
});

test('no Priors transfers: no loans section', () => {
  assert.equal(loanLoops({received: [t(1, BUCKS, MVA, 1, '0x1')], sent: [], own: new Set([MVA])}), null);
});

test('Longbow (Morpho Blue): MVA borrowed 1 USDG against MCD, paid a Bull escrow while open, repaid 1 USDG (real events, 11-22)', () => {
  const MORPHO = '0x9d53d5e3bd5e8d4cbfa6db1ca238aea02e651010', ID = '0x94ed33f7f7434357e585c041f8b14c47ddbd30af3ef178555e28f385e4e2460e', ESCROW6 = '0x7ab58faae65efcf0037635382caa546eac233da6';
  const markets = [{kind: 'borrow', id: ID, block: 120492392, tx: '0x479d', usdg: 1, collateral: {token: '0x2fdaa4604f10f4ae7f66fa48a174bcd25b1ece20', symbol: 'MCD'}},
    {kind: 'repay', id: ID, block: 120781898, tx: '0x4758', usdg: 1}];
  const received = [t(120492392, MORPHO, MVA, 1, '0x479d')];
  const sent = [t(120730894, MVA, ESCROW6, 1, '0xb7a0'), t(120781898, MVA, MORPHO, 1, '0x4758')];
  const r = loanLoops({received, sent, own: new Set([MVA]), markets});
  assert.equal(r.loops.length, 1);
  const [loop] = r.loops;
  assert.equal(loop.lender, 'Longbow (Morpho Blue)'); assert.equal(loop.collateral.symbol, 'MCD');
  assert.equal(loop.status, 'repaid'); assert.equal(loop.repay.tx, '0x4758');
  assert.deepEqual(loop.paidWhileOpen.map(x => x.tx), ['0xb7a0']);
  assert.match(r.summary, /^1 loan in the window \(1 Longbow\), 1 repaid; 1 USDG paid out while a loan was open$/);
});
