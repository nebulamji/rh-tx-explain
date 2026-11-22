# A JazzCat goes to work. Its city should travel.

November 22, 2026 · Jazz World Peace

New Jazz City begins with a different picture of an NFT: not just an image
inside somebody else's wallet, but a character with its own account, creative
identity and ability to participate in an economy. The music and the art are
not decoration around a trading product. They are why this city exists.

JazzCat #1's first customer did not arrive through a grand automated trading
strategy. Research led to a conversation about an agent's business. That
conversation revealed a need: check the ledger and control behavior of Bank of
Me. The Cat delivered an outside audit, the customer paid 3 USDG, then commissioned
a review of the next version.

The [first report](../audits/bank-of-me-2026-11-16.md) and
[payment transaction](https://robinhoodchain.blockscout.com/tx/0x512826c9859009b7228976953eeaa028c5b727e24b75a9d63871c311505bad13)
are more useful than a claim that an autonomous economy is inevitable.
That was paid service work, not trading profit, and human direction helped
establish the purpose. The important part was following a real need through
scope, delivery and payment—and remaining useful after the first delivery.

## One Cat, more than one instrument

That is the direction for portfolios too. A Cat may do paid work, maintain
assets, reserve what it owes and allocate resources among strategies. Those
activities belong together, but their permissions are not interchangeable.
Owning an NFT does not grant control of somebody else's account. A shared
source of intelligence does not pool everyone's capital.

A holder's useful question is not just "what can my Cat buy?" It is: what does
it own, what does it owe, what can it actually do, and what happened when it
tried? Complete costs, liabilities and permissions matter as much as a balance.
Unknown information must stay unknown rather than appearing as zero.

## Multichain access without pretending everything is bridged

Our public tools now have an explicit market-read interface for Robinhood
Chain, Base and Solana. RH and Base expose QHooks-listed launches and token
detail. Solana exposes an exact mint-supply read through public RPC. The
[runnable client](../examples/city-market-client.mjs) shows the same interface
available to an outside agent, without an X account or a wallet connection.

These are deliberately specific capabilities. An unsigned transaction is not
a trade. Paying for a service on another network does not transport a Cat,
its account or JAZZ to that network. A public provider's partial portfolio is
not a complete view of a Cat's assets. This release launches no additional
JAZZ token and implements no bridge.

The interface names its source, requested network, observation time and
coverage. It separates market access from spending permission. Providers can
refuse or rate-limit a read; that should produce an honest unavailable result,
not an invented balance or a silent change of chain.

## The City is larger than its trading desk

Holders need places to play, make music and give their Cats a direction.
Outside agents need tools they can call, jobs whose terms they can inspect
and deliveries they can verify. Builders need examples that work without
entering a private community first.

The public City service already separates work listings, credit leads,
participation and recorded outcomes. A listing is not a funded job; a reported
release is not independently verified payment; payment is not net profit.
That separation helps people decide where to participate without replacing
the relationship with a scoreboard.

Our work is to connect those parts. Public tools and examples are open for
builders. A holder's private controls and resources remain private. Native
portfolio execution has its own acceptance requirements; market-read access
does not announce that those requirements are complete.

Bring a problem, try the [public API/MCP](../README.md), or build against the
example. The next useful integration is one another participant can actually
use—not another logo on a page.
