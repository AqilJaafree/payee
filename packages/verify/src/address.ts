// SPDX-License-Identifier: MIT
import { getAddress, getContractAddress, keccak256, toBytes, type Address, type Hex } from "viem";
import { normalizeHost } from "./host.ts";

/** The two constants a vault address depends on, besides the host (`PayeeFactory` on one chain). */
export type VaultConstants = { factory: Address; vaultInitCodeHash: Hex };

export const hostHash = (normalisedHost: string): Hex => keccak256(toBytes(normalisedHost));

/**
 * VFY-1. The Payee vault address of `host`: `CREATE2(factory, keccak256(host), vaultInitCodeHash)`,
 * the same as `PayeeFactory.addressOf(host)`. Pure; no network. `host` may be a URL or an
 * unnormalised host; throws if it has no valid host.
 */
export function payeeAddress(host: string, chain: VaultConstants): Address {
  const h = normalizeHost(host);
  if (!h) throw new Error(`Not a host Payee can derive an address for: ${JSON.stringify(host)}`);
  return getAddress(
    getContractAddress({ opcode: "CREATE2", from: chain.factory, salt: hostHash(h), bytecodeHash: chain.vaultInitCodeHash }),
  );
}
