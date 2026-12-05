// SPDX-License-Identifier: MIT
"use client";

import { useCallback, useEffect, useState } from "react";
import { createWalletClient, custom, keccak256, parseAbi, toHex, zeroAddress, type Address, type EIP1193Provider } from "viem";
import { chain, publicClient } from "@/lib/wallet/chain";
import { AddressLink, Panel, StatusLine, errorText, short, type Status } from "./ui";

/**
 * One-time ENS wiring, signed by the payee.eth owner's own wallet (MetaMask). This page only prepares
 * the transaction; it never holds a key. After every branch points at its Payee resolver, the owner
 * revokes their roles (PRD RES-5) so no one can repoint the names again.
 */

const ETH_REGISTRY = (process.env.NEXT_PUBLIC_ENS_ETH_REGISTRY || "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4") as Address;
const PARENT_LABEL = process.env.NEXT_PUBLIC_ENS_PARENT || "payee";
const WALLET_RESOLVER = (process.env.NEXT_PUBLIC_WALLET_RESOLVER || undefined) as Address | undefined;
const VAULT_RESOLVER = (process.env.NEXT_PUBLIC_VAULT_RESOLVER || undefined) as Address | undefined;
/** PayeeNames: owns the ENSv2 registries that hold real `<label>.wallet.` and `<host>.vault.` subnames. */
const PAYEE_NAMES = (process.env.NEXT_PUBLIC_PAYEE_NAMES || undefined) as Address | undefined;
const namesAbi = parseAbi(["function vaultRegistry() view returns (address)", "function walletRegistry() view returns (address)"]);
const ROLE_SET_RESOLVER = 1n << 24n;
const ROLE_SET_SUBREGISTRY = 1n << 20n;
const ADMIN = (role: bigint) => role << 128n;
// Every role, in EnhancedAccessControl's one-nybble-per-role layout (32 roles + their admin roles).
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
// On payee.eth itself only resolver and subregistry matter; transfer and renewal stay as they are.
const PARENT_LOCK = ROLE_SET_RESOLVER | ROLE_SET_SUBREGISTRY | ADMIN(ROLE_SET_RESOLVER) | ADMIN(ROLE_SET_SUBREGISTRY);

const registryAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
  "function hasRoles(uint256 anyId, uint256 roleBitmap, address account) view returns (bool)",
  "function setResolver(uint256 anyId, address resolver)",
  "function setSubregistry(uint256 anyId, address registry)",
  "function getResource(uint256 anyId) view returns (uint256)",
  "function roles(uint256 resource, address account) view returns (uint256)",
  "function revokeRoles(uint256 anyId, uint256 roleBitmap, address account) returns (bool)",
  "function revokeRootRoles(uint256 roleBitmap, address account) returns (bool)",
]);

/** RES-5: what the owner gives up, in the order it's sent. */
type LockStep = { key: string; what: string; registry: "eth" | "sub"; id?: string; bitmap: bigint };
const LOCK_STEPS: LockStep[] = [
  { key: "vault", what: "every role on vault." + PARENT_LABEL + ".eth (resolver, subregistry, unregister, …)", registry: "sub", id: "vault", bitmap: ALL_ROLES },
  { key: "wallet", what: "every role on wallet." + PARENT_LABEL + ".eth", registry: "sub", id: "wallet", bitmap: ALL_ROLES },
  { key: "root", what: "every registry-wide role on " + PARENT_LABEL + ".eth's subregistry, including upgrade and registering new subnames", registry: "sub", bitmap: ALL_ROLES },
  { key: "parent", what: "resolver and subregistry roles on " + PARENT_LABEL + ".eth (transfer and renewal unchanged)", registry: "eth", id: PARENT_LABEL, bitmap: PARENT_LOCK },
];

