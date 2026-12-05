// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useRef } from "react";

/**
 * Ambient visuals for the app pages: one background per page (ASCII or pixel, never the same twice) and
 * small animated signs in the bottom-right corner of cards, alternating pixel and ASCII. Decorative only
 * (aria-hidden), drawn on canvas at a low frame rate, paused off screen or in a hidden tab, and a single
 * still frame under prefers-reduced-motion.
 */

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";
const WARN = "#e8b04a";

type Env = { color: () => string; gain: () => number; bad: () => string };
type Draw = (ctx: CanvasRenderingContext2D, t: number, w: number, h: number, env: Env) => void;

/** Runs `draw` at `fps` while the canvas is visible; one frame if motion is reduced. */
function useCanvas(draw: Draw, fps: number, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let last = 0;
    let visible = true;
    let w = 0;
    let h = 0;
    let cyan = "#00b4f0";
    let bad = "#fb707a";
    let gain = 1;
    let readAt = -Infinity;
    const read = () => {
      const now = performance.now();
      if (now - readAt < 1000) return;
      const css = getComputedStyle(canvas);
      cyan = css.getPropertyValue("--cyan").trim() || cyan;
      bad = css.getPropertyValue("--bad").trim() || bad;
      gain = Number(css.getPropertyValue("--field-strength")) || 1;
      readAt = now;
    };
    const env: Env = { color: () => (read(), cyan), gain: () => (read(), gain), bad: () => (read(), bad) };
    const frame = (now: number) => {
      ctx.clearRect(0, 0, w, h);
      drawRef.current(ctx, now / 1000, w, h, env);
    };
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const r = canvas.getBoundingClientRect();
      w = r.width;
      h = r.height;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      frame(reduce ? 4000 : performance.now());
    };
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden || now - last < 1000 / fps) return;
      last = now;
      frame(now);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
    io.observe(canvas);
    resize();
    if (!reduce) raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- redraw when the inputs change
  }, deps);
  return ref;
}

/** Small deterministic hash → [0, 1). */
function rand(a: number, b = 0, c = 0) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35) ^ Math.imul(c + 1, 0x27d4eb2f);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296;
}

