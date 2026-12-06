// SPDX-License-Identifier: MIT
/**
 * [Bloxchain] Shared setup for the governed buyer Account (PRD 7.6, 7.7, 8.8): clients per role, the official
 * Bloxchain addresses, and the two ways a governed call goes out:
 *  - meta-transaction (request and approve in one step): a signer role signs the EIP-712 payload, the
 *    broadcaster submits it. No review window (Bloxchain docs: "Meta-approve is not the timelock").
 *  - time-locked: a role requests on chain; the owner approves after the account's time-lock, or cancels.
 * Keys come from the environment or services/.env.keys (`<ROLE>_PRIVATE_KEY`); only addresses are printed.
 */
import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import {
  ALL_ERROR_ABI,
  EngineBlox,
  GUARD_CONTROLLER_FUNCTION_SELECTORS,
  GUARD_CONTROLLER_OPERATION_TYPES,
  GuardController,
  MetaTransactionSigner,
  RUNTIME_RBAC_FUNCTION_SELECTORS,
  RUNTIME_RBAC_OPERATION_TYPES,
  RuntimeRBAC,
  TxAction,
  getOfficialAddress,
  getOfficialBasicMint,
  guardConfigBatchExecutionParams,
  metaTxDeadlineFor,
  readInnerOutcomes,
  resolveOfficialNetwork,
  roleConfigBatchExecutionParams,
  type GuardConfigAction,
  type InnerTxOutcome,
  type RoleConfigAction,
} from "@bloxchain/sdk";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  keccak256,
  parseAbi,
  toBytes,
  toFunctionSelector,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { sepolia } from "viem/chains";
import { accountFor } from "../demo/env.ts";

export const RPC_URL = process.env.RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
export const chain = { ...sepolia, rpcUrls: { default: { http: [RPC_URL] } } };
export const publicClient = createPublicClient({ chain, transport: http(RPC_URL, { retryCount: 6, timeout: 45_000 }) });

// Official Bloxchain deployment (ACC-1): every address from official-deployed-addresses.json, none typed in.
export const network = resolveOfficialNetwork(official as never, sepolia.id);
export const mint = getOfficialBasicMint(network);
export const GUARD_DEFS = getOfficialAddress(network, "GuardControllerDefinitions") as Address;
export const RBAC_DEFS = getOfficialAddress(network, "RuntimeRBACDefinitions") as Address;

// Payee
export const FACTORY = getAddress(process.env.VAULT_FACTORY ?? "0xec9E37B1Fc22C3472593d443141621B6343Fb4e7");
export const USDC = getAddress(process.env.USDC ?? "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238");
export const ROUTER = getAddress(process.env.PAYEE_ROUTER ?? "0xCc18d53460a1f4A70024751beF1CD3E0686418Fc");
/** Router v1 (no claimed-host rule). Kept so setup can take it off the Account's lists and revoke its allowance. */
export const LEGACY_ROUTERS = [getAddress("0x795d546FbCA147a5271bD08c8Bc6E51b2B48850A")];
/** The buyer Account: index 0 of BLOX_OWNER's deterministic mints unless BLOX_ACCOUNT says otherwise. */
export const ACCOUNT_INDEX = BigInt(process.env.BLOX_ACCOUNT_INDEX ?? 0);

export const routerAbi = parseAbi([
  "function payHost(string host, address payTo, address token, uint256 amount, bytes32 requestId) returns (address)",
  "function payHostHeld(string host, address payTo, address token, uint256 amount, bytes32 requestId) returns (address)",
  "function setRoutineLimit(address token, uint256 limit)",
  "function routineLimit(address payer, address token) view returns (uint256)",
  "function vaultOf(string host) view returns (address)",
  "event Paid(address indexed payer, bytes32 indexed requestId, string host, address indexed vault, address token, uint256 amount, bool held)",
  "error PayToMismatch(string host, address expected, address payTo)",
  "error OverRoutineLimit(uint256 amount, uint256 limit)",
  "error RequestReplayed(bytes32 requestId)",
  "error InvalidHost(string host)",
  "error HostUnclaimed(string host)",
  "error ZeroAmount()",
]);
export const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
]);
/** Errors any inner call may revert with: Bloxchain's, the router's and the token's. */
export const ERRORS = [...(ALL_ERROR_ABI as readonly unknown[]), ...routerAbi.filter((x) => x.type === "error")] as never;

