// SPDX-License-Identifier: MIT
"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { checkWalletName, suggestWalletNames, VAULT_PARENT, WALLET_PARENT, type Availability } from "@/lib/ens-names";

type Mode = "vault" | "wallet";

/** Accepts a pasted URL: drops the scheme, port, path, query and trailing dot. */
function cleanDomain(raw: string) {
  return raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/[/?#:].*$/, "").replace(/\.$/, "");
}

const MODES: Record<
  Mode,
  {
    tab: string;
    label: string;
    placeholder: string;
    submit: string;
    preview: (value: string) => string;
    idleHint: string;
    doneHint: string;
    normalize: (raw: string) => string;
    validate: (value: string) => string | null;
  }
> = {
  vault: {
    tab: "Sellers & agents",
    label: "Enter your API or agent’s domain",
    placeholder: "api.yourdomain.com",
    submit: "Find my vault",
    preview: (v) => `${cleanDomain(v) || "api.yourdomain.com"}.${VAULT_PARENT}`,
    idleHint: "One vault per domain, already reserved for you. No signup needed to get paid.",
    doneHint: "Opening its vault…",
    normalize: (raw) => raw.toLowerCase().replace(/\s+/g, "").slice(0, 300),
    validate: (raw) => {
      const v = cleanDomain(raw);
      if (!raw) return null;
      if (!v || /[^a-z0-9.-]/.test(v)) return "Use letters, numbers, dots and hyphens only.";
      const labels = v.split(".");
      if (labels.length < 2 || labels.some((l) => !l)) return "Enter a full domain, like api.example.com.";
      if (labels.some((l) => l.startsWith("-") || l.endsWith("-"))) return "Domain labels can’t start or end with a hyphen.";
      return null;
    },
  },
  wallet: {
    tab: "Users",
    label: "Choose your wallet name",
    placeholder: "yourname",
    submit: "Create wallet",
    preview: (v) => `${v || "yourname"}.${WALLET_PARENT}`,
    idleHint: "Checks every payTo against the domain’s vault before it signs.",
    doneHint: "Opening your wallet…",
    normalize: (raw) => raw.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32),
    validate: (v) => {
      if (!v) return null;
      if (v.length < 3) return "Use at least 3 characters.";
      if (v.startsWith("-") || v.endsWith("-")) return "Names can’t start or end with a hyphen.";
      return null;
    },
  },
};

/**
 * Onboarding for both audiences: a domain opens its vault in /vault (lookup and claim); a free wallet
 * name goes to /dashboard, which creates the wallet and registers the name.
 */
export function EnsOnboard() {
  const inputId = useId();
  const hintId = useId();
  const [mode, setMode] = useState<Mode>("vault");
  const [values, setValues] = useState<Record<Mode, string>>({ vault: "", wallet: "" });
  const router = useRouter();
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const cfg = MODES[mode];
  const value = values[mode];
  const error = cfg.validate(value);
  const ready = value.length > 0 && !error;
  const showError = touched ? error : null;

  // Wallet names are first come, first served: check the name is free before allowing it.
  const [availability, setAvailability] = useState<{ name: string; status: Availability | "checking" } | null>(null);
  const needsCheck = mode === "wallet" && ready;
  useEffect(() => {
    if (!needsCheck) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      setAvailability({ name: value, status: "checking" });
      checkWalletName(value).then((status) => {
        if (!cancelled) setAvailability({ name: value, status });
      });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [needsCheck, value]);

  const walletStatus = needsCheck && availability?.name === value ? availability.status : needsCheck ? "checking" : null;
  const canSubmit = ready && (mode === "vault" || walletStatus === "available");
  const suggestions = walletStatus === "taken" || walletStatus === "reserved" ? suggestWalletNames(value) : [];

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitted(cfg.preview(value));
    if (mode === "wallet") router.push(`/dashboard?name=${encodeURIComponent(value)}`);
    else router.push(`/vault?host=${encodeURIComponent(cleanDomain(value))}`);
  };

  return (
    <form className="ens-onboard" onSubmit={onSubmit} noValidate>
      <div className="ens-modes" role="group" aria-label="Who are you?">
        {(Object.keys(MODES) as Mode[]).map((m) => (
          <button
            key={m}
            type="button"
            className="ens-mode"
            aria-pressed={mode === m}
            onClick={() => {
              setMode(m);
              setSubmitted(null);
              setTouched(false);
            }}
          >
            {MODES[m].tab}
          </button>
        ))}
      </div>

      <label className="ens-label" htmlFor={inputId}>{cfg.label}</label>

      <div className={`ens-field${showError || walletStatus === "taken" || walletStatus === "reserved" ? " has-error" : ""}`}>
        <input
          id={inputId}
          name={mode === "vault" ? "domain" : "wallet-name"}
          type="text"
          inputMode={mode === "vault" ? "url" : "text"}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder={cfg.placeholder}
          value={value}
          onChange={(e) => {
            setValues((prev) => ({ ...prev, [mode]: cfg.normalize(e.target.value) }));
            setSubmitted(null);
          }}
          onBlur={() => setTouched(value.length > 0)}
          aria-describedby={hintId}
          aria-invalid={showError ? true : undefined}
        />
        {mode === "wallet" && <span className="ens-suffix" aria-hidden="true">.{WALLET_PARENT}</span>}
        <button className="button button-primary ens-submit" type="submit" disabled={!canSubmit}>
          {cfg.submit} <span aria-hidden="true">→</span>
        </button>
      </div>

      <p className="ens-hint" id={hintId} aria-live="polite">
        {showError ? (
          <span className="ens-error">{showError}</span>
        ) : walletStatus === "checking" ? (
          <span className="ens-checking"><b>{cfg.preview(value)}</b> · checking availability…</span>
        ) : walletStatus === "taken" || walletStatus === "reserved" ? (
          <span className="ens-error">
            <b>{cfg.preview(value)}</b> {walletStatus === "taken" ? "is already taken." : "is reserved."}
            {suggestions.length > 0 && (
              <span className="ens-suggest"> Try{" "}
                {suggestions.map((n) => (
                  <button key={n} type="button" className="ens-suggestion" onClick={() => setValues((prev) => ({ ...prev, wallet: n }))}>{n}</button>
                ))}
              </span>
            )}
          </span>
        ) : submitted ? (
          <span className="ens-pending"><span className="ens-dot" /> <b>{submitted}</b> · {cfg.doneHint}</span>
        ) : (
          <>
            <b>{cfg.preview(value)}</b>
            {walletStatus === "available" ? <span className="ens-available"> · available</span> : null} · {cfg.idleHint}
          </>
        )}
      </p>
    </form>
  );
}
