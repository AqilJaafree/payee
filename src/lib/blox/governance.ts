// SPDX-License-Identifier: MIT
import { decodeAbiParameters, parseAbi, parseAbiParameters, toFunctionSelector, type Address, type Hex } from "viem";
import { publicClient } from "@/lib/wallet/chain";
import { STATUS, payeeFactoryAbi, type HostStatusName } from "@/lib/vault/abi";
import { hostHash, vaultFactory, vaultOf } from "@/lib/vault/config";

/**
 * [Bloxchain] Read-side of a BasicAccount (BLX-7, BLX-8). Only the views and owner actions the app needs, so the
 * site doesn't depend on @bloxchain/sdk. Record views need a caller that holds a role: they're read as an
 * `eth_call` from the Account's owner, which signs nothing.
 */
export const accountAbi = parseAbi([
  "function owner() view returns (address)",
  "function getRecovery() view returns (address)",
  "function getBroadcasters() view returns (address[])",
  "function getTimeLockPeriodSec() view returns (uint256)",
  "function protocolVersion() pure returns (string)",
  "function getPendingTransactions() view returns (uint256[])",
  "struct TxParams { address requester; address target; uint256 value; uint256 gasLimit; bytes32 operationType; bytes4 executionSelector; bytes executionParams; }",
  "struct PaymentDetails { address recipient; uint256 nativeTokenAmount; address erc20TokenAddress; uint256 erc20TokenAmount; }",
  "struct TxRecord { uint256 txId; uint256 releaseTime; uint8 status; TxParams params; bytes32 message; bytes32 resultHash; PaymentDetails payment; }",
  "function getTransactionHistory(uint256 fromTxId, uint256 toTxId) view returns (TxRecord[])",
  "function approveTimeLockExecution(uint256 txId) returns (uint256)",
  "function cancelTimeLockExecution(uint256 txId) returns (uint256)",
]);

/** EngineBlox.TxStatus. */
export const TX_STATUS: Record<number, string> = { 0: "UNDEFINED", 1: "PENDING", 2: "EXECUTING", 3: "PROCESSING PAYMENT", 4: "CANCELLED", 5: "COMPLETED", 6: "FAILED", 7: "REJECTED" };
export const PENDING = 1;

export type Governed = { account: Address; owner: Address; recovery: Address; broadcasters: readonly Address[]; timeLock: bigint; version: string };

/** A BasicAccount's public facts, or null when `address` isn't one (an EOA, or any other contract). */
export async function governedAccount(address: Address): Promise<Governed | null> {
  const code = await publicClient.getCode({ address }).catch(() => undefined);
  if (!code || code === "0x") return null;
  const a = { address, abi: accountAbi } as const;
  try {
    const [owner, recovery, broadcasters, timeLock, version] = await Promise.all([
      publicClient.readContract({ ...a, functionName: "owner" }),
      publicClient.readContract({ ...a, functionName: "getRecovery" }),
      publicClient.readContract({ ...a, functionName: "getBroadcasters" }),
      publicClient.readContract({ ...a, functionName: "getTimeLockPeriodSec" }),
      publicClient.readContract({ ...a, functionName: "protocolVersion" }),
    ]);
    return { account: address, owner, recovery, broadcasters, timeLock, version };
  } catch {
    return null;
  }
}

