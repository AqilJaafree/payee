// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BaseError, ContractFunctionRevertedError, encodeFunctionData, formatUnits, type Address, type Hex } from "viem";
import { addressUrl, chain, publicClient } from "@/lib/wallet/chain";
import { buyerAccount, treasuryAccount } from "@/lib/vault/config";
import { useVaultSigner, type VaultSigner } from "@/lib/vault/signer";
import { ACTION_TEXT, PENDING, TX_STATUS, accountAbi, accountRules, governanceRecords, governedAccount, type GovRecord, type Governed, type Rule } from "@/lib/blox/governance";
import { proofRuns, verdictIntact, type ProofRun } from "@/lib/blox/runs";
import { useListControls } from "./list-controls";
import { AddressLink, Empty, Panel, Stat, StatusLine, TxLink, formatWait, short, type Status } from "./ui";

/** BLX-7: the time-locked actions on Payee's two Bloxchain Accounts, with the owner's Approve / Cancel. */
const ACCOUNTS: { label: string; role: string; address: Address | undefined }[] = [
  { label: "Buyer Account", role: "The buyer agent pays hosts through PayeeRouter; anything above its routine limit waits here.", address: buyerAccount },
  { label: "Treasury Account", role: "Owns treasury.nizarsyahmi37.com's vault; payouts and withdrawals to a new address wait here.", address: treasuryAccount },
];
const POLL_MS = 20_000;

type Loaded = { g: Governed; records: GovRecord[] };

