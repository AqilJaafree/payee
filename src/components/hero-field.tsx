// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useRef, useState } from "react";
import { vaultOf } from "@/lib/vault/config";

const HOSTS = ["weather.api", "forecast.tools", "maps.dev", "inference.ai", "news.feed"];
const CYCLE_MS = 3600;
const RAMP = " .·:-=+*#%@";
const HEX = "0123456789abcdef";
const ALPHAS = [0, 0.1, 0.17, 0.26, 0.38, 0.55, 0.78, 1];
const BUCKETS = ALPHAS.length;
const FONT_FAMILY = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

/**
 * The vault address of `host` as 40 lowercase hex digits: the real CREATE2 address when the vault
 * contracts are configured (`NEXT_PUBLIC_VAULT_FACTORY`, `NEXT_PUBLIC_VAULT_INIT_CODE_HASH`), otherwise a
 * stable illustrative stand-in.
 */
export function illustrativeAddress(host: string) {
  const real = vaultOf(host);
  if (real) return real.slice(2).toLowerCase();
  let out = "";
  let h = 0x811c9dc5;
  for (let round = 0; out.length < 40; round++) {
    for (let i = 0; i < host.length; i++) {
      h ^= host.charCodeAt(i) + round * 31;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out += h.toString(16).padStart(8, "0");
  }
  return out.slice(0, 40);
}

const ADDRESSES = HOSTS.map(illustrativeAddress);

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function cellHash(c: number, r: number) {
  let h = Math.imul(c, 374761393) + Math.imul(r, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Full-bleed ASCII flow field for the hero. Characters drift through a warped,
 * fluid-like field and spiral into a "vault" ring whose glyphs spell the
 * address derived from the current host. Each new host sends a wave inward.
 */
export function HeroField() {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const indexRef = useRef(0);
  const pulseRef = useRef(-Infinity);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      indexRef.current = (indexRef.current + 1) % HOSTS.length;
      setIndex(indexRef.current);
      pulseRef.current = performance.now();
    }, CYCLE_MS);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!root || !canvas || !ctx) return;
    const hero = root.parentElement ?? root;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let w = 0, h = 0, cw = 8, ch = 16, cols = 0, rows = 0;
    let cx = 0, cy = 0, R = 160, mobile = false;
    let color = "#00b4f0";
    let raf = 0, running = false, inView = true, last = 0, lastDrawT = 4000;
    const pointer = { x: -9999, y: -9999, inside: false, strength: 0 };

    const readColor = () => {
      color = getComputedStyle(document.documentElement).getPropertyValue("--cyan").trim() || "#00b4f0";
    };

    const draw = (t: number) => {
      lastDrawT = t;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = color;

      const address = ADDRESSES[indexRef.current];
      const since = (t - pulseRef.current) / 1000;
      const waveOn = since >= 0 && since < 1.8;
      const waveR = R * (3.2 - 2.2 * Math.min(1, since / 1.1));
      const waveFade = waveOn ? 1 - since / 1.8 : 0;
      const ringBoost = since > 0.9 && since < 1.8 ? 1 - (since - 0.9) / 0.9 : 0;
      const ringWidth = ch * 0.75;
      const ringCells = Math.max(40, Math.round((Math.PI * 2 * R) / cw));
      const tFlow = t * 0.00022;
      const chars = new Array<string>(cols);
      const buckets = new Uint8Array(cols);

      for (let r = 0; r < rows; r++) {
        const y = r * ch + ch / 2;
        const textFade = mobile ? smoothstep(cy - R * 2.3, cy - R * 1.25, y) : 1;
        buckets.fill(0);

        for (let c = 0; c < cols; c++) {
          const x = c * cw + cw / 2;
          const dx = x - cx;
          const dy = y - cy;
          const d = Math.hypot(dx, dy);
          const rn = d / R;
          const a = Math.atan2(dy, dx);
          const hash = cellHash(c, r);

          // Vault ring: glyphs of the derived address, slowly rotating.
          const ringDist = Math.abs(d - R);
          if (ringDist < ringWidth) {
            const turn = ((a / (Math.PI * 2) + 0.5 + t * 0.000035) % 1 + 1) % 1;
            chars[c] = address[Math.floor(turn * ringCells) % 40];
            const ring = 1 - ringDist / ringWidth;
            buckets[c] = Math.min(BUCKETS - 1, Math.round(4 + ring * 2 + ringBoost * 1.5));
            continue;
          }

          // Ambient fluid: domain-warped sines drifting slowly.
          const fx = x * 0.0055;
          const fy = y * 0.0085;
          const warp =
            Math.sin(fx + Math.sin(fy * 1.7 + tFlow * 3) * 1.5 + tFlow * 2) +
            Math.cos(fy - Math.sin(fx * 1.3 - tFlow * 2.2) * 1.6 - tFlow);
          let ambient = warp * 0.25 + 0.5;
          ambient = ambient * ambient * 0.42;

          // Spiral streams flowing into the vault.
          const swirl = a + 1.7 / (rn + 0.35);
          const arms = Math.sin(swirl * 4 + rn * 3.2 + t * 0.0017) * 0.5 + 0.5;
          let stream = rn > 1 ? arms * arms * arms * Math.exp(-(rn - 1) / 2.3) : 0;

          if (rn < 1) {
            // Calm interior so the readout stays legible.
            ambient *= rn < 0.86 ? 0.05 : 0.3;
            stream = 0;
          }

          let v = ambient + stream * 0.95;

          if (waveOn) {
            const wd = (d - waveR) / (ch * 1.6);
            v += Math.exp(-wd * wd) * waveFade * 0.75;
          }

          if (pointer.strength > 0.01) {
            const pd = Math.hypot(x - pointer.x, y - pointer.y);
            if (pd < 260) {
              const fall = Math.exp(-(pd * pd) / (130 * 130));
              v += fall * (0.45 + 0.45 * Math.sin(pd * 0.085 - t * 0.006)) * pointer.strength;
            }
          }

          if (!mobile) v *= 0.04 + 0.96 * smoothstep(w * 0.4, w * 0.62, x);
          v *= textFade;

          const b = Math.min(BUCKETS - 1, Math.floor(v * BUCKETS));
          if (b <= 0) continue;

          if (stream > 0.62 && v > 0.7 && hash % 3 === 0) {
            // Bright stream cells read as hex: value in transit.
            chars[c] = HEX[(hash + Math.floor(t * 0.0025 + (hash & 255) * 0.01)) & 15];
          } else {
            chars[c] = RAMP[Math.min(RAMP.length - 1, 1 + Math.floor(v * (RAMP.length - 1)))];
          }
          buckets[c] = b;
        }

        // One fillText per alpha bucket per row; spaces keep the monospace grid aligned.
        for (let b = 1; b < BUCKETS; b++) {
          let line = "";
          let any = false;
          for (let c = 0; c < cols; c++) {
            if (buckets[c] === b) {
              line += chars[c];
              any = true;
            } else {
              line += " ";
            }
          }
          if (!any) continue;
          ctx.globalAlpha = ALPHAS[b];
          ctx.fillText(line, 0, r * ch);
        }
      }
      ctx.globalAlpha = 1;
    };

    const resize = () => {
      const rect = root.getBoundingClientRect();
      w = rect.width;
      h = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      mobile = w < 900;
      const fontSize = mobile ? 11 : 13;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `${fontSize}px ${FONT_FAMILY}`;
      ctx.textBaseline = "top";
      cw = ctx.measureText("M").width || fontSize * 0.6;
      ch = Math.round(fontSize * 1.3);
      cols = Math.ceil(w / cw) + 1;
      rows = Math.ceil(h / ch) + 1;

      if (mobile) {
        R = Math.min(w * 0.3, 118);
        cx = w * 0.5;
        cy = h - R - 64;
      } else {
        R = Math.max(120, Math.min(w * 0.14, h * 0.27, 185));
        cx = w * 0.72;
        cy = h * 0.5;
      }
      root.style.setProperty("--vx", `${cx}px`);
      root.style.setProperty("--vy", `${cy}px`);
      root.style.setProperty("--vr", `${R}px`);
      if (!running) draw(lastDrawT);
    };

    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 33) return; // ~30fps is plenty for ASCII
      last = t;
      pointer.strength += ((pointer.inside ? 1 : 0) - pointer.strength) * 0.08;
      draw(t);
    };

    const start = () => {
      if (running || reduceMotion.matches || !inView || document.hidden) return;
      running = true;
      raf = requestAnimationFrame(loop);
    };

    const stop = () => {
      running = false;
      cancelAnimationFrame(raf);
    };

    const sync = () => {
      if (reduceMotion.matches || !inView || document.hidden) {
        stop();
        draw(lastDrawT);
      } else {
        start();
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const rect = root.getBoundingClientRect();
      pointer.x = e.clientX - rect.left;
      pointer.y = e.clientY - rect.top;
      pointer.inside = e.pointerType === "mouse";
    };
    const onPointerLeave = () => {
      pointer.inside = false;
    };

    readColor();
    resize();
    sync();

    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(root);
    const intersection = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    intersection.observe(root);
    const themeObserver = new MutationObserver(() => {
      readColor();
      if (!running) draw(lastDrawT);
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });

    document.addEventListener("visibilitychange", sync);
    reduceMotion.addEventListener("change", sync);
    hero.addEventListener("pointermove", onPointerMove);
    hero.addEventListener("pointerleave", onPointerLeave);

    return () => {
      stop();
      resizeObserver.disconnect();
      intersection.disconnect();
      themeObserver.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduceMotion.removeEventListener("change", sync);
      hero.removeEventListener("pointermove", onPointerMove);
      hero.removeEventListener("pointerleave", onPointerLeave);
    };
  }, []);

  const host = HOSTS[index];
  const address = ADDRESSES[index];

  return (
    <div className="hero-field" ref={rootRef}>
      <canvas ref={canvasRef} aria-hidden="true" />
      <div className="hero-scrim" aria-hidden="true" />
      <div className="vault-readout" aria-hidden="true">
        <span className="readout-label">HOST</span>
        <strong className="readout-host readout-swap" key={`h-${host}`}>{host}</strong>
        <span className="readout-op">↓ CREATE2 ↓</span>
        <strong className="readout-addr readout-swap" key={`a-${host}`}>0x{address.slice(0, 4)}…{address.slice(-4)}</strong>
        <span className="readout-note">ILLUSTRATIVE VAULT</span>
      </div>
    </div>
  );
}
