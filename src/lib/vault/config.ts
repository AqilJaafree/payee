// SPDX-License-Identifier: MIT
import type { Address, Hex } from "viem";
import { payeeAddress, normalizeHost, hostHash, type PayeeConfig } from "@payee/verify";
import { chain, rpcUrl } from "@/lib/wallet/chain";

/** Vault contracts, from env (PRD NFR-1). Without them the site shows illustrative addresses only. */
export const vaultFactory = (process.env.NEXT_PUBLIC_VAULT_FACTORY || undefined) as Address | undefined;
export const vaultInitCodeHash = (process.env.NEXT_PUBLIC_VAULT_INIT_CODE_HASH || undefined) as Hex | undefined;
export const vaultResolver = (process.env.NEXT_PUBLIC_VAULT_RESOLVER || undefined) as Address | undefined;
/** ERC-8004 Identity Registry (official Sepolia deployment, v2.0.0, by default on Sepolia). */
export const agentRegistry = (process.env.NEXT_PUBLIC_ERC8004_IDENTITY ||
  (chain.id === 11155111 ? "0x8004A818BFB912233c491871b3d84c89A494BD9e" : undefined)) as Address | undefined;
/** PayeeNames: writes real ENSv2 subnames so wallets and vaults show in the ENS app. */
export const payeeNames = (process.env.NEXT_PUBLIC_PAYEE_NAMES || undefined) as Address | undefined;
export const vaultsLive = !!(vaultFactory && vaultInitCodeHash);
export const vaultParent = `vault.${process.env.NEXT_PUBLIC_ENS_PARENT || "payee"}.eth`;
export const network = `eip155:${chain.id}`;

/** The `@payee/verify` config for this site's chain. */
export const payeeConfig: PayeeConfig | null = vaultsLive
  ? { chains: { [network]: { rpcUrl, factory: vaultFactory!, vaultInitCodeHash: vaultInitCodeHash! } } }
  : null;

/** The real vault address of a host (computed here, no network), or null if vaults aren't configured. */
export function vaultOf(host: string): Address | null {
  if (!vaultsLive) return null;
  const h = normalizeHost(host);
  return h ? payeeAddress(h, { factory: vaultFactory!, vaultInitCodeHash: vaultInitCodeHash! }) : null;
}

export { normalizeHost, hostHash };
