# Outside review, 2026-11-24

Reviewer: @whoiskn0why ("slime"). The review covered rh-tx-explain 1352f73, stakekit d0bb19b, new-jazz-city 69ab9b5 and doj-standards 32f96ab, from 12:39 to 12:47 CET. Method: clone, run the tests, and attack passes, with a proof of concept for each fatal finding.

Overall verdict: real, working code. The deployed contracts match their source, $JAZZ staking is live and paying holders, `npm audit` reports 0 vulnerabilities, and gitleaks finds no real secrets.

| # | Finding | Severity | Status here |
|---|---|---|---|
| 1 | `POST /meows/link` proved wallet control but not who owns the X handle, and it overwrote existing links, so anyone could point a poster's payout at their own wallet | Fatal (pot was 0 USDG) | Fixed. A link needs the wallet's signature and a public post from the handle that names the wallet in full (`New Jazz City meow link 0x…`). A short code wouldn't work, because a vanity address could be ground to match it. Moving a link needs a post naming the new wallet. Tests: `meow-link.test.mjs` |
| 2 | JazzBurner: any caller chose the swap route and minOut, so it drained 100 USDG and burned 0 JAZZ | Fatal (never deployed) | Retired. The constructor always reverts, and `contracts/test/JazzBurner.t.sol` proves it can't be deployed |
| 3 | ReadEscrow paid out for any claimed read with no proof the read happened | Fatal (never deployed) | Retired the same way (`contracts/test/ReadEscrow.t.sol`) |
| 4 | `X-PAYMENT-TX` wasn't tied to the caller: a hash copied off the chain, or anyone's recent transfer to the payee, paid for a read | High | Fixed. `X-PAYMENT-SIG` is now required: the wallet that sent the transfer signs `New Jazz City read <chain>:<tx> <path>`. ERC-1271 wallets are supported. Docs, `llms.txt` and the payment descriptor are updated |
| 5 | `stake_kit_tx` prepared an approve to any contract that answered `token()` | High | Fixed. The vault must be registered in the V3 fee router (`isVault`) or be a V1/V2 factory splitter's vault. Test: `stakekit.test.mjs` |
| 6 | StakeFeeRouter: QHooks' 10% goes to whatever address New Jazz City names | Medium | stakekit repo. `setQhooks` works only once, so a single call naming QHooks' own wallet closes this for good |
| 7 | Bringer defaulted to New Jazz City's wallet | Low | Fixed. If no bringer is given, none is recorded, and the router pays that 20% to New Jazz City (`bringer: null` plus a note). The payout is unchanged; the default is now explicit |
| 8 | A holder signature (`Jazz holder <addr> <day>`) stays valid all day | Low (access quota only) | Open. A shorter window needs a matching change on the site |
| 9 | README claims an "exact match" on Sourcify | Low | stakekit repo. Sourcify v2 reports `match` (partial) for V1, V2, V3 and the router |
| 10 | Suspended or nonexistent own handles are still listed in `meows.mjs` | Low | Kept on purpose, now with a comment: whoever registers one of those handles can't earn the pot as us |
| 11 | Two worker-roundtrip tests fail | Low | The assertion now names any RPC URL a read reached outside the proxy. CI result for this branch is below |
| 12 | CI doesn't run the contract tests | Low | Fixed here: a `contracts` job runs `forge test`. The stakekit repo has its own |

What checked out: the vendored QStakeModule is byte-identical to qhooks.com and its creation-code hash is checked. The 70/20/10 router has no owner and no upgrade. 9 contracts are exact matches on Sourcify. Token payments are replay-safe per hash. The Worker never signs or sends transactions.
