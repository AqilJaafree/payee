// SPDX-License-Identifier: MIT
import { parseAbiItem, type Address, type Hex } from "viem";
import { accountFactory, fromBlock, publicClient } from "./chain";

const accountCreated = parseAbiItem(
  "event AccountCreated(bytes32 indexed labelHash, string label, address indexed account, bytes32 x, bytes32 y, address guardian)",
);
const accountEvents = [
  parseAbiItem("event Executed(uint256 indexed nonce, bytes32 digest, uint256 calls)"),
  parseAbiItem("event KeySet(bytes32 x, bytes32 y, bytes credentialId)"),
  parseAbiItem("event GuardianSet(address indexed previous, address indexed guardian)"),
  parseAbiItem("event RecoveryStarted(address indexed guardian, bytes32 x, bytes32 y, uint64 executeAfter)"),
  parseAbiItem("event RecoveryCancelled(address indexed by)"),
  parseAbiItem("event Recovered(bytes32 x, bytes32 y)"),
] as const;

export type WalletRecord = { label: string; account: Address; guardian: Address; x: Hex; block: bigint };

export async function listWallets(): Promise<WalletRecord[]> {
  if (!accountFactory) return [];
  const logs = await publicClient.getLogs({ address: accountFactory, event: accountCreated, fromBlock });
  return logs.map((l) => ({
    label: l.args.label!,
    account: l.args.account!,
    guardian: l.args.guardian!,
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

/** Wallets whose current guardian is `me`. */
export async function guardedBy(me: Address): Promise<WalletRecord[]> {
  const wallets = await listWallets();
  if (!wallets.length) return [];
  const sets = await publicClient.getLogs({ address: wallets.map((w) => w.account), event: accountEvents[2], fromBlock });
  const current = new Map(wallets.map((w) => [w.account.toLowerCase(), w.guardian.toLowerCase()]));
  for (const s of sets.sort((a, b) => Number(a.blockNumber - b.blockNumber)))
    current.set(s.address.toLowerCase(), (s.args.guardian as string).toLowerCase());
  return wallets.filter((w) => current.get(w.account.toLowerCase()) === me.toLowerCase());
}
