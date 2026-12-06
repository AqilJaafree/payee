// SPDX-License-Identifier: MIT
import { parseAbiItem, type Address, type Hex } from "viem";
import { chain, publicClient, usdcAddress } from "@/lib/wallet/chain";
import { hostHash, legacyRouters, payeeRouter, vaultFactory } from "./config";

/**
 * Everything that happened to one host's vault, newest first: claims on the factory, the vault's own events,
 * USDC in and out, and payments through PayeeRouter (governed buyers). ETH sent straight to a vault emits no
 * event (its `receive` is empty), so ETH shows in the balance only.
 */
export type VaultActivity = {
  name:
    | "ClaimOpened"
    | "ClaimDefended"
    | "ClaimFinalized"
    | "ClaimLapsed"
    | "VaultDeployed"
    | "WithdrawRequested"
    | "WithdrawCancelled"
    | "WithdrawExecuted"
    | "TextChanged"
    | "AgentWalletApproved"
    | "Received"
    | "Sent"
    | "PaidViaRouter";
  block: bigint;
  logIndex: number;
  tx: Hex;
  args: Record<string, unknown>;
};

const factoryEvents = [
  parseAbiItem("event ClaimOpened(bytes32 indexed hostHash, string host, address indexed challenger, address guardian, address indexed currentOwner, uint64 freshness, uint64 end)"),
  parseAbiItem("event ClaimDefended(bytes32 indexed hostHash, address indexed challenger, address indexed owner, uint64 freshness)"),
  parseAbiItem("event ClaimFinalized(bytes32 indexed hostHash, string host, address indexed previousOwner, address indexed owner, address guardian, uint64 epoch, address vault)"),
  parseAbiItem("event ClaimLapsed(bytes32 indexed hostHash, address indexed challenger, uint64 end)"),
  parseAbiItem("event VaultDeployed(bytes32 indexed hostHash, address vault)"),
] as const;
const vaultEvents = [
  parseAbiItem("event WithdrawRequested(uint256 indexed id, address indexed token, address indexed to, uint256 amount, uint64 executeAt)"),
  parseAbiItem("event WithdrawCancelled(uint256 indexed id, address indexed by)"),
  parseAbiItem("event WithdrawExecuted(uint256 indexed id)"),
  parseAbiItem("event TextChanged(string indexed indexedKey, string key, string value)"),
  parseAbiItem("event AgentWalletApproved(address indexed registry, uint256 indexed agentId, bytes32 digest, uint256 deadline)"),
] as const;
const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const paid = parseAbiItem("event Paid(address indexed payer, bytes32 indexed requestId, string host, address indexed vault, address token, uint256 amount, bool held)");

const usdc = (usdcAddress ?? (chain.id === 11155111 ? "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" : undefined)) as Address | undefined;

/** First block to read: the factory's deployment (vaults can't be claimed before it). */
const fromBlock = BigInt(
  process.env.NEXT_PUBLIC_VAULT_DEPLOY_BLOCK || process.env.NEXT_PUBLIC_DEPLOY_BLOCK || (chain.id === 11155111 ? 12273790 : 0),
);

type Log = { eventName: string; args: Record<string, unknown>; blockNumber: bigint; transactionHash: Hex; logIndex: number };
const item = (name: VaultActivity["name"], l: Log, args: Record<string, unknown> = l.args): VaultActivity => ({
  name,
  block: l.blockNumber,
  logIndex: l.logIndex,
  tx: l.transactionHash,
  args,
});

export async function vaultActivity(host: string, vault: Address): Promise<VaultActivity[]> {
  const h = hostHash(host);
  const [claims, own, usdcIn, usdcOut, routed] = (await Promise.all([
    vaultFactory ? publicClient.getLogs({ address: vaultFactory, events: factoryEvents, args: { hostHash: h } as never, fromBlock }) : [],
    publicClient.getLogs({ address: vault, events: vaultEvents, fromBlock }),
    usdc ? publicClient.getLogs({ address: usdc, event: transfer, args: { to: vault }, fromBlock }) : [],
    usdc ? publicClient.getLogs({ address: usdc, event: transfer, args: { from: vault }, fromBlock }) : [],
    payeeRouter ? publicClient.getLogs({ address: [payeeRouter, ...legacyRouters], event: paid, args: { vault }, fromBlock }) : [],
  ])) as unknown as Log[][];

  const out: VaultActivity[] = [];
  for (const l of claims) out.push(item(l.eventName as VaultActivity["name"], l));
  for (const l of own) out.push(item(l.eventName as VaultActivity["name"], l));
  // A router payment and the USDC transfer it made share a transaction: show the payment once, with its payer.
  const routedTx = new Set(routed.map((l) => l.transactionHash));
  for (const l of routed) out.push(item("PaidViaRouter", l));
  for (const l of usdcIn) if (!routedTx.has(l.transactionHash)) out.push(item("Received", l, { ...l.args, token: "USDC" }));
  for (const l of usdcOut) out.push(item("Sent", l, { ...l.args, token: "USDC" }));
  return out.sort((a, b) => (a.block === b.block ? b.logIndex - a.logIndex : a.block < b.block ? 1 : -1));
}
