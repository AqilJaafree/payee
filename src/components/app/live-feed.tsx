// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { formatUnits, zeroAddress, type Address, type Hex } from "viem";
import { REASON_TEXT } from "@payee/verify";
import { chain, publicClient, usdcAddress } from "@/lib/wallet/chain";
import { vaultsLive } from "@/lib/vault/config";
import {
  chainEvents,
  checkVerdict,
  eventsUrl,
  openChallenges,
  verdictEvents,
  type ChainEvent,
  type VerdictEvent,
} from "@/lib/vault/events";
import { AddressLink, Panel, TxLink, eth, formatWait, short } from "./ui";

type Data = {
  events: ChainEvent[];
  time: Map<bigint, number>;
  open: Awaited<ReturnType<typeof openChallenges>>;
  verdicts: VerdictEvent[];
  chainTime: number;
  readAt: number;
  verdictError: string | null;
};

const POLL_MS = 6000;

/** EVT-2: open challenges with countdowns, defences, withdrawals, and refusals linked to their verdicts. */
export function LiveFeed() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const [{ events, time }, block] = await Promise.all([chainEvents(), publicClient.getBlock()]);
        const open = await openChallenges(events);
        let verdicts: VerdictEvent[] = [];
        let verdictError: string | null = null;
        try {
          verdicts = await verdictEvents();
        } catch (e) {
          verdictError = (e as Error).message;
        }
        if (!stop) {
          setData({ events, time, open, verdicts, chainTime: Number(block.timestamp), readAt: Date.now(), verdictError });
          setError(null);
        }
      } catch (e) {
        if (!stop) setError((e as Error).message);
      }
    };
    load();
    const poll = window.setInterval(load, POLL_MS);
    const clock = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => {
      stop = true;
      window.clearInterval(poll);
      window.clearInterval(clock);
    };
  }, []);

  const now = data ? data.chainTime + Math.floor((Date.now() - data.readAt) / 1000) : 0;
  void tick;

  const hostOf = useMemo(() => {
    const byHash = new Map<string, string>();
    const byVault = new Map<string, string>();
    for (const e of data?.events ?? []) {
      if (e.type === "claimOpened" || e.type === "claimFinalized") byHash.set(e.hostHash, e.host);
    }
    for (const e of data?.events ?? []) {
      if (e.type === "claimFinalized" || e.type === "vaultDeployed") byVault.set(e.vault.toLowerCase(), byHash.get(e.hostHash) ?? short(e.hostHash, 8));
    }
    return { hash: (h: Hex) => byHash.get(h) ?? short(h, 8), vault: (v: Address) => byVault.get(v.toLowerCase()) ?? short(v) };
  }, [data?.events]);

  if (!vaultsLive) {
    return <p className="app-fine">Vaults aren&rsquo;t configured on this deployment (NEXT_PUBLIC_VAULT_FACTORY).</p>;
  }

  const refusals = data?.verdicts.filter((v) => v.result !== "pass").length ?? 0;
  const pendingWithdrawals = (data?.events ?? []).filter(
    (e) =>
      e.type === "withdrawRequested" &&
      !data!.events.some((x) => (x.type === "withdrawCancelled" || x.type === "withdrawExecuted") && x.vault === e.vault && x.id === e.id),
  ).length;

  return (
    <div className="app-dash">
      <p className="app-kicker">
        <span className="status-light" /> LIVE · {chain.name.toUpperCase()} · EVERY {POLL_MS / 1000}S
      </p>
      <h1 className="app-name-title">What Payee is doing</h1>
      <p className="app-fine app-live-intro">
        Claims, defences and withdrawals straight from the chain; verdicts and refusals as the demo buyers recorded them. Each verdict&rsquo;s
        id is its own hash: this page recomputes it.
      </p>
      {error && <p className="app-status is-error">Couldn&rsquo;t read the chain: {error}</p>}

      <div className="app-stats">
        <Stat label="Open challenges" value={data ? String(data.open.length) : "…"} tone={data?.open.length ? "warn" : undefined} />
        <Stat label="Refusals" value={data ? String(refusals) : "…"} />
        <Stat label="Pending withdrawals" value={data ? String(pendingWithdrawals) : "…"} />
        <Stat label="Chain time" value={data ? new Date(now * 1000).toISOString().slice(11, 19) : "…"} />
      </div>

      <div className="app-grid app-grid-2">
        <Panel title="Open challenges" tag={data ? String(data.open.length) : "…"} className="app-wide">
          {!data?.open.length ? (
            <p className="app-fine">No claim is in its window right now.</p>
          ) : (
            <ol className="app-events">
              {data.open.map((c) => {
                const left = c.end - now;
                return (
                  <li key={c.hostHash}>
                    <span className={`app-ev ${c.status === 3 ? "ev-RecoveryStarted" : ""}`}>{c.status === 3 ? "CHANGE PENDING" : "CLAIM PENDING"}</span>
                    <span className="app-ev-detail">
                      <Link href={`/vault?host=${encodeURIComponent(c.host)}`}>{c.host}</Link> · claimant <AddressLink address={c.challenger} />
                      {c.currentOwner !== zeroAddress && <> · owner <AddressLink address={c.currentOwner} /></>}
                    </span>
                    <span className={`app-pill ${left > 0 ? "is-warn" : "is-ok"}`}>{left > 0 ? `DEFEND WITHIN ${formatWait(left)}` : "WINDOW OVER · FINALISE"}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </Panel>

        <Panel title="Verdicts" tag={eventsUrl ? `${data?.verdicts.length ?? 0}` : "OFF"} className="app-wide">
          {!eventsUrl ? (
            <p className="app-fine">Set NEXT_PUBLIC_EVENTS_URL to the demo events server (services: npm run events) to see buyers&rsquo; verdicts.</p>
          ) : data?.verdictError ? (
            <p className="app-fine">The events server didn&rsquo;t answer ({data.verdictError}).</p>
          ) : !data?.verdicts.length ? (
            <p className="app-fine">No verdicts yet.</p>
          ) : (
            <ol className="app-events app-events-wide">
              {data.verdicts.slice(0, 40).map((v) => (
                <VerdictRow key={`${v.id}-${v.at}`} v={v} />
              ))}
            </ol>
          )}
        </Panel>

        <Panel title="On-chain activity" tag={data ? `${data.events.length}` : "…"} className="app-wide">
          {!data?.events.length ? (
            <p className="app-fine">Nothing yet in the blocks read.</p>
          ) : (
            <ol className="app-events">
              {data.events.slice(0, 60).map((e) => (
                <li key={`${e.tx}-${e.logIndex}`}>
                  <span className={`app-ev ev-${e.type}`}>{LABEL[e.type]}</span>
                  <span className="app-ev-detail">
                    {describe(e, hostOf)}
                    {data.time.get(e.block) ? ` · ${ago(now - data.time.get(e.block)!)}` : ` · block ${e.block}`}
                  </span>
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

function VerdictRow({ v }: { v: VerdictEvent }) {
  const [verified, setVerified] = useState<boolean | null>(null);
  useEffect(() => {
    let off = false;
    checkVerdict(v.id).then((ok) => !off && setVerified(ok)).catch(() => !off && setVerified(false));
    return () => {
      off = true;
    };
  }, [v.id]);
  const tone = v.result === "pass" ? "is-ok" : "is-warn";
  return (
    <li>
      <span className={`app-pill ${tone}`}>{v.result === "pass" ? "PAID" : v.result === "warn" ? "WARN" : "REFUSED"} · {v.reason}</span>
      <span className="app-ev-detail" title={REASON_TEXT[v.reason]}>
        {v.actor} → {v.host ?? "no host"}
        {v.payTo && v.result !== "pass" ? ` · asked to pay ${short(v.payTo)}` : ""}
        {v.expected ? ` · vault ${short(v.expected)}` : ""} · {v.at.slice(11, 19)}Z
      </span>
      <a href={`${eventsUrl}/verdicts/${v.id}.json`} target="_blank" rel="noreferrer">
        verdict {short(v.id, 8)} {verified === null ? "" : verified ? "· id ✓" : "· id ✗"} ↗
      </a>
    </li>
  );
}

const LABEL: Record<ChainEvent["type"], string> = {
  claimOpened: "CLAIM OPENED",
  claimDefended: "DEFENDED",
  claimFinalized: "CLAIM FINAL",
  claimLapsed: "CLAIM LAPSED",
  vaultDeployed: "VAULT DEPLOYED",
  withdrawRequested: "WITHDRAW REQUESTED",
  withdrawCancelled: "WITHDRAW CANCELLED",
  withdrawExecuted: "WITHDRAW EXECUTED",
  agentWalletApproved: "AGENT LINK",
};

function describe(e: ChainEvent, hostOf: { hash: (h: Hex) => string; vault: (v: Address) => string }) {
  switch (e.type) {
    case "claimOpened":
      return `${e.host} · by ${short(e.challenger)}${e.currentOwner !== zeroAddress ? ` against ${short(e.currentOwner)}` : ""}`;
    case "claimDefended":
      return `${hostOf.hash(e.hostHash)} · ${short(e.owner)} kept it; ${short(e.challenger)}'s claim cancelled`;
    case "claimFinalized":
      return `${e.host} · owner ${short(e.owner)}${e.previousOwner !== zeroAddress ? ` (was ${short(e.previousOwner)})` : ""}`;
    case "claimLapsed":
      return `${hostOf.hash(e.hostHash)} · ${short(e.challenger)}'s claim was never finalised`;
    case "vaultDeployed":
      return `${hostOf.hash(e.hostHash)} · ${short(e.vault)}`;
    case "withdrawRequested":
      return `${hostOf.vault(e.vault)} · #${e.id} ${amount(e.token, e.amount)} to ${short(e.to)}`;
    case "withdrawCancelled":
      return `${hostOf.vault(e.vault)} · #${e.id} by ${short(e.by)}`;
    case "withdrawExecuted":
      return `${hostOf.vault(e.vault)} · #${e.id}`;
    case "agentWalletApproved":
      return `${hostOf.vault(e.vault)} · agent ${e.agentId}`;
  }
}

function amount(token: Address, v: bigint) {
  if (token === zeroAddress) return `${eth(v)} ETH`;
  if (usdcAddress && token.toLowerCase() === usdcAddress.toLowerCase()) return `${formatUnits(v, 6)} USDC`;
  return `${v} of ${short(token)}`;
}

function ago(s: number) {
  return s < 5 ? "just now" : `${formatWait(Math.max(0, s))} ago`;
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
  return (
    <div className={`app-stat${tone ? ` is-${tone}` : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}
