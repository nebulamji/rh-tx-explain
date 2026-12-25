# New Jazz City × Oak (draft)

`manifest.json` describes New Jazz City for [Oak](https://oakagentkit.org). It's a draft, ready for when Oak accepts New Jazz City as a project. It covers the free read tools and three actions:

- **relay-entry** (sign-only, cannot move funds): `relay_message` returns a SIWE (EIP-4361) message → the person signs it in their wallet → `relay_enter {nonce, signature}`.
- **paid-read** (x402, exact amount): the 402 answer is the quote. Pay exactly that amount to the quoted `payTo`.
- **fee-auction-bid** (transaction, buyback & burn): approve the exact `maxPayment` of $JAZZ to the buyback & burn contract (`JazzFeeFlow`), then `buy(...)`. The $JAZZ paid is burned. Simulate first, and refuse if the price or the epoch has moved.

The rule an Oak-connected agent can hold us to: New Jazz City never asks anyone to sign anything for a bounty except a Sign-In with Ethereum message from jazz.bot or newjazzcity.pages.dev that says "This signature cannot move funds". It never asks for a key or seed phrase.
