// Robinhood Chain QAgreements.createAgreement ABI, independently verified on Sourcify.
// This module prepares/verifies calldata only. The caller supplies a fresh public Relay board read.
import {createHash} from 'node:crypto';
export const RELAY_ESCROW = '0x9b6e579dd876c364bf232d2958d7cc45937809bf';
export const RELAY_PRIZE_TOKEN = '0x1f243c6638a6becd787f326b240227687a3835bc';
export const RELAY_PRIZE_PAYER = '0xc13d826a266c798062fbdf9376761fbea42c3ad0';
const JUDGE = '0xf4ddab4ad61ab96ca6361326fde48a567da6f81f';
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const KEY = /^[a-zA-Z0-9_-]{1,100}$/;
const word = n => BigInt(n).toString(16).padStart(64,'0');
const address = x => BigInt(x);

export function signedRelayEntry(entry, board) {
  if (!KEY.test(entry?.entryId || '') || !ADDRESS.test(entry?.wallet || '') || !KEY.test(entry?.relay || '') || !KEY.test(entry?.leg || '')) {
    throw Error('Payout needs the signed entry ID, wallet, relay and leg.');
  }
  if (board?.schema !== 'njc-relay/v1' || !Array.isArray(board.entries)) throw Error('Relay board read unavailable. Retry before paying.');
  const matches = board.entries.filter(row => row?.id === entry.entryId);
  const [row] = matches;
  if (matches.length !== 1 || row.status !== 'entered' || row.test !== false) throw Error('Signed entry is missing, duplicated, cancelled or a test.');
  const wallet = entry.wallet.toLowerCase();
  if (row.relay !== entry.relay || row.leg !== entry.leg || row.wallet?.toLowerCase() !== wallet || row.payTo?.toLowerCase() !== wallet) {
    throw Error('Payout wallet, relay or leg differs from the signed entry.');
  }
  if (entry.agentId != null && (!Number.isSafeInteger(Number(entry.agentId)) || Number(entry.agentId)<1
      || Number(row.agentId)!==Number(entry.agentId))) throw Error('Payout agent differs from the signed entry.');
  if (String(entry.project ?? '')!==String(row.project ?? '') && (entry.project!=null || entry.agentId!=null)) {
    throw Error('Payout project differs from the signed entry.');
  }
  return {entryId:row.id,wallet,relay:row.relay,leg:row.leg,
    ...(entry.agentId!=null ? {agentId:Number(row.agentId),project:row.project ?? null} : {})};
}

export function relayPrizeAmount(wholeJazz) {
  if ((typeof wholeJazz !== 'string' && !Number.isSafeInteger(wholeJazz)) || !/^[1-9][0-9]{0,19}$/.test(String(wholeJazz))) {
    throw Error('Use the exact approved whole $JAZZ reward.');
  }
  return BigInt(wholeJazz) * 10n**18n;
}

export function relayPayoutCommitment(signed,amount,bonus) {
  return '0x'+createHash('sha256').update(JSON.stringify([
    'njc-relay-payout/v1',signed.entryId,signed.wallet,signed.relay,signed.leg,String(amount),bonus===true,
  ])).digest('hex');
}

export function relayEscrowTransaction(wallet, amount, expiry, termsHash) {
  if (!ADDRESS.test(wallet || '') || BigInt(wallet)===0n || typeof amount!=='bigint' || amount<=0n || amount>=2n**128n
    || !Number.isSafeInteger(expiry) || expiry<=0 || !/^0x[0-9a-f]{64}$/i.test(termsHash || '')) throw Error('Invalid Relay escrow terms.');
  // One tranche requires the trusted judge and a static time floor. The judge reads the
  // actual creation block time and waits a full 48 hours before ever attesting. A static
  // timestamp alone cannot enforce a window measured from a future inclusion block.
  const releaseAt=expiry-5*86400;
  if (releaseAt<=0) throw Error('Invalid Relay escrow release time.');
  const words = [address(wallet),address(RELAY_PRIZE_TOKEN),amount,expiry,192,BigInt(termsHash),
    1,32,amount,64,2,64,256,2,0,0,128,1,address(JUDGE),1,0,releaseAt,128,0];
  return {to:RELAY_ESCROW,value:0n,data:'0xbd18467a'+words.map(word).join('')};
}

