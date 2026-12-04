"use client";

import { useCallback, useEffect, useState } from "react";
import { createWalletClient, custom, keccak256, parseAbi, toHex, zeroAddress, type Address, type EIP1193Provider } from "viem";
import { chain, publicClient } from "@/lib/wallet/chain";
import { AddressLink, Panel, StatusLine, errorText, type Status } from "./ui";

/**
 * One-time ENS wiring, signed by the payee.eth owner's own wallet (MetaMask). This page only prepares
 * the transaction; it never holds a key. After every branch points at its Payee resolver, the owner
 * revokes their roles (PRD RES-5) so no one can repoint the names again.
 */

const ETH_REGISTRY = (process.env.NEXT_PUBLIC_ENS_ETH_REGISTRY || "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4") as Address;
const PARENT_LABEL = process.env.NEXT_PUBLIC_ENS_PARENT || "payee";
const WALLET_RESOLVER = (process.env.NEXT_PUBLIC_WALLET_RESOLVER || undefined) as Address | undefined;
const ROLE_SET_RESOLVER = 1n << 24n;
const registryAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
  "function hasRoles(uint256 anyId, uint256 roleBitmap, address account) view returns (bool)",
  "function setResolver(uint256 anyId, address resolver)",
]);

type Branch = { label: string; want?: Address; what: string };
const BRANCHES: Branch[] = [
  { label: "wallet", want: WALLET_RESOLVER, what: "PayeeWalletResolver (passkey wallets)" },
  { label: "vault", want: undefined, what: "PayeeResolver (vaults), not built yet" },
];

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export function EnsSetup() {
  const [sub, setSub] = useState<Address | null>(null);
  const [current, setCurrent] = useState<Record<string, Address>>({});
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const load = useCallback(async () => {
    try {
      const s = await publicClient.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: "getSubregistry", args: [PARENT_LABEL] });
      setSub(s);
      if (s === zeroAddress) return;
      const entries = await Promise.all(
        BRANCHES.map(async (b) => [b.label, await publicClient.readContract({ address: s, abi: registryAbi, functionName: "getResolver", args: [b.label] })] as const),
      );
      setCurrent(Object.fromEntries(entries));
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read ENS state after mount
    if (chain.id !== 31337) load();
  }, [load]);

  if (chain.id === 31337) {
    return (
      <Panel title="ENS setup" tag="SEPOLIA ONLY" className="app-wide">
        <p className="app-fine">ENS lives on Sepolia. Run the app against Sepolia to wire up {PARENT_LABEL}.eth.</p>
      </Panel>
    );
  }

  const point = async (b: Branch) => {
    if (!sub || !b.want) return;
    try {
      if (!window.ethereum) throw new Error("No browser wallet found. Open this page in a browser with MetaMask.");
      const wallet = createWalletClient({ chain, transport: custom(window.ethereum) });
      setStatus({ kind: "busy", text: "Connect the wallet that owns " + PARENT_LABEL + ".eth…" });
      const [account] = await wallet.requestAddresses();
      if ((await wallet.getChainId()) !== chain.id) await wallet.switchChain({ id: chain.id });
      const id = BigInt(keccak256(toHex(b.label)));
      const allowed = await publicClient.readContract({ address: sub, abi: registryAbi, functionName: "hasRoles", args: [id, ROLE_SET_RESOLVER, account] });
      if (!allowed) throw new Error(`${account} can't set the resolver of ${b.label}.${PARENT_LABEL}.eth. Connect the owner wallet.`);
      setStatus({ kind: "busy", text: `Confirm in your wallet: point ${b.label}.${PARENT_LABEL}.eth at ${b.want}` });
      const hash = await wallet.writeContract({ account, address: sub, abi: registryAbi, functionName: "setResolver", args: [id, b.want] });
      setStatus({ kind: "busy", text: "Waiting for confirmation…" });
      await publicClient.waitForTransactionReceipt({ hash });
      setStatus({ kind: "ok", text: `${b.label}.${PARENT_LABEL}.eth now uses the Payee resolver.`, hash });
      load();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };

  return (
    <Panel title="ENS setup" tag={`${PARENT_LABEL}.eth`.toUpperCase()} className="app-wide">
      <p className="app-fine">Signed by the {PARENT_LABEL}.eth owner in their own wallet. Once every branch is set, the owner revokes the resolver, subregistry and upgrade roles (RES-5) so the names can never be repointed.</p>
      {sub === zeroAddress ? (
        <p className="app-warn-text">{PARENT_LABEL}.eth has no subregistry yet.</p>
      ) : (
        <div className="app-table-wrap">
          <table className="app-table">
            <thead><tr><th>Name</th><th>Resolver now</th><th>Should be</th><th>Status</th><th /></tr></thead>
            <tbody>
              {BRANCHES.map((b) => {
                const now = current[b.label];
                const ok = !!(b.want && now && now.toLowerCase() === b.want.toLowerCase());
                return (
                  <tr key={b.label}>
                    <td><b>{b.label}.{PARENT_LABEL}.eth</b></td>
                    <td>{now ? <AddressLink address={now} /> : "…"}</td>
                    <td>{b.want ? <AddressLink address={b.want} /> : <span className="app-fine">{b.what}</span>}</td>
                    <td>{ok ? <span className="app-pill is-ok">SET</span> : <span className="app-pill is-warn">{b.want ? "NOT SET" : "LATER"}</span>}</td>
                    <td>
                      {!ok && b.want && (
                        <button type="button" className="button app-secondary" onClick={() => point(b)} disabled={status.kind === "busy"}>
                          Set with owner wallet
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <StatusLine status={status} />
    </Panel>
  );
}