function seedOf(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/* ------------------------------------------------------------------------------------------------ */
/* Backgrounds                                                                                       */
/* ------------------------------------------------------------------------------------------------ */

const RAMP = " .·:-=+*";
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

export type FieldVariant = "rain" | "dither" | "radar" | "blocks";

/**
 * Page backgrounds:
 *  - `rain` (ASCII): slow columns of verdict glyphs falling like a ticker, for /live.
 *  - `dither` (pixel): ordered-dither waves in square pixels, for the wallet page.
 *  - `radar` (ASCII): a sweep between you and your guardian, for /recover.
 *  - `blocks` (pixel): a block grid where a new row lights up as each block lands, for /admin.
 */
export function PageField({ variant }: { variant: FieldVariant }) {
  const ref = useCanvas(
    (ctx, t, w, h, env) => {
      const gain = env.gain();
      const color = env.color();
      ctx.fillStyle = color;
      if (variant === "rain") rain(ctx, t, w, h, gain);
      else if (variant === "dither") dither(ctx, t, w, h, gain);
      else if (variant === "radar") radar(ctx, t, w, h, gain);
      else blocks(ctx, t, w, h, gain);
      ctx.globalAlpha = 1;
    },
    variant === "dither" || variant === "blocks" ? 12 : 18,
    [variant],
  );
  return <canvas ref={ref} className={`app-field app-field-page app-field-${variant}`} aria-hidden="true" />;
}

const RAIN = "0123456789abcdef·:✓×→$";

function rain(ctx: CanvasRenderingContext2D, t: number, w: number, h: number, gain: number) {
  const cell = 18;
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  ctx.font = `12px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let x = 0; x < cols; x++) {
    if (rand(x, 7) > 0.42) continue; // sparse columns
    const speed = 1.5 + rand(x, 3) * 3.5;
    const len = 6 + Math.floor(rand(x, 5) * 12);
    const span = rows + len + 8;
    const head = (t * speed + rand(x, 9) * span) % span;
    for (let k = 0; k < len; k++) {
      const y = Math.floor(head) - k;
      if (y < 0 || y >= rows) continue;
      const fade = (1 - k / len) * (1 - y / rows);
      const tick = Math.floor(t * speed * 0.6 + k);
      const ch = RAIN[Math.floor(rand(x, y, tick) * RAIN.length)];
      ctx.globalAlpha = (k === 0 ? 0.55 : 0.05 + 0.18 * fade) * gain * (0.4 + 0.6 * (1 - y / rows));
      ctx.fillText(ch, x * cell + cell / 2, y * cell + cell / 2);
    }
  }
}

function dither(ctx: CanvasRenderingContext2D, t: number, w: number, h: number, gain: number) {
  const p = 8;
  const cols = Math.ceil(w / p);
  const rows = Math.ceil(h / p);
  for (let y = 0; y < rows; y++) {
    const fade = 1 - y / rows;
    for (let x = 0; x < cols; x++) {
      const v =
        0.5 +
        0.3 * Math.sin(x * 0.045 + t * 0.4 + Math.sin(y * 0.03 + t * 0.15) * 2.4) +
        0.2 * Math.sin(y * 0.06 - t * 0.3 + x * 0.01);
      const level = v * fade * 0.62; // keep it sparse
      if (level <= BAYER[(y & 3) * 4 + (x & 3)]) continue;
      const sparkle = rand(x, y, Math.floor(t * 3)) < 0.004 ? 3 : 1;
      ctx.globalAlpha = Math.min(0.6, 0.06 * gain * sparkle * (0.5 + fade));
      ctx.fillRect(x * p, y * p, p - 2, p - 2);
    }
  }
}

function radar(ctx: CanvasRenderingContext2D, t: number, w: number, h: number, gain: number) {
  const cell = 16;
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  const cx = cols * (w > 900 ? 0.72 : 0.5);
  const cy = rows * (w > 900 ? 0.78 : 0.3);
  const sweep = (t * 0.7) % (Math.PI * 2);
  ctx.font = `11px ${MONO}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // You (centre) and your guardian (on the rings), with a dotted handoff between.
  const ga = t * 0.12 + 2.2;
  const gx = cx + Math.cos(ga) * 11 * 1.9;
  const gy = cy + Math.sin(ga) * 11;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const dx = (x - cx) / 1.9;
      const dy = y - cy;
      const d = Math.hypot(dx, dy);
      let a = 0;
      let ch = "";
      const ring = d % 5.5;
      if (ring < 0.5 && d > 1) {
        ch = "·";
        a = 0.24;
      }
      const ang = (Math.atan2(dy, dx) + Math.PI * 2) % (Math.PI * 2);
      const behind = (sweep - ang + Math.PI * 2) % (Math.PI * 2);
      if (behind < 0.9 && d < 26) {
        const k = 1 - behind / 0.9;
        if (rand(x, y, Math.floor(t)) < 0.35 * k + 0.05) {
          ch = ring < 0.5 ? "+" : rand(y, x) < 0.5 ? ":" : ".";
          a = Math.max(a, 0.12 + 0.42 * k);
        }
      }
      if (!ch) continue;
      ctx.globalAlpha = a * gain * Math.max(0, 1 - d / 34);
      ctx.fillText(ch, x * cell + cell / 2, y * cell + cell / 2);
    }
  }
  // The handoff: dots travelling from the guardian to you.
  const steps = 18;
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const x = gx + (cx - gx) * f;
    const y = gy + (cy - gy) * f;
    const pulse = ((f - t * 0.35) % 1 + 1) % 1 < 0.12 ? 0.55 : 0.12;
    ctx.globalAlpha = pulse * gain;
    ctx.fillText("·", x * cell + cell / 2, y * cell + cell / 2);
  }
  const beat = 0.5 + 0.4 * Math.sin(t * 2.4);
  ctx.globalAlpha = beat * gain;
  ctx.fillText("◆", cx * cell + cell / 2, cy * cell + cell / 2);
  ctx.globalAlpha = (0.9 - beat * 0.5) * gain;
  ctx.fillText("◇", gx * cell + cell / 2, gy * cell + cell / 2);
}

