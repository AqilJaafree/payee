// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { illustrativeAddress } from "./hero-field";

const COLS = 52;
const ROWS = 10;
const GATE = 10;
const SERVER = 45;
const MID = Math.round((GATE + SERVER) / 2);
const OUT_ROW = 3; // agent → server: request, then payment
const IN_ROW = 5; // server → agent: 402 reply
const TICK_MS = 50;
const HEX = "0123456789abcdef";
const HOSTS = ["api.weather.xyz", "maps.dev", "inference.ai"];
const CHOOSE_TICKS = 10;
const DERIVE_TICKS = 22;

type Phase = "idle" | "choose" | "derive" | "compare";
type Cls = "" | "k" | "v" | "dim" | "gate" | "good" | "bad" | "pkt" | "pay" | "agent" | "srv" | "cyan";
type Cell = { ch: string; cls: Cls };
type Kind = "req" | "reply" | "pay";
type Packet = { kind: Kind; x: number; honest: boolean; addr: string; lookalike: boolean; rewritten: boolean };
type Particle = { x: number; y: number; vx: number; vy: number; text: string; life: number; cls: Cls; gravity: boolean };

const SPEED: Record<Kind, number> = { req: 0.9, reply: 0.6, pay: 0.8 };
const LABEL: Record<Kind, (p: Packet) => string> = {
  req: () => "GET>",
  reply: (p) => `[0x${p.addr.slice(0, 4)}]`,
  pay: () => "$0.01>",
};

const STEPS: { phase: Exclude<Phase, "idle">; title: string; body: ReactNode; glyph: string }[] = [
  { phase: "choose", title: "Choose a host", glyph: ">_", body: <>The buyer starts from the URL it chose to call. The server cannot redefine that identity in its payment response.</> },
  { phase: "derive", title: "Derive its vault", glyph: "##", body: <>CREATE2 maps the normalized host to one predictable address. No signup or registry lookup is needed for the check.</> },
  { phase: "compare", title: "Compare before signing", glyph: "=?", body: <>When <code>payTo</code> matches, the payment is signed and sent. When it differs, the payment never leaves the agent.</> },
];

const SPINNER = ["|", "/", "-", "\\"];

function randomHex(n: number) {
  let s = "";
  for (let i = 0; i < n; i++) s += HEX[Math.floor(Math.random() * 16)];
  return s;
}

function shortAddr(a: string) {
  return `0x${a.slice(0, 4)}…${a.slice(-4)}`;
}

function swappedAddress(vault: string) {
  const lookalike = Math.random() < 0.5;
  let addr: string;
  // Lookalikes copy the first characters, like a vanity address. Only the full compare catches them.
  do addr = lookalike ? vault.slice(0, 4) + randomHex(36) : randomHex(40);
  while (addr === vault || (!lookalike && addr.slice(0, 4) === vault.slice(0, 4)));
  return { addr, lookalike };
}

function createSim() {
  return {
    hostIdx: 0,
    vault: illustrativeAddress(HOSTS[0]),
    phase: "idle" as Phase,
    phaseT: 0,
    deriveT: 0,
    packets: [] as Packet[],
    particles: [] as Particle[],
    gate: { t: 0, ok: true },
    mood: { t: 0, kind: "happy" as "happy" | "angry" },
    serverOk: 0,
    mitm: 0,
    paid: 0,
    blocked: 0,
    autoT: 24,
    tick: 0,
    log: "Pick a host, then send a request. Try swapping payTo.",
    logCls: "k" as Cls,
  };
}

type Sim = ReturnType<typeof createSim>;

/**
 * Interactive ASCII arcade of one x402 round trip: request out, 402 reply in,
 * check at the gate, then the payment goes out only if payTo matches the vault.
 */
