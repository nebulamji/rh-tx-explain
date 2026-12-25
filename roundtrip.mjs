// roundtrip.mjs: R1, second half (KB 12-02 "there is no later"): before a Cat's buy on Robinhood Chain is handed to its
// holder, the buy is run for real on the real pool, then a sell of part of what it bought, inside ONE eth_call: the probe
// contract's code (stakekit src/probes/RoundTripProbe.sol, group-lab/roundtrip-probe 85d6f69; never deployed) is placed by
// a state override at a throwaway address with the buy's ETH, so nothing is sent and nothing is held. GoPlus reads a token's
// code; this reads what a v4 hook or the token does to a real sell, which is where sell traps live (GoPlus read $JAZZ's
// hooked pool as 0% tax; this read its real round trip as 10.5 percent, research/r1-roundtrip-20261202).
// The buy is the Cat's own router call, byte for byte. The sell is a fresh QHooks sell plan for half the expected tokens,
// made for a real holder of the token (QHooks plans a sell only for an address that holds it; its router pays the caller,
// here the probe), checked to go to the same pinned router. Refused: the buy fails, the sell fails (a buyer can't sell it
// back), or the round trip loses more than MAX_LOSS. Warned: over WARN_LOSS. Fail closed: a check that can't run refuses.
// Scope: buys on Robinhood Chain paid in native ETH through QHooks' pinned router; anything else passes as "not simulated".

// shell 2:33 P2: a fixed probe address could be exempted by a trap aimed at the City, and an eth_call with no from and no gas
// price shows tx.origin 0 and tx.gasprice 0 (classic simulation tells). So each check uses a FRESH random probe address
// (checked to have no code), sends from the address that will really send the buy (tx.origin in the real trade), at the
// live gas price, with that sender's balance covered in the same state override.
export const freshProbe = () => '0x' + Array.from(crypto.getRandomValues(new Uint8Array(20)), b => b.toString(16).padStart(2, '0')).join('');
export const PROBE = '0x3f3d16f2798f72b016dd5c48372119e3fcac83e1';   // the earlier fixed address: never used for a check now
export const PROBE_CODE = '0x6080604052600436101561001a575b3615610018575f80fd5b005b5f3560e01c63b467f4fc0361000e57346101595760e0366003190112610159576004356001600160a01b03811681036101595760243567ffffffffffffffff81116101595761006d90369060040161015d565b916064356001600160a01b03811681036101595760843567ffffffffffffffff8111610159576100a190369060040161015d565b60a435929091906001600160a01b03841684036101595760c435946001600160a01b038616860361015957610155976100dd9760443592610245565b604051918291602083528051151560208401526020810151604084015260408101511515606084015260608101516080840152608081015160a084015260a081015160c084015260e061014060c08301516101008387015261012086019061018b565b910151838203601f190161010085015261018b565b0390f35b5f80fd5b9181601f840112156101595782359167ffffffffffffffff8311610159576020838186019501011161015957565b805180835260209291819084018484015e5f828201840152601f01601f1916010190565b90601f8019910116810190811067ffffffffffffffff8211176101d157604052565b634e487b7160e01b5f52604160045260245ffd5b3d1561021f573d9067ffffffffffffffff82116101d15760405191610214601f8201601f1916602001846101af565b82523d5f602084013e565b606090565b9190820391821161023157565b634e487b7160e01b5f52601160045260245ffd5b9691989792909895949560405191610100830183811067ffffffffffffffff8211176101d1575f9182916040528185528160208601528160408601528160608601528160808601528160a086015260c085019360608552606060e0870152859d816040519283928337810184815203918c5af16102c06101e5565b901561058d57505060018952506040516370a0823160e01b81523060048201526001600160a01b03919091169290602081602481875afa908115610457575f9161055b575b508060208a0152156105535760405163095ea7b360e01b81526001600160a01b0390911660048201525f1960248201526020816044815f875af161051c575b506001600160a01b03169384159247919084156104b0575f9182918280985b826040519384928337810182815203925af161037d6101e5565b9015610496575060016040880152602460208089015193604051928380926370a0823160e01b82523060048301525afa908115610457575f91610462575b506103c9906103d493610224565b606088015247610224565b6080860152156103e95750505f5b60a0830152565b6020602492604051938480926370a0823160e01b82523060048301525afa8015610457575f90610423575b61041e9250610224565b6103e2565b506020823d60201161044f575b8161043d602093836101af565b810103126101595761041e9151610414565b3d9150610430565b6040513d5f823e3d90fd5b90506020813d60201161048e575b8161047d602093836101af565b8101031261015957516103d46103bb565b3d9150610470565b93505050506104a891509291926105cb565b60e082015290565b906040516370a0823160e01b81523060048201526020816024818b5afa908115610457575f916104e8575b50905f9283809398610363565b9190506020823d602011610514575b81610504602093836101af565b810103126101595790515f6104db565b3d91506104f7565b6020813d60201161054b575b81610535602093836101af565b8101031261015957518015158114610344575f80fd5b3d9150610528565b505050505050565b90506020813d602011610585575b81610576602093836101af565b8101031261015957515f610305565b3d9150610569565b955096509697505050506105a191506105cb565b905290565b9081518110156105b7570160200190565b634e487b7160e01b5f52603260045260245ffd5b906101008251111561063357604051916101206105e881856101af565b6101008452601f1901366020850137825f5b610100811061060857505050565b6001906001600160f81b031961061e82866105a6565b51165f1a61062c82856105a6565b53016105fa565b56fea164736f6c634300081a000a';
export const PROBE_CODE_SHA256 = '12ea69407ec86a8762678cd3cc490d85c8f43b97f1c40e57f97031d3e96e046e';   // of the 0x hex string above
export const WETH = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
export const ROUTER = '0x352a4a1d927ed21bddf5e22b1eed728714438bcd';     // QHooks' pinned router on Robinhood Chain (trade-guard.mjs)
export const RUN = '0xb467f4fc';                                          // run(address,bytes,uint256,address,bytes,address,address)
export const MAX_LOSS = 0.25, WARN_LOSS = 0.12;
const word = n => BigInt(n).toString(16).padStart(64, '0');
const addrW = a => String(a).toLowerCase().replace(/^0x/, '').padStart(64, '0');
const bytesT = h => { const x = String(h).replace(/^0x/, ''); return word(x.length / 2) + x.padEnd(Math.ceil(x.length / 64) * 64, '0'); };
const isAddr = a => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
const low = a => String(a || '').toLowerCase();

