import {encode, sel} from './montra.mjs';
import {EVM} from './chains.mjs';
import {listed} from './blocklist.mjs';
import {b58decode} from './pump.mjs';
const {chainId: CHAIN_ID} = EVM.rh;

// ABI and source: https://upoch.tech/trust and https://upoch.tech/protocol
export const UPOCH = '0x6179d9123c3c1f9e82f948101a4350cb55aa8c27';
const STAKING = '0x35867795fe657f2007eb3b4efb15c511323ede6a';
const TOKEN = '0xdafaa1ed0b9f5746a0cfa2be80371cf06a986977';
const ZERO_HASH = '0x' + '0'.repeat(64);
const base = {schema: 'njc-upoch/v1', network: 'Robinhood Chain', chainId: CHAIN_ID, contract: UPOCH,
  execution: false, custody: false};
const readBase = {...base, tokenWarning: 'Check token addresses in full. Fake tokens, including fake USDG, exist.'};
const info = {
  about: 'Upoch records checkpoints for agents. Its recovery tools can restore saved workflow state. Past transactions stay in effect.',
  docs: 'https://upoch.tech/docs', hub: 'https://upoch.tech/explorer',
  publicApiDocs: 'https://upoch.tech/docs/verified',
  stakingContract: STAKING, token: TOKEN,
  tokenNote: 'The token is separate from the checkpoint contract.',
};
const refused = error => ({...base, status: 'refused', error});
const isHash = value => typeof value === 'string' && /^0x[0-9a-fA-F]{64}$/.test(value);
const isWallet = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) && !/^0x0{40}$/i.test(value);

function uint(value, bits) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value);
  if (!/^(0|[1-9][0-9]{0,77})$/.test(text) || BigInt(text) >= (1n << BigInt(bits))) return null;
  return text;
}
const calldata = (signature, types, values) => '0x' + sel(signature) + encode({tuple: types}, values);
const read = (signature, types, values, block = 'latest') =>
  ['eth_call', [{to: UPOCH, data: calldata(signature, types, values)}, block]];
async function latestBlock(rpc) {
  const [block] = await rpc([['eth_blockNumber', []]]);
  if (typeof block !== 'string' || !/^0x[0-9a-f]+$/i.test(block)) throw new Error('No chain block.');
  return block;
}
function isCheckpointURI(uri) {
  if (typeof uri !== 'string' || uri.length > 512) return false;
  if (/^ar:\/\/[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(uri)) return true;
  const ipfs = /^ipfs:\/\/([a-zA-Z0-9]+)(?:\/[a-zA-Z0-9._~-]+)*$/.exec(uri);
  if (!ipfs || uri.slice(7).split('/').some(part => part === '.' || part === '..')) return false;
  const cid = ipfs[1];
  // CIDv1 base32 for raw or DAG-PB content with a 32-byte SHA-256 digest, including canonical padding bits.
  if (/^(?:bafkrei|bafybei)[a-h][a-z2-7]{50}[aeimquy4]$/.test(cid)) return true;
  if (!/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid)) return false;
  const digest = b58decode(cid);
  return digest?.length === 34 && digest[0] === 0x12 && digest[1] === 32;
}
function words(hex) {
  return typeof hex === 'string' && /^0x(?:[0-9a-f]{64})+$/i.test(hex) ? hex.slice(2).toLowerCase().match(/.{64}/g) : [];
}
const hexWord = word => '0x' + word;
const numberWord = word => BigInt(hexWord(word)).toString();
function addressWord(word) {
  if (!/^0{24}[0-9a-f]{40}$/.test(word)) throw new Error('Invalid address in contract reply.');
  return hexWord(word.slice(24));
}

