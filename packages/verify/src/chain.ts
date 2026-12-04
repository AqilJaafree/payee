// SPDX-License-Identifier: MIT
import { createPublicClient, http, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import type { PayeeConfig } from "./config.ts";

export type HostStatus = "unclaimed" | "claimPending" | "claimed" | "changePending";
const STATUS: HostStatus[] = ["unclaimed", "claimPending", "claimed", "changePending"];

const factoryAbi = parseAbi(["function status(bytes32 hostHash) view returns (uint8 status, address challenger, uint64 end)"]);
const identityAbi = parseAbi([
  "function tokenURI(uint256 agentId) view returns (string)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
]);

/** Everything the check reads from a chain. Replaceable for tests or other transports. */
export interface ChainReader {
  blockNumber(network: string): Promise<bigint>;
  status(network: string, factory: Address, hostHash: Hex, block: bigint): Promise<{ status: HostStatus; challenger: Address; end: bigint }>;
  agent(network: string, registry: Address, agentId: bigint, block: bigint): Promise<{ uri: string; wallet: Address }>;
}

/** The default reader: viem over each chain's configured `rpcUrl`. */
export function viemReader(config: PayeeConfig): ChainReader {
  const clients = new Map<string, PublicClient>();
  const client = (network: string) => {
    let c = clients.get(network);
    if (c) return c;
    const cfg = config.chains[network];
    if (!cfg?.rpcUrl) throw new Error(`No rpcUrl configured for ${network}`);
    c = createPublicClient({ transport: http(cfg.rpcUrl, { timeout: cfg.timeoutMs ?? 8000, retryCount: 1 }) }) as PublicClient;
    clients.set(network, c);
    return c;
  };
  return {
    blockNumber: (network) => client(network).getBlockNumber({ cacheTime: 0 }),
    async status(network, factory, hostHash, blockNumber) {
      const [s, challenger, end] = await client(network).readContract({
        address: factory,
        abi: factoryAbi,
        functionName: "status",
        args: [hostHash],
        blockNumber,
      });
      const status = STATUS[s];
      if (!status) throw new Error(`Unknown status ${s}`);
      return { status, challenger, end };
    },
    async agent(network, registry, agentId, blockNumber) {
      const c = client(network);
      const [uri, wallet] = await Promise.all([
        c.readContract({ address: registry, abi: identityAbi, functionName: "tokenURI", args: [agentId], blockNumber }),
        c.readContract({ address: registry, abi: identityAbi, functionName: "getAgentWallet", args: [agentId], blockNumber }),
      ]);
      return { uri, wallet };
    },
  };
}