// The functions the account governs (PRD 7.7, ACC-4). Signatures, as Bloxchain registers them.
export const SIG = {
  payHost: "payHost(string,address,address,uint256,bytes32)",
  payHostHeld: "payHostHeld(string,address,address,uint256,bytes32)",
  setRoutineLimit: "setRoutineLimit(address,uint256)",
  approve: "approve(address,uint256)",
} as const;
export const SEL = Object.fromEntries(Object.entries(SIG).map(([k, s]) => [k, toFunctionSelector(s)])) as Record<keyof typeof SIG, Hex>;
export const OP = {
  payHost: keccak256(toBytes("PAYEE_PAY_HOST")),
  payHostHeld: keccak256(toBytes("PAYEE_PAY_HOST_HELD")),
  setRoutineLimit: keccak256(toBytes("PAYEE_SET_ROUTINE_LIMIT")),
  approve: keccak256(toBytes("PAYEE_USDC_APPROVE")),
} as const;
export const OP_NAME = {
  payHost: "PAYEE_PAY_HOST",
  payHostHeld: "PAYEE_PAY_HOST_HELD",
  setRoutineLimit: "PAYEE_SET_ROUTINE_LIMIT",
  approve: "PAYEE_USDC_APPROVE",
} as const;
export const PAYEE_AGENT_ROLE = keccak256(toBytes("PAYEE_AGENT"));
export const { OWNER_ROLE, BROADCASTER_ROLE, RECOVERY_ROLE } = EngineBlox as unknown as Record<string, Hex>;
export { TxAction, GUARD_CONTROLLER_FUNCTION_SELECTORS as GC, EngineBlox };

export const bit = (...actions: number[]) => actions.reduce((m, a) => m | (1 << a), 0);

/** A wallet for one demo role. */
export function wallet(role: string) {
  const account = accountFor(role);
  return createWalletClient({ account, chain, transport: http(RPC_URL, { retryCount: 6, timeout: 45_000 }) });
}
export type Wallet = ReturnType<typeof wallet>;

export const owner = () => wallet("BLOX_OWNER");
export const broadcaster = () => wallet("BLOX_BROADCASTER");
export const agent = () => wallet("PAYEE_AGENT");

export const guard = (w: Wallet, account: Address) => new GuardController(publicClient as never, w as never, account, chain);
export const rbac = (w: Wallet, account: Address) => new RuntimeRBAC(publicClient as never, w as never, account, chain);

export const tx = (h: Hex) => `https://sepolia.etherscan.io/tx/${h}`;

/** Inner outcomes of a receipt, with the failure (if any) decoded against Bloxchain's, the router's and USDC's errors. */
export function outcomes(account: Address, receipt: TransactionReceipt): InnerTxOutcome[] {
  return guard(broadcaster(), account).readInnerOutcomes(receipt, { abi: ERRORS } as never);
}

export function describeOutcomes(list: InnerTxOutcome[]) {
  return list.map((o) => `${o.statusName}${o.failure ? ` ${o.failure.message ?? o.failure.errorName}` : ""}`).join("; ");
}

/**
 * Send options. `force` skips the SDK's pre-flight simulation and sets an explicit gas limit, so a call the
 * account refuses still lands on chain as a failed transaction anyone can open on Etherscan.
 */
export type SendOpts = { force?: boolean; gas?: bigint };
/**
 * Every governed call goes out with an explicit gas limit. Gas estimation finds the least gas at which the outer
 * call doesn't revert, but Bloxchain records an inner failure without reverting, so an estimated limit can leave
 * the inner call out of gas (status FAILED, empty result). Sepolia also prices new storage well above a local
 * fork, so the limits here are generous; at Sepolia's gas price they cost little.
 */
export const GAS = { batch: 60_000_000n, call: 15_000_000n, inner: 2_000_000n } as const;
const sendOpts = (from: Address, o?: SendOpts) => ({ from, gas: o?.gas ?? GAS.call, ...(o?.force ? { simulationMode: "skip" as const } : {}) });

/** Signs a meta-transaction as `signer` and submits it as the broadcaster; returns the mined receipt. */
async function signAndBroadcast(
  account: Address,
  signer: Wallet,
  handler: Hex,
  build: (g: GuardController, params: Awaited<ReturnType<GuardController["createMetaTxParams"]>>) => Promise<never>,
  submit: (g: GuardController, signed: never) => Promise<{ hash: Hex }>,
): Promise<TransactionReceipt> {
  const g = guard(signer, account);
  const duration = await metaTxDeadlineFor(publicClient as never, 3600n as never);
  const params = await g.createMetaTxParams(account, handler, TxAction.SIGN_META_REQUEST_AND_APPROVE, duration, 0n, signer.account.address);
  const unsigned = await build(g, params);
  const signed = await new MetaTransactionSigner(publicClient as never, signer as never, account, chain).signMetaTransactionWithWallet(unsigned);
  const b = broadcaster();
  const res = await submit(guard(b, account), signed as never);
  return publicClient.waitForTransactionReceipt({ hash: res.hash });
}