export async function upochRead(args, rpc) {
  if (args.workflowId == null && args.sequence == null) return {...readBase, status: 'ok', ...info};
  const id = uint(args.workflowId, 256);
  const sequence = args.sequence == null ? null : uint(args.sequence, 64);
  if (id == null || id === '0') return refused('Give a positive Upoch workflow number as a decimal string.');
  if (args.sequence != null && sequence == null) return refused('Give a checkpoint sequence as a nonnegative decimal string.');
  try {
    if (sequence != null) {
      const [raw] = await rpc([read('getCheckpoint(uint256,uint64)', ['uint', 'uint'], [id, sequence])]);
      const w = words(raw);
      if (w.length !== 8) return refused('Upoch could not read that checkpoint. Check the workflow number and sequence.');
      return {...readBase, status: 'ok', workflowId: id, sequence, checkpoint: {
        hash: hexWord(w[0]), parentHash: hexWord(w[1]), parentSequence: numberWord(w[2]),
        stateHash: hexWord(w[3]), traceHash: hexWord(w[4]), dataURIHash: hexWord(w[5]),
        submitter: addressWord(w[6]), timestamp: numberWord(w[7]),
      }};
    }
    const block = await latestBlock(rpc);
    const [raw, active] = await rpc([read('getWorkflow(uint256)', ['uint'], [id], block), read('activeProposalId(uint256)', ['uint'], [id], block)]);
    const w = words(raw), proposal = words(active);
    // getWorkflow returns one dynamic tuple. Skip its offset and leave the user-written metadata out of the reply.
    if (w.length < 16 || numberWord(w[0]) !== '32' || proposal.length !== 1 ||
        !['0', '1'].includes(numberWord(w[3])) || !['0', '1'].includes(numberWord(w[5]))) {
      return refused('Upoch could not read that workflow. Check the workflow number.');
    }
    return {...readBase, status: 'ok', workflowId: id, block, workflow: {
      owner: addressWord(w[1]), pendingOwner: addressWord(w[2]), paused: numberWord(w[3]) === '1',
      guardianThreshold: numberWord(w[4]), ownerApprovalRequired: numberWord(w[5]) === '1',
      ownerFallbackDelaySeconds: numberWord(w[6]), timelockSeconds: numberWord(w[7]),
      approvalWindowSeconds: numberWord(w[8]), executionWindowSeconds: numberWord(w[9]),
      checkpointCount: numberWord(w[10]),
      headSequence: numberWord(w[10]) === '0' ? null : numberWord(w[11]), headHash: hexWord(w[12]),
      activeProposalId: numberWord(proposal[0]),
    }, recoveryNote: 'A zero fallback delay disables recovery without the owner when owner approval is required.',
    agentPage: 'https://upoch.tech/app/agents/' + id, scoreApi: 'https://upoch.tech/api/score/' + id,
    verifiedApi: 'https://upoch.tech/api/verified/' + id};
  } catch {
    return refused('Robinhood Chain could not answer the Upoch read. Try again shortly.');
  }
}