function blocks(ctx: CanvasRenderingContext2D, t: number, w: number, h: number, gain: number) {
  const p = 14;
  const cols = Math.ceil(w / p);
  const rows = Math.ceil(h / p);
  const period = 2.4;
  const n = Math.floor(t / period);
  const age = (t % period) / period;
  for (let y = 0; y < rows; y++) {
    const block = n - y; // row y shows block n - y; the top row is the newest
    const fade = 1 - y / rows;
    for (let x = 0; x < cols; x++) {
      const filled = rand(x, block) < 0.18 + 0.12 * Math.sin(block * 0.7);
      if (!filled) continue;
      let a = 0.03 + 0.04 * fade;
      if (y === 0) a = 0.06 + 0.22 * (1 - age);
      ctx.globalAlpha = a * gain * fade;
      ctx.fillRect(x * p, y * p, p - 3, p - 3);
    }
  }
}

/**
 * Background for /vault: a quiet grid of glyphs drifting on a slow wave. Every few seconds a scan sweeps
 * across and leaves the vault's own address behind in hex: derived from the name, in your browser.
 */
export function VaultField({ address }: { address?: string }) {
  const hex = (address ?? "").replace(/^0x/, "").toLowerCase() || "0000000000000000000000000000000000000000";
  const seed = seedOf(hex);
  const ref = useCanvas(
    (ctx, t, w, h, env) => {
      const gain = env.gain();
      const cell = 16;
      const cols = Math.ceil(w / cell);
      const rows = Math.ceil(h / cell);
      const period = 7;
      const cycle = Math.floor(t / period);
      const scanX = ((t % period) / period) * (cols + 24) - 12;
      ctx.font = `11px ${MONO}`;
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillStyle = env.color();
      const ox = (seed % 97) / 10;
      const oy = (seed % 89) / 10;
      for (let y = 0; y < rows; y++) {
        const fade = 1 - y / rows;
        for (let x = 0; x < cols; x++) {
          const v =
            0.5 +
            0.25 * Math.sin(x * 0.21 + ox + t * 0.35) +
            0.25 * Math.sin(y * 0.33 - oy + t * 0.22 + Math.sin(x * 0.07 + t * 0.1) * 2);
          let ch = RAMP[Math.min(RAMP.length - 1, Math.floor(v * v * RAMP.length))];
          let a = 0.05 + v * 0.07;
          const behind = scanX - x;
          if (behind > 0 && behind < 18 && rand(x, y, cycle) < 0.28) {
            ch = hex[(x + y * 7 + seed) % hex.length];
            a = 0.08 + 0.34 * Math.max(0, 1 - behind / 18);
          }
          if (Math.abs(behind) < 0.8) a = 0.5;
          a *= fade * gain;
          if (ch === " " || a < 0.02) continue;
          ctx.globalAlpha = a;
          ctx.fillText(ch, x * cell + cell / 2, y * cell + cell / 2);
        }
      }
      ctx.globalAlpha = 1;
    },
    18,
    [hex],
  );
  return <canvas ref={ref} className="app-field" aria-hidden="true" />;
}

/* ------------------------------------------------------------------------------------------------ */
/* Corner glyphs                                                                                     */
/* ------------------------------------------------------------------------------------------------ */

export type GlyphKind =
  // Pixel
  | { kind: "status"; status: "unclaimed" | "claimPending" | "claimed" | "changePending" }
  | { kind: "owner"; owner?: string }
  | { kind: "contract"; deployed: boolean }
  | { kind: "hourglass"; active: boolean }
  | { kind: "clock"; active: boolean }
  | { kind: "faceid" }
  | { kind: "pair"; linked: boolean }
  | { kind: "fuel"; level: number; low?: boolean }
  | { kind: "lock" }
  // ASCII
  | { kind: "coins"; empty: boolean }
  | { kind: "shield"; hits: number }
  | { kind: "ticker"; seed: string }
  | { kind: "ripple" }
  | { kind: "search" }
  | { kind: "signal" }
  | { kind: "names"; count: number }
  | { kind: "handoff"; step: number };

