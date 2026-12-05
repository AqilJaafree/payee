// SPDX-License-Identifier: MIT
import { getAddress, isAddress, type Address } from "viem";
import { normalize } from "viem/ens";
import { wallet as wallets } from "@/lib/wallet/actions";
import { chain, publicClient } from "@/lib/wallet/chain";
import { vaultOf, vaultParent, vaultsLive } from "./config";

const PARENT = `${process.env.NEXT_PUBLIC_ENS_PARENT || "payee"}.eth`;
/** ENSv2 Universal Resolver (Sepolia by default). */
const UNIVERSAL_RESOLVER = (process.env.NEXT_PUBLIC_ENS_UNIVERSAL_RESOLVER ||
  (chain.id === 11155111 ? "0x24E1D8e068620B647CA097f961A61055f4f42D72" : undefined)) as Address | undefined;

export type Destination = { address: Address; kind: "address" | "wallet" | "vault" | "ens"; name: string | null };

/**
 * Where a withdrawal or payment goes, from what a person types:
 * - `0x…`: the address itself;
 * - `bob` or `bob.wallet.payee.eth`: the Payee wallet, read from the wallet factory (the source of truth);
 * - `example.com.vault.payee.eth`: the host's vault, computed locally;
 * - any other ENS name (`vitalik.eth`, …): resolved through the ENS Universal Resolver.
 */
export async function resolveDestination(input: string): Promise<Destination> {
  const v = input.trim();
  if (!v) throw new Error("Enter a destination.");
  if (isAddress(v, { strict: false })) return { address: getAddress(v), kind: "address", name: null };
  if (/^0x/i.test(v)) throw new Error("That isn't a valid address.");

  const name = v.toLowerCase();
  const walletSuffix = `.wallet.${PARENT}`;
  if (!name.includes(".") || name.endsWith(walletSuffix)) {
    const label = name.endsWith(walletSuffix) ? name.slice(0, -walletSuffix.length) : name;
    const address = await wallets.accountOf(label);
    if (!address) throw new Error(`${label}${walletSuffix} isn't registered.`);
    return { address: getAddress(address), kind: "wallet", name: `${label}${walletSuffix}` };
  }
  if (name.endsWith(`.${vaultParent}`)) {
    const host = name.slice(0, -(vaultParent.length + 1));
    // Computed locally when the vault contracts are configured; otherwise ENS answers for every host through
    // the vault resolver (`<host>.vault.payee.eth`), so fall through to the Universal Resolver below.
    if (vaultsLive) {
      const address = vaultOf(host);
      if (!address) throw new Error(`${host} isn't a valid host.`);
      return { address, kind: "vault", name };
    }
  }
  if (!UNIVERSAL_RESOLVER) throw new Error("ENS names resolve only on Sepolia here. Enter an address.");
  let address: Address | null = null;
  try {
    address = await publicClient.getEnsAddress({ name: normalize(name), universalResolverAddress: UNIVERSAL_RESOLVER });
  } catch {
    address = null;
  }
  if (!address) throw new Error(`${name} doesn't resolve to an address.`);
  return { address, kind: name.endsWith(`.${vaultParent}`) ? "vault" : "ens", name };
}
