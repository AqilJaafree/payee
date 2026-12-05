// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useRef, useState } from "react";

type Phase = "arrive" | "prove" | "withdraw";

const INK = "#06131e";
const LIGHT = "#ffffff";
const SEAL = "#00b4f0";
const TICK_MS = 50;
const PHASE_TICKS: Record<Phase, number> = { arrive: 130, prove: 60, withdraw: 80 };
const NEXT: Record<Phase, Phase> = { arrive: "prove", prove: "withdraw", withdraw: "arrive" };

// Pixel sprites, "#" = ink. The vault's interior (7×5) fills with coins.
const VAULT = [
  "#########",
  "#.......#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#.......#",
  "#########",
  ".##...##.",
];
const OWNER = [".###.", ".###.", "..#..", "#####", "..#..", ".#.#.", "#...#"];
const INTERIOR = 35;

type Coin = { x: number; y: number; sx: number; sy: number; tx: number; ty: number; t: number; dur: number; out: boolean };
type Drop = { x: number; y: number; v: number; len: number };

/**
 * "Money can wait": a pixel stage where payments drop into a domain's vault
 * before anyone owns it, the owner's DNSSEC proof unlocks it, and the funds
 * walk out to the owner. Clicking the section sends an extra payment.
 */
export function VaultSection() {
  const sectionRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [phase, setPhase] = useState<Phase>("arrive");
  const payRef = useRef<((clientX?: number, clientY?: number) => void) | null>(null);
  const [sent, setSent] = useState(0);

  useEffect(() => {
    const section = sectionRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!section || !canvas || !ctx) return;

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let w = 0, h = 0, cell = 14, cols = 0, rows = 0;
    let vx = 0, vy = 0, ox = 0, oy = 0, ground = 0;
    let drops: Drop[] = [];
    let coins: Coin[] = [];
    let balance = 0;
    let state: Phase = "arrive";
    let phaseT = 0;
    let unlocked = false;
    let proofX = -1;
    let ownerGlow = 0;
    let bursts: { x: number; y: number; t: number; full: boolean }[] = [];
    let tick = 0;
    let timer = 0;
    let inView = false;

    const slot = () => ({ x: vx + 4, y: vy - 1 });
    const door = () => ({ x: vx + 8, y: vy + 3 });

    const layout = () => {
      const rect = section.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cell = w < 640 ? 10 : 14;
      cols = Math.ceil(w / cell);
      rows = Math.ceil(h / cell);
      ground = rows - 3;
      vx = Math.max(2, Math.floor(cols * (w < 640 ? 0.06 : 0.08)));
      vy = ground - VAULT.length + 1;
      ox = Math.min(cols - 7, Math.floor(cols * (w < 640 ? 0.78 : 0.84)));
      oy = ground - OWNER.length + 1;
      drops = Array.from({ length: Math.round(cols * 0.18) }, () => ({
        x: Math.floor(Math.random() * cols),
        y: Math.random() * rows,
        v: 0.25 + Math.random() * 0.45,
        len: 2 + Math.floor(Math.random() * 3),
      }));
    };

    /** Send a payment toward the vault. A click passes its cell so the coin starts where you clicked. */
    const pay = (fromX?: number, fromY?: number, fromUser = false) => {
      const full = balance + coins.filter((c) => !c.out).length >= INTERIOR;
      if (fromUser) bursts.push({ x: fromX ?? slot().x, y: fromY ?? slot().y - 3, t: 0, full });
      if (full) return;
      const s = slot();
      const sx = fromX ?? s.x + Math.round((Math.random() - 0.5) * cols * 0.5);
      const sy = fromY ?? -1;
      coins.push({ x: sx, y: sy, sx, sy, tx: s.x, ty: s.y, t: 0, dur: fromUser ? 16 : 22 + Math.floor(Math.random() * 10), out: false });
    };
    payRef.current = (clientX?: number, clientY?: number) => {
      if (reduce.matches) {
        balance = Math.min(INTERIOR, balance + 1);
        draw();
        return;
      }
      const rect = section.getBoundingClientRect();
      if (clientX === undefined || clientY === undefined) {
        const s = slot();
        pay(s.x + Math.round((Math.random() - 0.5) * 10), s.y - 8, true);
      } else {
        pay(Math.floor((clientX - rect.left) / cell), Math.floor((clientY - rect.top) / cell), true);
      }
    };

    const setStage = (p: Phase) => {
      state = p;
      phaseT = 0;
      setPhase(p);
      if (p === "prove") proofX = ox - 1;
      if (p === "arrive") {
        unlocked = false;
        proofX = -1;
      }
    };

    const step = () => {
      tick++;
      phaseT++;

      for (const d of drops) {
        d.y += d.v;
        if (d.y - d.len > rows) {
          d.y = -Math.random() * 6;
          d.x = Math.floor(Math.random() * cols);
        }
      }

      if (state === "arrive" && tick % 7 === 0) pay();
      if (state === "prove" && proofX > door().x + 1) {
        proofX -= 0.6;
        if (proofX <= door().x + 1) unlocked = true;
      }
      if (state === "withdraw" && unlocked && balance > 0 && tick % 3 === 0) {
        balance--;
        const d = door();
        coins.push({ x: d.x, y: d.y, sx: d.x, sy: d.y, tx: ox + 2, ty: oy + 3, t: 0, dur: 18, out: true });
      }

      for (const c of coins) {
        c.t++;
        const k = Math.min(1, c.t / c.dur);
        c.x = c.sx + (c.tx - c.sx) * k;
        // Incoming coins arc down into the slot; outgoing coins hop along the ground.
        c.y = c.out ? c.sy + (c.ty - c.sy) * k - Math.sin(k * Math.PI) * 2 : c.sy + (c.ty - c.sy) * k * k;
      }
      const landed = coins.filter((c) => c.t >= c.dur);
      coins = coins.filter((c) => c.t < c.dur);
      for (const c of landed) {
        if (c.out) ownerGlow = 8;
        else balance = Math.min(INTERIOR, balance + 1);
      }
      if (ownerGlow > 0) ownerGlow--;
      for (const b of bursts) b.t++;
      bursts = bursts.filter((b) => b.t < 14);

      if (phaseT >= PHASE_TICKS[state] && (state !== "withdraw" || (balance === 0 && coins.length === 0))) {
        setStage(NEXT[state]);
      }
    };

    const px = (x: number, y: number, color: string, alpha = 1) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(x) * cell, Math.round(y) * cell, cell - 1, cell - 1);
    };

    const sprite = (map: string[], x: number, y: number, color: string, alpha = 1) => {
      map.forEach((line, r) => [...line].forEach((ch, c) => ch === "#" && px(x + c, y + r, color, alpha)));
    };

    const draw = () => {
      ctx.clearRect(0, 0, w, h);

      // Ambient rain of value: faint pixel trails everywhere.
      for (const d of drops) {
        for (let i = 0; i < d.len; i++) px(d.x, Math.floor(d.y) - i, INK, 0.1 * (1 - i / d.len));
      }

      // Ground line, dotted.
      for (let x = 0; x < cols; x += 2) px(x, ground + 1, INK, 0.18);

      // Proof path between owner and vault.
      const d = door();
      if (state !== "arrive") for (let x = d.x + 2; x < ox - 1; x += 2) px(x, d.y, INK, 0.25);

      // Vault, with its door (right wall) open while withdrawing.
      VAULT.forEach((line, r) =>
        [...line].forEach((ch, c) => {
          if (ch !== "#") return;
          const isDoor = c === 8 && r >= 1 && r <= 5;
          if (isDoor && state === "withdraw" && unlocked) return;
          px(vx + c, vy + r, INK, 0.92);
        }),
      );
      // Slot on top.
      px(vx + 4, vy, SEAL, 1);

      // Coins stacked inside, bottom-up.
      for (let i = 0; i < balance; i++) {
        const r = 5 - Math.floor(i / 7);
        const c = 1 + (i % 7);
        px(vx + c, vy + r, LIGHT, 0.95);
      }

      // Lock on the door: blinks while the proof travels, opens when it lands.
      const lockColor = unlocked ? LIGHT : state === "prove" && tick % 6 < 3 ? LIGHT : SEAL;
      px(d.x, d.y, lockColor, 1);

      // Owner, glowing as funds arrive.
      sprite(OWNER, ox, oy, ownerGlow > 0 ? LIGHT : INK, ownerGlow > 0 ? 1 : 0.85);

      // DNSSEC proof packet: a 2×2 key travelling to the vault.
      if (state === "prove" && !unlocked && proofX > 0) {
        px(proofX, d.y - 1, LIGHT);
        px(proofX + 1, d.y - 1, LIGHT);
        px(proofX, d.y, LIGHT);
        px(proofX + 1, d.y, INK);
      }

      for (const c of coins) px(c.x, c.y, LIGHT, 1);

      // Click feedback: an expanding pixel ring and a label where you clicked.
      for (const b of bursts) {
        const r = 1 + Math.floor(b.t / 3);
        const a = 1 - b.t / 14;
        const color = b.full ? INK : LIGHT;
        for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]]) px(b.x + dx, b.y + dy, color, a);
        ctx.globalAlpha = a;
        ctx.fillStyle = INK;
        ctx.font = `700 ${cell < 12 ? 10 : 12}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText(b.full ? "VAULT FULL" : "+$0.01", (b.x + 2) * cell, (b.y - 2 - b.t / 4) * cell);
      }
      ctx.globalAlpha = 1;

      // Labels in a pixel-friendly mono.
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = INK;
      ctx.font = `600 ${cell < 12 ? 9 : 11}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textBaseline = "top";
      ctx.fillText(`VAULT · ${balance} PAID`, vx * cell, (ground + 2) * cell);
      ctx.fillText(state === "prove" ? "DNSSEC PROOF →" : unlocked ? "OWNER · CLAIMED" : "OWNER", ox * cell - (state === "prove" ? cell * 6 : 0), (ground + 2) * cell);
      ctx.globalAlpha = 1;
    };

    const run = () => {
      window.clearInterval(timer);
      timer = 0;
      if (reduce.matches) {
        balance = 18;
        draw();
        return;
      }
      if (inView && !document.hidden) {
        timer = window.setInterval(() => {
          step();
          draw();
        }, TICK_MS);
      }
    };

    const onClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest("a, button")) return;
      if (window.getSelection()?.toString()) return; // the user was selecting text
      payRef.current?.(e.clientX, e.clientY);
    };

    layout();
    draw();
    const ro = new ResizeObserver(() => {
      layout();
      draw();
    });
    ro.observe(section);
    const io = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      run();
    });
    io.observe(section);
    document.addEventListener("visibilitychange", run);
    reduce.addEventListener("change", run);
    section.addEventListener("click", onClick);

    return () => {
      window.clearInterval(timer);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", run);
      reduce.removeEventListener("change", run);
      section.removeEventListener("click", onClick);
    };
  }, []);

  const steps: { id: Phase; label: string }[] = [
    { id: "arrive", label: "Payment arrives" },
    { id: "prove", label: "Owner proves control" },
    { id: "withdraw", label: "Claim & withdraw" },
  ];

  return (
    <section className="vault-section" id="limits" ref={sectionRef}>
      <canvas className="vault-canvas" ref={canvasRef} aria-hidden="true" />
      <div className="wrap vault-grid">
        <div>
          <div className="section-kicker"><span>04 / MONEY CAN WAIT</span><span>COUNTERFACTUAL BY DESIGN</span></div>
          <h2>Paid before<br />you arrived.</h2>
        </div>
        <div className="vault-copy">
          <p>Every domain has a derived address from day one. Payments can reach its vault before the owner ever joins Payee.</p>
          <ol className="vault-flow">
            {steps.map((s, i) => (
              <li key={s.id} className={phase === s.id ? "is-active" : undefined} aria-current={phase === s.id ? "step" : undefined}>
                {i > 0 && <span className="flow-arrow" aria-hidden="true">→</span>}
                <span className="flow-step">{s.label}</span>
              </li>
            ))}
          </ol>
          <p className="fine-print">Claims use a DNSSEC proof. A claimed vault adds a public challenge window before ownership can change. The demo window is shortened; the intended design is at least 14 days.</p>
          <div className="vault-try">
            <button type="button" className="vault-pay" onClick={() => { payRef.current?.(); setSent((n) => n + 1); }}>
              + Send a test payment
            </button>
            <span className="vault-try-note" aria-live="polite">{sent > 0 ? `${sent} sent · or click anywhere in this section` : "or click anywhere in this section"}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
