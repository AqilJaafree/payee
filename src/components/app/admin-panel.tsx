// SPDX-License-Identifier: MIT
"use client";

import { useCallback, useEffect, useState } from "react";
import { type Address } from "viem";
import { accountAbi, factoryAbi } from "@/lib/wallet/abi";
import { accountFactory, chain, publicClient, rpcUrl } from "@/lib/wallet/chain";
import { activity, listWallets, type ActivityItem, type WalletRecord } from "@/lib/wallet/events";
import { keyFingerprint } from "@/lib/wallet/passkey";
import { EnsSetup } from "./ens-setup";
import { AddressLink, Panel, Stat, TxLink, eth, formatWait, short } from "./ui";
import { useListControls } from "./list-controls";

type Row = WalletRecord & { balance: bigint; guardians: readonly Address[]; threshold: number; guardianNames: (string | null)[]; pendingAt: bigint; nonce: bigint };
type Overview = {
  block: bigint;
  implementation: Address;
  delay: bigint;
  count: bigint;
  rows: Row[];
  recoveries: ActivityItem[];
  relayer: { configured: boolean; address?: Address; balance?: string };
};

/**
 * Operator view. Read-only by design: the contracts have no admin, so there is nothing to freeze,
 * move or reassign. This page shows what's happening and whether the relayer can keep paying gas.
 */
