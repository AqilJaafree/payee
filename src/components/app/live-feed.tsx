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
import { AddressLink, Empty, Panel, Stat, TxLink, eth, formatWait, short } from "./ui";
import { useListControls } from "./list-controls";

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
        <Stat label="Open challenges" value={data ? String(data.open.length) : "…"} tone={data?.open.length ? "warn" : undefined} glyph={{ kind: "hourglass", active: !!data?.open.length }} />
        <Stat label="Refusals" value={data ? String(refusals) : "…"} glyph={{ kind: "shield", hits: refusals }} />
        <Stat label="Pending withdrawals" value={data ? String(pendingWithdrawals) : "…"} glyph={{ kind: "clock", active: pendingWithdrawals > 0 }} />
        <Stat label="Chain time" value={data ? new Date(now * 1000).toISOString().slice(11, 19) : "…"} glyph={{ kind: "ticker", seed: String(data?.chainTime ?? "") }} />
      </div>

      <div className="app-grid app-grid-2">
        <Panel title="Open challenges" tag={data ? String(data.open.length) : "…"} className="app-wide">
          {!data?.open.length ? (
            <Empty glyph={{ kind: "hourglass", active: false }}>No claim is in its window right now. Claims and defences appear here with a countdown.</Empty>
          ) : (
            <OpenList open={data.open} now={now} />
          )}
        </Panel>

        <Panel title="Verdicts" tag={eventsUrl ? `${data?.verdicts.length ?? 0}` : "OFF"} className="app-wide">
          {!eventsUrl ? (
            <p className="app-fine">Set NEXT_PUBLIC_EVENTS_URL to the demo events server (services: npm run events) to see buyers&rsquo; verdicts.</p>
          ) : data?.verdictError ? (
            <p className="app-fine">The events server didn&rsquo;t answer ({data.verdictError}).</p>
          ) : !data?.verdicts.length ? (
            <Empty glyph={{ kind: "shield", hits: 0 }}>No verdicts yet. Every check a Payee buyer runs lands here.</Empty>
          ) : (
            <>
              <VerdictStrip verdicts={data.verdicts} />
              <VerdictList verdicts={data.verdicts} />
            </>
          )}
        </Panel>

        <Panel title="On-chain activity" tag={data ? `${data.events.length}` : "…"} className="app-wide">
          {!data?.events.length ? (
            <Empty glyph={{ kind: "ticker", seed: String(data?.chainTime ?? "") }}>Nothing yet in the blocks read. Claims, deploys and withdrawals show up as they land.</Empty>
          ) : (
            <EventList events={data.events} time={data.time} now={now} hostOf={hostOf} />
          )}
        </Panel>
      </div>
    </div>
  );
}

type HostOf = { hash: (h: Hex) => string; vault: (v: Address) => string };