/** The functions Payee's Accounts govern, by selector. */
const KNOWN: { sig: string; label: string; params?: string }[] = [
  { sig: "payHost(string,address,address,uint256,bytes32)", label: "Pay a host", params: "string host, address payTo, address token, uint256 amount, bytes32 requestId" },
  { sig: "payHostHeld(string,address,address,uint256,bytes32)", label: "Pay a host (above the routine limit)", params: "string host, address payTo, address token, uint256 amount, bytes32 requestId" },
  { sig: "setRoutineLimit(address,uint256)", label: "Set the routine limit", params: "address token, uint256 limit" },
  { sig: "approve(address,uint256)", label: "Approve USDC", params: "address spender, uint256 amount" },
  { sig: "transfer(address,uint256)", label: "Pay out USDC", params: "address to, uint256 amount" },
  { sig: "claim(string,(bytes,bytes)[],address)", label: "Claim a host", params: "string host, (bytes rrset, bytes sig)[] proof, address guardian" },
  { sig: "finalizeClaim(string,(bytes,bytes)[])", label: "Finalise a claim", params: "string host, (bytes rrset, bytes sig)[] proof" },
  { sig: "requestWithdraw(address,address,uint256)", label: "Request a vault withdrawal", params: "address token, address to, uint256 amount" },
  { sig: "cancelWithdraw(uint256)", label: "Cancel a vault withdrawal", params: "uint256 id" },
  { sig: "executeWithdraw(uint256)", label: "Execute a vault withdrawal", params: "uint256 id" },
  { sig: "approveAgentWallet(address,uint256,uint256)", label: "Approve an ERC-8004 agent link", params: "address registry, uint256 agentId, uint256 deadline" },
];
const BY_SELECTOR = new Map(KNOWN.map((k) => [toFunctionSelector(k.sig).toLowerCase(), k]));
// The Account's own configuration batches.
const CONFIG: Record<string, string> = { "0x0be9292f": "Guard configuration batch", "0xb8fa7b40": "Role configuration batch" };

export type HeldHost = { host: string; payTo: Address; vault: Address | null; status: HostStatusName | null; matches: boolean };
export type GovRecord = {
  txId: bigint;
  releaseTime: bigint;
  status: number;
  requester: Address;
  target: Address;
  selector: Hex;
  label: string;
  args: Record<string, unknown> | null;
  host: HeldHost | null;
};

function decode(selector: Hex, params: Hex): { label: string; args: Record<string, unknown> | null } {
  const k = BY_SELECTOR.get(selector.toLowerCase());
  if (!k) return { label: CONFIG[selector.toLowerCase()] ?? selector, args: null };
  if (!k.params) return { label: k.label, args: null };
  try {
    const spec = parseAbiParameters(k.params);
    const values = decodeAbiParameters(spec, params);
    return { label: k.label, args: Object.fromEntries(spec.map((p, i) => [p.name ?? String(i), values[i]])) };
  } catch {
    return { label: k.label, args: null };
  }
}

/** For a held payment: the host's Payee status, and whether `payTo` is that host's vault. */
async function hostOf(args: Record<string, unknown> | null): Promise<HeldHost | null> {
  // Only payments: they name both a host and the address paid.
  if (!args || typeof args.host !== "string" || typeof args.payTo !== "string") return null;
  const host = args.host;
  const payTo = args.payTo as Address;
  const vault = vaultOf(host);
  let status: HostStatusName | null = null;
  if (vaultFactory) {
    const st = await publicClient.readContract({ address: vaultFactory, abi: payeeFactoryAbi, functionName: "status", args: [hostHash(host)] }).catch(() => null);
    status = st ? (STATUS[st[0]] ?? null) : null;
  }
  return { host, payTo, vault, status, matches: !!vault && vault.toLowerCase() === payTo.toLowerCase() };
}

/** Every record on the Account, newest first. Records are numbered from 1 and never removed. */
export async function governanceRecords(g: Governed): Promise<GovRecord[]> {
  const raw = await publicClient.readContract({ address: g.account, abi: accountAbi, functionName: "getTransactionHistory", args: [1n, 1000n], account: g.owner });
  const out = await Promise.all(
    raw.map(async (r) => {
      const { label, args } = decode(r.params.executionSelector, r.params.executionParams);
      return {
        txId: r.txId,
        releaseTime: r.releaseTime,
        status: Number(r.status),
        requester: r.params.requester,
        target: r.params.target,
        selector: r.params.executionSelector,
        label,
        args,
        host: await hostOf(args),
      } satisfies GovRecord;
    }),
  );
  return out.sort((a, b) => (a.txId < b.txId ? 1 : -1));
}