type Branch = { label: string; want?: Address; what: string; names: "vaultRegistry" | "walletRegistry" };
const BRANCHES: Branch[] = [
  { label: "wallet", want: WALLET_RESOLVER, what: "PayeeWalletResolver (passkey wallets)", names: "walletRegistry" },
  { label: "vault", want: VAULT_RESOLVER, what: "PayeeVaultResolver (domain vaults): set NEXT_PUBLIC_VAULT_RESOLVER", names: "vaultRegistry" },
];

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export function EnsSetup() {
  const [sub, setSub] = useState<Address | null>(null);
  const [held, setHeld] = useState<{ account: Address; steps: Record<string, bigint> } | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [current, setCurrent] = useState<Record<string, Address>>({});
  const [currentSub, setCurrentSub] = useState<Record<string, Address>>({});
  const [wantSub, setWantSub] = useState<Record<string, Address>>({});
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
      const subs = await Promise.all(
        BRANCHES.map(async (b) => [b.label, await publicClient.readContract({ address: s, abi: registryAbi, functionName: "getSubregistry", args: [b.label] })] as const),
      );
      setCurrentSub(Object.fromEntries(subs));
      if (PAYEE_NAMES) {
        const want = await Promise.all(
          BRANCHES.map(async (b) => [b.label, await publicClient.readContract({ address: PAYEE_NAMES, abi: namesAbi, functionName: b.names })] as const),
        );
        setWantSub(Object.fromEntries(want));
      }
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

  const connect = async () => {
    if (!window.ethereum) throw new Error("No browser wallet found. Open this page in a browser with MetaMask.");
    const wallet = createWalletClient({ chain, transport: custom(window.ethereum) });
    const [account] = await wallet.requestAddresses();
    if ((await wallet.getChainId()) !== chain.id) await wallet.switchChain({ id: chain.id });
    return { wallet, account };
  };

  const rolesHeld = async (account: Address) => {
    if (!sub) return {};
    const entries = await Promise.all(
      LOCK_STEPS.map(async (st) => {
        const address = st.registry === "eth" ? ETH_REGISTRY : sub;
        const resource = st.id
          ? await publicClient.readContract({ address, abi: registryAbi, functionName: "getResource", args: [BigInt(keccak256(toHex(st.id)))] })
          : 0n;
        const r = await publicClient.readContract({ address, abi: registryAbi, functionName: "roles", args: [resource, account] });
        return [st.key, r & st.bitmap] as const;
      }),
    );
    return Object.fromEntries(entries);
  };

  const checkRoles = async () => {
    try {
      setStatus({ kind: "busy", text: "Connect the wallet that owns " + PARENT_LABEL + ".eth…" });
      const { account } = await connect();
      setHeld({ account, steps: await rolesHeld(account) });
      setStatus({ kind: "idle" });
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };

  const lock = async () => {
    if (!sub || !held) return;
    try {
      const { wallet, account } = await connect();
      if (account.toLowerCase() !== held.account.toLowerCase()) throw new Error("Switch back to " + held.account + ".");
      for (const st of LOCK_STEPS) {
        const current = (await rolesHeld(account))[st.key] ?? 0n;
        if (current === 0n) continue;
        setStatus({ kind: "busy", text: `Confirm in your wallet: give up ${st.what}` });
        const address = st.registry === "eth" ? ETH_REGISTRY : sub;
        const hash = st.id
          ? await wallet.writeContract({ account, address, abi: registryAbi, functionName: "revokeRoles", args: [BigInt(keccak256(toHex(st.id))), current, account] })
          : await wallet.writeContract({ account, address, abi: registryAbi, functionName: "revokeRootRoles", args: [current, account] });
        setStatus({ kind: "busy", text: "Waiting for confirmation…" });
        await publicClient.waitForTransactionReceipt({ hash });
      }
      setHeld({ account, steps: await rolesHeld(account) });
      setStatus({ kind: "ok", text: `${PARENT_LABEL}.eth is locked. No one can repoint vault. or wallet. again.` });
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };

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
      let hash: `0x${string}` | undefined;
      if (!same(current[b.label], b.want)) {
        setStatus({ kind: "busy", text: `Confirm in your wallet: point ${b.label}.${PARENT_LABEL}.eth at ${b.want}` });
        hash = await wallet.writeContract({ account, address: sub, abi: registryAbi, functionName: "setResolver", args: [id, b.want] });
        setStatus({ kind: "busy", text: "Waiting for confirmation…" });
        await publicClient.waitForTransactionReceipt({ hash });
      }
      const registry = wantSub[b.label];
      if (registry && !same(currentSub[b.label], registry)) {
        setStatus({ kind: "busy", text: `Confirm in your wallet: give ${b.label}.${PARENT_LABEL}.eth its subname registry ${registry}` });
        hash = await wallet.writeContract({ account, address: sub, abi: registryAbi, functionName: "setSubregistry", args: [id, registry] });
        setStatus({ kind: "busy", text: "Waiting for confirmation…" });
        await publicClient.waitForTransactionReceipt({ hash });
      }
      setStatus({ kind: "ok", text: `${b.label}.${PARENT_LABEL}.eth now uses the Payee resolver and subname registry.`, hash });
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
            <thead><tr><th>Name</th><th>Resolver now</th><th>Should be</th><th>Subnames registry</th><th>Status</th><th /></tr></thead>
            <tbody>
              {BRANCHES.map((b) => {
                const now = current[b.label];
                const subOk = !wantSub[b.label] || same(currentSub[b.label], wantSub[b.label]);
                const ok = same(now, b.want) && subOk;
                return (
                  <tr key={b.label}>
                    <td><b>{b.label}.{PARENT_LABEL}.eth</b></td>
                    <td>{now ? <AddressLink address={now} /> : "…"}</td>
                    <td>{b.want ? <AddressLink address={b.want} /> : <span className="app-fine">{b.what}</span>}</td>
                    <td>
                      {wantSub[b.label] ? <AddressLink address={wantSub[b.label]} /> : <span className="app-fine">set NEXT_PUBLIC_PAYEE_NAMES</span>}
                      {wantSub[b.label] && !subOk && <span className="app-fine"> (now {currentSub[b.label] && currentSub[b.label] !== zeroAddress ? short(currentSub[b.label]) : "none"})</span>}
                    </td>
                    <td>{ok ? <span className="app-pill is-ok">SET</span> : <span className="app-pill is-warn">{b.want ? "NOT SET" : "NOT DEPLOYED"}</span>}</td>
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
      {sub && sub !== zeroAddress && (
        <Lock
          branchesSet={BRANCHES.every((b) => same(current[b.label], b.want) && (!wantSub[b.label] || same(currentSub[b.label], wantSub[b.label])))}
          held={held}
          understood={understood}
          busy={status.kind === "busy"}
          onUnderstood={setUnderstood}
          onCheck={checkRoles}
          onLock={lock}
        />
      )}
      <StatusLine status={status} />
    </Panel>
  );
}

const same = (a?: string, b?: string) => !!(a && b && a.toLowerCase() === b.toLowerCase());

function Lock({
  branchesSet,
  held,
  understood,
  busy,
  onUnderstood,
  onCheck,
  onLock,
}: {
  branchesSet: boolean;
  held: { account: Address; steps: Record<string, bigint> } | null;
  understood: boolean;
  busy: boolean;
  onUnderstood: (v: boolean) => void;
  onCheck: () => void;
  onLock: () => void;
}) {
  const remaining = held ? LOCK_STEPS.filter((st) => (held.steps[st.key] ?? 0n) !== 0n) : [];
  return (
    <div className="app-lock">
      <h3>Lock the names (RES-5)</h3>
      <p className="app-fine">
        Until this is done, the {PARENT_LABEL}.eth owner can repoint vault. or wallet., or upgrade the subregistry. Locking gives those powers
        up for good: it can&rsquo;t be undone, and new subnames of {PARENT_LABEL}.eth can no longer be created. Do it after both resolvers are set
        and tested.
      </p>
      {held && (
        <ul className="app-lock-list">
          {LOCK_STEPS.map((st) => {
            const left = (held.steps[st.key] ?? 0n) !== 0n;
            return (
              <li key={st.key}>
                <span className={`app-pill ${left ? "is-warn" : "is-ok"}`}>{left ? "HELD" : "GIVEN UP"}</span> {st.what}
              </li>
            );
          })}
        </ul>
      )}
      {!held ? (
        <button type="button" className="button app-secondary" onClick={onCheck} disabled={busy}>Check owner roles</button>
      ) : remaining.length === 0 ? (
        <p className="app-fine">Nothing left to give up for {short(held.account)}.</p>
      ) : (
        <>
          <label className="app-check">
            <input type="checkbox" checked={understood} onChange={(e) => onUnderstood(e.target.checked)} disabled={!branchesSet} />
            <span>{branchesSet ? "I understand this is permanent." : "Set both branches (resolver and subname registry) first."}</span>
          </label>
          <button type="button" className="button app-danger" onClick={onLock} disabled={busy || !branchesSet || !understood}>
            Lock with owner wallet ({remaining.length} {remaining.length === 1 ? "transaction" : "transactions"})
          </button>
        </>
      )}
    </div>
  );
}
