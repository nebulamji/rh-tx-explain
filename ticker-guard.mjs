// ticker-guard.mjs: the City's own launch tools never mint a copycat (shell 1:10 AM ET 12-02, on cat_coin_launch; the same
// gap was in pons_launch). A coin's symbol may not be an official or partner token's, nor one after the usual disguises:
// a leading W, trailing digits, digits standing for letters (JA2Z, U5DG, QH00KS), look-alike letters. A name may not claim
// to be official, Jazz.Bot, New Jazz City or $JAZZ ("JazzCat #N's coin" is fine). Pure.
import {skeleton} from './lookalike.mjs';
import {CONFUSABLE_ASCII} from './confusables-ascii.mjs';   // Unicode confusables.txt, generated (review-2 1:38 grid)

// review-2 1:26 AM ET (on addr-lookalike): NFKC alone keeps precomposed letters (Á, ö, ō) and skeleton() then drops them, so
// "Néw Jázz Cíty" would read NEWJZZCITY. Fold first: NFD with the combining marks removed, then the common look-alikes NFD
// doesn't decompose, from Unicode's confusables.txt (1,818 letters and digits) plus a few by hand, then the skeleton.
const EXTRA = new Map([[0xd8, 'O'], [0xf8, 'O'], [0x110, 'D'], [0x111, 'D'], [0xd0, 'D'], [0x141, 'L'], [0x142, 'L'], [0x131, 'I'], [0x237, 'J'], [0x3b8, 'O'], [0x275, 'O'], [0x398, 'O'], [0x1d00, 'A'], [0x1d04, 'C'], [0x1d05, 'D'], [0x1d07, 'E'], [0x1d0a, 'J'], [0x1d0b, 'K'], [0x1d0d, 'M'], [0x1d0f, 'O'], [0x1d18, 'P'], [0x1d1b, 'T'], [0x1d1c, 'U'], [0x1d20, 'V'], [0x1d21, 'W'], [0x1d22, 'Z'], [0x299, 'B'], [0x262, 'G'], [0x29c, 'H'], [0x26a, 'I'], [0x29f, 'L'], [0x274, 'N'], [0x280, 'R'], [0x28f, 'Y'], [0x3a7, 'X'], [0x3c7, 'X'], [0x1e9e, 'SS'], [0xdf, 'SS'], [0x127, 'H'], [0x126, 'H'], [0x167, 'T'], [0x166, 'T'], [0x180, 'B'], [0x24b, 'Q']].map(([c, v]) => [String.fromCodePoint(c), v]));
const ascii = s => [...s].map(c => CONFUSABLE_ASCII.get(c) ?? EXTRA.get(c) ?? c).join('');
// the table first (NFKC rewrites some look-alikes, e.g. ϲ to ς), then NFKC, NFD with every mark removed, the table again
const fold = s => skeleton(ascii(ascii(String(s ?? '')).normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '')));

// Official and partner tickers on the chains the City launches on, and the chains' own coins.
// ETHER and ETHEREUM read as ETH (charts-live counts ETHER as ETH; shell P1 on 1ffb90c: "Ether/ETHER" passed the launch guard)
// JAZZBOT: the project's public name is Jazz.Bot (12-23); NJC, the old name's ticker, stays.
export const RESERVED = Object.freeze(['JAZZ', 'JAZZCAT', 'JAZZCATS', 'NJC', 'JAZZBOT', 'USDG', 'USDC', 'USDT', 'DAI', 'WETH', 'ETH', 'ETHER', 'ETHEREUM', 'BTC', 'WBTC', 'CBBTC',
  'QHOOKS', 'TEXEL', 'BULL', 'PONS', 'MONTRA', 'FLOOR', 'WAGMI', 'LTNS', 'LATENS', 'ZOLVA', 'UPOCH', 'HYPE', 'WHYPE', 'SOL', 'WSOL', 'BNB', 'WBNB', 'ARC', 'HOOD', 'ROBINHOOD']);
