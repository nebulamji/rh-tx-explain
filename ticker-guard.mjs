// ticker-guard.mjs: the City's own launch tools never mint a copycat (shell 1:10 AM ET 12-02, on cat_coin_launch; the same
// gap was in pons_launch). A coin's symbol may not be an official or partner token's, nor one after the usual disguises:
// a leading W, trailing digits, digits standing for letters (JA2Z, U5DG, QH00KS), look-alike letters. A name may not claim
// to be official, New Jazz City or $JAZZ ("JazzCat #N's coin" is fine). Pure.
import {skeleton} from './lookalike.mjs';

// Official and partner tickers on the chains the City launches on, and the chains' own coins.
export const RESERVED = Object.freeze(['JAZZ', 'JAZZCAT', 'JAZZCATS', 'NJC', 'USDG', 'USDC', 'USDT', 'DAI', 'WETH', 'ETH', 'BTC', 'WBTC', 'CBBTC',
  'QHOOKS', 'TEXEL', 'BULL', 'PONS', 'MONTRA', 'HYPE', 'WHYPE', 'SOL', 'WSOL', 'BNB', 'WBNB', 'ARC', 'HOOD', 'ROBINHOOD']);
const DIGIT_AS = {0: 'O', 1: 'I', 2: 'Z', 3: 'E', 4: 'A', 5: 'S', 6: 'G', 7: 'T', 8: 'B', 9: 'G'};
// Every reading of a ticker: look-alikes folded, separators dropped; then with and without trailing digits or a version (JAZZ1, JAZZV2, but also
// JAZ2 where the digit stands for a letter), digits read as letters (JA2Z, U5DG), and with and without a leading W (WJAZZ;
// WETH and ETH both read ETH). A symbol is refused if any reading is a reserved ticker's.
export const tickerKeys = s => {
  const k0 = skeleton(String(s ?? '')).replace(/[^A-Z0-9]/g, ''), out = new Set();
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
const NAME_CLAIMS = ['NEWJAZZCITY', 'OFFICIAL', 'JAZZTOKEN', 'DEPARTMENTOFJAZZ'];

// null when fine, else the sentence to refuse with.
export function copycatRefusal({symbol, name, description}) {
  for (const [what, v] of [['name', name], ['description', description]]) {
    if (typeof v === 'string' && (HIDDEN.test(v) || (what === 'name' && /[\n\t]/.test(v)))) return `the ${what} carries a hidden or control character: type it plainly (what you type is exactly what goes on chain).`;
  }
  const hit = [...tickerKeys(symbol)].map(k => RESERVED_KEYS.get(k)).find(Boolean);
  if (hit) return `${String(symbol).slice(0, 16)} reads as ${hit === 'JAZZ' ? '$JAZZ' : hit}, an existing token's ticker: pick a symbol of the Cat's own.`;
  const key = skeleton(String(name ?? '')).replace(/[^A-Z0-9$]/g, '');
  const spaced = String(name ?? '').normalize('NFKC').split(/\s+/).map(skeleton).join(' ');   // word by word, so "$JAZZ Cat" keeps its edge
  const claim = NAME_CLAIMS.some(c => key.replace(/\$/g, '').includes(c)) || /\$\s*JAZZ\b/.test(spaced)
    || [...tickerKeys(String(name ?? ''))].some(k => RESERVED_KEYS.has(k));
  if (claim) return 'the name claims to be official, New Jazz City or an existing token: name it as the Cat\'s own coin (e.g. "JazzCat #5\'s coin").';
  return null;
}