// run(router, buyData, buyValue, spender, sellData, token, weth) calldata
export function runCalldata({router, buyData, buyValue, spender, sellData, token, weth = WETH}) {
  const b1 = bytesT(buyData), b2 = bytesT(sellData);
  const head = [addrW(router), word(7 * 32), word(buyValue), addrW(spender), word(7 * 32 + b1.length / 2), addrW(token), addrW(weth)];
  return RUN + head.join('') + b1 + b2;
}

// The probe's Result tuple: (bool bought, uint tokensIn, bool sold, uint tokensSold, uint ethBack, uint wethBack, bytes, bytes)
export function decodeResult(hex) {
  const h = String(hex || '').replace(/^0x/, ''), w = i => BigInt('0x' + (h.slice(i * 64, i * 64 + 64) || '0'));
  if (h.length < 64 * 9) throw Error('the probe returned no result');
  const base = Number(w(0)) / 32;   // the tuple's offset (dynamic tuple)
  const at = i => w(base + i);
  const bytesAt = rel => { const o = base + Number(rel) / 32, n = Number(w(o)); return '0x' + h.slice((o + 1) * 64, (o + 1) * 64 + n * 2); };
  return {bought: at(0) === 1n, tokensIn: at(1), sold: at(2) === 1n, tokensSold: at(3), ethBack: at(4), wethBack: at(5), buyError: bytesAt(at(6)), sellError: bytesAt(at(7))};
}

// verdict from a Result and the buy's ETH: pure
export function roundTripVerdict(r, buyValue) {
  if (!r.bought) return {gate: 'refuse', why: 'the buy itself fails in a simulation on the live pool'};
  if (r.tokensIn === 0n) return {gate: 'refuse', why: 'the buy delivers no tokens in a simulation on the live pool'};
  if (!r.sold) return {gate: 'refuse', why: 'a buyer cannot sell it back: the sell reverts in a simulation on the live pool'};
  const fair = BigInt(buyValue) * r.tokensSold / r.tokensIn, back = r.ethBack + r.wethBack;
  if (fair === 0n) return {gate: 'refuse', why: 'the simulated sell was too small to measure'};
  const loss = Number(10000n - back * 10000n / fair) / 10000;
  const out = {roundTripLoss: Math.round(loss * 1000) / 10 + '%', boughtRaw: r.tokensIn.toString(), soldRaw: r.tokensSold.toString(), ethBackWei: back.toString()};
  if (loss > MAX_LOSS) return {gate: 'refuse', why: `a buy then a sell loses ${out.roundTripLoss} on the live pool (over ${MAX_LOSS * 100}%): taxes or a trap`, ...out};
  return {gate: 'pass', ...out, ...(loss > WARN_LOSS ? {warning: `a buy then a sell loses ${out.roundTripLoss} on the live pool (fees, taxes and price impact)`} : {})};
}