const DIGIT_AS = {0: 'O', 1: 'I', 2: 'Z', 3: 'E', 4: 'A', 5: 'S', 6: 'G', 7: 'T', 8: 'B', 9: 'G'};
// Every reading of a ticker: look-alikes folded, separators dropped; then with and without trailing digits or a version (JAZZ1, JAZZV2, but also
// JAZ2 where the digit stands for a letter), digits read as letters (JA2Z, U5DG), and with and without a leading W (WJAZZ;
// WETH and ETH both read ETH). A symbol is refused if any reading is a reserved ticker's.
export const tickerKeys = s => {
  const k0 = fold(s).replace(/[^A-Z0-9]/g, ''), out = new Set();
  for (const k of [k0, k0.replace(/\d+$/, ''), k0.replace(/V\d+$/, '')]) {   // JAZZ1, JAZ2 and JAZZV2
    const lettered = [...k].map(c => DIGIT_AS[c] ?? c).join('');
    for (const v of [lettered, lettered.length > 1 && lettered.startsWith('W') ? lettered.slice(1) : lettered]) if (v) out.add(v);
  }
  return out;
};
export const tickerKey = s => [...tickerKeys(s)].at(-1);
const RESERVED_KEYS = new Map();
for (const t of RESERVED) for (const k of tickerKeys(t)) if (!RESERVED_KEYS.has(k)) RESERVED_KEYS.set(k, t);
// review-2 1:14 AM ET: names are matched on the skeleton (NFKC, look-alike letters folded to Latin, case and spacing gone), so
// "New  Jazz  City", "newjazzcity", a Cyrillic а or fullwidth ＪＡＺＺ all read the same; and a name or description that
// carries a hidden character (zero-width, direction override, tag, variation selector, any control) is refused, never
// stripped silently, so the plan shows exactly what goes on chain.
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\p{Co}\p{Cs}]|[\p{Cc}--[\n\t]]/v;
// matched inside the collapsed name, so "Jazz.Bot", "Jazz Bot", "jazz-bot" and "JazzBot Coin" all read JAZZBOT (12-23: the
// public name is Jazz.Bot; the old name, New Jazz City, stays)
const NAME_CLAIMS = ['NEWJAZZCITY', 'JAZZBOT', 'OFFICIAL', 'JAZZTOKEN', 'DEPARTMENTOFJAZZ'];

// null when fine, else the sentence to refuse with.
export function copycatRefusal({symbol, name, description}) {
  for (const [what, v] of [['name', name], ['description', description]]) {
    if (typeof v === 'string' && (HIDDEN.test(v) || (what === 'name' && /[\n\t]/.test(v)))) return `the ${what} carries a hidden or control character: type it plainly (what you type is exactly what goes on chain).`;
  }
  // a symbol is plain A-Z and 0-9 (any other letter could be a look-alike of one; review-2's 1:38 grid): refused here too,
  // not only by each tool's own format check
  if (typeof symbol === 'string' && !/^\$?[A-Za-z0-9]{1,16}$/.test(symbol.trim())) return 'a symbol is 1-16 plain letters (A-Z) or digits: other characters can disguise an existing ticker.';
  const hit = [...tickerKeys(symbol)].map(k => RESERVED_KEYS.get(k)).find(Boolean);
  if (hit) return `${String(symbol).slice(0, 16)} reads as ${hit === 'JAZZ' ? '$JAZZ' : hit}, an existing token's ticker: pick one of your own.`;
  const key = fold(name).replace(/[^A-Z0-9$]/g, '');
  const spaced = String(name ?? '').normalize('NFKC').split(/\s+/).map(fold).join(' ');   // word by word, so "$JAZZ Cat" keeps its edge
  // compared collapsed: digits read as letters (N3w Jazz City, 0fficial, J4zz) and I/L/1 as one letter (Officia₁, review-2's
  // 1:38 grid), on both the name and the claims
  const collapse = k => [...k.replace(/\$/g, '')].map(c => (c === 'L' || c === '1' ? 'I' : DIGIT_AS[c] ?? c)).join('');
  const keyC = collapse(key), spacedL = [...spaced].map(c => DIGIT_AS[c] ?? c).join('');
  const claim = NAME_CLAIMS.some(c => keyC.includes(collapse(c))) || /\$\s*JAZZ\b/.test(spaced) || /\$\s*JAZZ\b/.test(spacedL)
    || [...tickerKeys(String(name ?? ''))].some(k => RESERVED_KEYS.has(k));
  if (claim) return 'the name claims to be official, Jazz.Bot or an existing token: pick a name of its own (e.g. "JazzCat #5\'s coin").';
  return null;
}
