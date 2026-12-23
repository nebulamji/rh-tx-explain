// ticker-guard.mjs: the City's launch tools refuse copycat tickers and official-sounding names (shell 1:10 AM ET 12-02).
// A generated grid: every reserved ticker under every disguise shell named, and ordinary Cat tickers that must pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import {copycatRefusal, tickerKey, RESERVED} from './ticker-guard.mjs';
import {catCoinLaunch} from './cat-coin.mjs';
import {ponsLaunch} from './pons.mjs';

const LETTER_AS = {O: '0', I: '1', Z: '2', E: '3', A: '4', S: '5', G: '6', T: '7', B: '8'};
const disguises = t => {
  const out = new Set([t, 'W' + t, t + '1', t + '2026', 'W' + t + '9']);
  [...t].forEach((c, i) => { if (LETTER_AS[c]) out.add(t.slice(0, i) + LETTER_AS[c] + t.slice(i + 1)); });   // one letter as a digit
  out.add([...t].map(c => LETTER_AS[c] ?? c).join(''));                                                      // every letter that can
  return [...out].filter(s => /^[A-Z0-9]{1,16}$/.test(s));
};

test('every reserved ticker, and every disguise of it, is refused', () => {
  let n = 0;
  for (const t of RESERVED) for (const s of disguises(t)) { assert.ok(copycatRefusal({symbol: s, name: 'x'}), `${s} (from ${t})`); n++; }
  assert.ok(n > 150, `grid size ${n}`);
  for (const s of ['JAZZ1', 'WJAZZ', 'JA2Z', 'U5DG', 'QH00KS', 'U5DC', '8ULL', 'P0NS', 'CBBTC2', 'JAZZV2', 'USDGV3', 'J4ZZ', 'USDG1', 'WUSDG', 'JAZZCAT']) assert.ok(copycatRefusal({symbol: s, name: 'x'}), s);
  assert.match(copycatRefusal({symbol: 'JA22', name: 'x'}), /reads as \$JAZZ/);
});

test('ordinary Cat tickers and names pass', () => {
  for (const s of ['CATC', 'MEOW', 'SCAT', 'BOP', 'KITTY589', 'DOWNBEAT', 'BEBOP', 'SWING', 'BLUENOTE', 'DRUMS', 'C589', 'WHISKER', 'HOODIE', 'JAZZY'])
    assert.equal(copycatRefusal({symbol: s, name: "JazzCat #589's coin"}), null, s);
  assert.equal(tickerKey('WETH'), tickerKey('ETH')); assert.equal(tickerKey('JA2Z1'), 'JAZZ');
});

test('official-sounding names are refused; the Cat\'s own name is fine', () => {
  for (const name of ['New Jazz City Coin', 'NewJazzCity', 'Official Cat Coin', 'The $JAZZ Cat', 'jazz token v2', 'OFFICIAL'])
    assert.match(copycatRefusal({symbol: 'MEOW', name}) || '', /claims to be official/, name);
  for (const name of ["JazzCat #589's coin", 'Downbeat', 'Jazz Lovers', 'Bebop Cat']) assert.equal(copycatRefusal({symbol: 'MEOW', name}), null, name);
});

test('both launch tools refuse a copycat before reading the chain', async () => {
  let asked = 0;
  const deps = {env: {CAT_COIN_FACTORY: '0x' + 'fa'.repeat(20), CAT_COIN_VAULTS: '0x' + 'cc'.repeat(20)}, rpc: async () => { asked++; return []; },
    walletOf: async () => { asked++; }, holderOf: async () => { asked++; }, controlOf: async () => { asked++; }, modesOf: async () => { asked++; }};
  const r = await catCoinLaunch({cat: 5, name: 'Cat', symbol: 'WJAZZ', logo: 'https://x.example/a.png'}, deps);
  assert.equal(r.code, 'copycat'); assert.equal(asked, 0);
  const p = await ponsLaunch({deployer: '0x' + '11'.repeat(20), name: 'New Jazz City', symbol: 'MEOW', logo: 'https://x.example/a.png'}, {fetcher: async () => { asked++; throw new Error('no'); }});
  assert.equal(p.code, 'copycat'); assert.equal(asked, 0);
  assert.equal((await ponsLaunch({deployer: '0x' + '11'.repeat(20), name: 'Cat', symbol: 'U5DG', logo: 'https://x.example/a.png'}, {fetcher: async () => { throw new Error('no'); }})).code, 'copycat');
});

