// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useRef, useState } from "react";
import { illustrativeAddress } from "./hero-field";

const RULES = [
  "payTo == vault(host) ? sign : refuse ;  ",
  "vault(host) = CREATE2(factory, keccak256(host)) ;  ",
  "policy: NOT_ADOPTED -> warn | refuse ;  ",
  "claim(host, dnssec_proof) -> window >= 14d ;  ",
  "check: free · local · offline · open source ;  ",
  "owner = proof.fresher ? defender : claimant ;  ",
];
const ALPHAS = [0, 0.04, 0.08, 0.12, 0.17, 0.23];
const FONT = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const TICK_MS = 100;
const HOSTS = ["api.weather.xyz", "maps.dev", "inference.ai"];
const shortVault = (host: string) => {
  const a = illustrativeAddress(host);
  return `0x${a.slice(0, 4)}…${a.slice(-4)}`;
};

/** Background: rows of the rules themselves, drifting, with a light that follows the cursor. */
function RuleField({ sectionRef }: { sectionRef: React.RefObject<HTMLElement | null> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const section = sectionRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!section || !canvas || !ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let w = 0, h = 0, cw = 8, ch = 18, cols = 0, rows = 0;
    let raf = 0, running = false, inView = false, last = 0, lastT = 0;
    const pointer = { x: -999, y: -999, s: 0, on: false };
    let ink = "#8ea2b2", glow = "#00b4f0";

    const colors = () => {
      const st = getComputedStyle(document.documentElement);
      ink = st.getPropertyValue("--text-3").trim() || ink;
      glow = st.getPropertyValue("--cyan").trim() || glow;
    };

    const resize = () => {
      const r = section.getBoundingClientRect();
      w = r.width;
      h = r.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const size = w < 640 ? 11 : 13;
      ctx.font = `${size}px ${FONT}`;
      ctx.textBaseline = "top";
      cw = ctx.measureText("M").width || size * 0.6;
      ch = Math.round(size * 1.6);
      cols = Math.ceil(w / cw) + 2;
      rows = Math.ceil(h / ch) + 1;
      if (!running) draw(lastT);
    };

    const draw = (t: number) => {
      lastT = t;
      ctx.clearRect(0, 0, w, h);
      for (let r = 0; r < rows; r++) {
        const text = RULES[r % RULES.length];
        const dir = r % 2 ? 1 : -1;
        const speed = 0.0012 + (r % 3) * 0.0005;
        const shift = (t * speed * dir) % text.length;
        const offset = Math.floor(shift);
        const frac = (shift - offset) * cw;
        const y = r * ch;
        const lines: string[] = Array(ALPHAS.length).fill("");
        const lit: string[] = [];
        let litAny = false;
        for (let c = 0; c < cols; c++) {
          const ch0 = text[(((c + offset) % text.length) + text.length) % text.length];
          const x = c * cw - frac;
          const wave = Math.sin(x * 0.012 + r * 0.55 + t * 0.0005 + Math.sin(r * 0.3 + t * 0.0003) * 2) * 0.5 + 0.5;
          let b = Math.min(ALPHAS.length - 1, Math.floor(Math.pow(wave, 3) * ALPHAS.length));
          let isLit = false;
          if (pointer.s > 0.02) {
            const d = Math.hypot(x - pointer.x, y + ch / 2 - pointer.y);
            if (d < 110) isLit = Math.random() < (1 - d / 110) * pointer.s;
          }
          for (let k = 1; k < ALPHAS.length; k++) lines[k] += k === b && !isLit ? ch0 : " ";
          lit.push(isLit ? ch0 : " ");
          if (isLit) litAny = true;
          b = 0;
        }
        ctx.fillStyle = ink;
        for (let k = 1; k < ALPHAS.length; k++) {
          ctx.globalAlpha = ALPHAS[k];
          ctx.fillText(lines[k], -frac, y);
        }
        if (litAny) {
          ctx.globalAlpha = 0.55;
          ctx.fillStyle = glow;
          ctx.fillText(lit.join(""), -frac, y);
        }
      }
      ctx.globalAlpha = 1;
    };

    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 50) return;
      last = t;
      pointer.s += ((pointer.on ? 1 : 0) - pointer.s) * 0.12;
      draw(t);
    };
    const sync = () => {
      const go = inView && !document.hidden && !reduce.matches;
      if (go && !running) {
        running = true;
        raf = requestAnimationFrame(loop);
      } else if (!go && running) {
        running = false;
        cancelAnimationFrame(raf);
      }
    };
    const onMove = (e: PointerEvent) => {
      const r = section.getBoundingClientRect();
      pointer.x = e.clientX - r.left;
      pointer.y = e.clientY - r.top;
      pointer.on = e.pointerType === "mouse";
    };
    const onLeave = () => (pointer.on = false);

    colors();
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(section);
    const io = new IntersectionObserver(([e]) => {
      inView = e.isIntersecting;
      sync();
    });
    io.observe(section);
    const mo = new MutationObserver(() => {
      colors();
      if (!running) draw(lastT);
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    document.addEventListener("visibilitychange", sync);
    reduce.addEventListener("change", sync);
    section.addEventListener("pointermove", onMove);
    section.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduce.removeEventListener("change", sync);
      section.removeEventListener("pointermove", onMove);
      section.removeEventListener("pointerleave", onLeave);
    };
  }, [sectionRef]);

  return <canvas className="truth-canvas" ref={canvasRef} aria-hidden="true" />;
}

