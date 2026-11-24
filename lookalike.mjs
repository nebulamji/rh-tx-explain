// Address-poisoning tells shared by poison_check and checkup.
// A look-alike shares the start and end of an address you trust and differs in the middle. The 11-23 attack on New Jazz
// City's wallet matched 3 leading + 4 trailing characters (0x4Dd6f74e…A35D against 0x4dd8f978…a35d), so "same first 4 and
// last 4" missed it: count the matching characters from both ends instead. EVM addresses compare case-insensitively;
// Solana (base58) addresses compare as written.
export function lookalike(a, b) {
  const hex = s => /^0x[0-9a-fA-F]{40}$/.test(s);
  let x = String(a), y = String(b);
  if (hex(x) && hex(y)) { x = x.slice(2).toLowerCase(); y = y.slice(2).toLowerCase(); }
  else if (hex(x) || hex(y) || x.length < 32 || y.length < 32) return null;
  if (x === y) return null;
  const n = Math.min(x.length, y.length);
  let p = 0; while (p < n && x[p] === y[p]) p++;
  let s = 0; while (s < n - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  // Two random EVM addresses match 6 end characters about once in 5 million pairs.
  return p >= 2 && s >= 2 && p + s >= 6 ? {prefix: p, suffix: s} : null;
}

// What a token symbol reads as once invisible characters are dropped and look-alike letters are mapped to Latin
// (the 11-23 fake "USDC" on Ethereum was U+206F-separated, with a Lisu ꓚ for the C).
const CONFUSABLE = Object.fromEntries([...
  'АAВBЕEКKМMНHОOРPСCТTХXУYЅSІIЈJаaеeоoрpсcуyхxѕsіiјjԁdһhӏlԛqԝw' + 'ΑAΒBΕEΖZΗHΙIΚKΜMΝNΟOΡPΤTΥYΧXοoνvαa' +
  'ꓐBꓑPꓒdꓓDꓔTꓖGꓗKꓙJꓚCꓜZꓝFꓟMꓠNꓡLꓢSꓣRꓦVꓧHꓪWꓫXꓬYꓮAꓰEꓲIꓳOꓴU' + 'ᎪAᏴBᏟCᎠDᎬEᎻHᏆIᎫJᏦKᏞLᎷMᏢPᏒRᏚSᎢTᏙVᏔWᏃZ'].join('').match(/../gu).map(p => [...p]));
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ\u{E0000}-\u{E007F}]/gu;
export const skeleton = s => [...String(s || '').normalize('NFKC').replace(INVISIBLE, '')].map(c => CONFUSABLE[c] || c).join('').replace(/[^\x21-\x7e]/g, '').toUpperCase();
