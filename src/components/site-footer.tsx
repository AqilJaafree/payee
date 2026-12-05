// SPDX-License-Identifier: MIT
"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { illustrativeAddress } from "./hero-field";
import { normalizeHost, vaultsLive } from "@/lib/vault/config";
import { chain } from "@/lib/wallet/chain";
import { VAULT_PARENT, WALLET_PARENT } from "@/lib/ens-names";

// 5×7 pixel font for the wordmark.
const GLYPHS: Record<string, string[]> = {
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  ".": [".", ".", ".", ".", ".", ".", "#"],
};
const WORD = ["P", "A", "Y", "E", "E", "."];
const SUB = 3; // each font pixel is split into 3×3 particles

type Particle = { hx: number; hy: number; x: number; y: number; vx: number; vy: number; accent: boolean };

function PixelWordmark() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!wrap || !canvas || !ctx) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let w = 0, h = 0, size = 4, parts: Particle[] = [];
    let raf = 0, running = false, inView = false, t0 = 0;
    const pointer = { x: -9999, y: -9999, on: false };

    const build = () => {
      const rect = wrap.getBoundingClientRect();
      w = rect.width;
      const cols = WORD.reduce((n, g) => n + GLYPHS[g][0].length, 0) + WORD.length - 1;
      const fontPx = w / cols;
      size = fontPx / SUB;
      h = Math.ceil(fontPx * 7);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      parts = [];
      let gx = 0;
      for (const g of WORD) {
        const glyph = GLYPHS[g];
        glyph.forEach((line, r) =>
          [...line].forEach((ch, c) => {
            if (ch !== "#") return;
            for (let sy = 0; sy < SUB; sy++)
              for (let sx = 0; sx < SUB; sx++) {
                const hx = (gx + c) * fontPx + sx * size;
                const hy = r * fontPx + sy * size;
                parts.push({ hx, hy, x: hx, y: hy, vx: 0, vy: 0, accent: g === "." });
              }
          }),
        );
        gx += glyph[0].length + 1;
      }
    };

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      const sweep = ((t - t0) * 0.00025) % 1.6 - 0.3; // a slow diagonal shimmer
      for (const p of parts) {
        const dx = p.x - p.hx, dy = p.y - p.hy;
        const off = Math.min(1, Math.hypot(dx, dy) / 40);
        const band = Math.abs(p.hx / w - p.hy / h / 4 - sweep);
        const shine = band < 0.04 ? 1 - band / 0.04 : 0;
        if (p.accent || off > 0.15) {
          ctx.fillStyle = "#00b4f0";
          ctx.globalAlpha = p.accent ? 1 : 0.5 + off * 0.5;
        } else {
          ctx.fillStyle = shine > 0 ? "#48d2ff" : "#f2f6f9";
          ctx.globalAlpha = 0.9;
        }
        ctx.fillRect(p.x, p.y, size - 1, size - 1);
      }
      ctx.globalAlpha = 1;
    };

    const step = () => {
      const R = Math.max(70, w * 0.07);
      for (const p of parts) {
        if (pointer.on) {
          const dx = p.x - pointer.x, dy = p.y - pointer.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < R * R) {
            const d = Math.sqrt(d2) || 1;
            const f = (1 - d / R) * 3.2;
            p.vx += (dx / d) * f;
            p.vy += (dy / d) * f;
          }
        }
        p.vx += (p.hx - p.x) * 0.06;
        p.vy += (p.hy - p.y) * 0.06;
        p.vx *= 0.82;
        p.vy *= 0.82;
        p.x += p.vx;
        p.y += p.vy;
      }
    };

    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      step();
      draw(t);
    };
    const sync = () => {
      const go = inView && !document.hidden && !reduce.matches;
      if (go && !running) {
        running = true;
        t0 = performance.now();
        raf = requestAnimationFrame(loop);
      } else if (!go && running) {
        running = false;
        cancelAnimationFrame(raf);
      }
      if (!running) draw(performance.now());
    };

    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      pointer.x = e.clientX - r.left;
      pointer.y = e.clientY - r.top;
      pointer.on = true;
    };
    const onLeave = () => (pointer.on = false);
    // Click: every pixel bursts outward, then the word reassembles itself.
    const onClick = (e: MouseEvent) => {
      if (reduce.matches) return;
      const r = canvas.getBoundingClientRect();
      const cx = e.clientX - r.left, cy = e.clientY - r.top;
      for (const p of parts) {
        const dx = p.x - cx, dy = p.y - cy;
        const d = Math.hypot(dx, dy) || 1;
        const f = 18 + Math.random() * 22;
        p.vx += (dx / d) * f + (Math.random() - 0.5) * 6;
        p.vy += (dy / d) * f + (Math.random() - 0.5) * 6;
      }
    };

    build();
    draw(0);
    const ro = new ResizeObserver(() => {
      build();
      if (!running) draw(performance.now());
    });
    ro.observe(wrap);
    const io = new IntersectionObserver(([e]) => {
      inView = e.isIntersecting;
      sync();
    });
    io.observe(wrap);
    document.addEventListener("visibilitychange", sync);
    reduce.addEventListener("change", sync);
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("click", onClick);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduce.removeEventListener("change", sync);
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("click", onClick);
    };
  }, []);

  return (
    <div className="footer-wordmark" ref={wrapRef}>
      <canvas ref={canvasRef} role="img" aria-label="Payee" />
    </div>
  );
}

