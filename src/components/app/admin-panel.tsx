// SPDX-License-Identifier: MIT
"use client";

import { useCallback, useEffect, useState } from "react";
import { zeroAddress, type Address } from "viem";
import { accountAbi, factoryAbi } from "@/lib/wallet/abi";
import { accountFactory, chain, publicClient, rpcUrl } from "@/lib/wallet/chain";
import { activity, listWallets, type ActivityItem, type WalletRecord } from "@/lib/wallet/events";
import { keyFingerprint } from "@/lib/wallet/passkey";
import { EnsSetup } from "./ens-setup";
import { AddressLink, Panel, TxLink, eth, formatWait, short } from "./ui";

type Row = WalletRecord & { balance: bigint; guardian: Address; guardianName: string | null; pendingAt: bigint; nonce: bigint };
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
          const [balance, guardian, pending, nonce] = await Promise.all([
            publicClient.getBalance({ address: w.account }),
            publicClient.readContract({ address: w.account, abi: accountAbi, functionName: "guardian" }),
            publicClient.readContract({ address: w.account, abi: accountAbi, functionName: "pendingRecovery" }),
            publicClient.readContract({ address: w.account, abi: accountAbi, functionName: "nonce" }),
          ]);
          return { ...w, balance, guardian, guardianName: labelOf.get(guardian.toLowerCase()) ?? null, pendingAt: pending.executeAfter, nonce };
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
  const guarded = rows.filter((r) => r.guardian !== zeroAddress).length;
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
        <Stat label="Wallets" value={data ? String(data.count) : "…"} />
        <Stat label="With a guardian" value={data ? `${guarded} / ${rows.length}` : "…"} tone={data && rows.length && guarded < rows.length ? "warn" : undefined} />
        <Stat label="Recoveries pending" value={data ? String(pending.length) : "…"} tone={pending.length ? "warn" : undefined} />
        <Stat label="Relayer gas" value={relayerEth === null ? (data?.relayer.configured === false ? "OFF" : "…") : `${eth(relayerEth)} ETH`} tone={relayerLow || data?.relayer.configured === false ? "bad" : undefined} />
      </div>

      <div className="app-grid">
        <Panel title="Network" tag={chain.name.toUpperCase()}>
          <dl className="app-kv">
            <div><dt>Chain ID</dt><dd>{chain.id}</dd></div>
            <div><dt>Block</dt><dd>{data ? data.block.toLocaleString() : "…"}</dd></div>
            <div><dt>RPC</dt><dd><code>{rpcUrl.replace(/^https?:\/\//, "").slice(0, 40)}</code></dd></div>
          </dl>
        </Panel>
        <Panel title="Contracts" tag="IMMUTABLE">
          <dl className="app-kv">
            <div><dt>Factory</dt><dd><AddressLink address={accountFactory} /></dd></div>
            <div><dt>Implementation</dt><dd>{data ? <AddressLink address={data.implementation} /> : "…"}</dd></div>
            <div><dt>Recovery wait</dt><dd>{data ? formatWait(Number(data.delay)) : "…"}</dd></div>
          </dl>
        </Panel>
        <Panel title="Relayer" tag={data?.relayer.configured ? "ON" : "OFF"}>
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
            <div className="app-table-wrap">
              <table className="app-table">
                <thead>
                  <tr><th>Name</th><th>Address</th><th>Balance</th><th>Txs</th><th>Guardian</th><th>Status</th><th>Passkey</th></tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.account}>
                      <td><b>{r.label}</b></td>
                      <td><AddressLink address={r.account} /></td>
                      <td>{eth(r.balance)}</td>
                      <td>{String(r.nonce)}</td>
                      <td>{r.guardian === zeroAddress ? <span className="app-warn-text">none</span> : <AddressLink address={r.guardian} name={r.guardianName} />}</td>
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
          )}
        </Panel>

        <EnsSetup />

        <Panel title="Recovery log" tag={`${data?.recoveries.length ?? 0}`} className="app-wide">
          {!data?.recoveries.length ? (
            <p className="app-fine">No recoveries yet.</p>
          ) : (
            <ol className="app-events">
              {data.recoveries.slice(0, 20).map((e) => (
                <li key={`${e.tx}-${e.name}`}>
                  <span className={`app-ev ev-${e.name}`}>{e.name.replace("Recovery", "RECOVERY ").toUpperCase()}</span>
                  <span className="app-ev-detail">{labelOf.get(e.account.toLowerCase()) ?? short(e.account)} · block {e.block.toString()}</span>
                  <TxLink hash={e.tx} />
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "warn" | "bad" }) {
  return (
    <div className={`app-stat${tone ? ` is-${tone}` : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