export function AdminPanel() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  const load = useCallback(async () => {
    if (!accountFactory) return;
    try {
      const [block, implementation, count, wallets, relayer] = await Promise.all([
        publicClient.getBlockNumber(),
        publicClient.readContract({ address: accountFactory, abi: factoryAbi, functionName: "implementation" }),
        publicClient.readContract({ address: accountFactory, abi: factoryAbi, functionName: "accountCount" }),
        listWallets(),
        fetch("/api/relay").then((r) => r.json()).catch(() => ({ configured: false })),
      ]);
      const delay = await publicClient.readContract({ address: implementation, abi: accountAbi, functionName: "recoveryDelay" });
      const labelOf = new Map(wallets.map((w) => [w.account.toLowerCase(), w.label]));
      const rows = await Promise.all(
        wallets.map(async (w) => {
          const [balance, guardians, threshold, pending, nonce] = await Promise.all([
            publicClient.getBalance({ address: w.account }),
            publicClient.readContract({ address: w.account, abi: accountAbi, functionName: "guardians" }),
            publicClient.readContract({ address: w.account, abi: accountAbi, functionName: "threshold" }),
            publicClient.readContract({ address: w.account, abi: accountAbi, functionName: "pendingRecovery" }),
            publicClient.readContract({ address: w.account, abi: accountAbi, functionName: "nonce" }),
          ]);
          return { ...w, balance, guardians, threshold: Number(threshold), guardianNames: guardians.map((g) => labelOf.get(g.toLowerCase()) ?? null), pendingAt: pending.executeAfter, nonce };
        }),
      );
      const events = await activity(wallets.map((w) => w.account));
      setData({
        block,
        implementation,
        delay,
        count,
        rows: rows.reverse(),
        recoveries: events.filter((e) => e.name.startsWith("Recover")),
        relayer,
      });
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load and polling from the chain
    load();
    const poll = setInterval(load, 15_000);
    const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  if (!accountFactory)
    return <Panel title="Wallets aren't live on this network yet" tag="SETUP"><p>Set <code>NEXT_PUBLIC_ACCOUNT_FACTORY</code>.</p></Panel>;

  const rows = data?.rows ?? [];
  const guarded = rows.filter((r) => r.guardians.length > 0).length;
  const pending = rows.filter((r) => r.pendingAt > 0n);
  const labelOf = new Map(rows.map((r) => [r.account.toLowerCase(), r.label]));
  const relayerEth = data?.relayer.balance ? BigInt(data.relayer.balance) : null;
  const relayerLow = relayerEth !== null && relayerEth < 10n ** 16n;

  return (
    <div className="app-dash">
      <div className="app-dash-head">
        <div>
          <p className="app-kicker"><span className="status-light" /> OPERATIONS · READ-ONLY</p>
          <h1 className="app-name-title">Admin</h1>
          <p className="app-fine">The contracts have no admin keys. Nothing here can freeze, move or reassign a wallet. The only write is the one-time ENS setup, signed by the name owner&rsquo;s own wallet.</p>
        </div>
        <button type="button" className="button app-secondary" onClick={load}>Refresh</button>
      </div>
      {error && <p className="app-status is-error">{error}</p>}

      <div className="app-stats">
        <Stat label="Wallets" value={data ? String(data.count) : "…"} glyph={{ kind: "names", count: Number(data?.count ?? 0) }} />
        <Stat label="With a guardian" value={data ? `${guarded} / ${rows.length}` : "…"} tone={data && rows.length && guarded < rows.length ? "warn" : undefined} glyph={{ kind: "pair", linked: guarded > 0 }} />
        <Stat label="Recoveries pending" value={data ? String(pending.length) : "…"} tone={pending.length ? "warn" : undefined} glyph={{ kind: "handoff", step: pending.length ? 1 : 0 }} />
        <Stat label="Relayer gas" value={relayerEth === null ? (data?.relayer.configured === false ? "OFF" : "…") : `${eth(relayerEth)} ETH`} tone={relayerLow || data?.relayer.configured === false ? "bad" : undefined} glyph={{ kind: "fuel", level: relayerEth === null ? 0 : Math.min(1, Number(relayerEth) / 2e17), low: relayerLow }} />
      </div>

      <div className="app-grid">
        <Panel title="Network" tag={chain.name.toUpperCase()} glyph={{ kind: "signal" }}>
          <dl className="app-kv">
            <div><dt>Chain ID</dt><dd>{chain.id}</dd></div>
            <div><dt>Block</dt><dd>{data ? data.block.toLocaleString() : "…"}</dd></div>
            <div><dt>RPC</dt><dd><code>{rpcUrl.replace(/^https?:\/\//, "").slice(0, 40)}</code></dd></div>
          </dl>
        </Panel>
        <Panel title="Contracts" tag="IMMUTABLE" glyph={{ kind: "lock" }}>
          <dl className="app-kv">
            <div><dt>Factory</dt><dd><AddressLink address={accountFactory} /></dd></div>
            <div><dt>Implementation</dt><dd>{data ? <AddressLink address={data.implementation} /> : "…"}</dd></div>
            <div><dt>Recovery wait</dt><dd>{data ? formatWait(Number(data.delay)) : "…"}</dd></div>
          </dl>
        </Panel>
        <Panel title="Relayer" tag={data?.relayer.configured ? "ON" : "OFF"} glyph={{ kind: "ripple" }}>
          {data?.relayer.configured ? (
            <dl className="app-kv">
              <div><dt>Address</dt><dd><AddressLink address={data.relayer.address!} /></dd></div>
              <div><dt>Balance</dt><dd className={relayerLow ? "app-warn-text" : ""}>{relayerEth !== null ? `${eth(relayerEth)} ETH` : "…"}{relayerLow && " · top up"}</dd></div>
            </dl>
          ) : (
            <p className="app-warn-text">Set <code>RELAYER_PRIVATE_KEY</code> on the server. Without it, no one can create or use a wallet from this app.</p>
          )}
          <p className="app-fine">Pays gas only. It can&rsquo;t sign for any wallet.</p>
        </Panel>

        <Panel title="Wallets" tag={`${rows.length}`} className="app-wide">
          {rows.length === 0 ? (
            <p className="app-fine">No wallets yet.</p>
          ) : (
            <WalletTable rows={rows} now={now} />
          )}
        </Panel>

        <EnsSetup />

        <Panel title="Recovery log" tag={`${data?.recoveries.length ?? 0}`} className="app-wide">
          {!data?.recoveries.length ? (
            <p className="app-fine">No recoveries yet.</p>
          ) : (
            <RecoveryList recoveries={data.recoveries} labelOf={labelOf} />
          )}
        </Panel>
      </div>
    </div>
  );
}


function WalletTable({ rows, now }: { rows: Row[]; now: number }) {
  const { visible, controls, pager } = useListControls(rows, {
    text: (r) => `${r.label} ${r.account} ${r.guardians.join(" ")} ${r.guardianNames.join(" ")}`,
    filters: [
      { label: "Guarded", test: (r) => r.guardians.length > 0 },
      { label: "No guardian", test: (r) => r.guardians.length === 0 },
      { label: "Several guardians", test: (r) => r.guardians.length > 1 },
      { label: "Recovering", test: (r) => r.pendingAt > 0n },
      { label: "Funded", test: (r) => r.balance > 0n },
    ],
    sorts: [
      { label: "Newest", compare: (a, b) => (a.block === b.block ? 0 : a.block < b.block ? 1 : -1) },
      { label: "Oldest", compare: (a, b) => (a.block === b.block ? 0 : a.block < b.block ? -1 : 1) },
      { label: "Name A–Z", compare: (a, b) => a.label.localeCompare(b.label) },
      { label: "Balance", compare: (a, b) => (a.balance === b.balance ? 0 : a.balance < b.balance ? 1 : -1) },
      { label: "Most txs", compare: (a, b) => (a.nonce === b.nonce ? 0 : a.nonce < b.nonce ? 1 : -1) },
    ],
  });
  return (
    <>
      {controls}
      <div className="app-table-wrap">
        <table className="app-table">
          <thead>
            <tr><th>Name</th><th>Address</th><th>Balance</th><th>Txs</th><th>Guardians</th><th>Status</th><th>Passkey</th></tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.account}>
                <td><b>{r.label}</b></td>
                <td><AddressLink address={r.account} /></td>
                <td>{eth(r.balance)}</td>
                <td>{String(r.nonce)}</td>
                <td>
                        {r.guardians.length === 0 ? (
                          <span className="app-warn-text">none</span>
                        ) : (
                          <span className="app-guardian-cell">
                            <b>{r.threshold} of {r.guardians.length}</b>
                            {r.guardians.map((g, i) => <AddressLink key={g} address={g} name={r.guardianNames[i]} />)}
                          </span>
                        )}
                      </td>
                <td>
                  {r.pendingAt > 0n ? (
                    <span className="app-pill is-warn">RECOVERY · {formatWait(Number(r.pendingAt) - now)}</span>
                  ) : (
                    <span className="app-pill is-ok">OK</span>
                  )}
                </td>
                <td><code>{keyFingerprint(r.x)}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pager}
    </>
  );
}

function RecoveryList({ recoveries, labelOf }: { recoveries: ActivityItem[]; labelOf: Map<string, string> }) {
  const order = (a: ActivityItem, b: ActivityItem) => (a.block === b.block ? 0 : a.block < b.block ? -1 : 1);
  const { visible, controls, pager } = useListControls(recoveries, {
    text: (e) => `${e.name} ${labelOf.get(e.account.toLowerCase()) ?? ""} ${e.account} ${e.tx}`,
    filters: [
      { label: "Started", test: (e) => e.name === "RecoveryStarted" },
      { label: "Approved", test: (e) => e.name === "RecoveryApproved" },
      { label: "Cancelled", test: (e) => e.name === "RecoveryCancelled" },
      { label: "Recovered", test: (e) => e.name === "Recovered" },
    ],
    sorts: [
      { label: "Newest", compare: (a, b) => order(b, a) },
      { label: "Oldest", compare: order },
      { label: "Wallet A–Z", compare: (a, b) => (labelOf.get(a.account.toLowerCase()) ?? a.account).localeCompare(labelOf.get(b.account.toLowerCase()) ?? b.account) },
    ],
  });
  return (
    <>
      {controls}
      <ol className="app-events">
        {visible.map((e, i) => (
          <li key={`${e.tx}-${e.name}-${i}`}>
            <span className={`app-ev ev-${e.name}`}>{e.name.replace("Recovery", "RECOVERY ").toUpperCase()}</span>
            <span className="app-ev-detail">{labelOf.get(e.account.toLowerCase()) ?? short(e.account)} · block {e.block.toString()}</span>
            <TxLink hash={e.tx} />
          </li>
        ))}
      </ol>
      {pager}
    </>
  );
}