export function GovernanceApp() {
  const [data, setData] = useState<(Loaded | null)[] | null>(null);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0); // chain time − local time, in seconds
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const wallet = useVaultSigner(data?.map((d) => d?.g.owner) ?? []);

  const load = useCallback(async () => {
    try {
      const [block, ...rows] = await Promise.all([
        publicClient.getBlock(),
        ...ACCOUNTS.map(async (a) => {
          if (!a.address) return null;
          const g = await governedAccount(a.address);
          return g ? { g, records: await governanceRecords(g) } : null;
        }),
      ]);
      setOffset(Number(block.timestamp) - Math.floor(Date.now() / 1000));
      setData(rows as (Loaded | null)[]);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message.split("\n")[0] : String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);
  const chainNow = now + offset;

  const held = data?.flatMap((d) => d?.records.filter((r) => r.status === PENDING) ?? []) ?? [];
  const ready = held.filter((r) => chainNow >= Number(r.releaseTime)).length;

  return (
    <div className="app-dash">
      <p className="app-kicker">
        <span className="status-light" /> BLOXCHAIN · {chain.name.toUpperCase()} · EVERY {POLL_MS / 1000}S
      </p>
      <h1 className="app-name-title">What waits for an owner</h1>
      <p className="app-fine app-live-intro">
        Payee&rsquo;s two Bloxchain Accounts hold anything that could send money somewhere new for a time-lock. The owner approves it once
        the lock has passed, or cancels it at any time. Payee checks where a payment goes; the Account decides who may send it and when.
      </p>
      {error && <p className="app-status is-error">Couldn&rsquo;t read the chain: {error}</p>}

      <div className="app-stats">
        <Stat label="Held actions" value={data ? String(held.length) : "…"} tone={held.length ? "warn" : undefined} glyph={{ kind: "hourglass", active: held.length > 0 }} />
        <Stat label="Ready to approve" value={data ? String(ready) : "…"} glyph={{ kind: "clock", active: ready > 0 }} />
        <Stat label="Accounts" value={data ? String(data.filter(Boolean).length) : "…"} glyph={{ kind: "lock" }} />
        <Stat label="Chain time" value={data ? new Date(chainNow * 1000).toISOString().slice(11, 19) : "…"} glyph={{ kind: "ticker", seed: String(chainNow) }} />
      </div>

      <div className="app-grid app-grid-2">
        <ProofRunsPanel />
        {ACCOUNTS.map((a, i) => {
          const d = data?.[i];
          if (!a.address) return null;
          return (
            <AccountPanels key={a.address} label={a.label} role={a.role} address={a.address} loaded={d} now={chainNow} wallet={wallet} onDone={load} />
          );
        })}
      </div>
    </div>
  );
}

function AccountPanels({ label, role, address, loaded, now, wallet, onDone }: { label: string; role: string; address: Address; loaded: Loaded | null | undefined; now: number; wallet: VaultSigner; onDone: () => void }) {
  if (loaded === undefined) return <Panel title={label} className="app-wide"><p className="app-fine">Reading {short(address)}…</p></Panel>;
  if (loaded === null) return <Panel title={label} className="app-wide"><p className="app-fine">No Bloxchain Account at <AddressLink address={address} />.</p></Panel>;
  const { g, records } = loaded;
  const held = records.filter((r) => r.status === PENDING);
  const history = records.filter((r) => r.status !== PENDING);
  return (
    <>
      <Panel title={label} tag={`v${g.version} · LOCK ${formatWait(Number(g.timeLock)).toUpperCase()}`}>
        <p className="app-fine">{role}</p>
        <dl className="app-kv">
          <div><dt>Account</dt><dd><AddressLink address={g.account} /></dd></div>
          <div><dt>Owner</dt><dd><AddressLink address={g.owner} />{wallet.account?.toLowerCase() === g.owner.toLowerCase() && <span className="app-fine"> · you</span>}</dd></div>
          <div><dt>Recovery</dt><dd><AddressLink address={g.recovery} /></dd></div>
          <div><dt>Broadcaster</dt><dd>{g.broadcasters.map((b) => <AddressLink key={b} address={b} />)}</dd></div>
        </dl>
      </Panel>
      <Panel title="Held" tag={String(held.length)}>
        {!held.length ? (
          <Empty glyph={{ kind: "hourglass", active: false }}>Nothing is waiting for {short(g.owner)}.</Empty>
        ) : (
          <ul className="app-list">
            {held.map((r) => <HeldItem key={String(r.txId)} r={r} g={g} now={now} wallet={wallet} onDone={onDone} />)}
          </ul>
        )}
      </Panel>
      <RulesPanel label={label} g={g} />
      <Panel title={`${label} history`} tag={String(history.length)} className="app-wide">
        <HistoryTable history={history} />
        {addressUrl(g.account) && (
          <p className="app-fine">
            Each record&rsquo;s transaction is in the Account&rsquo;s{" "}
            <a href={addressUrl(g.account)} target="_blank" rel="noreferrer">Etherscan history ↗</a>.
          </p>
        )}
      </Panel>
    </>
  );
}

const usdc = (v: unknown) => `${formatUnits(v as bigint, 6)} USDC`;

function detail(r: GovRecord) {
  const a = r.args;
  if (!a) return "";
  if ("payTo" in a) return `${usdc(a.amount)} to ${a.host} (${short(a.payTo as string)})`;
  if ("host" in a) return `${a.host}${"guardian" in a ? ` · guardian ${short(a.guardian as string)}` : ""}`;
  if ("limit" in a) return `${usdc(a.limit)} per payment`;
  if ("to" in a && "token" in a) return `${usdc(a.amount)} to ${short(a.to as string)}`;
  if ("to" in a) return `${usdc(a.amount)} to ${short(a.to as string)}`;
  if ("spender" in a) return `${usdc(a.amount)} for ${short(a.spender as string)}`;
  if ("agentId" in a) return `agent ${a.agentId}`;
  if ("id" in a) return `withdrawal #${a.id}`;
  return "";
}

const revertText = (e: unknown) => {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return r.data.errorName === "BeforeReleaseTime" ? "The time-lock hasn't passed yet." : r.data.errorName === "NoPermission" ? "Only the Account's owner can do this." : r.data.errorName;
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
};

function HeldItem({ r, g, now, wallet, onDone }: { r: GovRecord; g: Governed; now: number; wallet: VaultSigner; onDone: () => void }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const left = Number(r.releaseTime) - now;
  const isOwner = wallet.account?.toLowerCase() === g.owner.toLowerCase();
  const act = async (fn: "approveTimeLockExecution" | "cancelTimeLockExecution") => {
    const label = fn === "approveTimeLockExecution" ? `approve #${r.txId}` : `cancel #${r.txId}`;
    try {
      setStatus({ kind: "busy", text: `Confirm: ${label}` });
      const account = await wallet.connect();
      const args = { address: g.account, abi: accountAbi, functionName: fn, args: [r.txId] } as const;
      const { request } = await publicClient.simulateContract({ ...args, account });
      const hash: Hex = await wallet.send(g.account, encodeFunctionData(args), request as Record<string, unknown>);
      setStatus({ kind: "busy", text: "Waiting for confirmation…" });
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error("Transaction reverted");
      setStatus({ kind: "ok", text: `${label}: done.`, hash });
      onDone();
    } catch (e) {
      setStatus({ kind: "error", text: revertText(e) });
    }
  };
  const busy = status.kind === "busy";
  return (
    <li className="app-held">
      <div>
        <b>#{String(r.txId)} · {r.label}</b>
        <span className={`app-pill ${left > 0 ? "is-warn" : "is-ok"}`}>{left > 0 ? `${formatWait(left)} LEFT` : "READY"}</span>
      </div>
      {detail(r) && <p className="app-ev-detail">{detail(r)}</p>}
      {r.host && (
        <p className="app-fine">
          Payee: <Link href={`/vault?host=${encodeURIComponent(r.host.host)}`}>{r.host.host}</Link> is {r.host.status ? r.host.status.replace(/([A-Z])/g, " $1").toLowerCase() : "unknown"};{" "}
          {r.host.matches ? "the payment goes to its vault." : <strong>the payment does NOT go to its vault ({r.host.vault ? short(r.host.vault) : "unknown"}).</strong>}
        </p>
      )}
      <p className="app-fine">
        Requested by <AddressLink address={r.requester} /> · releases {new Date(Number(r.releaseTime) * 1000).toLocaleString()}
      </p>
      <div className="app-row">
        <button type="button" className="button" disabled={busy || left > 0 || !isOwner} onClick={() => act("approveTimeLockExecution")}>Approve</button>
        <button type="button" className="button app-secondary" disabled={busy || !isOwner} onClick={() => act("cancelTimeLockExecution")}>Cancel</button>
        {!isOwner && <span className="app-fine">Connect the owner, {short(g.owner)}, to decide.</span>}
      </div>
      <StatusLine status={status} />
    </li>
  );
}

const statusText = (r: GovRecord) => TX_STATUS[r.status] ?? `STATUS ${r.status}`;
const isPayment = (r: GovRecord) => !!r.args && ("payTo" in r.args || "to" in r.args);
const isConfig = (r: GovRecord) => / configuration batch$/.test(r.label);

function HistoryTable({ history }: { history: GovRecord[] }) {
  const { visible, controls, pager } = useListControls(history, {
    text: (r) => `#${r.txId} ${r.label} ${detail(r)} ${r.requester} ${r.target} ${statusText(r)}`,
    filters: [
      { label: "Completed", test: (r) => r.status === 5 },
      { label: "Failed", test: (r) => r.status === 6 },
      { label: "Cancelled", test: (r) => r.status === 4 },
      { label: "Payments", test: isPayment },
      { label: "Settings", test: (r) => !isPayment(r) && !isConfig(r) },
      { label: "Configuration", test: isConfig },
    ],
    sorts: [
      { label: "Newest", compare: (a, b) => (a.txId < b.txId ? 1 : -1) },
      { label: "Oldest", compare: (a, b) => (a.txId < b.txId ? -1 : 1) },
      { label: "Action", compare: (a, b) => a.label.localeCompare(b.label) || (a.txId < b.txId ? 1 : -1) },
      { label: "Status", compare: (a, b) => statusText(a).localeCompare(statusText(b)) || (a.txId < b.txId ? 1 : -1) },
    ],
  });
  return (
    <>
      {controls}
      <div className="app-table-wrap">
        <table className="app-table">
          <thead>
            <tr><th>#</th><th>Action</th><th>Detail</th><th>Requested by</th><th>Target</th><th>Status</th></tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={String(r.txId)}>
                <td>{String(r.txId)}</td>
                <td>{r.label}</td>
                <td className="app-ev-detail">{detail(r) || "—"}</td>
                <td><AddressLink address={r.requester} /></td>
                <td><AddressLink address={r.target} /></td>
                <td><span className={`app-pill${r.status === 5 ? " is-ok" : r.status === 4 || r.status === 6 ? " is-warn" : ""}`}>{statusText(r)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pager}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Rules: what each role may do, and on which contract (read live from the Account)

function RulesPanel({ label, g }: { label: string; g: Governed }) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    accountRules(g)
      .then((r) => live && setRules(r))
      .catch((e) => live && setError(e instanceof Error ? e.message.split("\n")[0] : String(e)));
    return () => {
      live = false;
    };
    // The rules change only through the owner's batches: read them once per Account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.account]);
  return (
    <Panel title={`${label} rules`} tag={rules ? `${rules.length} FUNCTIONS` : "…"} className="app-wide">
      <p className="app-fine">
        Read from the Account just now. A call runs only if its function is registered, the caller&rsquo;s role holds the action, and the
        contract it targets is on that function&rsquo;s list. Bloxchain&rsquo;s own administration functions are left out.
      </p>
      {error ? (
        <p className="app-status is-error">Couldn&rsquo;t read the rules: {error}</p>
      ) : !rules ? (
        <p className="app-fine">Reading the rules…</p>
      ) : (
        <RulesTable rules={rules} />
      )}
    </Panel>
  );
}

const blocked = (r: Rule) => r.targets.length === 0;

function RulesTable({ rules }: { rules: Rule[] }) {
  const { visible, controls, pager } = useListControls(rules, {
    text: (r) => `${r.label} ${r.signature} ${r.targets.join(" ")} ${r.grants.map((x) => `${x.role} ${x.actions.map((a) => ACTION_TEXT[a]).join(" ")}`).join(" ")}`,
    filters: [
      { label: "Payee functions", test: (r) => !r.builtIn },
      { label: "Built in", test: (r) => r.builtIn },
      { label: "Callable", test: (r) => !blocked(r) },
      { label: "Blocked", test: blocked },
      { label: "Held path", test: (r) => r.grants.some((x) => x.actions.includes(0)) },
    ],
    sorts: [
      { label: "Function", compare: (a, b) => a.label.localeCompare(b.label) },
      { label: "Blocked first", compare: (a, b) => Number(blocked(b)) - Number(blocked(a)) || a.label.localeCompare(b.label) },
      { label: "Most roles", compare: (a, b) => b.grants.length - a.grants.length || a.label.localeCompare(b.label) },
    ],
  });
  return (
    <>
      {controls}
      <div className="app-table-wrap">
        <table className="app-table app-rules">
          <thead>
            <tr><th>Function</th><th>Allowed on</th><th>Who may do what</th></tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.selector}>
                <td>
                  <b>{r.label}</b>
                  <br />
                  <code className="app-fine">{r.signature}</code>
                  {r.builtIn && <span className="app-fine"> · built in</span>}
                </td>
                <td>
                  {blocked(r) ? (
                    <span className="app-pill is-warn" title="The guard allows this function on no contract, so no role can call it.">NO CONTRACT: BLOCKED</span>
                  ) : (
                    r.targets.map((t) => <div key={t}><AddressLink address={t} /></div>)
                  )}
                </td>
                <td>
                  {r.grants.length === 0 ? (
                    <span className="app-fine">no role</span>
                  ) : (
                    r.grants.map((x) => (
                      <div key={x.role} className="app-rule-grant">
                        <b>{x.role}</b>
                        {x.wallets.map((w) => <AddressLink key={w} address={w} />)}
                        <span className="app-fine">{x.actions.map((a) => ACTION_TEXT[a]).join(" · ")}</span>
                      </div>
                    ))
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pager}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Proof runs: the recorded Sepolia flows, re-read on chain

type Onchain = { block: bigint; ok: boolean } | null;
const RUNS = proofRuns();
const kindOf = (r: ProofRun) => (/^R|^H2/.test(r.id) ? "Refused" : /^H|^S1/.test(r.id) ? "Held" : "Allowed");

function ProofRunsPanel() {
  const [chainState, setChainState] = useState<Record<string, Onchain>>({});
  useEffect(() => {
    let live = true;
    Promise.all(
      RUNS.map((r) =>
        publicClient
          .getTransactionReceipt({ hash: r.tx })
          .then((rc) => [r.tx, { block: rc.blockNumber, ok: rc.status === "success" }] as const)
          .catch(() => [r.tx, null] as const),
      ),
    ).then((rows) => live && setChainState(Object.fromEntries(rows)));
    return () => {
      live = false;
    };
  }, []);
  const passed = RUNS.filter((r) => r.ok).length;
  const { visible, controls, pager } = useListControls(RUNS, {
    text: (r) => `${r.id} ${r.title} ${r.expected} ${r.got} ${r.account} ${kindOf(r)} ${r.tx}`,
    filters: [
      { label: "Buyer", test: (r) => r.account === "buyer" },
      { label: "Treasury", test: (r) => r.account === "treasury" },
      { label: "Allowed", test: (r) => kindOf(r) === "Allowed" },
      { label: "Refused", test: (r) => kindOf(r) === "Refused" },
      { label: "Held", test: (r) => kindOf(r) === "Held" },
      { label: "With verdict", test: (r) => !!r.verdict },
    ],
    sorts: [
      { label: "Flow", compare: (a, b) => RUNS.indexOf(a) - RUNS.indexOf(b) },
      { label: "Kind", compare: (a, b) => kindOf(a).localeCompare(kindOf(b)) || RUNS.indexOf(a) - RUNS.indexOf(b) },
      { label: "Account", compare: (a, b) => a.account.localeCompare(b.account) || RUNS.indexOf(a) - RUNS.indexOf(b) },
    ],
  });
  return (
    <Panel title="Proof runs" tag={`${passed} OF ${RUNS.length} AS EXPECTED`} className="app-wide">
      <p className="app-fine">
        Recorded on {chain.name} by <code>npm run blox:flows</code> and <code>npm run blox:treasury</code>. Each transaction is read
        back from the chain here, and each verdict&rsquo;s id is recomputed from its contents.
      </p>
      {controls}
      <div className="app-table-wrap">
        <table className="app-table app-runs">
          <thead>
            <tr><th>Flow</th><th>What was tried</th><th>Expected</th><th>Recorded</th><th>On chain</th><th>Verdict</th></tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const c = chainState[r.tx];
              return (
                <tr key={r.id}>
                  <td>
                    <b>{r.id}</b>
                    <br />
                    <span className="app-fine">{r.account} · {kindOf(r).toLowerCase()}</span>
                  </td>
                  <td>{r.title}</td>
                  <td className="app-fine">{r.expected}</td>
                  <td className="app-ev-detail">
                    <span className={`app-pill ${r.ok ? "is-ok" : "is-warn"}`}>{r.ok ? "AS EXPECTED" : "UNEXPECTED"}</span> {r.got}
                    {r.moved && <><br />{r.moved}</>}
                  </td>
                  <td>
                    <TxLink hash={r.tx} />
                    <br />
                    <span className="app-fine">{c === undefined ? "reading…" : c === null ? "not found" : `block ${c.block}${c.ok ? "" : " · reverted"}`}</span>
                    {r.more?.map((m) => (
                      <div key={m.tx} className="app-fine">{m.label}: <TxLink hash={m.tx} /></div>
                    ))}
                  </td>
                  <td>
                    {r.verdict ? (
                      <span className={`app-pill ${verdictIntact(r.verdict) ? "is-ok" : "is-warn"}`} title={r.verdict.id}>
                        {r.verdict.reason ?? r.verdict.result} · {verdictIntact(r.verdict) ? "ID OK" : "EDITED"}
                      </span>
                    ) : (
                      <span className="app-fine">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pager}
    </Panel>
  );
}
