// SPDX-License-Identifier: MIT
import { parseAbiItem, type Address, type Hex } from "viem";
import { accountFactory, fromBlock, publicClient } from "./chain";

const accountCreated = parseAbiItem(
  "event AccountCreated(bytes32 indexed labelHash, string label, address indexed account, bytes32 x, bytes32 y, address[] guardians, uint8 threshold)",
);
const accountEvents = [
  parseAbiItem("event Executed(uint256 indexed nonce, bytes32 digest, uint256 calls)"),
  parseAbiItem("event KeySet(bytes32 x, bytes32 y, bytes credentialId)"),
  parseAbiItem("event GuardiansSet(address[] guardians, uint8 threshold)"),
  parseAbiItem("event RecoveryStarted(bytes32 indexed keyHash, bytes32 x, bytes32 y, uint64 executeAfter)"),
  parseAbiItem("event RecoveryApproved(address indexed guardian, bytes32 indexed keyHash, bytes32 x, bytes32 y, uint256 approvals)"),
  parseAbiItem("event ApprovalRevoked(address indexed guardian, bytes32 indexed keyHash)"),
  parseAbiItem("event RecoveryCancelled(address indexed by)"),
  parseAbiItem("event Recovered(bytes32 x, bytes32 y)"),
] as const;

export type WalletRecord = { label: string; account: Address; guardians: readonly Address[]; threshold: number; x: Hex; block: bigint };

export async function listWallets(): Promise<WalletRecord[]> {
  if (!accountFactory) return [];
  const logs = await publicClient.getLogs({ address: accountFactory, event: accountCreated, fromBlock });
  return logs.map((l) => ({
    label: l.args.label!,
    account: l.args.account!,
    guardians: l.args.guardians ?? [],
    threshold: Number(l.args.threshold ?? 0),
    x: l.args.x!,
    block: l.blockNumber,
  }));
}

export type ActivityItem = { name: string; block: bigint; tx: Hex; args: Record<string, unknown>; account: Address };

export async function activity(accounts: Address[]): Promise<ActivityItem[]> {
  if (!accounts.length) return [];
  const logs = await publicClient.getLogs({ address: accounts, events: accountEvents, fromBlock });
  return logs
    .map((l) => ({ name: l.eventName, block: l.blockNumber, tx: l.transactionHash, args: l.args as Record<string, unknown>, account: l.address }))
    .sort((a, b) => Number(b.block - a.block));
}

/** Wallets that have `me` among their current guardians. */
export async function guardedBy(me: Address): Promise<WalletRecord[]> {
  const wallets = await listWallets();
  if (!wallets.length) return [];
  const sets = await publicClient.getLogs({ address: wallets.map((w) => w.account), event: accountEvents[2], fromBlock });
  const current = new Map(wallets.map((w) => [w.account.toLowerCase(), w.guardians.map((g) => g.toLowerCase())]));
  for (const s of sets.sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex))
    current.set(s.address.toLowerCase(), (s.args.guardians ?? []).map((g) => g.toLowerCase()));
  return wallets.filter((w) => current.get(w.account.toLowerCase())?.includes(me.toLowerCase()));
}