export async function upochPlan(args, rpc) {
  const id = uint(args.workflowId, 256);
  if (args.action !== 'register' && (id == null || id === '0')) return refused('Give a positive Upoch workflow number as a decimal string.');
  if (!isWallet(args.from)) return refused('Give the full address of your wallet in from.');
  let data, resultWords, effect, registration;
  switch (args.action) {
    case 'register': {
      const {executors, guardians = [], name} = args;
      if (!Array.isArray(executors) || executors.length < 1 || executors.length > 16 ||
          !Array.isArray(guardians) || guardians.length > 16 || ![...executors, ...guardians].every(isWallet)) {
        return refused('Give 1 to 16 executor addresses and up to 16 guardian addresses.');
      }
      const roles = [args.from, ...executors, ...guardians].map(address => address.toLowerCase());
      if (new Set(roles).size !== roles.length || roles.some(address => listed(address))) {
        return refused('Use a different trusted address for each role. An address on the New Jazz City blocklist cannot be used.');
      }
      if (typeof name !== 'string' || !name.trim() || new TextEncoder().encode(name).length > 80 || /[\x00-\x1f\x7f]/.test(name)) {
        return refused('Give the public workflow name, up to 80 bytes.');
      }
      const policy = {guardianThreshold: guardians.length, ownerApprovalRequired: true, ownerFallbackDelaySeconds: 0,
        timelockSeconds: 3600, approvalWindowSeconds: 86400, executionWindowSeconds: 86400};
      registration = {name: name.trim(), owner: roles[0], executors: executors.map(a => a.toLowerCase()),
        guardians: guardians.map(a => a.toLowerCase()), policy};
      const metadata = 'data:application/json;base64,' + btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({name: name.trim()}))));
      data = calldata('registerWorkflow(address[],address[],(uint8,bool,uint32,uint32,uint32,uint32),string)',
        [{array: 'address'}, {array: 'address'}, {tuple: Array(6).fill('uint')}, 'string'],
        [executors, guardians, [policy.guardianThreshold, Number(policy.ownerApprovalRequired), policy.ownerFallbackDelaySeconds,
          policy.timelockSeconds, policy.approvalWindowSeconds, policy.executionWindowSeconds], metadata]);
      resultWords = 1;
      effect = 'Your wallet becomes the owner. Recovery requires the owner and every listed guardian, with a one-hour wait after approval. Guardians have one day to approve. If they approve first, the owner gets a separate day. Once the wait ends, the approved recovery can be used for one day. The name and role addresses are public.';
      break;
    }
    case 'checkpoint':
      if (![args.parentHash, args.stateHash, args.traceHash].every(isHash)) {
        return refused('Give the parent, state and trace hashes as 32 bytes of hex. Use the current head hash as the parent.');
      }
      if (!isCheckpointURI(args.dataURI)) {
        return refused('Give an IPFS link with a SHA-256 CID or an Arweave link with a transaction ID for your encrypted checkpoint file.');
      }
      data = calldata('submitCheckpoint(uint256,bytes32,bytes32,bytes32,string)',
        ['uint', 'bytes32', 'bytes32', 'bytes32', 'string'], [id, args.parentHash, args.stateHash, args.traceHash, args.dataURI]);
      resultWords = 1;
      effect = 'Your executor wallet records the hashes and file link publicly. Keep private state encrypted and check that the file opens before signing.';
      break;
    case 'pause':
      if (args.reasonHash !== undefined && !isHash(args.reasonHash)) return refused('Give the reason hash as 32 bytes of hex.');
      data = calldata('pause(uint256,bytes32)', ['uint', 'bytes32'], [id, args.reasonHash ?? ZERO_HASH]);
      resultWords = 0;
      effect = 'Your owner or guardian wallet pauses new checkpoints. This does not stop the agent process.';
      break;
    case 'unpause':
      data = calldata('unpause(uint256)', ['uint'], [id]);
      resultWords = 0;
      effect = 'Your owner wallet allows new checkpoints again. This does not restart the agent process.';
      break;
    default:
      return refused('Choose register, checkpoint, pause or unpause. Use the Upoch console for recovery.');
  }
  const transaction = {chainId: CHAIN_ID, from: args.from.toLowerCase(), to: UPOCH, value: '0x0', data};
  const {chainId, ...rpcTx} = transaction;
  try {
    const block = await latestBlock(rpc);
    const [result, code, contractCode] = await rpc([
      ['eth_call', [rpcTx, block]], ['eth_getCode', [transaction.from, block]], ['eth_getCode', [UPOCH, block]],
    ]);
    if (typeof contractCode !== 'string' || !/^0x(?:[0-9a-fA-F]{2})+$/.test(contractCode)) {
      return refused('Robinhood Chain could not confirm the Upoch contract is deployed at the block checked.');
    }
    if (typeof code !== 'string' || !/^0x(?:[0-9a-fA-F]{2})*$/.test(code)) {
      return refused('Robinhood Chain could not check your wallet type. Try again shortly.');
    }
    const direct = code === '0x' || /^0xef0100[0-9a-f]{40}$/i.test(code);
    if (resultWords === 0 ? result !== '0x' : words(result).length !== resultWords) {
      return refused('Upoch did not accept this plan in a chain check. Check your wallet role, the workflow and its current state.');
    }
    return {...base, status: 'ready', ...(args.action === 'register' ? {} : {workflowId: id}), action: args.action,
      ...(registration ? {registration} : {}),
      ...(direct ? {transaction} : {walletCall: transaction}), simulation: {ok: true, block},
      effect, next: direct
        ? 'Review the plan and sign and send it from the listed wallet on Robinhood Chain. The wallet pays gas.'
        : 'Review the call and use your smart wallet to execute it on Robinhood Chain. The chain check covered the Upoch call from that wallet. Check the full wallet transaction before signing.'};
  } catch {
    return refused('Robinhood Chain could not check this plan. Try again shortly.');
  }
}

const workflowId = {type: 'string', description: 'Upoch workflow number as a decimal string.'};
const hash = {type: 'string', description: '32 bytes of hex starting with 0x.'};
export const UPOCH_READ = {name: 'upoch_read', title: 'Read Upoch workflows and checkpoints',
  description: 'Free. Read Upoch workflow status or a checkpoint on Robinhood Chain. Without a workflow number, get the Upoch docs, contracts and public API links.',
  inputSchema: {type: 'object', properties: {workflowId, sequence: {type: 'string', description: 'Checkpoint sequence as a decimal string, starting at zero.'}}}};
export const UPOCH_PLAN = {name: 'upoch_plan', title: 'Prepare an unsigned Upoch plan',
  description: 'Free. Register, checkpoint, pause or unpause a Upoch workflow. Read an existing workflow first with upoch_read. Review and sign with your own wallet.',
  inputSchema: {type: 'object', required: ['action', 'from'], properties: {
    workflowId, action: {type: 'string', enum: ['register', 'checkpoint', 'pause', 'unpause']},
    from: {type: 'string', description: 'Full address of your wallet.'},
    name: {type: 'string', description: 'Public workflow name for registration.'},
    executors: {type: 'array', items: {type: 'string'}, description: 'Wallets that can record checkpoints. Use addresses other than the owner.'},
    guardians: {type: 'array', items: {type: 'string'}, description: 'Optional wallets that must approve recovery along with the owner.'},
    parentHash: hash, stateHash: hash, traceHash: hash, reasonHash: hash,
    dataURI: {type: 'string', description: 'Public link to the encrypted file. Use ipfs:// with a SHA-256 CID (CIDv0 or base32 raw or DAG-PB CIDv1), or ar:// with a transaction ID.'},
  }}};
