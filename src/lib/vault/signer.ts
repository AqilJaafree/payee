// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useState } from "react";
import { getAddress, type Address, type Hex } from "viem";
import { execute, wallet as wallets } from "@/lib/wallet/actions";
import { chain } from "@/lib/wallet/chain";
import { useSession } from "@/lib/wallet/session";
import { useInjectedWallet } from "./injected";

export type SignerKind = "passkey" | "injected";

/**
 * Who signs on the vault page: the browser wallet (MetaMask or any EIP-1193 wallet), or the Payee passkey
 * wallet signed in on this device. The vault contracts only check `msg.sender`, so either can own a vault:
 * put its address in the `_payee` TXT record. Passkey calls go through `execute` and the gas relayer, which
 * pays gas and can't sign anything itself.
 */
export function useVaultSigner(roles: (Address | null | undefined)[] = []) {
  const injected = useInjectedWallet();
  const { session: stored } = useSession();
  const [pref, setPref] = useState<SignerKind | null>(null);

  // A signed-in Payee wallet counts only if the current wallet factory still lists it under its name
  // (a session from an earlier deployment, or a wallet moved by recovery, doesn't).
  const [valid, setValid] = useState<string | null>(null);
  useEffect(() => {
    if (!stored) return;
    let live = true;
    wallets
      .accountOf(stored.label)
      .then((a) => live && setValid(a && a.toLowerCase() === stored.account.toLowerCase() ? stored.account.toLowerCase() : null))
      .catch(() => live && setValid(null));
    return () => {
      live = false;
    };
  }, [stored]);
  const session = stored && valid === stored.account.toLowerCase() ? stored : null;

  // Default: whichever signer holds a role on this vault (owner, claimant, guardian); else the browser wallet.
  const holds = (a?: Address | null) => !!a && roles.some((r) => r && r.toLowerCase() === a.toLowerCase());
  const auto: SignerKind =
    session && holds(session.account) ? "passkey" : holds(injected.account) ? "injected" : injected.available || !session ? "injected" : "passkey";
  const kind: SignerKind = pref === "passkey" && !session ? "injected" : (pref ?? auto);
  const passkey = kind === "passkey" && session ? session : null;
  const account: Address | null = passkey ? getAddress(passkey.account) : injected.account;

  /** The signing address, connecting the browser wallet if that's the one chosen. */
  const connect = async (): Promise<Address> => (passkey ? getAddress(passkey.account) : (await injected.connect()).account);

  /** Sends one call. `request` is the browser wallet's simulated request; the passkey path re-encodes `data`. */
  const send = async (to: Address, data: Hex, request: Record<string, unknown>): Promise<Hex> => {
    if (passkey) return execute(passkey.account, passkey.credentialId, [{ target: to, value: 0n, data }]);
    const { wallet, account: from } = await injected.connect();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the simulated request is ABI-specific
    return wallet.writeContract({ ...(request as any), account: from, chain });
  };

  return {
    kind,
    setKind: setPref,
    account,
    connect,
    send,
    session: session ?? null,
    injectedAvailable: injected.available,
    injectedAccount: injected.account,
  };
}

export type VaultSigner = ReturnType<typeof useVaultSigner>;