export function verifyRelayPayout(entry, board, transaction, {amount,expiry,chainTime}) {
  if (!Number.isSafeInteger(chainTime) || !Number.isSafeInteger(expiry)
      || expiry-chainTime < 7*86400+60) {
    throw Error('Escrow timing has no 48-hour preparation margin. Retry with a fresh chain read.');
  }
  const signed = signedRelayEntry(entry,board);
  const reward = relayPrizeAmount(entry.amount);
  if (amount!==reward) throw Error('Escrow amount differs from the approved reward.');
  const expected = relayEscrowTransaction(signed.wallet,reward,expiry,relayPayoutCommitment(signed,reward,entry.bonus));
  if (transaction?.to?.toLowerCase() !== expected.to || transaction.value !== 0n || transaction.data?.toLowerCase() !== expected.data) {
    throw Error('Escrow beneficiary, token, amount or calldata differs from the signed payout.');
  }
  return signed;
}

// The deployed ABI returns a single dynamic tuple. A live eth_call for agreement 1
// returned 0x20 as the first word, confirming the outer tuple offset.
export const RELAY_AGREEMENT_ABI =
  'function getAgreement(uint256 id) view returns ((address payer,address payee,address asset,uint128 total,uint128 remaining,uint64 createdAt,uint64 expiry,bool closed,bytes32 termsHash,uint32 consentNonce,uint128[] trancheAmounts,bool[] trancheReleased,bool[] trancheReady) agreement)';
export const RELAY_CONDITIONS_ABI =
  'function conditionStatus(uint256 id,uint256 tranche) view returns ((uint8 kind,bool met,uint256 have,uint256 need,bool objected,address[] parties)[] conditions,uint64 windowStart)';

export function relayJudgeReviewAt(agreement) {
  if (typeof agreement?.createdAt!=='bigint' || agreement.createdAt<=0n) throw Error('Escrow creation time unavailable.');
  return agreement.createdAt+172800n;
}

export function verifyRelayAgreement(signed, agreement, amount, bonus, conditions) {
  if (agreement?.payer?.toLowerCase()!==RELAY_PRIZE_PAYER || agreement.payee?.toLowerCase()!==signed.wallet
      || agreement.asset?.toLowerCase()!==RELAY_PRIZE_TOKEN || agreement.total!==amount || agreement.remaining!==amount || agreement.trancheAmounts?.length!==1 || agreement.trancheAmounts[0]!==amount || agreement.closed!==false || agreement.termsHash?.toLowerCase()!==relayPayoutCommitment(signed,amount,bonus)) {
    throw Error('Funded escrow terms do not match the verified payout. Reconcile the agreement before retrying.');
  }
  const [attest,time]=Array.isArray(conditions) ? conditions : [];
  if (typeof agreement.expiry!=='bigint' || typeof agreement.createdAt!=='bigint' || conditions?.length!==2
      || attest?.kind!==2 || attest.parties?.length!==1 || attest.parties[0]?.toLowerCase()!==JUDGE
      || time?.kind!==1 || time.need!==agreement.expiry-432000n
      || time.parties?.length!==0) throw Error('Funded escrow does not have the verified judge and 48-hour time gate.');
  return signed;
}

// Independent review path. readAgreement must obtain the deployed contract's getAgreement result.
export async function verifyFundedRelayPayout(entry, {board,readAgreement,readConditions,agreementId}) {
  const signed=signedRelayEntry(entry,await board());
  return verifyRelayAgreement(signed,await readAgreement(agreementId),relayPrizeAmount(entry.amount),entry.bonus,await readConditions(agreementId,0));
}