/** Shared slow clock for the three card animations; pauses off-screen. */
function useTicker(ref: React.RefObject<HTMLElement | null>) {
  const [tick, setTick] = useState(0);
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(reduce.matches);
    let inView = false;
    const io = new IntersectionObserver(([e]) => (inView = e.isIntersecting));
    if (ref.current) io.observe(ref.current);
    const id = window.setInterval(() => {
      if (inView && !document.hidden && !reduce.matches) setTick((t) => t + 1);
    }, TICK_MS);
    return () => {
      window.clearInterval(id);
      io.disconnect();
    };
  }, [ref]);
  return { tick, reduced };
}

function PolicyToggle({ tick, reduced }: { tick: number; reduced: boolean }) {
  const [userMode, setUserMode] = useState<"warn" | "refuse" | null>(null);
  const autoMode = Math.floor(tick / 40) % 2 === 0 ? "warn" : "refuse";
  const mode = userMode ?? (reduced ? "refuse" : autoMode);
  const knob = mode === "warn" ? "[■□]" : "[□■]";
  return (
    <div className="card-ascii">
      <button
        type="button"
        className="ascii-toggle"
        onClick={() => setUserMode(mode === "warn" ? "refuse" : "warn")}
        aria-label={`Policy for sellers not using Payee: ${mode}. Click to switch.`}
      >
        <span className={mode === "warn" ? "a-on" : "a-off"}>WARN</span> <span className="a-knob">{knob}</span> <span className={mode === "refuse" ? "a-on" : "a-off"}>REFUSE</span>
      </button>
      <div>shop.example<span className="a-dim">: not adopted</span></div>
      <div>{mode === "warn" ? <span className="a-warn">! warned, buyer decides</span> : <span className="a-bad">× refused (strict)</span>}</div>
    </div>
  );
}

function ChallengeWindow({ tick, reduced }: { tick: number; reduced: boolean }) {
  // One loop: a hijacker's claim opens a 14-day window; a monitor alerts; the owner defends.
  const cycle = 90;
  const t = reduced ? 60 : tick % cycle;
  const days = Math.max(0, 14 - Math.floor(t / 4));
  const defended = t >= 56;
  const alerted = t >= 24;
  const width = 14;
  const filled = defended ? width : days;
  return (
    <div className="card-ascii" aria-hidden="true">
      <div><span className="a-bad">! claim</span> api.weather.xyz</div>
      <div>
        <span className="a-dim">window </span>
        <span className={defended ? "a-good" : "a-bar"}>{"█".repeat(filled)}</span>
        <span className="a-dim">{"░".repeat(width - filled)}</span>
        <span className="a-dim"> {defended ? "  —" : `${String(days).padStart(2, "0")}d`}</span>
      </div>
      <div>
        {defended ? <span className="a-good">✓ defended: fresher proof</span>
          : alerted ? <span className="a-warn">◉ monitor alerted owner{tick % 6 < 3 ? "_" : " "}</span>
          : <span className="a-dim">watching…</span>}
      </div>
    </div>
  );
}

function LocalCheck({ tick, reduced }: { tick: number; reduced: boolean }) {
  const cycle = 70;
  const round = Math.floor(tick / cycle);
  const t = reduced ? 60 : tick % cycle;
  const host = HOSTS[round % HOSTS.length];
  const cmd = `check ${host}`;
  const typed = cmd.slice(0, Math.min(cmd.length, Math.floor(t * 1.2)));
  const doneTyping = typed.length === cmd.length;
  const after = Math.floor(t * 1.2) - cmd.length;
  const cursor = tick % 6 < 3 ? "▌" : " ";
  return (
    <div className="card-ascii" aria-hidden="true">
      <div><span className="a-good">$</span> {typed}{!doneTyping && cursor}</div>
      <div>{after > 4 ? <><span className="a-dim">vault </span>{shortVault(host)} <span className="a-good">✓</span></> : " "}</div>
      <div>{after > 10 ? <><span className="a-dim">network calls </span><span className="a-good">0</span>{cursor}</> : " "}</div>
    </div>
  );
}

const CARDS = [
  { title: "Adoption matters", body: "A mismatch means a seller is not using Payee. It is not proof of fraud. Buyers decide whether to warn or refuse.", Demo: PolicyToggle },
  { title: "Domains still need care", body: "A long enough DNS hijack can outlast the challenge window. Owners or monitors need to watch and respond.", Demo: ChallengeWindow },
  { title: "Open by default", body: "The check is free and local. The contracts are non-custodial; no company approves who controls a claim.", Demo: LocalCheck },
];

export function TruthSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const { tick, reduced } = useTicker(sectionRef);

  return (
    <section className="truth-section" ref={sectionRef}>
      <RuleField sectionRef={sectionRef} />
      <div className="wrap">
        <div className="section-kicker"><span>05 / BUILT ON CLEAR RULES</span><span>LIMITS ARE PART OF THE DESIGN</span></div>
        <div className="truth-grid">
          <h2>Security is a<br />policy choice.</h2>
          <div className="truth-cards">
            {CARDS.map(({ title, body, Demo }) => (
              <article key={title}>
                <span className="card-mark" aria-hidden="true">+</span>
                <h3>{title}</h3>
                <p>{body}</p>
                <Demo tick={tick} reduced={reduced} />
              </article>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