export function CheckPlayground() {
  const simRef = useRef<Sim | null>(null);
  if (!simRef.current) simRef.current = createSim();
  const reduceRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const [, render] = useReducer((n: number) => n + 1, 0);
  const sim = simRef.current;

  const say = (s: Sim, log: string, cls: Cls) => {
    s.log = log;
    s.logCls = cls;
  };

  /** The reply reached the gate: compare, then send the payment or stop it here. */
  const check = (s: Sim, p: Packet) => {
    s.phase = "compare";
    s.phaseT = 18;
    if (p.addr === s.vault) {
      s.gate = { t: 10, ok: true };
      s.mood = { t: 14, kind: "happy" };
      say(s, `= payTo matches vault → signing $0.01`, "good");
      s.packets.push({ ...p, kind: "pay", x: GATE + 1 });
    } else {
      s.blocked += 1;
      s.gate = { t: 14, ok: false };
      s.mood = { t: 18, kind: "angry" };
      say(s, `X ${shortAddr(p.addr)} ≠ vault → payment not sent${p.lookalike ? " · lookalike" : ""}`, "bad");
      // The payment tries to leave and shatters at the gate.
      const debris = "$*.'`,x+:";
      for (let i = 0; i < 12; i++) {
        s.particles.push({
          x: GATE + 1,
          y: OUT_ROW,
          vx: -0.2 + Math.random() * 1.1,
          vy: -0.45 + Math.random() * 0.6,
          text: debris[i % debris.length],
          life: 10 + Math.floor(Math.random() * 8),
          cls: "bad",
          gravity: true,
        });
      }
    }
  };

  const arrive = (s: Sim, p: Packet) => {
    if (p.kind === "req") {
      say(s, `< 402 Payment Required · payTo ${shortAddr(s.vault)}`, "v");
      s.packets.push({ ...p, kind: "reply", x: SERVER - 1 - LABEL.reply(p).length, addr: s.vault });
    } else if (p.kind === "reply") {
      check(s, p);
    } else {
      s.paid += 1;
      s.serverOk = 14;
      say(s, `✓ paid ${shortAddr(p.addr)} · 200 OK`, "good");
      s.particles.push({ x: SERVER, y: 2.4, vx: 0, vy: -0.03, text: "+$0.01", life: 20, cls: "good", gravity: false });
    }
  };

  const send = (honest: boolean) => {
    const s = simRef.current!;
    if (s.phase === "choose" || s.phase === "derive") return;
    if (s.packets.some((p) => p.kind !== "reply" && p.x < GATE + 8)) return;
    const packet: Packet = { kind: "req", x: GATE + 2, honest, addr: s.vault, lookalike: false, rewritten: false };

    if (reduceRef.current) {
      // No travel: resolve the whole round trip at once.
      if (!honest) Object.assign(packet, swappedAddress(s.vault), { rewritten: true });
      check(s, { ...packet, kind: "reply" });
      s.packets = s.packets.filter((p) => p.kind !== "pay");
      if (packet.addr === s.vault) arrive(s, { ...packet, kind: "pay" });
    } else {
      s.packets.push(packet);
      say(s, `> GET ${HOSTS[s.hostIdx]}/data`, "k");
    }
    render();
  };

  const chooseHost = (i: number) => {
    const s = simRef.current!;
    s.hostIdx = i;
    s.vault = illustrativeAddress(HOSTS[i]);
    s.packets = [];
    s.phase = reduceRef.current ? "idle" : "choose";
    s.phaseT = reduceRef.current ? 0 : CHOOSE_TICKS;
    s.deriveT = 0;
    s.autoT = 60;
    say(s, `host = ${HOSTS[i]} (chosen by the agent)`, "cyan");
    render();
  };

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    reduceRef.current = reduce.matches;
    const onReduce = () => (reduceRef.current = reduce.matches);
    reduce.addEventListener("change", onReduce);

    let inView = false;
    const io = new IntersectionObserver(([e]) => (inView = e.isIntersecting));
    if (rootRef.current) io.observe(rootRef.current);

    const id = window.setInterval(() => {
      if (!inView || document.hidden) return;
      const s = simRef.current!;
      s.tick++;

      if (s.phaseT > 0 && --s.phaseT === 0) {
        if (s.phase === "choose") {
          s.phase = "derive";
          s.phaseT = DERIVE_TICKS;
          s.deriveT = DERIVE_TICKS;
          say(s, `keccak256("${HOSTS[s.hostIdx]}") → CREATE2 …`, "k");
        } else if (s.phase === "derive") {
          s.phase = "idle";
          s.deriveT = 0;
          say(s, `vault = ${shortAddr(s.vault)} · ready`, "cyan");
        } else {
          s.phase = "idle";
        }
      }
      if (s.deriveT > 0) s.deriveT--;
      if (s.gate.t > 0) s.gate.t--;
      if (s.mood.t > 0) s.mood.t--;
      if (s.serverOk > 0) s.serverOk--;
      if (s.mitm > 0) s.mitm--;

      if (s.phase !== "choose" && s.phase !== "derive" && s.packets.length === 0 && --s.autoT <= 0) {
        send(Math.random() < 0.6);
        s.autoT = 50 + Math.floor(Math.random() * 30);
      }

      const arrived: Packet[] = [];
      for (const p of s.packets) {
        if (p.kind === "reply") {
          p.x -= SPEED.reply;
          // The attacker rewrites payTo in transit, halfway back to the agent.
          if (!p.honest && !p.rewritten && p.x < MID) {
            Object.assign(p, swappedAddress(s.vault), { rewritten: true });
            s.mitm = 16;
            say(s, "! reply rewritten in transit: payTo swapped", "bad");
          }
          if (p.x <= GATE + 1) arrived.push(p);
        } else {
          p.x += SPEED[p.kind];
          if (p.x + LABEL[p.kind](p).length >= SERVER) arrived.push(p);
        }
      }
      s.packets = s.packets.filter((p) => !arrived.includes(p));
      for (const p of arrived) arrive(s, p);

      for (const pt of s.particles) {
        pt.x += pt.vx;
        pt.y += pt.vy;
        if (pt.gravity) pt.vy += 0.06;
        pt.life--;
      }
      s.particles = s.particles.filter((pt) => pt.life > 0);
      render();
    }, TICK_MS);

    return () => {
      window.clearInterval(id);
      io.disconnect();
      reduce.removeEventListener("change", onReduce);
    };
    // send/arrive only touch refs, so the interval never needs to restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- Compose the ASCII frame ----------
  const grid: Cell[][] = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => ({ ch: " ", cls: "" as Cls })));
  const put = (x: number, y: number, text: string, cls: Cls) => {
    for (let i = 0; i < text.length; i++) {
      const cx = x + i;
      if (y >= 0 && y < ROWS && cx >= 0 && cx < COLS) grid[y][cx] = { ch: text[i], cls };
    }
  };

  const deriving = sim.phase === "derive" && sim.deriveT > 0;
  let vaultText = shortAddr(sim.vault);
  if (sim.phase === "choose") vaultText = "0x????…????";
  else if (deriving) {
    const lock = Math.floor(((DERIVE_TICKS - sim.deriveT) / DERIVE_TICKS) * 8);
    const real = sim.vault.slice(0, 4) + sim.vault.slice(-4);
    const mixed = real.split("").map((c, i) => (i < lock ? c : HEX[Math.floor(Math.random() * 16)])).join("");
    vaultText = `0x${mixed.slice(0, 4)}…${mixed.slice(4)}`;
  }
  put(0, 0, "host ", "k");
  put(5, 0, HOSTS[sim.hostIdx], sim.phase === "choose" ? "cyan" : "v");
  put(COLS - vaultText.length - 6, 0, "vault ", "k");
  put(COLS - vaultText.length, 0, vaultText, deriving || sim.phase === "choose" ? "cyan" : "v");
  put(0, 1, "─".repeat(COLS), "dim");

  for (let x = GATE + 2; x < SERVER - 1; x += 3) {
    put(x, OUT_ROW, "·", "dim");
    put(x, IN_ROW, "·", "dim");
  }
  put(SERVER - 2, OUT_ROW, ">", "dim");
  put(GATE + 1, IN_ROW, "<", "dim");

  const face =
    sim.phase === "derive" ? `│${SPINNER[sim.tick % 4]}_${SPINNER[(sim.tick + 2) % 4]}│`
    : sim.mood.t > 0 ? (sim.mood.kind === "happy" ? "│^_^│" : "│>_<│")
    : sim.tick % 60 < 3 ? "│-_-│" : "│o_o│";
  put(1, 3, "┌───┐", "agent");
  put(1, 4, face, sim.mood.t > 0 ? (sim.mood.kind === "happy" ? "good" : "bad") : "agent");
  put(1, 5, "└───┘", "agent");
  put(0, 6, " AGENT", "k");

  const gateCls: Cls = sim.gate.t > 0 ? (sim.gate.ok ? "good" : "bad") : "gate";
  put(GATE, 3, "│", gateCls);
  put(GATE, 4, sim.gate.t > 0 ? (sim.gate.ok ? "=" : "X") : "│", gateCls);
  put(GATE, 5, "│", gateCls);
  put(GATE - 2, 6, "CHECK", "k");

  if (sim.mitm > 0) put(MID - 3, 4, sim.mitm % 4 < 2 ? "~MITM~" : " MITM ", "bad");

  const ok = sim.serverOk > 0;
  put(SERVER, 3, "┌─────┐", ok ? "good" : "srv");
  put(SERVER, 4, ok ? "│ 200 │" : "│ 402 │", ok ? "good" : "srv");
  put(SERVER, 5, "└─────┘", ok ? "good" : "srv");
  put(SERVER, 6, "SERVER", "k");

  for (const p of sim.packets) {
    const row = p.kind === "reply" ? IN_ROW : OUT_ROW;
    const cls: Cls = p.kind === "pay" ? "pay" : "pkt";
    put(Math.round(p.x), row, LABEL[p.kind](p), cls);
  }
  for (const pt of sim.particles) {
    const py = Math.round(pt.y);
    if (py >= 2 && py <= 6) put(Math.round(pt.x), py, pt.text, pt.cls);
  }

  put(0, 7, "─".repeat(COLS), "dim");
  put(0, 8, `> ${sim.log}`.slice(0, COLS), sim.logCls);
  const score = `PAID $${(sim.paid / 100).toFixed(2)}`;
  const blocked = `BLOCKED ${sim.blocked}`;
  put(0, 9, score, "good");
  put(score.length + 3, 9, blocked, "bad");
  put(score.length + blocked.length + 6, 9, "LEAKED $0.00", "v");

  const lines = grid.map((row, y) => {
    const spans: ReactNode[] = [];
    let run = "";
    let cls: Cls = row[0].cls;
    row.forEach((cell, x) => {
      if (cell.cls !== cls) {
        spans.push(<span key={x} className={cls ? `c-${cls}` : undefined}>{run}</span>);
        run = "";
        cls = cell.cls;
      }
      run += cell.ch;
    });
    spans.push(<span key="end" className={cls ? `c-${cls}` : undefined}>{run}</span>);
    return <div key={y}>{spans}</div>;
  });

  const activeStep = sim.phase === "idle" ? null : sim.phase;

  return (
    <div className="check-grid" ref={rootRef}>
      <ol className="steps">
        {STEPS.map((step, i) => {
          const active = activeStep === step.phase;
          return (
            <li key={step.phase} className={`step${active ? " is-active" : ""}`}>
              <span className="step-num">{String(i + 1).padStart(2, "0")}</span>
              <div>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </div>
              <span className="step-glyph" aria-hidden="true">{active ? SPINNER[sim.tick % 4] : step.glyph}</span>
            </li>
          );
        })}
      </ol>

      <div className="check-console">
        <div className="check-top">
          <span className="check-title">PAYMENT_CHECK.EXE</span>
          <span>BLOCKED <b>{sim.blocked}</b> · LEAKED <b>$0.00</b></span>
        </div>
        <pre className="check-screen" aria-hidden="true">{lines}</pre>
        <p className="sr-only" aria-live="polite">{sim.logCls === "bad" || sim.logCls === "good" ? sim.log : ""}</p>
        <div className="check-controls">
          <div className="check-hosts" role="group" aria-label="Choose a host">
            <span className="check-label">01 HOST</span>
            {HOSTS.map((h, i) => (
              <button key={h} type="button" className="check-chip" aria-pressed={sim.hostIdx === i} onClick={() => chooseHost(i)}>{h}</button>
            ))}
          </div>
          <div className="check-actions">
            <button type="button" className="check-btn" onClick={() => { send(true); simRef.current!.autoT = 90; }}>
              Send request <span aria-hidden="true">→</span>
            </button>
            <button type="button" className="check-btn is-attack" onClick={() => { send(false); simRef.current!.autoT = 90; }}>
              Send + hijack reply <span aria-hidden="true">⚡</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