// deps: sellPlan(token, amountRaw, trader) -> a QHooks sell plan; donors: real holders [{address}] (GoPlus' list), tried in
// order; call(tx, overrides) -> the eth_call's hex result (throws on a node error); codeAt(addr) and gasPrice() reads;
// probe() -> a fresh address (tests pass a fixed one). origin: who really sends the buy (tx.origin in the real trade).
// trader (shell's R1 P3, 12-02): the address the router will see as the buyer. The probe runs AT that address (its code put
// there for this one eth_call), so a token that treats addresses differently sees the real buyer: a Cat wallet is a contract,
// so even a code-size check can't tell; for a plain wallet the code size is the one tell left. No trader: a fresh address.
export async function roundTrip({chainId, token, buyTx, expectedOut, origin, trader}, {sellPlan, donors = [], call, codeAt = async () => '0x', gasPrice = async () => '0x5f5e100', probe = freshProbe}) {
  const source = 'New Jazz City round-trip simulation (one eth_call on the live pool; nothing sent)';
  if (Number(chainId) !== 4663 || !buyTx || BigInt(buyTx.value || 0) === 0n || low(buyTx.to) !== ROUTER) return {gate: 'pass', roundTrip: {source, note: 'not simulated (only ETH buys on Robinhood Chain through QHooks\' router are)', warning: 'not checked for sell traps: only GoPlus checked this token'}};
  const half = BigInt(expectedOut || 0) / 2n;
  if (half <= 0n) return {gate: 'refuse', roundTrip: {source, why: 'the plan gives no expected amount to test a sell with'}};
  let sell = null;
  for (const d of donors.filter(x => isAddr(x?.address)).slice(0, 3)) {
    try { const p = await sellPlan(token, half.toString(), d.address); const st = p?.transactions?.at(-1), ap = p?.transactions?.find(t => String(t.data).startsWith('0x095ea7b3'));
      if (st && low(st.to) === ROUTER && ap && low(ap.to) === low(token) && low('0x' + ap.data.slice(34, 74)) === ROUTER) { sell = st; break; } } catch {}
  }
  if (!sell) return {gate: 'refuse', roundTrip: {source, why: 'no sell could be planned to test it (no holder QHooks would plan a sell for): a hard check, so no buy plan'}};
  let r;
  try {
    let at = isAddr(trader) ? low(trader) : null;
    for (let i = 0; i < 3 && !at; i++) { const p = low(probe()); if (isAddr(p) && (await codeAt(p)) === '0x') at = p; }
    if (!at) throw Error('no fresh probe address');
    const from = isAddr(origin) ? low(origin) : '0x' + 'ee'.repeat(20), gp = await gasPrice();
    if (!/^0x[0-9a-f]+$/i.test(String(gp)) || BigInt(gp) === 0n) throw Error('no live gas price');
    const data = runCalldata({router: ROUTER, buyData: buyTx.data, buyValue: BigInt(buyTx.value), spender: ROUTER, sellData: sell.data, token, weth: WETH});
    // twice the quoted price: the node refuses a gas price under the block's base fee (live 12-02), and it stays realistic
    // one entry per address: when the trader sends its own buy (a plain wallet), the probe's code and both balances go on it
    const probeBal = BigInt(buyTx.value) + 10n ** 17n, fromBal = 10n ** 19n;
    const ov = at === from ? {[at]: {code: PROBE_CODE, balance: '0x' + (probeBal + fromBal).toString(16)}}
      : {[at]: {code: PROBE_CODE, balance: '0x' + probeBal.toString(16)}, [from]: {balance: '0x' + fromBal.toString(16)}};
    r = decodeResult(await call({from, to: at, data, gas: '0x1c9c380', gasPrice: '0x' + (BigInt(gp) * 2n).toString(16)}, ov));
  } catch (e) { return {gate: 'refuse', roundTrip: {source, why: 'the round-trip simulation could not run just now: ' + String(e.message).slice(0, 100)}}; }
  const v = roundTripVerdict(r, buyTx.value);
  return {gate: v.gate, roundTrip: {source, ...v}};
}