// review-2 1:14 AM ET: names under hidden characters and look-alike letters, generated; and ordinary words that must pass.
test('official names under every hidden character and look-alike letter are refused; ordinary words pass', () => {
  const HIDDEN = [0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad, 0x034f, 0x180e, 0xfe0f, 0xe0041, 0xe0001, ...Array.from({length: 5}, (_, i) => 0x202a + i), ...Array.from({length: 4}, (_, i) => 0x2066 + i), 0x0007];
  const NAMES = ['New Jazz City', 'NewJazzCity', 'Jazz.Bot', 'Official Cat', '$JAZZ', 'JAZZ', 'USDG'];
  let n = 0;
  for (const nm of NAMES) {
    for (const cp of HIDDEN) {
      const mid = Math.floor(nm.length / 2), v = nm.slice(0, mid) + String.fromCodePoint(cp) + nm.slice(mid);
      assert.ok(copycatRefusal({symbol: 'MEOW', name: v}), `${nm} + U+${cp.toString(16)}`); n++;
    }
    const swap = {a: 0x430, e: 0x435, o: 0x43e, c: 0x441, A: 0x391, J: 0x408, Z: 0x396, O: 0x41e};
    for (const [lat, cp] of Object.entries(swap)) if (nm.includes(lat)) { assert.ok(copycatRefusal({symbol: 'MEOW', name: nm.replace(lat, String.fromCodePoint(cp))}), `${nm} with ${lat}→U+${cp.toString(16)}`); n++; }
    const full = [...nm].map(c => /[A-Za-z]/.test(c) ? String.fromCodePoint(c.charCodeAt(0) + 0xfee0) : c).join('');
    assert.ok(copycatRefusal({symbol: 'MEOW', name: full}), `${nm} fullwidth`); n++;
  }
  assert.ok(n > 120, `grid ${n}`);
  assert.match(copycatRefusal({symbol: 'MEOW', name: 'Cat', description: 'plain' + String.fromCodePoint(0x202e)}), /description carries a hidden/);
  assert.equal(copycatRefusal({symbol: 'MEOW', name: 'Cat', description: 'two lines\nare fine here'}), null);
  const WORDS = ['BEBOP', 'SWING', 'BLUES', 'BOSSA', 'MODAL', 'TRANE', 'ELLA', 'BIRD', 'MONK', 'COOL', 'HARDBOP', 'FUNK', 'SOUL', 'GROOVE', 'RIFF', 'SCAT', 'VAMP', 'COMP', 'WALK', 'RIDE', 'CRASH', 'SNARE',
    'KICK', 'HIHAT', 'BRUSH', 'BASSLINE', 'SAX', 'TRUMPET', 'PIANO', 'ORGAN', 'VIBES', 'GUITAR', 'DRUMMER', 'DOWNBEAT', 'UPBEAT', 'BACKBEAT', 'TEMPO', 'SOLO', 'DUET', 'TRIO', 'QUARTET', 'GIG', 'JAM', 'SET',
    'ENCORE', 'CODA', 'BRIDGE', 'CHORUS', 'VERSE', 'MELODY', 'HARMONY', 'RHYTHM', 'SYNCOPA', 'MEOW', 'WHISKER', 'KITTY', 'TOMCAT', 'ALLEY', 'MIDNIGHT', 'BLUENOTE', 'CAT589'];
  for (const w of WORDS) assert.equal(copycatRefusal({symbol: w, name: w[0] + w.slice(1).toLowerCase() + ' Cat'}), null, w);
});