function OpenList({ open, now }: { open: Data["open"]; now: number }) {
  const { visible, controls, pager } = useListControls(open, {
    text: (c) => `${c.host} ${c.challenger} ${c.currentOwner}`,
    filters: [
      { label: "Claims", test: (c) => c.status !== 3 },
      { label: "Changes", test: (c) => c.status === 3 },
      { label: "Defendable", test: (c) => c.end > now },
    ],
    sorts: [
      { label: "Ending soonest", compare: (a, b) => a.end - b.end },
      { label: "Ending latest", compare: (a, b) => b.end - a.end },
      { label: "Host A–Z", compare: (a, b) => a.host.localeCompare(b.host) },
    ],
  });
  return (
    <>
      {controls}
      <ol className="app-events">
        {visible.map((c) => {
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
      {pager}
    </>
  );
}

function VerdictList({ verdicts }: { verdicts: VerdictEvent[] }) {
  const { visible, controls, pager } = useListControls(verdicts, {
    text: (v) => `${v.result} ${v.reason} ${v.actor} ${v.host ?? ""} ${v.payTo ?? ""} ${v.expected ?? ""} ${v.id}`,
    filters: [
      { label: "Paid", test: (v) => v.result === "pass" },
      { label: "Refused", test: (v) => v.result === "fail" },
      { label: "Warned", test: (v) => v.result === "warn" },
    ],
    sorts: [
      { label: "Newest", compare: (a, b) => b.at.localeCompare(a.at) },
      { label: "Oldest", compare: (a, b) => a.at.localeCompare(b.at) },
      { label: "Host A–Z", compare: (a, b) => (a.host ?? "").localeCompare(b.host ?? "") },
      { label: "Reason", compare: (a, b) => a.reason.localeCompare(b.reason) },
      { label: "Buyer", compare: (a, b) => a.actor.localeCompare(b.actor) },
    ],
  });
  return (
    <>
      {controls}
      <ol className="app-events app-events-wide">
        {visible.map((v) => (
          <VerdictRow key={`${v.id}-${v.at}`} v={v} />
        ))}
      </ol>
      {pager}
    </>
  );
}

const EVENT_GROUPS: { label: string; types: ChainEvent["type"][] }[] = [
  { label: "Claims", types: ["claimOpened", "claimDefended", "claimFinalized", "claimLapsed"] },
  { label: "Withdrawals", types: ["withdrawRequested", "withdrawCancelled", "withdrawExecuted"] },
  { label: "Deploys", types: ["vaultDeployed"] },
  { label: "Agent links", types: ["agentWalletApproved"] },
];

function EventList({ events, time, now, hostOf }: { events: ChainEvent[]; time: Map<bigint, number>; now: number; hostOf: HostOf }) {
  const order = (a: ChainEvent, b: ChainEvent) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1);
  const { visible, controls, pager } = useListControls(events, {
    text: (e) => `${LABEL[e.type]} ${describe(e, hostOf)} ${e.tx}`,
    filters: EVENT_GROUPS.map((g) => ({ label: g.label, test: (e: ChainEvent) => g.types.includes(e.type) })),
    sorts: [
      { label: "Newest", compare: (a, b) => order(b, a) },
      { label: "Oldest", compare: order },
      { label: "Type", compare: (a, b) => LABEL[a.type].localeCompare(LABEL[b.type]) || order(b, a) },
    ],
  });
  return (
    <>
      {controls}
      <ol className="app-events">
        {visible.map((e) => (
          <li key={`${e.tx}-${e.logIndex}`}>
            <span className={`app-ev ev-${e.type}`}>{LABEL[e.type]}</span>
            <span className="app-ev-detail">
              {describe(e, hostOf)}
              {time.get(e.block) ? ` · ${ago(now - time.get(e.block)!)}` : ` · block ${e.block}`}
            </span>
            <TxLink hash={e.tx} />
          </li>
        ))}
      </ol>
      {pager}
    </>
  );
}

/** The last verdicts as a pixel strip, oldest left, newest right and blinking. */
function VerdictStrip({ verdicts }: { verdicts: VerdictEvent[] }) {
  const last = verdicts.slice(0, 48).reverse();
  const paid = verdicts.filter((v) => v.result === "pass").length;
  return (
    <div className="app-vstrip" aria-label={`${paid} paid, ${verdicts.length - paid} refused or warned`}>
      <div className="app-vstrip-cells" aria-hidden="true">
        {last.map((v, i) => (
          <span key={`${v.id}-${i}`} className={`is-${v.result}${i === last.length - 1 ? " is-newest" : ""}`} title={`${v.result} · ${v.reason}`} />
        ))}
      </div>
      <p className="app-fine"><b>{paid}</b> paid · <b>{verdicts.length - paid}</b> refused</p>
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
      <span className={`app-pill ${tone} app-vpill`}><i aria-hidden="true" />{v.result === "pass" ? "PAID" : v.result === "warn" ? "WARN" : "REFUSED"} · {v.reason}</span>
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

function describe(e: ChainEvent, hostOf: HostOf) {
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

