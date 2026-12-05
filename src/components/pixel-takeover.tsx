// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useRef } from "react";

type Variant = "bad" | "good";

const EMPTY = 0;
const MASS = 1;
const VAULT = 2;
const VAULT_FRACTION = 0.7;
const STEP_MS = 120;
const FONT_FAMILY = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

/**
 * Pixel-grid illustration of a payTo swap. A hijack (solid pixels) spreads from
 * the left toward the vault zone on the right. Without Payee it overruns the
 * vault; with Payee every pixel that touches the vault is refused and the
 * hijack is pushed back. Empty cells show how many hijacked neighbours they have.
 */
export function PixelTakeover({ variant }: { variant: Variant }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!root || !canvas || !ctx) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let w = 0, h = 0, cell = 14, cols = 0, rows = 0, vaultStart = 0;
    let grid = new Uint8Array(0);
    let flash = new Float32Array(0);
    let rowSpeed = new Float32Array(0);
    let heldSince = -1;
    let startedAt = 0;
    let raf = 0, running = false, inView = true, lastStep = 0;
    const hover = { c: -99, r: -99 };
    const colors = { mass: "#f2f6f9", vault: "#00b4f0", bad: "#fb707a", digit: "#8ea2b2", line: "rgba(150,180,170,.18)" };

    const readColors = () => {
      const s = getComputedStyle(document.documentElement);
      colors.mass = s.getPropertyValue("--paper").trim() || colors.mass;
      colors.vault = s.getPropertyValue("--cyan").trim() || colors.vault;
      colors.bad = s.getPropertyValue("--bad").trim() || colors.bad;
      colors.digit = s.getPropertyValue("--text-3").trim() || colors.digit;
      colors.line = s.getPropertyValue("--line").trim() || colors.line;
    };

    const idx = (c: number, r: number) => r * cols + c;
    const inside = (c: number, r: number) => c >= 0 && r >= 0 && c < cols && r < rows;

    const seed = (t: number) => {
      grid = new Uint8Array(cols * rows);
      flash = new Float32Array(cols * rows);
      // Uneven speed per row gives the hijack a jagged coastline instead of a straight wall.
      rowSpeed = new Float32Array(rows);
      let drift = Math.random();
      for (let r = 0; r < rows; r++) {
        drift = Math.min(1, Math.max(0.15, drift + (Math.random() - 0.5) * 0.7));
        rowSpeed[r] = drift;
      }
      for (let r = 0; r < rows; r++) for (let c = vaultStart; c < cols; c++) grid[idx(c, r)] = VAULT;
      // The hijack enters from the left edge, like a redirect into the response.
      const r0 = Math.floor(rows / 2);
      for (let r = r0 - 1; r <= r0; r++) for (let c = 0; c < 2; c++) if (inside(c, r)) grid[idx(c, r)] = MASS;
      heldSince = -1;
      startedAt = t;
    };

    const step = (t: number) => {
      for (let i = 0; i < flash.length; i++) flash[i] = Math.max(0, flash[i] - 0.12);

      if (heldSince >= 0) {
        if (t - heldSince > 1600) seed(t);
        return;
      }
      if (variant === "good" && t - startedAt > 16000) {
        seed(t);
        return;
      }

      // Frontier moves: (from, to) pairs, weighted toward the vault.
      const moves: number[] = [];
      let massCount = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (grid[idx(c, r)] !== MASS) continue;
          massCount++;
          const dirs = [[1, 0], [1, 0], [0, 1], [0, -1], [-1, 0]];
          for (const [dc, dr] of dirs) {
            const nc = c + dc, nr = r + dr;
            if (!inside(nc, nr)) continue;
            const v = grid[idx(nc, nr)];
            if (v === EMPTY || v === VAULT) moves.push(idx(c, r), idx(nc, nr));
          }
        }
      }

      if (variant === "bad" && massCount > cols * rows * 0.72) {
        heldSince = t;
        return;
      }
      if (moves.length === 0) {
        seed(t);
        return;
      }

      const picks = Math.max(2, Math.round(moves.length / 2 / 8));
      for (let k = 0; k < picks; k++) {
        const m = Math.floor(Math.random() * (moves.length / 2)) * 2;
        const from = moves[m];
        const to = moves[m + 1];
        if (grid[from] !== MASS) continue;
        if (Math.random() > rowSpeed[Math.floor(to / cols)]) continue;

        if (grid[to] === VAULT && variant === "good") {
          // Refused: the vault holds, and the hijack loses ground around the contact point.
          flash[to] = 1;
          const fc = from % cols, fr = Math.floor(from / cols);
          for (let dr = -2; dr <= 2; dr++) {
            for (let dc = -3; dc <= 0; dc++) {
              const c = fc + dc, r = fr + dr;
              if (!inside(c, r) || grid[idx(c, r)] !== MASS) continue;
              if (Math.random() < 0.7) {
                grid[idx(c, r)] = EMPTY;
                flash[idx(c, r)] = 0.8;
              }
            }
          }
        } else {
          grid[to] = MASS;
        }
      }
      // Stray pixels just ahead of the edge, like spores.
      if (Math.random() < 0.35 && moves.length) {
        const m = Math.floor(Math.random() * (moves.length / 2)) * 2;
        const tc = (moves[m + 1] % cols) + 1 + Math.floor(Math.random() * 3);
        const tr = Math.floor(moves[m + 1] / cols) + Math.floor(Math.random() * 5) - 2;
        if (inside(tc, tr) && grid[idx(tc, tr)] === EMPTY) grid[idx(tc, tr)] = MASS;
      }
      erode();
    };

    /** Erode thin edges so the hijack stays ragged and pixelated, never a solid block. */
    const erode = () => {
      const samples = Math.ceil(cols * rows * 0.03);
      for (let k = 0; k < samples; k++) {
        const c = 1 + Math.floor(Math.random() * (cols - 1));
        const r = Math.floor(Math.random() * rows);
        if (grid[idx(c, r)] !== MASS) continue;
        let n = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if ((dr || dc) && inside(c + dc, r + dr) && grid[idx(c + dc, r + dr)] === MASS) n++;
        if (n <= 4 && Math.random() < 0.5) grid[idx(c, r)] = c >= vaultStart ? VAULT : EMPTY;
      }
    };

    const draw = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.font = `${Math.round(cell * 0.62)}px ${FONT_FAMILY}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = idx(c, r);
          const v = grid[i];
          const x = c * cell, y = r * cell;
          const inVault = c >= vaultStart;

          if (v === MASS) {
            ctx.globalAlpha = 0.92;
            ctx.fillStyle = inVault ? colors.bad : colors.mass;
            ctx.fillRect(x, y, cell, cell);
            continue;
          }

          ctx.globalAlpha = 0.6;
          ctx.strokeStyle = colors.line;
          ctx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);

          if (v === VAULT) {
            ctx.globalAlpha = 0.14 + flash[i] * 0.7;
            ctx.fillStyle = colors.vault;
            ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
          } else if (flash[i] > 0) {
            ctx.globalAlpha = flash[i] * 0.55;
            ctx.fillStyle = colors.vault;
            ctx.fillRect(x, y, cell, cell);
          }

          let n = 0;
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              if ((dr || dc) && inside(c + dc, r + dr) && grid[idx(c + dc, r + dr)] === MASS) n++;
            }
          }
          if (n > 0) {
            ctx.globalAlpha = 0.75;
            ctx.fillStyle = v === VAULT ? colors.vault : colors.digit;
            ctx.fillText(String(n), x + cell / 2, y + cell / 2 + 0.5);
          }
        }
      }

      // Cursor highlight, like a scanner over the grid.
      if (hover.c > -50) {
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const c = hover.c + dc, r = hover.r + dr;
            if (!inside(c, r)) continue;
            const d = Math.max(Math.abs(dc), Math.abs(dr));
            ctx.globalAlpha = d === 0 ? 0.55 : d === 1 ? 0.3 : 0.12;
            ctx.fillStyle = colors.vault;
            ctx.fillRect(c * cell, r * cell, cell, cell);
          }
        }
      }
      ctx.globalAlpha = 1;
    };

    const warmUp = (t: number, steps: number) => {
      seed(t);
      for (let s = 0; s < steps; s++) step(t + s * STEP_MS);
    };

    const resize = () => {
      const rect = root.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cell = w < 480 ? 14 : 18;
      cols = Math.ceil(w / cell);
      rows = Math.ceil(h / cell);
      vaultStart = Math.round(cols * VAULT_FRACTION);
      root.style.setProperty("--vault-x", `${(vaultStart * cell) / w * 100}%`);
      warmUp(performance.now(), variant === "bad" ? 45 : 70);
      draw();
    };

    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - lastStep < STEP_MS) return;
      lastStep = t;
      step(t);
      draw();
    };

    const sync = () => {
      const shouldRun = !reduceMotion.matches && inView && !document.hidden;
      if (shouldRun && !running) {
        running = true;
        raf = requestAnimationFrame(loop);
      } else if (!shouldRun && running) {
        running = false;
        cancelAnimationFrame(raf);
      }
    };

    const onMove = (e: PointerEvent) => {
      const rect = root.getBoundingClientRect();
      hover.c = Math.floor((e.clientX - rect.left) / cell);
      hover.r = Math.floor((e.clientY - rect.top) / cell);
      if (!running) draw();
    };
    const onLeave = () => {
      hover.c = hover.r = -99;
      if (!running) draw();
    };

    readColors();
    resize();
    sync();

    const ro = new ResizeObserver(resize);
    ro.observe(root);
    const io = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    io.observe(root);
    const mo = new MutationObserver(() => {
      readColors();
      draw();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    document.addEventListener("visibilitychange", sync);
    reduceMotion.addEventListener("change", sync);
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerleave", onLeave);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduceMotion.removeEventListener("change", sync);
      root.removeEventListener("pointermove", onMove);
      root.removeEventListener("pointerleave", onLeave);
    };
  }, [variant]);

  return (
    <div className={`pixel-takeover is-${variant}`} ref={rootRef} aria-hidden="true">
      <canvas ref={canvasRef} />
      <span className="px-label px-label-left">{variant === "bad" ? "HIJACK SPREADS" : "HIJACK REFUSED"}</span>
      <span className="px-label px-label-right">VAULT 0x7f…a92c</span>
    </div>
  );
}
