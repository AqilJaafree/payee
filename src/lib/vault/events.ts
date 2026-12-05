// SPDX-License-Identifier: MIT
import { parseAbiItem, type Address, type Hex } from "viem";
import { verifyVerdictId, type Reason, type Verdict, type VerdictResult, type Warning } from "@payee/verify";
import { publicClient } from "@/lib/wallet/chain";
import { payeeFactoryAbi } from "./abi";
import { vaultFactory } from "./config";

/**
 * EVT-1. One typed stream of everything Payee does: factory and vault events read from the chain, and the
 * verdicts and refusals demo buyers recorded (services/demo/events.ts). Data only; the page formats it.
 */
type OnChain = { block: bigint; tx: Hex; logIndex: number };

export type ChainEvent = OnChain &
  (
    | { type: "claimOpened"; hostHash: Hex; host: string; challenger: Address; currentOwner: Address; end: number }
    | { type: "claimDefended"; hostHash: Hex; challenger: Address; owner: Address }
    | { type: "claimFinalized"; hostHash: Hex; host: string; previousOwner: Address; owner: Address; vault: Address }
    | { type: "claimLapsed"; hostHash: Hex; challenger: Address }
    | { type: "vaultDeployed"; hostHash: Hex; vault: Address }
    | { type: "withdrawRequested"; vault: Address; id: bigint; token: Address; to: Address; amount: bigint; executeAt: number }
    | { type: "withdrawCancelled"; vault: Address; id: bigint; by: Address }
    | { type: "withdrawExecuted"; vault: Address; id: bigint }
    | { type: "agentWalletApproved"; vault: Address; registry: Address; agentId: bigint }
  );

export type VerdictEvent = {
  type: "verdict";
  at: string;
  actor: string;
  url: string;
  id: Hex;
  host: string | null;
  network: string | null;
  expected: Address | null;
  payTo: string | null;
  result: VerdictResult;
  reason: Reason;
  warnings: Warning[];
};

export type PayeeEvent = ChainEvent | VerdictEvent;

/** Where demo buyers' verdicts are served (services/demo/events.ts). Unset: chain events only. */
export const eventsUrl = process.env.NEXT_PUBLIC_EVENTS_URL || undefined;
/** First block to read logs from. Default: the last ~2 days of Sepolia blocks. */
const deployBlock = process.env.NEXT_PUBLIC_VAULT_DEPLOY_BLOCK ? BigInt(process.env.NEXT_PUBLIC_VAULT_DEPLOY_BLOCK) : null;

const factoryEvents = payeeFactoryAbi.filter(
  (x) => x.type === "event" && ["ClaimOpened", "ClaimDefended", "ClaimFinalized", "ClaimLapsed", "VaultDeployed"].includes(x.name),
);
const vaultEvents = [
  parseAbiItem("event WithdrawRequested(uint256 indexed id, address indexed token, address indexed to, uint256 amount, uint64 executeAt)"),
  parseAbiItem("event WithdrawCancelled(uint256 indexed id, address indexed by)"),
  parseAbiItem("event WithdrawExecuted(uint256 indexed id)"),
  parseAbiItem("event AgentWalletApproved(address indexed registry, uint256 indexed agentId, bytes32 digest, uint256 deadline)"),
] as const;

