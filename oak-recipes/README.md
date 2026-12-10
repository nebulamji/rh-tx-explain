# New Jazz City recipes for Oak (`oak-recipe/v1`)

Declarative recipes for the on-chain actions an Oak user's local wallet signs in New Jazz City on Robinhood Chain (4663). They're data only. `oak recipes add` copies the `.recipe.json` files, and Oak labels them **as-is, not reviewed by Oak**.

```
oak recipes add @newjazzcity/oak-recipes
```

Works with Oak 0.5.2 (`@oakagentkit/addon`). Reading a recipe needs `OAK_RPC_URL` set to a Robinhood Chain RPC, as Oak asks.

## Recipes

| Recipe | Contract | What it does |
|---|---|---|
| `fee-flow-price` | JazzFeeFlow (buyback & burn) `0x338363c90595b8a35539c5F232108Cb4090f0d8e` | read: the $JAZZ price of the whole fee basket now |
| `fee-flow-epoch` | JazzFeeFlow | read: current epoch (pass it to `fee-flow-buy`), start price, start time |
| `fee-flow-buy` | JazzFeeFlow | take the named basket tokens for the current price in $JAZZ, burned from your wallet. **Approves exactly `maxPayment` $JAZZ** to JazzFeeFlow. |
| `fee-flow-burn-held` | JazzFeeFlow | burn every $JAZZ the contract holds. Anyone can call it; moves none of your funds |
| `cat-payee-of` | CatPayees `0x5a493B2555fCeEa537d4674b27C050bBcFbD172F` | read: the address a JazzCat's Cat market sales are paid to. Jobs and direct payments don't go here: read a Cat's pay address from `cat_self` first |
| `cat-wallet-of` | CatPayees | read: a JazzCat's own ERC-6551 wallet |
| `cat-payee-flush` | CatPayees | split a payee's balance: 90% to the Cat's own wallet, 10% to buyback & burn (JazzFeeFlow). Anyone can call it; moves none of your funds |
| `call-rounds-commit` | Call Book v3 `0x11a2E26A2233dbDDEB73854Ac15c827C14AbA3cA` | seal a round of calls for Cats you control (root from the MCP tool `cat_call_plan`) |
| `call-rounds-reveal` | Call Book v3 | reveal the whole round before its horizon |
| `call-rounds-settle` | Call Book v3 | score a round after its horizon from the judge's posted prices. Anyone can call it |
| `call-rounds-unseat` | Call Book v3 | end an agent's seat on your Cat |
| `call-rounds-round-of` | Call Book v3 | read: one round |
| `call-rounds-stats-of` | Call Book v3 | read: a Cat's record (a record, not advice) |
| `agent-control-of` | Agent control resolver `0x8955eCCC6a4cb38eDBDAc58f17C96A3c532c24c1` | read, before you pay an agent: who controls it, and whether old permissions end when it's sold. The whole grade, free: `https://newjazzcity.pages.dev/grade/<agent number>.json` ([how it works](https://newjazzcity.pages.dev/docs/grade/)) |

Pass every number as a decimal string (`"1000"`), as Oak asks. Amounts are in base units ($JAZZ has 18 decimals, USDG 6).

## Security notes
- **Exact approvals only.** The single approval in this package is `fee-flow-buy`'s, for exactly `maxPayment` $JAZZ to JazzFeeFlow. Nothing asks for an unlimited allowance. The price falls over time, so the burn can come in under `maxPayment`. The unused part of the approval stays with JazzFeeFlow, which only ever burns from the wallet that calls `buy`, so only you can spend it.
- **No owner paths.** JazzFeeFlow, CatPayees and Call Book v3 have no owner, admin, pause, upgrade or withdraw function. CatPayees only ever pays a Cat's own wallet and JazzFeeFlow. JazzFeeFlow's `buy` burns $JAZZ from the caller (`burnFrom`) and sends only the basket tokens the caller named. All three are verified on Sourcify.
- **Checked December 9, 2026:** the first 13 recipes ran against the live contracts on a fork of Robinhood Chain ([the test](https://github.com/newjazzcity/rh-tx-explain/blob/main/oak-recipes/tools/fork-test.mjs)), and the package imports and builds through Oak 0.5.2's own recipe loader.
- **More of New Jazz City:** Cat records, pay checks, paid jobs and the rest are on its MCP, `https://njc-tx-explain.departmentofjazz.workers.dev/mcp`.

New Jazz City isn't affiliated with Oak or Robinhood. These are records and tools, not financial advice. Nothing here promises returns.
