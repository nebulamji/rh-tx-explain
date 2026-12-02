// btc-address.mjs: mainnet segwit addresses only, checked before any quote (shell's Airport pin 2). Vectors from BIP-173
// and BIP-350 (valid and invalid), plus Relay's order-id bytes proven against live quotes (research/airport-btc-20261202).
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {btcAddress, btcOrderBytes, btcEncode, BTC_HINT} from './btc-address.mjs';

const hex = b => Buffer.from(b).toString('hex');

test('BIP-173/350 valid mainnet addresses: type, canonical lowercase, program', () => {
  const v = btcAddress('BC1QW508D6QEJXTDG4Y5R3ZARVARY0C5XW7KV8F3T4');   // BIP-173 P2WPKH, upper case
  assert.deepEqual([v.address, v.version, v.type, hex(v.program)], ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', 0, 'P2WPKH', '751e76e8199196d454941c45d1b3a323f1433bd6']);
  assert.equal(btcAddress('bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3').type, 'P2WSH');
  const tr = btcAddress('bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0');   // BIP-350 taproot
  assert.deepEqual([tr.version, tr.type, tr.program.length], [1, 'taproot', 32]);
  assert.deepEqual([...btcOrderBytes('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')], [0, ...Buffer.from('751e76e8199196d454941c45d1b3a323f1433bd6', 'hex')], 'Relay: version byte + program');
  for (let i = 0; i < 40; i++) for (const [ver, len] of [[0, 20], [0, 32], [1, 32]]) {
    const prog = randomBytes(len), a = btcEncode(ver, prog), d = btcAddress(a);
    assert.equal(d.address, a); assert.equal(d.version, ver); assert.equal(hex(d.program), hex(prog));
  }
  assert.match(BTC_HINT, /confirm every character/);
});

test('refused with a sentence: BIP-173/350 invalid vectors, wrong network, legacy, mixed case, one changed character', () => {
  const bad = [
    ['bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd', /checksum/],   // BIP-350: taproot with a bech32 (not bech32m) checksum
    ['BC1S0XLXVLHEMJA6C4DQV22UAPCTQUPFHLXM9H8Z3K2E72Q4K9HCZ7VQ54WELL', /not supported|checksum/],   // v16-ish / wrong checksum constant
    ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh', /checksum/],     // BIP-350: v0 with a bech32m checksum
    ['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', /test-network/],
    ['tb1pw508d6qejxtdg4y5r3zarvary0c5xw7kw508d6qejxtdg4y5r3zarvary0c5xw7kq', /test-network/],
    ['bc1qW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', /mixes upper and lower/],
    ['1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', /legacy addresses/], ['3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy', /legacy addresses/],
    ['bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5', /checksum/],      // one character changed
    ['bc1zw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', /checksum|not supported/],
    ['bc1qbobobob', /checksum|never uses|starting bc1/], ['', /starting bc1/], ['0x' + 'ab'.repeat(20), /starting bc1/],
    ['bc1q' + 'q'.repeat(100), /starting bc1/],
  ];
  for (const [a, re] of bad) assert.throws(() => btcAddress(a), re, a);
  assert.throws(() => btcAddress(btcEncode(2, randomBytes(32))), /segwit v2\) is not supported/);
  assert.throws(() => btcAddress(btcEncode(1, randomBytes(20))), /not a valid taproot/);
  assert.throws(() => btcAddress(btcEncode(0, randomBytes(25))), /not a valid segwit v0/);
});
