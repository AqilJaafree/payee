// SPDX-License-Identifier: MIT
"use client";

import { useCallback, useEffect, useState } from "react";
import { createWalletClient, custom, getAddress, type Address, type WalletClient } from "viem";
import { chain } from "@/lib/wallet/chain";

/**
 * The browser wallet (MetaMask or any EIP-1193 provider). Claims and withdrawals are signed by the
 * domain owner's own wallet: the address in their `_payee` TXT record. Payee never holds a key.
 */
export function useInjectedWallet() {
  const [account, setAccount] = useState<Address | null>(null);
  // Known only after mount, so server and first client render agree.
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    const eth = typeof window !== "undefined" ? window.ethereum : undefined;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the browser wallet after mount
    setAvailable(!!eth);
    if (!eth) return;
    const onAccounts = (a: unknown) => setAccount(Array.isArray(a) && a[0] ? getAddress(a[0] as string) : null);
    eth.request({ method: "eth_accounts" }).then(onAccounts).catch(() => {});
    eth.on?.("accountsChanged", onAccounts);
    return () => eth.removeListener?.("accountsChanged", onAccounts);
  }, []);

  const connect = useCallback(async (): Promise<{ wallet: WalletClient; account: Address }> => {
    if (!window.ethereum) throw new Error("No browser wallet found. Open this page in a browser with MetaMask.");
    const wallet = createWalletClient({ chain, transport: custom(window.ethereum) });
    const [a] = await wallet.requestAddresses();
    if ((await wallet.getChainId()) !== chain.id) await wallet.switchChain({ id: chain.id });
    setAccount(getAddress(a));
    return { wallet, account: getAddress(a) };
  }, []);

  return { account, connect, available };
}