/** Owner-signed guard configuration batch (schemas and whitelist), broadcaster-submitted. */
export function guardBatch(account: Address, actions: GuardConfigAction[], signer: Wallet = owner()) {
  const params = guardConfigBatchExecutionParams(publicClient as never, GUARD_DEFS, actions);
  return signAndBroadcast(
    account,
    signer,
    GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_META_SELECTOR,
    (g, p) =>
      g.generateUnsignedMetaTransactionForNew(
        signer.account.address,
        account,
        0n,
        0n,
        GUARD_CONTROLLER_OPERATION_TYPES.CONTROLLER_CONFIG_BATCH as Hex,
        GUARD_CONTROLLER_FUNCTION_SELECTORS.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR,
        params,
        p,
      ) as never,
    (g, signed) => g.guardConfigBatchRequestAndApprove(signed, sendOpts(broadcaster().account.address, { gas: GAS.batch })),
  );
}

/** Owner-signed role configuration batch, broadcaster-submitted. */
export function roleBatch(account: Address, actions: RoleConfigAction[], signer: Wallet = owner()) {
  const params = roleConfigBatchExecutionParams(publicClient as never, RBAC_DEFS, actions);
  return signAndBroadcast(
    account,
    signer,
    RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_META_SELECTOR,
    (g, p) =>
      g.generateUnsignedMetaTransactionForNew(
        signer.account.address,
        account,
        0n,
        0n,
        RUNTIME_RBAC_OPERATION_TYPES.ROLE_CONFIG_BATCH as Hex,
        RUNTIME_RBAC_FUNCTION_SELECTORS.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
        params,
        p,
      ) as never,
    (g, signed) => rbac(broadcaster(), account).roleConfigBatchRequestAndApprove(signed, sendOpts(broadcaster().account.address, { gas: GAS.batch })),
  );
}

/**
 * A governed call through `requestAndApproveExecution`: `signer` signs, the broadcaster submits. `args` is the
 * ABI-encoded argument list without the selector.
 */
export async function metaExecute(account: Address, signer: Wallet, target: Address, selector: Hex, op: Hex, args: Hex, gas: bigint = GAS.inner, o?: SendOpts) {
  const signed = await signMetaExecute(account, signer, target, selector, op, args, gas);
  const hash = await submitMetaExecute(account, signed, o);
  return publicClient.waitForTransactionReceipt({ hash });
}

/** BLX-1: the signer's half of a governed call. The signed meta-transaction goes to a broadcaster. */
export async function signMetaExecute(account: Address, signer: Wallet, target: Address, selector: Hex, op: Hex, args: Hex, gas: bigint = GAS.inner) {
  const g = guard(signer, account);
  const duration = await metaTxDeadlineFor(publicClient as never, 3600n as never);
  const params = await g.createMetaTxParams(account, GUARD_CONTROLLER_FUNCTION_SELECTORS.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, TxAction.SIGN_META_REQUEST_AND_APPROVE, duration, 0n, signer.account.address);
  const unsigned = await g.generateUnsignedMetaTransactionForNew(signer.account.address, target, 0n, gas, op, selector, args, params);
  return new MetaTransactionSigner(publicClient as never, signer as never, account, chain).signMetaTransactionWithWallet(unsigned as never);
}

/** BLX-2: the broadcaster's half. Returns the transaction hash. */
export async function submitMetaExecute(account: Address, signed: unknown, o?: SendOpts): Promise<Hex> {
  const res = await guard(broadcaster(), account).requestAndApproveExecution(signed as never, sendOpts(broadcaster().account.address, o));
  return res.hash;
}

/** A signed meta-transaction as JSON and back (bigints tagged, so nothing is lost on the wire). */
export const metaToJson = (m: unknown) => JSON.stringify(m, (_k, v) => (typeof v === "bigint" ? { $n: v.toString() } : v));
export const metaFromJson = (s: string) => JSON.parse(s, (_k, v) => (v && typeof v === "object" && typeof v.$n === "string" && Object.keys(v).length === 1 ? BigInt(v.$n) : v));

/** Time-locked request by `requester` (direct call; the requester pays its own gas). */
export async function timeLockRequest(account: Address, requester: Wallet, target: Address, selector: Hex, op: Hex, args: Hex, gas: bigint = GAS.inner, o?: SendOpts) {
  const res = await guard(requester, account).executeWithTimeLock(target, 0n, selector, args, gas, op, sendOpts(requester.account.address, o));
  return publicClient.waitForTransactionReceipt({ hash: res.hash });
}

/** The owner approves (`approve`) or cancels a time-locked request. */
export async function timeLockDecide(account: Address, decider: Wallet, txId: bigint, decision: "approve" | "cancel", o?: SendOpts) {
  const g = guard(decider, account);
  const opts = sendOpts(decider.account.address, o);
  const res = decision === "approve" ? await g.approveTimeLockExecution(txId, opts) : await g.cancelTimeLockExecution(txId, opts);
  return publicClient.waitForTransactionReceipt({ hash: res.hash });
}

export const argsOf = (data: Hex) => `0x${data.slice(10)}` as Hex;
