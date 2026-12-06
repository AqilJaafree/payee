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
/**
 * [Bloxchain] PayeeRouter (RTR-1) and the demo's governed buyer Account (ACC-2). Bloxchain's own contracts are
 * never listed here: scripts read them from @bloxchain/contracts' official-deployed-addresses.json.
 */
export const payeeRouter = (process.env.NEXT_PUBLIC_PAYEE_ROUTER ||
  (chain.id === 11155111 ? "0xCc18d53460a1f4A70024751beF1CD3E0686418Fc" : undefined)) as Address | undefined;
/** Earlier PayeeRouter deployments, still read for past payments (v1: no claimed-host rule). */
export const legacyRouters = (chain.id === 11155111 ? ["0x795d546FbCA147a5271bD08c8Bc6E51b2B48850A"] : []) as Address[];
export const buyerAccount = (process.env.NEXT_PUBLIC_BLOX_BUYER_ACCOUNT ||
  (chain.id === 11155111 ? "0x9b81C99D1dFB84b5f6aA501008E41792884749A9" : undefined)) as Address | undefined;
/** [Bloxchain] The seller treasury Account (TRS-1), owner of treasury.nizarsyahmi37.com's vault. */
export const treasuryAccount = (process.env.NEXT_PUBLIC_BLOX_TREASURY_ACCOUNT ||
  (chain.id === 11155111 ? "0xEeFAB2566cDB13197CEe069Cb2EC9fCA9a75066c" : undefined)) as Address | undefined;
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

/**
 * ENSIP-25 text record key that ties an ENS name to an ERC-8004 agent:
 * `agent-registration[<registry as ERC-7930>][<agentId>]`. ERC-7930 here: version 0x0001, chain type
 * 0x0000 (eip155), chain reference length and big-endian chain id, address length 0x14, address.
 * Any non-empty value verifies; the app writes "1".
 */
export function ensip25Key(registry: Address, agentId: bigint, chainId: number = chain.id): string {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const erc7930 = `0x00010000${(ref.length / 2).toString(16).padStart(2, "0")}${ref}14${registry.slice(2).toLowerCase()}`;
  return `agent-registration[${erc7930}][${agentId}]`;
}
