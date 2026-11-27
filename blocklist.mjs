// New Jazz City's public poisoner blocklist (KB 11-25): addresses and fake tokens seen poisoning the City's own wallets on
// Robinhood Chain, read from the chain by the City's poison watcher. Never pay a listed address; never approve or swap a
// listed token. Curated by PR: only Robinhood Chain entries whose real counterpart is a public City address, so the list
// never points at a private wallet. send_check blocks a listed payee; poison_check names listed rows.
export const BLOCKLIST = {
  chainId: 4663, updated: '2026-11-27',
  by: 'New Jazz City poison watcher: every entry is a transfer into a City wallet you can open on Blockscout',
  entries: [
    {address: '0x48309609749d73113a37fbd1da74805b84fe4e26', kind: 'look-alike', lookalikeOf: '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26', realIs: 'the JazzCats contract owner', firstSeen: '2026-11-24'},
    {address: '0x14791c5aa6232334056f66ec273ee1e26fe6806e', kind: 'look-alike', lookalikeOf: '0x1479be07e26976fd712db34f7bc1b8ac523f806e', realIs: 'JazzCat #1\'s own wallet', firstSeen: '2026-11-24'},
    {address: '0xff12bda7ac31e2ee44345e5822627617dbbd5bdb', kind: 'look-alike', lookalikeOf: '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', realIs: 'a New Jazz City house wallet', firstSeen: '2026-11-25'},
    {address: '0xfbb464318e8c283a2bf186b6bd6420143338e1c8', kind: 'poisoner', note: 'sends fake "USDG" tokens to wallets', firstSeen: '2026-11-24'},
    {address: '0xece7234c6120331fed4080f09b96ddfba2e6c53e', kind: 'fake-token', symbolShown: 'USDG with hidden characters', note: 'emits fake transfers so a look-alike shows up in a wallet history', firstSeen: '2026-11-25'},
    {address: '0x6d98229aff84765b96ef21fbee38e3e716080cc8', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
    {address: '0x0d850e5b6983cb457b7b440c7e621a8572c7b2bf', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
    {address: '0x0bf77184e3b23b3bdb3bb8e30e121cf88ebf47ab', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars Gold"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
    {address: '0xa1e87f506118ad30d6a35102c6c1226a4830dd52', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
    {address: '0xd0f19ce3fa482e26130127491a6815994f22c84c', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Global Dollar"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'}],
  realUSDG: '0x5fc5360d0400a0fd4f2af552add042d716f1d168'};
const BY = new Map(BLOCKLIST.entries.map(e => [e.address, e]));
export const listed = a => BY.get(String(a || '').toLowerCase()) || null;
