// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useRef, useState } from "react";

type State = "quiet" | "bad" | "good";
type Row = { t: string; label: string; detail: string; state: State; route?: string; verdict?: "bad" | "good"; spend?: number };
type Scenario = { id: string; name: string; rows: Row[] };

const BUDGET = 10; // cents

const SCENARIOS: Scenario[] = [
  {
    id: "redirect",
    name: "Redirect",
    rows: [
      { t: "00:01", label: "ROUTE SELECTED", detail: "weather.api / $0.04", state: "quiet", route: "weather.api" },
      { t: "00:02", label: "HOST CHANGED", detail: "weather.api → edge-relay.xyz", state: "bad" },
      { t: "00:02", label: "PAYMENT REFUSED", detail: "REDIRECT_HOST_CHANGED", state: "bad", verdict: "bad" },
      { t: "00:03", label: "NEXT SELLER", detail: "forecast.tools / $0.06", state: "quiet", route: "forecast.tools" },
      { t: "00:03", label: "PAYEE MATCH", detail: "payTo = derived vault", state: "good" },
      { t: "00:04", label: "SIGNED", detail: "0x91…e042 / $0.06", state: "good", verdict: "good", spend: 6 },
    ],
  },
  {
    id: "swap",
    name: "Swapped payTo",
    rows: [
      { t: "00:01", label: "ROUTE SELECTED", detail: "weather.api / $0.04", state: "quiet", route: "weather.api" },
      { t: "00:01", label: "402 RECEIVED", detail: "payTo 0x9d8f…c0de", state: "quiet" },
      { t: "00:02", label: "PAYEE MISMATCH", detail: "0x9d8f…c0de ≠ 0x9d8f…6644", state: "bad" },
      { t: "00:02", label: "PAYMENT REFUSED", detail: "PAYTO_NOT_DERIVED", state: "bad", verdict: "bad" },
      { t: "00:03", label: "NEXT SELLER", detail: "forecast.tools / $0.06", state: "quiet", route: "forecast.tools" },
      { t: "00:04", label: "SIGNED", detail: "0x91…e042 / $0.06", state: "good", verdict: "good", spend: 6 },
    ],
  },
  {
    id: "clean",
    name: "Clean run",
    rows: [
      { t: "00:01", label: "ROUTE SELECTED", detail: "weather.api / $0.04", state: "quiet", route: "weather.api" },
      { t: "00:01", label: "PAYEE MATCH", detail: "payTo = derived vault", state: "good" },
      { t: "00:02", label: "SIGNED", detail: "0x9d8f…6644 / $0.04", state: "good", verdict: "good", spend: 4 },
      { t: "00:03", label: "ROUTE SELECTED", detail: "maps.dev / $0.03", state: "quiet", route: "maps.dev" },
      { t: "00:03", label: "PAYEE MATCH", detail: "payTo = derived vault", state: "good" },
      { t: "00:04", label: "SIGNED", detail: "0xf5c9…81d7 / $0.03", state: "good", verdict: "good", spend: 3 },
    ],
  },
];

const TICK_MS = 60;
const ROW_TICKS = 12;
const SCRAMBLE_TICKS = 6;
const GLYPHS = "abcdef0123456789#/*+";
const MARK: Record<State, string> = { bad: "×", good: "✓", quiet: "·" };

function scramble(text: string, progress: number) {
  const lock = Math.floor(progress * text.length);
  return text
    .split("")
    .map((c, i) => (i < lock || c === " " ? c : GLYPHS[Math.floor(Math.random() * GLYPHS.length)]))
    .join("");
}