const ASCII_KINDS = new Set(["coins", "shield", "ticker", "ripple", "search", "signal", "names", "handoff"]);

const N = 9; // pixel grid
const P = 6; // pixel size
const G = 1; // gap
const SIZE = N * (P + G) - G; // 62
const ACOLS = 7;
const AROWS = 6;
const CW = SIZE / ACOLS;
const CH = SIZE / AROWS;

type Px = (x: number, y: number, a: number, c?: string) => void;
type Tx = (x: number, y: number, ch: string, a: number, c?: string) => void;

/** A small animated sign for the bottom-right corner of a card, pixel or ASCII by kind. */
export function Glyph(props: GlyphKind) {
  const key = JSON.stringify(props);
  const ascii = ASCII_KINDS.has(props.kind);
  const ref = useCanvas(
    (ctx, t, _w, _h, env) => {
      const color = env.color();
      if (ascii) {
        ctx.font = `600 11px ${MONO}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const tx: Tx = (x, y, ch, a, c) => {
          if (a <= 0 || ch === " ") return;
          ctx.globalAlpha = Math.min(1, a);
          ctx.fillStyle = c ?? color;
          ctx.fillText(ch, x * CW + CW / 2, y * CH + CH / 2 + 0.5);
        };
        drawAscii(tx, t, props, env);
      } else {
        const px: Px = (x, y, a, c) => {
          if (a <= 0) return;
          ctx.globalAlpha = Math.min(1, a);
          ctx.fillStyle = c ?? color;
          ctx.fillRect(x * (P + G), y * (P + G), P, P);
        };
        for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) px(x, y, 0.1);
        drawPixel(px, t, props, env);
      }
      ctx.globalAlpha = 1;
    },
    12,
    [key],
  );
  return <canvas ref={ref} className="app-glyph" style={{ width: SIZE, height: SIZE }} aria-hidden="true" />;
}

/** Kept for /vault's stat cards. */
export const PixelGlyph = Glyph;

/** Perimeter of the 9×9 grid inset by one, clockwise from the top-left. */
const RING: [number, number][] = (() => {
  const r: [number, number][] = [];
  for (let x = 1; x < 8; x++) r.push([x, 1]);
  for (let y = 2; y < 8; y++) r.push([7, y]);
  for (let x = 6; x > 0; x--) r.push([x, 7]);
  for (let y = 6; y > 1; y--) r.push([1, y]);
  return r;
})();

const CUBE_EDGE: [number, number][] = [
  [4, 0], [5, 0], [6, 1], [7, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 6], [7, 7], [6, 7], [5, 8], [4, 8],
  [3, 8], [2, 7], [1, 7], [0, 6], [0, 5], [0, 4], [0, 3], [0, 2], [1, 1], [2, 1], [3, 0],
];
const CUBE_INNER: [number, number][] = [[4, 4], [4, 5], [4, 6], [4, 7], [3, 3], [2, 3], [1, 2], [5, 3], [6, 3], [7, 2]];

function drawPixel(px: Px, t: number, g: GlyphKind, env: Env) {
  switch (g.kind) {
    case "status": {
      if (g.status === "unclaimed") {
        // A dashed frame with one bright pixel running around it: open, waiting for an owner.
        const head = Math.floor(t * 8) % RING.length;
        RING.forEach(([x, y], i) => {
          const d = (head - i + RING.length) % RING.length;
          px(x, y, i % 2 === 0 ? 0.3 : 0.12);
          if (d < 5) px(x, y, 1 - d * 0.2);
        });
      } else if (g.status === "claimed") {
        RING.forEach(([x, y]) => px(x, y, 0.75));
        const b = 0.55 + 0.45 * Math.sin(t * 2.2);
        for (const [x, y] of [[3, 4], [4, 5], [5, 4], [6, 3]] as const) px(x - 0.5, y, b);
      } else {
        const fill = Math.floor((t * 5) % (RING.length + 6));
        RING.forEach(([x, y], i) => px(x, y, i < fill ? 0.9 : 0.15, WARN));
        const blink = Math.floor(t * 2) % 2 ? 0.9 : 0.25;
        px(4, 3, blink, WARN);
        px(4, 4, blink, WARN);
        px(4, 6, blink, WARN);
      }
      return;
    }
    case "owner": {
      if (!g.owner) {
        const f = Math.floor(t * 6);
        for (let y = 1; y < 8; y++) for (let x = 1; x < 8; x++) if (rand(x, y, f) < 0.22) px(x, y, 0.15 + rand(y, x, f) * 0.35);
        return;
      }
      const hex = g.owner.replace(/^0x/, "").toLowerCase();
      const scan = Math.floor(t * 4) % 12;
      for (let y = 0; y < 7; y++) {
        for (let x = 0; x < 4; x++) {
          if (parseInt(hex[(y * 4 + x) % hex.length], 16) % 2 !== 1) continue;
          const a = y + 1 === scan ? 1 : 0.7;
          px(x + 1, y + 1, a);
          px(7 - x, y + 1, a);
        }
      }
      return;
    }
    case "contract": {
      if (g.deployed) {
        for (let y = 1; y < 8; y++) for (let x = 1; x < 8; x++) px(x, y, y <= 3 ? 0.85 : x < 4 ? 0.55 : 0.35);
        CUBE_EDGE.forEach(([x, y]) => px(x, y, 0.95));
        return;
      }
      const head = Math.floor(t * 9) % (CUBE_EDGE.length + CUBE_INNER.length + 8);
      CUBE_EDGE.forEach(([x, y], i) => {
        px(x, y, i % 2 === 0 ? 0.28 : 0.1);
        const d = head - i;
        if (d >= 0 && d < 4) px(x, y, 1 - d * 0.22);
      });
      CUBE_INNER.forEach(([x, y], i) => {
        const d = head - CUBE_EDGE.length - i;
        px(x, y, d >= 0 && d < 4 ? 0.8 - d * 0.18 : 0.08);
      });
      return;
    }
    case "hourglass": {
      // Sand runs from the top bulb to the bottom; amber while a claim window is open.
      const c = g.active ? WARN : undefined;
      for (let x = 1; x < 8; x++) {
        px(x, 0, 0.8, c);
        px(x, 8, 0.8, c);
      }
      const shape = [[1, 7], [2, 6], [3, 5], [4, 4], [3, 5], [2, 6], [1, 7]];
      const cycle = g.active ? 3 : 8;
      const f = (t % cycle) / cycle; // 0..1 sand moved
      shape.forEach(([a, b], i) => {
        const y = i + 1;
        px(a, y, 0.45, c);
        px(b, y, 0.45, c);
        for (let x = a + 1; x < b; x++) {
          const top = y < 4 && (3 - y) / 3 >= f * 0.95;
          const bottom = y > 4 && (y - 4) / 3 <= f + 0.05 && y - 4 <= Math.ceil(f * 3);
          if (top || bottom) px(x, y, 0.85, c);
        }
      });
      if (Math.floor(t * 6) % 2) px(4, 4, 0.9, c);
      else px(4, 5, 0.9, c);
      return;
    }
    case "clock": {
      // A face and a hand sweeping; a withdrawal is waiting out its delay.
      const c = g.active ? WARN : undefined;
      const face: [number, number][] = [[3, 0], [4, 0], [5, 0], [6, 1], [7, 2], [8, 3], [8, 4], [8, 5], [7, 6], [6, 7], [5, 8], [4, 8], [3, 8], [2, 7], [1, 6], [0, 5], [0, 4], [0, 3], [1, 2], [2, 1]];
      face.forEach(([x, y], i) => px(x, y, i % 5 === 0 ? 0.85 : 0.35, c));
      const a = t * (g.active ? 2.4 : 0.8) - Math.PI / 2;
      for (let r = 0; r <= 3; r++) px(Math.round(4 + Math.cos(a) * r), Math.round(4 + Math.sin(a) * r), r === 0 ? 1 : 0.9 - r * 0.12, c);
      px(4, 3, 0.6, c);
      return;
    }
    case "faceid": {
      // Four corners and a scan line moving down: sign in with your face or fingerprint.
      const corners: [number, number][] = [[0, 0], [1, 0], [0, 1], [7, 0], [8, 0], [8, 1], [0, 7], [0, 8], [1, 8], [8, 7], [8, 8], [7, 8]];
      corners.forEach(([x, y]) => px(x, y, 0.9));
      const scan = (t * 5) % 12;
      for (let x = 2; x < 7; x++) if (Math.floor(scan) >= 2 && Math.floor(scan) <= 6) px(x, Math.floor(scan), 0.9);
      const blink = Math.floor(t * 0.8) % 5 === 0;
      px(3, 3, blink ? 0.2 : 0.7);
      px(5, 3, blink ? 0.2 : 0.7);
      px(4, 4, 0.4);
      for (const x of [3, 4, 5]) px(x, 6, 0.6);
      return;
    }
    case "pair": {
      // Two keys, a link between them; dots run across when they're linked.
      for (const [x, y] of [[1, 2], [2, 2], [1, 3], [2, 3], [6, 5], [7, 5], [6, 6], [7, 6]] as const) px(x, y, 0.85);
      const path: [number, number][] = [[3, 3], [4, 3], [4, 4], [4, 5], [5, 5]];
      const head = Math.floor(t * 5) % (path.length + 3);
      path.forEach(([x, y], i) => px(x, y, g.linked ? (i === head ? 1 : 0.35) : i % 2 ? 0.25 : 0.1));
      return;
    }
    case "fuel": {
      // A gauge that drains and refills slightly: gas left on the relayer.
      const c = g.low ? env.bad() : undefined;
      for (let y = 0; y < N; y++) {
        px(1, y, 0.45, c);
        px(7, y, 0.45, c);
      }
      const level = Math.max(0.1, Math.min(1, g.level));
      const wobble = Math.sin(t * 1.4) * 0.04;
      const filled = Math.round((level + wobble) * 7);
      for (let y = 0; y < 7; y++) {
        const row = 7 - y;
        for (let x = 2; x < 7; x++) if (y < filled) px(x, row, y === filled - 1 ? 0.95 : 0.55, c);
      }
      const bubble = Math.floor(t * 4) % 9;
      if (bubble < filled) px(3 + (bubble % 3), 7 - bubble, 1, c);
      return;
    }
    case "lock": {
      // A padlock with no keyhole: nothing to unlock, nothing to upgrade.
      for (const [x, y] of [[3, 0], [4, 0], [5, 0], [2, 1], [6, 1], [2, 2], [6, 2], [2, 3], [6, 3]] as const) px(x, y, 0.7);
      for (let y = 4; y < 9; y++) for (let x = 1; x < 8; x++) px(x, y, 0.55);
      const shine = Math.floor(t * 3) % 14;
      for (let y = 4; y < 9; y++) if (shine - y >= 0 && shine - y < 2) px(1 + ((shine - y) % 7), y, 1);
      return;
    }
    default:
      return;
  }
}

function drawAscii(tx: Tx, t: number, g: GlyphKind, env: Env) {
  switch (g.kind) {
    case "coins": {
      // A coin drops into an empty tray; a funded vault shows the stack shimmering.
      for (let x = 0; x < ACOLS; x++) tx(x, 5, "▔", 0.5);
      if (g.empty) {
        const fall = (t * 3) % 7;
        const y = Math.min(4, Math.floor(fall));
        if (fall < 5.2) tx(3, y, "$", 0.95);
        else {
          tx(2, 4, "·", 0.6);
          tx(4, 4, "·", 0.6);
        }
        return;
      }
      const stacks = [2, 3, 4, 3, 2];
      stacks.forEach((n, i) => {
        for (let k = 0; k < n; k++) {
          const lit = Math.floor(t * 4) % 6 === k;
          tx(i + 1, 4 - k, k === n - 1 ? "≡" : "=", lit ? 1 : 0.55);
        }
      });
      return;
    }
    case "shield": {
      // A shield; when something was refused, an × flickers inside it.
      const rows = ["╭─────╮", "│     │", "│     │", "│     │", "╰╮   ╭╯", " ╰───╯ "];
      rows.forEach((r, y) => [...r].forEach((ch, x) => tx(x, y, ch, 0.5)));
      if (g.hits > 0) {
        const on = Math.floor(t * 3) % 4 !== 0;
        const c = env.bad();
        tx(2, 2, "╲", on ? 0.95 : 0.3, c);
        tx(4, 2, "╱", on ? 0.95 : 0.3, c);
        tx(3, 3, "×", on ? 1 : 0.35, c);
        tx(2, 4, "╱", on ? 0.95 : 0.3, c);
        tx(4, 4, "╲", on ? 0.95 : 0.3, c);
      } else {
        const b = 0.5 + 0.4 * Math.sin(t * 2);
        tx(3, 2, "✓", b);
      }
      return;
    }
    case "ticker": {
      // Block hashes scrolling up, the newest at the bottom, brightest.
      const s = seedOf(g.seed);
      const n = Math.floor(t * 1.2);
      for (let y = 0; y < AROWS; y++) {
        const row = n + y;
        const age = AROWS - 1 - y;
        for (let x = 0; x < ACOLS; x++) {
          const ch = "0123456789abcdef"[Math.floor(rand(x, row, s) * 16)];
          tx(x, y, ch, age === 0 ? 0.95 : 0.12 + 0.1 * (AROWS - age));
        }
      }
      return;
    }
    case "ripple": {
      // Rings spreading out from the centre, like a fingerprint or a passkey being made.
      const cx = 3;
      const cy = 2.5;
      for (let y = 0; y < AROWS; y++)
        for (let x = 0; x < ACOLS; x++) {
          const d = Math.hypot((x - cx) * 0.9, y - cy);
          const w = (d - t * 2.2) % 2.2;
          const ww = (w + 2.2) % 2.2;
          const ch = ww < 0.5 ? "o" : ww < 1 ? ":" : ww < 1.5 ? "·" : " ";
          tx(x, y, ch, 0.25 + 0.6 * Math.max(0, 1 - d / 4.5));
        }
      return;
    }
    case "search": {
      // A cursor scanning a list of names, looking for the wallet.
      const head = Math.floor(t * 3) % AROWS;
      for (let y = 0; y < AROWS; y++) {
        const len = 3 + Math.floor(rand(y, 4) * 3);
        for (let x = 1; x < 1 + len; x++) tx(x, y, y === head ? "▬" : "─", y === head ? 0.95 : 0.22);
        if (y === head) tx(0, y, "›", 1);
      }
      return;
    }
    case "signal": {
      // Signal bars, rising and settling: connected to the network.
      const bars = "▁▂▃▄▅▆▇";
      for (let x = 0; x < ACOLS; x++) {
        const lvl = Math.floor(((Math.sin(t * 2 + x * 0.8) + 1) / 2) * 3) + x * 0.5;
        const ch = bars[Math.min(bars.length - 1, Math.floor(lvl))];
        tx(x, 4, ch, 0.35 + x * 0.09);
      }
      const dots = Math.floor(t * 2) % 4;
      for (let i = 0; i < 3; i++) tx(2 + i, 1, "·", i < dots ? 0.9 : 0.2);
      return;
    }
    case "names": {
      // Names scrolling past: the wallets that exist.
      const n = Math.floor(t * 1.5);
      const letters = "abcdefghijklmnoprstuvwy";
      for (let y = 0; y < AROWS; y++) {
        const row = n + y;
        tx(0, y, "@", g.count ? 0.6 : 0.2);
        const len = 3 + Math.floor(rand(row, 2) * 3);
        for (let x = 1; x <= len; x++) tx(x, y, letters[Math.floor(rand(x, row) * letters.length)], (y === AROWS - 1 ? 0.95 : 0.25) * (g.count ? 1 : 0.5));
      }
      return;
    }
    case "handoff": {
      // Old key → guardian → new key, the arrow moving along the step you're on.
      const marks = ["◇", "◆", "◇"];
      [0, 3, 6].forEach((x, i) => tx(x, 2, marks[i], i <= g.step ? 0.95 : 0.35));
      const seg = Math.min(g.step, 1);
      const pos = Math.floor(t * 4) % 3;
      for (let k = 1; k < 3; k++) tx(seg * 3 + k, 2, k === pos ? "→" : "·", k === pos ? 1 : 0.3);
      tx(0, 4, "k", 0.4);
      tx(3, 4, "g", 0.4);
      tx(6, 4, "k", 0.4);
      return;
    }
    default:
      return;
  }
}

/**
 * The DNSSEC chain behind a claim, drawn as ASCII: root → TLD → domain → `_payee` TXT. Signatures pulse
 * down the links; links light up as the claim steps complete (`stage` 0–3).
 */
export function ProofChain({ host, stage }: { host: string; stage: number }) {
  const labels = host.split(".");
  const tld = labels[labels.length - 1];
  const nodes = [".  root", `${tld}.`, host.length > 22 ? `…${host.slice(-21)}` : host, "_payee  TXT"];
  const sub = ["KSK · DNSKEY", "DS · DNSKEY", "DS · DNSKEY", stage >= 1 ? "payee=0x…" : "not read yet"];
  const ref = useCanvas(
    (ctx, t, w, h, env) => {
      const color = env.color();
      ctx.font = `600 12px ${MONO}`;
      ctx.textBaseline = "middle";
      const top = 18;
      const gap = (h - 36) / (nodes.length - 1);
      const x0 = 18;
      nodes.forEach((n, i) => {
        const y = top + i * gap;
        const on = i === 0 || stage >= 1;
        ctx.globalAlpha = on ? 0.95 : 0.4;
        ctx.fillStyle = color;
        ctx.fillRect(x0 - 5, y - 5, 10, 10);
        if (!on) {
          ctx.clearRect(x0 - 3, y - 3, 6, 6);
        }
        ctx.globalAlpha = on ? 1 : 0.45;
        ctx.fillText(n, x0 + 18, y - 7);
        ctx.font = `11px ${MONO}`;
        ctx.globalAlpha = on ? 0.6 : 0.3;
        ctx.fillText(sub[i], x0 + 18, y + 9);
        ctx.font = `600 12px ${MONO}`;
        if (i === nodes.length - 1) return;
        // The link down to the next node: a dotted rail with a signature pulse.
        const linkLit = stage >= 1;
        const steps = Math.max(4, Math.floor(gap / 9));
        const pulse = ((t * 0.9 + i * 0.33) % 1) * steps;
        for (let k = 1; k < steps; k++) {
          const yy = y + (gap * k) / steps;
          const d = Math.abs(k - pulse);
          ctx.globalAlpha = (linkLit ? 0.35 : 0.15) + (d < 1.2 ? (linkLit ? 0.6 : 0.25) * (1 - d / 1.2) : 0);
          ctx.fillRect(x0 - 1, yy - 1, 2, 2);
        }
      });
      // The vault at the end, once the claim is open.
      ctx.globalAlpha = 1;
      if (stage >= 3) {
        const y = top + (nodes.length - 1) * gap;
        const blink = 0.6 + 0.4 * Math.sin(t * 3);
        ctx.globalAlpha = blink;
        ctx.fillText("→ claim", Math.min(w - 70, x0 + 18 + ctx.measureText("_payee  TXT  ").width), y - 7);
      }
      ctx.globalAlpha = 1;
    },
    20,
    [host, stage],
  );
  return <canvas ref={ref} className="app-proofchain" aria-hidden="true" />;
}
