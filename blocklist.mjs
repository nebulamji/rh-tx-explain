// Jazz.Bot's public blocklist on Robinhood Chain (KB 11-25). Never pay a listed address; never approve or swap a listed
// token. Curated by PR, Robinhood Chain entries only, from these sources:
// - The poison watcher: look-alikes and poisoners read from the chain as transfers into the City's own wallets (each one a
//   transfer you can open on Blockscout). A look-alike names the public City address it copies, so the list never points
//   at a private wallet.
// - A chain read, for fake USDG: a token with USDG's name at any address other than Global Dollar's USDG (realUSDG below)
//   is listed from a read of its own transfers, into a City wallet or not (the watcher's from 11-24; one whose fake
//   transfers named 1,398 wallets as the sender, 0xc0c7a25d967aab3156ad2f7a029ce8170f63a5d6, 2026-12-28). The real USDG
//   is never listed.
// - A project's own team: a fake token of theirs, listed because that team confirmed it is not theirs (its note says who
//   and when; Nylum, 2026-12-28). Only that one contract is listed. Its symbol is not reserved: another token with the same
//   symbol is never flagged for it, and the real one, when its team announces it, is not blocked.
// send_check blocks a listed payee; poison_check names listed rows. Readers word the two sources apart (teamFake below).
export const BLOCKLIST = {
  chainId: 4663, updated: '2026-12-29',
  by: 'Jazz.Bot: look-alikes and poisoners come from its poison watcher, each a transfer into a City wallet you can open on Blockscout; a fake USDG is a token with USDG\'s name at any address other than Global Dollar\'s USDG (realUSDG), listed from a chain read of its transfers; any other fake token is listed because the team whose name it copies confirmed it is not theirs (see its note)',
  entries: [
    {address: '0x48309609749d73113a37fbd1da74805b84fe4e26', kind: 'look-alike', lookalikeOf: '0x4830bf3f2c0d554dbdcba6e60fa55bfdea1c4e26', realIs: 'the JazzCats contract owner', firstSeen: '2026-11-24'},
    {address: '0x14791c5aa6232334056f66ec273ee1e26fe6806e', kind: 'look-alike', lookalikeOf: '0x1479be07e26976fd712db34f7bc1b8ac523f806e', realIs: 'JazzCat #1\'s own wallet', firstSeen: '2026-11-24'},
    {address: '0xff12bda7ac31e2ee44345e5822627617dbbd5bdb', kind: 'look-alike', lookalikeOf: '0xff122dfec6029510aa36996ec6f5a67c84d75bdb', realIs: 'a Jazz.Bot house wallet', firstSeen: '2026-11-25'},
    {address: '0xfbb464318e8c283a2bf186b6bd6420143338e1c8', kind: 'poisoner', note: 'sends fake "USDG" tokens to wallets', firstSeen: '2026-11-24'},
    {address: '0xece7234c6120331fed4080f09b96ddfba2e6c53e', kind: 'fake-token', symbolShown: 'USDG with hidden characters', note: 'emits fake transfers so a look-alike shows up in a wallet history', firstSeen: '2026-11-25'},
    {address: '0x6d98229aff84765b96ef21fbee38e3e716080cc8', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
    {address: '0x0d850e5b6983cb457b7b440c7e621a8572c7b2bf', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', firstSeen: '2026-11-24'},
    {address: '0x0bf77184e3b23b3bdb3bb8e30e121cf88ebf47ab', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars Gold"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
    {address: '0xa1e87f506118ad30d6a35102c6c1226a4830dd52', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Globall Dollars"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
    {address: '0xd0f19ce3fa482e26130127491a6815994f22c84c', kind: 'fake-token', symbolShown: 'USDG (not the USDG contract)', note: 'named "United States Global Dollar"; sent to JazzCat #1\'s own wallet', firstSeen: '2026-11-27'},
    {address: '0x25cda400e005d0c0b5ffb7f7427e8582a2c8100d', kind: 'fake-token', symbolShown: 'NYLUM (not from Nylum)', note: 'the Nylum team confirmed on 2026-12-28 that it is not theirs', firstSeen: '2026-12-28'},
    {address: '0xc0c7a25d967aab3156ad2f7a029ce8170f63a5d6', kind: 'fake-token', symbolShown: 'USDG with hidden characters', note: 'a token whose name is USDG with hidden characters, not Global Dollar\'s USDG (0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168); its fake transfers appeared in the histories of 1,398 wallets on 2026-12-28, each shown as the sender', firstSeen: '2026-12-28'}],
  realUSDG: '0x5fc5360d0400a0fd4f2af552add042d716f1d168'};
const BY = new Map(BLOCKLIST.entries.map(e => [e.address, e]));
export const listed = a => BY.get(String(a || '').toLowerCase()) || null;
// A fake token listed on its team's word, not from the chain: any fake-token entry that does not copy USDG. Such an entry
// is never called a poisoner's, never "sent to wallets", and never told "the real USDG is …"; its note says why. A fake
// USDG (watcher or chain read) was seen sent to wallets, so it keeps those words.
export const teamFake = e => e?.kind === 'fake-token' && !/^USDG\b/.test(String(e.symbolShown || ''));
// The list's name for an entry: the watcher's and the chain read's rows are a poisoner's; a team-confirmed fake token is not.
export const listName = e => teamFake(e) ? 'Jazz.Bot\'s blocklist' : 'Jazz.Bot\'s poisoner blocklist';
// One line for a team-confirmed fake token, after "is on" or "On": "Jazz.Bot's blocklist (fake-token, shows as …): <note>".
export const teamFakeWhy = e => `Jazz.Bot's blocklist (fake-token${e.symbolShown ? `, shows as ${e.symbolShown}` : ''})${e.note ? `: ${e.note}` : ''}`;