export async function chainEvents(): Promise<{ events: ChainEvent[]; head: bigint; time: Map<bigint, number> }> {
  const head = await publicClient.getBlockNumber();
  if (!vaultFactory) return { events: [], head, time: new Map() };
  const fromBlock = deployBlock ?? (head > 14_400n ? head - 14_400n : 0n);
  // toBlock "latest", not `head`: the public RPC load-balances, and the node answering getLogs can be a block
  // behind the one that answered getBlockNumber ("block range extends beyond current head block").
  const logs = await publicClient.getLogs({ address: vaultFactory, events: factoryEvents as never, fromBlock, toBlock: "latest" });
  const events: ChainEvent[] = [];
  const vaults = new Set<Address>();
  for (const l of logs as unknown as { eventName: string; args: Record<string, never>; blockNumber: bigint; transactionHash: Hex; logIndex: number }[]) {
    const base = { block: l.blockNumber, tx: l.transactionHash, logIndex: l.logIndex };
    const a = l.args;
    switch (l.eventName) {
      case "ClaimOpened":
        events.push({ ...base, type: "claimOpened", hostHash: a.hostHash, host: a.host, challenger: a.challenger, currentOwner: a.currentOwner, end: Number(a.end) });
        break;
      case "ClaimDefended":
        events.push({ ...base, type: "claimDefended", hostHash: a.hostHash, challenger: a.challenger, owner: a.owner });
        break;
      case "ClaimFinalized":
        events.push({ ...base, type: "claimFinalized", hostHash: a.hostHash, host: a.host, previousOwner: a.previousOwner, owner: a.owner, vault: a.vault });
        vaults.add(a.vault);
        break;
      case "ClaimLapsed":
        events.push({ ...base, type: "claimLapsed", hostHash: a.hostHash, challenger: a.challenger });
        break;
      case "VaultDeployed":
        events.push({ ...base, type: "vaultDeployed", hostHash: a.hostHash, vault: a.vault });
        vaults.add(a.vault);
        break;
    }
  }
  if (vaults.size) {
    const vlogs = await publicClient.getLogs({ address: [...vaults], events: vaultEvents, fromBlock, toBlock: "latest" });
    for (const l of vlogs) {
      const base = { block: l.blockNumber, tx: l.transactionHash, logIndex: l.logIndex, vault: l.address };
      const a = l.args as Record<string, never>;
      if (l.eventName === "WithdrawRequested")
        events.push({ ...base, type: "withdrawRequested", id: a.id, token: a.token, to: a.to, amount: a.amount, executeAt: Number(a.executeAt) });
      else if (l.eventName === "WithdrawCancelled") events.push({ ...base, type: "withdrawCancelled", id: a.id, by: a.by });
      else if (l.eventName === "WithdrawExecuted") events.push({ ...base, type: "withdrawExecuted", id: a.id });
      else events.push({ ...base, type: "agentWalletApproved", registry: a.registry, agentId: a.agentId });
    }
  }
  events.sort((x, y) => (x.block === y.block ? y.logIndex - x.logIndex : Number(y.block - x.block)));

  const blocks = [...new Set(events.map((e) => e.block))].slice(0, 60);
  const stamps = await Promise.all(blocks.map((b) => publicClient.getBlock({ blockNumber: b }).then((x) => [b, Number(x.timestamp)] as const)));
  return { events, head, time: new Map(stamps) };
}

export async function verdictEvents(): Promise<VerdictEvent[]> {
  if (!eventsUrl) return [];
  const res = await fetch(`${eventsUrl}/events`, { cache: "no-store" });
  if (!res.ok) throw new Error(`events ${res.status}`);
  return (await res.json()) as VerdictEvent[];
}

/** Fetches a recorded verdict and recomputes its id: true only if nothing was edited (acceptance 6). */
export async function checkVerdict(id: Hex): Promise<boolean> {
  if (!eventsUrl) return false;
  const res = await fetch(`${eventsUrl}/verdicts/${id}.json`, { cache: "no-store" });
  if (!res.ok) return false;
  const v = (await res.json()) as Verdict;
  return v.id === id && verifyVerdictId(v);
}

/** Hosts with a claim in its window right now, with when it ends (chain time). */
export async function openChallenges(events: ChainEvent[]) {
  const opened = new Map<Hex, Extract<ChainEvent, { type: "claimOpened" }>>();
  for (const e of [...events].reverse()) if (e.type === "claimOpened") opened.set(e.hostHash, e);
  const rows = await Promise.all(
    [...opened.values()].map(async (e) => {
      const [status, challenger, end] = await publicClient.readContract({ address: vaultFactory!, abi: payeeFactoryAbi, functionName: "status", args: [e.hostHash] });
      return { ...e, status: Number(status), challenger: challenger as Address, end: Number(end) };
    }),
  );
  return rows.filter((r) => r.status === 1 || r.status === 3);
}