function cleanHost(raw: string) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/[/?#:].*$/, "")
    .replace(/\.$/, "")
    .replace(/[^a-z0-9.-]/g, "");
}

/** A 5×5 mirrored pixel badge drawn from the address, so each domain gets its own mark. */
function PixelBadge({ addr }: { addr: string }) {
  const cells: boolean[] = [];
  for (let r = 0; r < 5; r++)
    for (let c = 0; c < 5; c++) {
      const col = c < 3 ? c : 4 - c;
      cells.push(parseInt(addr[r * 3 + col], 16) % 2 === 0);
    }
  const tone = parseInt(addr.slice(-2), 16) % 3;
  return (
    <span className={`footer-badge tone-${tone}`} aria-hidden="true">
      {cells.map((on, i) => <i key={i} className={on ? "on" : ""} />)}
    </span>
  );
}

function VaultPreview() {
  const [raw, setRaw] = useState("");
  const [scrolled, setScrolled] = useState(false);
  const checkScroll = (el: HTMLInputElement) => setScrolled(el.scrollLeft > 2);
  const host = cleanHost(raw);
  // Same rule as the contracts: DNS labels of 1–63 characters, 253 in total, punycode for other scripts.
  const normal = normalizeHost(host);
  const valid = !!normal;
  const shown = normal ?? "api.yourdomain.com";
  const addr = illustrativeAddress(shown);
  const status = valid ? "derived" : raw.trim() ? "waiting" : "example";
  return (
    <div className={`footer-try is-${status}`}>
      <div className="footer-try-head">
        <span><i className="footer-try-led" /> Vault lookup</span>
        <span>{status === "derived" ? "Derived locally" : status === "waiting" ? "Needs a full domain" : "Example"}</span>
      </div>
      <div className="footer-try-body">
        <label className="footer-label" htmlFor="footer-host">Your domain already has an address.</label>
        <p className="footer-sub">Type one to see its vault. No sign-up, no setup.</p>
        <div className={`footer-input${scrolled ? " is-scrolled" : ""}`}>
          <span aria-hidden="true">https://</span>
          <input
            id="footer-host"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="api.yourdomain.com"
            maxLength={300}
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value.replace(/^\s*[a-z][a-z0-9+.-]*:\/\//i, ""));
              const el = e.currentTarget;
              requestAnimationFrame(() => checkScroll(el));
            }}
            onScroll={(e) => checkScroll(e.currentTarget)}
            onKeyUp={(e) => checkScroll(e.currentTarget)}
            onClick={(e) => checkScroll(e.currentTarget)}
            onBlur={(e) => checkScroll(e.currentTarget)}
          />
        </div>
        <div className="footer-result">
          <PixelBadge addr={addr} />
          <dl className="footer-derived" aria-live="polite">
            <div><dt>ENS</dt><dd className="footer-ens">{shown}<wbr /><i>.{VAULT_PARENT}</i></dd></div>
            <div><dt>VAULT</dt><dd className="footer-addr">0x{addr.slice(0, 8)}…{addr.slice(-6)}</dd></div>
          </dl>
        </div>
      </div>
      <p className="footer-fine">
        {vaultsLive ? (
          <>
            {chain.name} · computed in your browser · nothing is sent
            {valid && <> · <Link href={`/vault?host=${encodeURIComponent(shown)}`}>open vault →</Link></>}
          </>
        ) : (
          "Illustrative · computed in your browser · nothing is sent"
        )}
      </p>
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="wrap footer-top-grid">
        <div className="footer-pitch">
          <p className="footer-kicker"><span className="footer-dot" /> Payee protocol · hackathon build</p>
          <p className="footer-quote">Others check whether <code>payTo</code> was swapped.<br /><strong>With Payee, there’s no published address to replace.</strong></p>
          <nav className="footer-cols" aria-label="Footer">
            <div>
              <h4>Explore</h4>
              <a href="#principles">The failure mode</a>
              <a href="#how">The check</a>
              <a href="#limits">Money can wait</a>
            </div>
            <div>
              <h4>Names</h4>
              <span><code>&lt;host&gt;.{VAULT_PARENT}</code></span>
              <span><code>&lt;name&gt;.{WALLET_PARENT}</code></span>
            </div>
            <div>
              <h4>Principles</h4>
              <span>Free &amp; offline check</span>
              <span>Non-custodial</span>
              <span>MIT, no admin keys</span>
            </div>
          </nav>
        </div>
        <VaultPreview />
      </div>

      <div className="wrap">
        <PixelWordmark />
      </div>

      <div className="wrap footer-meta">
        <span>Payee · open source · MIT</span>
        <span>ETHGlobal Agentic Markets / 2026</span>
        <a className="footer-up" href="#top">Back to top <span aria-hidden="true">↑</span></a>
      </div>
    </footer>
  );
}
