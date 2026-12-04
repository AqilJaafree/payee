// SPDX-License-Identifier: MIT
import type { Address, Hex } from "viem";

/** One EVM chain, keyed by CAIP-2 id (`eip155:11155111`). */
export type ChainConfig = {
  /** JSON-RPC URL. Needed for `status` level and agent checks; never a Payee server unless you choose one. */
  rpcUrl?: string;
  /** `PayeeFactory` on this chain. A chain without one isn't a Payee network. */
  factory?: Address;
  /** `PayeeFactory.vaultInitCodeHash()`. */
  vaultInitCodeHash?: Hex;
  /** Per-read timeout. Default 8000 ms. */
  timeoutMs?: number;
};

/** VFY-3. Everything network-specific comes from here; nothing is hard-coded. */
export type PayeeConfig = {
  chains: Record<string, ChainConfig>;
  /** More shared-hosting suffixes to refuse, on top of the built-in list. */
  sharedSuffixes?: string[];
  /** For `ipfs://` agent registration files. Default: none (such files can't be read). */
  ipfsGateway?: string;
};

export type PayeeChain = ChainConfig & { network: string; factory: Address; vaultInitCodeHash: Hex };

/** The chains where `PayeeFactory` is configured, in config order. */
export function payeeChains(config: PayeeConfig): PayeeChain[] {
  return Object.entries(config.chains)
    .filter(([, c]) => c.factory && c.vaultInitCodeHash)
    .map(([network, c]) => ({ ...c, network, factory: c.factory!, vaultInitCodeHash: c.vaultInitCodeHash! }));
}
