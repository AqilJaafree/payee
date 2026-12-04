// SPDX-License-Identifier: MIT
"use client";

import { useState, type ReactNode } from "react";
import { formatEther, type Address } from "viem";
import { addressUrl, txUrl } from "@/lib/wallet/chain";

export const short = (a: string, n = 6) => `${a.slice(0, n)}…${a.slice(-4)}`;

export function Copy({ value, label }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="app-copy"
      onClick={() => {
        navigator.clipboard?.writeText(value);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
      aria-label={label ?? "Copy"}
    >
      {done ? "COPIED" : "COPY"}
    </button>
  );
}

export function AddressLink({ address, name }: { address: Address; name?: string | null }) {
  const url = addressUrl(address);
  const text = name ? `${name}.wallet.payee.eth` : short(address);
  return url ? (
    <a className="app-addr" href={url} target="_blank" rel="noreferrer" title={address}>
      {text}
    </a>
  ) : (
    <span className="app-addr" title={address}>{text}</span>
  );
}

export function TxLink({ hash }: { hash: string }) {
  const url = txUrl(hash);
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {short(hash, 10)} ↗
    </a>
  ) : (
    <code>{short(hash, 10)}</code>
  );
}

export const eth = (wei: bigint) => {
  const v = Number(formatEther(wei));
  return v === 0 ? "0" : v < 0.0001 ? "<0.0001" : v.toLocaleString(undefined, { maximumFractionDigits: 4 });
};

export type Status = { kind: "idle" } | { kind: "busy"; text: string } | { kind: "ok"; text: string; hash?: string } | { kind: "error"; text: string };

export function StatusLine({ status }: { status: Status }) {
  if (status.kind === "idle") return null;
  return (
    <p className={`app-status is-${status.kind}`} role={status.kind === "error" ? "alert" : "status"}>
      {status.kind === "busy" && <span className="app-spin" aria-hidden="true" />}
      {status.text}
      {status.kind === "ok" && status.hash && <> · <TxLink hash={status.hash} /></>}
    </p>
  );
}

export function Panel({ title, tag, children, className }: { title: string; tag?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`app-panel${className ? ` ${className}` : ""}`}>
      <header className="app-panel-head">
        <h2>{title}</h2>
        {tag && <span className="app-tag">{tag}</span>}
      </header>
      <div className="app-panel-body">{children}</div>
    </section>
  );
}

export const errorText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  if (/NotAllowedError|not allowed|timed out|cancel/i.test(m)) return "The passkey prompt was closed or timed out.";
  return m;
};

export function formatWait(seconds: number) {
  if (seconds <= 0) return "now";
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}