/** The buyer agent's trace, replayed row by row, with its route and budget drawn in ASCII. */
export function TraceTerminal() {
  const [scenarioIdx, setScenarioIdx] = useState(0);
  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const startedRef = useRef(false);
  const reduceRef = useRef(false);

  const scenario = SCENARIOS[scenarioIdx];
  const total = scenario.rows.length * ROW_TICKS;
  const shown = playing || tick > 0 ? Math.min(scenario.rows.length, Math.floor(tick / ROW_TICKS) + 1) : scenario.rows.length;
  const done = !playing;

  const play = (idx: number) => {
    setScenarioIdx(idx);
    if (reduceRef.current) {
      setPlaying(false);
      setTick(SCENARIOS[idx].rows.length * ROW_TICKS);
      return;
    }
    setTick(0);
    setPlaying(true);
  };

  // Start playing the first time the terminal scrolls into view.
  useEffect(() => {
    reduceRef.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !startedRef.current) {
        startedRef.current = true;
        if (!reduceRef.current) {
          setTick(0);
          setPlaying(true);
        }
      }
    }, { threshold: 0.4 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setTick((t) => {
        if (t + 1 >= total + ROW_TICKS) {
          setPlaying(false);
          return t;
        }
        return t + 1;
      });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [playing, total]);

  const visible = scenario.rows.slice(0, shown);
  const currentIdx = playing ? shown - 1 : -1;
  const rowTick = tick - (shown - 1) * ROW_TICKS;

  // Route map and budget are derived from the rows shown so far.
  const nodes: { host: string; verdict?: "bad" | "good" }[] = [];
  let spent = 0;
  for (const row of visible) {
    if (row.route) nodes.push({ host: row.route });
    if (row.verdict && nodes.length) nodes[nodes.length - 1].verdict = row.verdict;
    if (row.spend) spent += row.spend;
  }
  const barWidth = 20;
  const filled = Math.round((spent / BUDGET) * barWidth);

  return (
    <div className="terminal" ref={rootRef}>
      <div className="terminal-top">
        <span className="terminal-lights" aria-hidden="true"><i /><i /><i /></span>
        <span>BUYER_AGENT / TRACE.LOG</span>
        <span className={playing ? "rec is-on" : "rec"}>{playing ? "● LIVE" : "REPLAY"}</span>
      </div>

      <div className="terminal-tabs" role="group" aria-label="Choose a scenario">
        {SCENARIOS.map((s, i) => (
          <button key={s.id} type="button" className="terminal-tab" aria-pressed={i === scenarioIdx} onClick={() => play(i)}>
            {s.name}
          </button>
        ))}
        <button type="button" className="terminal-replay" onClick={() => play(scenarioIdx)} aria-label="Replay scenario">↻ Replay</button>
      </div>

      <div className="terminal-body">
        <div className="route-map" aria-label="Route taken">
          <span className="route-node is-agent">agent</span>
          {nodes.map((n, i) => (
            <span key={`${n.host}-${i}`} className="route-hop">
              <span className="route-edge" aria-hidden="true">──▶</span>
              <span className={`route-node${n.verdict ? ` is-${n.verdict}` : " is-pending"}`}>
                {n.host} <b aria-hidden="true">{n.verdict === "bad" ? "×" : n.verdict === "good" ? "✓" : "…"}</b>
              </span>
            </span>
          ))}
        </div>

        <div className="terminal-status">
          <span><i /> SESSION ACTIVE</span>
          <span className="budget">
            <span className="budget-bar" aria-hidden="true">
              <span className="budget-fill">{"█".repeat(filled)}</span>
              <span className="budget-empty">{"░".repeat(barWidth - filled)}</span>
            </span>
            <span>SPENT <b>${(spent / 100).toFixed(2)}</b> / ${(BUDGET / 100).toFixed(2)}</span>
          </span>
        </div>

        <ol className="trace-rows">
          {visible.map((row, i) => {
            const isCurrent = i === currentIdx;
            const detail = isCurrent && rowTick < SCRAMBLE_TICKS ? scramble(row.detail, rowTick / SCRAMBLE_TICKS) : row.detail;
            return (
              <li className={`trace-row ${row.state}${isCurrent ? " is-current" : ""}`} key={`${scenario.id}-${i}`}>
                <span className="trace-time">{row.t}</span>
                <span className="trace-label">{row.label}</span>
                <span className="trace-detail">{detail}{isCurrent && <span className="cursor" aria-hidden="true">▌</span>}</span>
                <span className="trace-mark" aria-hidden="true">{MARK[row.state]}</span>
              </li>
            );
          })}
          {Array.from({ length: scenario.rows.length - visible.length }).map((_, i) => (
            <li className="trace-row is-placeholder" key={`ph-${i}`} aria-hidden="true">
              <span className="trace-time">--:--</span><span className="trace-label">·····</span><span /><span />
            </li>
          ))}
        </ol>

        <div className="terminal-foot">
          <span>VERDICT SOURCE</span>
          <span>{done ? "HASH + COMPARISON" : "COMPARING…"} <b>●</b></span>
        </div>
      </div>
    </div>
  );
}
