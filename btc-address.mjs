// btc-address.mjs: a Bitcoin mainnet segwit address, checked before any quote (shell's Airport pin 2, 12-01): bech32
// (BIP-173) for witness version 0, bech32m (BIP-350) for version 1 (taproot). The address is shown in full, and since a
// Bitcoin address can't be checked like an EVM address (no checksum we can compare against a known account), the plan
// says so: confirm every character. Legacy 1… and 3… addresses are refused until Relay's encoding of them is proven
// (research/airport-btc-20261202). Pure: no network.
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32 = 1, BECH32M = 0x2bc830a3;
const polymod = values => {
  let c = 1;
  for (const v of values) {
    const top = c >> 25;
    c = ((c & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) c ^= GEN[i];
  }
  return c;
};
const hrpExpand = hrp => [...[...hrp].map(ch => ch.charCodeAt(0) >> 5), 0, ...[...hrp].map(ch => ch.charCodeAt(0) & 31)];
const convert = (data, from, to, pad) => {
  let acc = 0, bits = 0; const out = [], max = (1 << to) - 1;
  for (const v of data) {
    if (v < 0 || v >> from) return null;
    acc = (acc << from) | v; bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & max); }
  }
  if (pad) { if (bits) out.push((acc << (to - bits)) & max); }
  else if (bits >= from || ((acc << (to - bits)) & max)) return null;
  return out;
};

export const BTC_HINT = 'Bitcoin can\'t be checked like an EVM address: confirm every character of the address before you sign.';

// A mainnet segwit address -> {address (lowercase, canonical), version, program (bytes)}; throws a plain sentence otherwise.
export function btcAddress(input) {
  const raw = String(input ?? '').trim();
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(raw)) throw new Error('use a bc1 address (native segwit or taproot): legacy addresses starting 1 or 3 are not supported here yet');
  if (raw.length < 14 || raw.length > 90) throw new Error('btcAddress must be a Bitcoin address starting bc1');
  if (raw !== raw.toLowerCase() && raw !== raw.toUpperCase()) throw new Error('the Bitcoin address mixes upper and lower case, so it isn\'t valid: copy it again');
  const s = raw.toLowerCase(), sep = s.lastIndexOf('1');
  if (s.slice(0, sep) !== 'bc') throw new Error(s.startsWith('tb1') || s.startsWith('bcrt1') ? 'that is a test-network Bitcoin address: use a mainnet bc1 address' : 'btcAddress must be a Bitcoin address starting bc1');
  const data = [...s.slice(sep + 1)].map(ch => CHARSET.indexOf(ch));
  if (data.length < 7 || data.some(d => d < 0)) throw new Error('the Bitcoin address has characters a Bitcoin address never uses: copy it again');
  const {version, program} = decoded(data);
  if (version === 0 && program.length !== 20 && program.length !== 32) throw new Error('the Bitcoin address is not a valid segwit v0 address');
  if (version === 1 && program.length !== 32) throw new Error('the Bitcoin address is not a valid taproot address');
  if (version > 1) throw new Error('that Bitcoin address type (segwit v' + version + ') is not supported: use a bc1q or bc1p address');
  return {address: s, version, program: Uint8Array.from(program), type: version === 1 ? 'taproot' : program.length === 20 ? 'P2WPKH' : 'P2WSH'};
}

// The checksummed decode only (no address-type rules), shared by btcAddress and the order bytes.
function decoded(data) {
  const version = data[0], check = polymod([...hrpExpand('bc'), ...data]);
  if (check !== (version === 0 ? BECH32 : BECH32M)) throw new Error('the Bitcoin address checksum is wrong (a typo or a changed character): copy it again');
  const program = convert(data.slice(1, -6), 5, 8, false);
  if (!program || program.length < 2 || program.length > 40) throw new Error('the Bitcoin address is not a valid segwit address');
  return {version, program};
}

// Relay protocol v2 order bytes for a Bitcoin address or currency (bvm): [witness version, ...witness program]. Proven 12-02
// by recomputing Relay's own order ids for P2WPKH, P2WSH and taproot recipients (research/airport-btc-20261202). Relay's
// native-BTC currency marker (bc1qqqq…mql8k8) is checksummed but not an address length, so only the checksummed decode
// applies here; a recipient is checked with btcAddress first.
export function btcOrderBytes(a) {
  const s = String(a ?? '').trim().toLowerCase(), sep = s.lastIndexOf('1');
  if (s.slice(0, sep) !== 'bc') throw new Error('bad Bitcoin address in order');
  const data = [...s.slice(sep + 1)].map(ch => CHARSET.indexOf(ch));
  if (data.length < 7 || data.some(d => d < 0)) throw new Error('bad Bitcoin address in order');
  const {version, program} = decoded(data);
  return Uint8Array.from([version, ...program]);
}

// For tests: encode a version + program as a mainnet address (BIP-173/350).
export function btcEncode(version, program) {
  const data = [version, ...convert([...program], 8, 5, true)];
  const pm = polymod([...hrpExpand('bc'), ...data, 0, 0, 0, 0, 0, 0]) ^ (version === 0 ? BECH32 : BECH32M);
  return 'bc1' + [...data, ...[0, 1, 2, 3, 4, 5].map(i => (pm >> (5 * (5 - i))) & 31)].map(x => CHARSET[x]).join('');
}
