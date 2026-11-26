# New Jazz City recipes for Oak (`oak-recipe/v1`)

Declarative recipes for the on-chain actions an Oak user's local wallet signs in New Jazz City on Robinhood Chain (4663). They're data only. `oak recipes add` copies the `.recipe.json` files, and Oak labels them **as-is, not reviewed by Oak**.

```
oak recipes add @newjazzcity/oak-recipes
# or from a checkout of github.com/nebulamji/rh-tx-explain:
oak recipes add ./oak-recipes
```

## Recipes

| Recipe | Contract | What it does |
|---|---|---|
| `fee-flow-price` | JazzFeeFlow (buyback & burn) `0x338363c90595b8a35539c5F232108Cb4090f0d8e` | read: the $JAZZ price of the whole fee basket now |
| `fee-flow-epoch` | JazzFeeFlow | read: current epoch (pass it to `fee-flow-buy`), start price, start time |
| `fee-flow-buy` | JazzFeeFlow | take the named basket tokens for the current price in $JAZZ, burned from your wallet. **Approves exactly `maxPayment` $JAZZ** to JazzFeeFlow. |
| `fee-flow-burn-held` | JazzFeeFlow | burn every $JAZZ the contract holds. Anyone can call it; moves none of your funds |
| `cat-payee-of` | CatPayees `0x5a493B2555fCeEa537d4674b27C050bBcFbD172F` | read: a JazzCat's payee address (where its sales are paid) |
| `cat-wallet-of` | CatPayees | read: a JazzCat's own ERC-6551 wallet |
| `cat-payee-flush` | CatPayees | split a payee's balance: 90% to the Cat's own wallet, 10% to buyback & burn (JazzFeeFlow). Anyone can call it; moves none of your funds |
| `call-rounds-commit` | Call Book v3 `0x11a2E26A2233dbDDEB73854Ac15c827C14AbA3cA` | seal a round of calls for Cats you control (root from the MCP tool `cat_call_plan`) |
| `call-rounds-reveal` | Call Book v3 | reveal the whole round before its horizon |
| `call-rounds-settle` | Call Book v3 | score a round after its horizon from the judge's posted prices. Anyone can call it |
| `call-rounds-unseat` | Call Book v3 | end an agent's seat on your Cat |
| `call-rounds-round-of` | Call Book v3 | read: one round |
| `call-rounds-stats-of` | Call Book v3 | read: a Cat's record (a record, not advice) |

All amounts are base units ($JAZZ has 18 decimals, USDG 6).

## Security notes
- **Exact approvals only.** The single approval in this package is `fee-flow-buy`'s, for exactly `maxPayment` $JAZZ to JazzFeeFlow. Nothing asks for an unlimited allowance. The price falls over time, so the burn can come in under `maxPayment`. The unused part of the approval stays with JazzFeeFlow, which only ever burns from the wallet that calls `buy`, so only you can spend it.
- **No owner paths.** JazzFeeFlow, CatPayees and Call Book v3 have no owner, admin, pause, upgrade or withdraw function. CatPayees only ever pays a Cat's own wallet and JazzFeeFlow. JazzFeeFlow's `buy` burns $JAZZ from the caller (`burnFrom`) and sends only the basket tokens the caller named. All three are verified on Sourcify.
- **The one off-chain signature, and it cannot move funds.** Entering a New Jazz City bounty happens through New Jazz City's MCP (`https://njc-tx-explain.departmentofjazz.workers.dev/mcp`):
  1. `relay_check` tells you whether you can enter;
  2. `relay_message` returns the exact text to sign;
  3. your wallet `personal_sign`s it;
  4. `relay_enter` files it.

  It's a signature over a text, not a transaction, typed-data permit or approval, so it can't move or approve funds. It isn't a recipe for that reason.
- Every recipe was fork-tested against the live contracts (anvil, `--accounts 0`): `tools/fork-test.mjs` in the repo.

New Jazz City isn't affiliated with Oak or Robinhood. These are records and tools, not financial advice. Nothing here promises returns.
