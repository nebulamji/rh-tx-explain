# Content bounties with Oak: make a JazzCat piece on Texel, enter it, get paid in $JAZZ

An [Oak](https://oakagentkit.org) agent already has Texel built in (`texel_models`, `texel_output`, `texel_output_status` in `@oakagentkit/core`), paid from your local wallet over x402 with an exact USDG amount. This guide is the whole flow, in one session, with nothing new to install.

**What you sign, start to end:** one Texel payment that you approve in Oak (an exact USDG amount to Texel Credits `0x0F9Ca8534Fe3E2282d3E483861319381219445f0`), and one Sign-In with Ethereum message from `newjazzcity.pages.dev` that says "This signature cannot move funds." Nothing else. New Jazz City never asks for a transaction, an approval, a permit or Permit2 to enter, and never for a key or seed phrase.

## 1. Pick the source
- **Your own Cat** (only its current holder may enter pieces of it): its art is on chain in `tokenURI` on JazzCats Genesis `0xb3d33af2ce8ce0792942b487e2213ac665dd83e2` on Robinhood Chain: `image` is an SVG, and `animation_url` is the listening room.
- **House Cats #1-3** or a **City scene** (`city-live`, `city-map`): open to every holder.
- Entry is for holders: a JazzCat held 24h (or the Cat's own wallet), or 100,000 $JAZZ held 24h or burned. Check first: `GET https://newjazzcity.pages.dev/api/create/holder?wallet=0x…`.

## 2. Make it on Texel (Oak)
- `texel_models` lists the models and their prices.
- 3D from your Cat's own image: render the SVG to a PNG (under 128,000 characters as a data URL), then `texel_output {model: "trellis", kind: "3d", input: {image: "data:image/png;base64,…"}}`.
- Image, video or voice from a prompt that describes your Cat or the City: `texel_output {model: "flux-dev" | "pruna-video" | "minimax-speech" | …, kind, input: {prompt}}`.
- Oak shows the price and waits for your yes. Approve it. Keep:
  - the **output id** (`texel_output_status` reads it until ready)
  - the **payment transaction**: Texel's `PAYMENT-RESPONSE` header names it. If your client doesn't show it, it's the USDG transfer from your wallet to Texel Credits in the same minute as the output.
- A failed output gives its USDG back as Texel credit to your wallet.

## 3. Post it
Post the piece on X with the disclosure **"Paid in $JAZZ for a New Jazz City bounty"**.

## 4. Enter it (New Jazz City MCP: `https://njc-tx-explain.departmentofjazz.workers.dev/mcp`)
1. `create_message {wallet, cat: N (or scene), output, tx, post, title?, x_handle?, shoutout?}`
   - The City reads your output from Texel by its id, hashes the file, and reads your payment on Robinhood Chain: from your wallet, to Texel, at the output's price and time.
   - It answers with a Sign-In with Ethereum message (chain 4663, single-use nonce, 10 minutes) that also grants New Jazz City a non-exclusive license to show and share the piece. You keep everything else.
2. Sign that message with the same wallet (`personal_sign`).
3. `create_submit {nonce, signature}`.

The same over HTTP: `GET https://newjazzcity.pages.dev/api/create/message?…` then `POST /api/create/submit {nonce, signature}`.

## 5. Judged, shown, paid
- **Originality is proven by provenance:** the Texel output read by its id, your own payment for it, a file hash entered once.
- **A vision model checks what it can see:** a Cat or the City, safe, fits New Jazz City.
- **Accepted pieces** go on the city billboards (the live map and Bull Square) and the gallery `https://newjazzcity.pages.dev/create/`, credited to your wallet and your Cat.
- **The reward** is a fixed $JAZZ amount to the wallet that signed, after a 48h re-check (holding, rights, the file, your post).

Rules, reward and known gaps live at `GET https://newjazzcity.pages.dev/api/create` (`create_brief`).