test('precomposed and non-decomposing look-alikes are folded first (review-2 1:26 lesson)', () => {
  for (const nm of ["Néw Jázz Cíty", "JÀZZ", "New Jãzz City", "New Jazz Cıty", "ᴊAZZ", "JᴀZZ", "QHØØKS", "Offıcial Coin", "USDɢ", "ᴜSDG"]) assert.ok(copycatRefusal({symbol: 'MEOW', name: nm}), nm);
  for (const nm of ["Café Cat", "Señor Whiskers", "Ølstue Cat"]) assert.equal(copycatRefusal({symbol: 'MEOW', name: nm}), null, nm);
});

test('review-2 1:38 grid: non-ASCII symbols and digit-for-letter names', () => {
  for (const sym of ['W' + String.fromCodePoint(0x246) + 'TH', String.fromCodePoint(0x2a0) + 'HOOKS', String.fromCodePoint(0x1ab) + 'EXEL', 'J' + String.fromCodePoint(0x391) + 'ZZ', 'MEOW' + String.fromCodePoint(0x200b)])
    assert.ok(copycatRefusal({symbol: sym, name: 'Cat Coin'}), sym);
  for (const nm of ['0fficial Cat', 'N3w Jazz City', 'New J4zz City', 'New Jazz C1ty', 'Dep4rtment of Jazz', 'The $J4ZZ Cat'])
    assert.ok(copycatRefusal({symbol: 'MEOW', name: nm}), nm);
  for (const nm of ['Cat 589', 'Agent 007 Cat', 'Whiskers 2', 'Bebop 4 Life']) assert.equal(copycatRefusal({symbol: 'MEOW', name: nm}), null, nm);
});

// 12-23: the public name is Jazz.Bot, but the guard knew only the old name, so a coin named "Jazz.Bot" or ticketed JAZZBOT passed.
test('Jazz.Bot names and the JAZZBOT ticker are refused like the old name; Cat names and other words pass', () => {
  for (const name of ['Jazz.Bot', 'JazzBot', 'Jazz Bot', 'jazz-bot', 'JAZZBOT', 'Jazz_Bot', 'Jazz.Bot Coin', 'The JazzBot Cat', '$JazzBot', 'J4zz B0t'])
    assert.match(copycatRefusal({symbol: 'MEOW', name}) || '', /claims to be official, Jazz\.Bot/, name);
  for (const symbol of ['JazzBot', 'JAZZBOT', 'jazzbot', '$JAZZBOT', 'WJAZZBOT', 'JAZZB0T', 'J422807', 'JAZZBOT2'])
    assert.match(copycatRefusal({symbol, name: 'Cat Coin'}) || '', /reads as JAZZBOT/, symbol);
  for (const symbol of ['Jazz.Bot', 'Jazz Bot', 'jazz-bot'])   // not plain letters: the symbol rule refuses them before any list
    assert.match(copycatRefusal({symbol, name: 'Cat Coin'}) || '', /plain letters/, symbol);
  for (const name of ["JazzCat #5's coin", 'Rocket Dog', 'JazzCat Bot', 'Jazz Robot', 'Jazz Lovers']) assert.equal(copycatRefusal({symbol: 'MEOW', name}), null, name);
  for (const symbol of ['ROCKET', 'JAZZY', 'BOT', 'CAT5']) assert.equal(copycatRefusal({symbol, name: "JazzCat #5's coin"}), null, symbol);
  // the old name and $JAZZ read exactly as before
  for (const name of ['New Jazz City', 'NewJazzCity', 'NJC', 'The $JAZZ Cat', 'JAZZ']) assert.match(copycatRefusal({symbol: 'MEOW', name}) || '', /claims to be official/, name);
  assert.match(copycatRefusal({symbol: 'JAZZ', name: 'Cat'}), /reads as \$JAZZ/);
  assert.match(copycatRefusal({symbol: 'NJC', name: 'Cat'}), /reads as NJC/);
});
