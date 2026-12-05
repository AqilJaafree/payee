// SPDX-License-Identifier: MIT
"use client";

import { useState } from "react";
import { getAddress, type Address } from "viem";
import { MAX_GUARDIANS, resolveRecipient, supermajority } from "@/lib/wallet/actions";
import { AddressLink, errorText } from "./ui";

export type GuardianEntry = { address: Address; name: string | null };
export type GuardianSet = { guardians: GuardianEntry[]; threshold: number };

/**
 * Edits a guardian list and its threshold. Adding or removing a guardian resets the threshold to a
 * two-thirds supermajority; the owner can pick any value from 1 to the number of guardians.
 */
export function GuardianEditor({
  value,
  onChange,
  self,
  disabled,
  id = "guardian-add",
}: {
  value: GuardianSet;
  onChange: (v: GuardianSet) => void;
  /** The wallet being guarded (its label or address), which can't guard itself. */
  self?: { label?: string; address?: Address };
  disabled?: boolean;
  id?: string;
}) {
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const n = value.guardians.length;
  const full = n >= MAX_GUARDIANS;

  const add = async () => {
    setError("");
    if (!input.trim() || full) return;
    setBusy(true);
    try {
      const r = await resolveRecipient(input);
      const g = { ...r, address: getAddress(r.address) };
      if ((self?.label && g.name === self.label) || (self?.address && g.address.toLowerCase() === self.address.toLowerCase()))
        throw new Error("A wallet can't guard itself.");
      if (value.guardians.some((x) => x.address.toLowerCase() === g.address.toLowerCase())) throw new Error("Already a guardian.");
      const guardians = [...value.guardians, g];
      onChange({ guardians, threshold: supermajority(guardians.length) });
      setInput("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = (a: Address) => {
    const guardians = value.guardians.filter((g) => g.address !== a);
    onChange({ guardians, threshold: supermajority(guardians.length) });
  };

  return (
    <div className="app-geditor">
      {n > 0 && (
        <ul className="app-glist">
          {value.guardians.map((g) => (
            <li key={g.address}>
              <AddressLink address={g.address} name={g.name} />
              <button type="button" className="app-textbtn" onClick={() => remove(g.address)} disabled={disabled} aria-label={`Remove ${g.name ?? g.address}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {!full && (
        <div className="app-row app-gadd">
          <input
            id={id}
            className="app-input"
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            placeholder="a friend's name, e.g. bob, or 0x…"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={disabled}
          />
          <button type="button" className="button app-secondary" onClick={add} disabled={disabled || busy || !input.trim()}>
            {busy ? "Checking…" : "Add"}
          </button>
        </div>
      )}
      {error && <p className="app-hint is-taken" aria-live="polite">{error}</p>}
      {n > 0 && (
        <div className="app-threshold">
          <label htmlFor={`${id}-threshold`}>Approvals needed</label>
          <select
            id={`${id}-threshold`}
            className="app-input"
            value={value.threshold}
            onChange={(e) => onChange({ ...value, threshold: Number(e.target.value) })}
            disabled={disabled}
          >
            {Array.from({ length: n }, (_, i) => i + 1).map((t) => (
              <option key={t} value={t}>
                {t} of {n}{t === supermajority(n) ? " · two-thirds (default)" : ""}
              </option>
            ))}
          </select>
        </div>
      )}
      <p className="app-fine">
        {n === 0
          ? `Up to ${MAX_GUARDIANS} people you trust, or other wallets of yours.`
          : n === 1
            ? "One guardian can start a recovery alone. Add more so no single person can."
            : value.threshold === 1
              ? "Any one of them can start a recovery alone."
              : `A recovery starts only when ${value.threshold} of these ${n} approve the same new passkey.`}
        {full ? ` That's the most a wallet can have (${MAX_GUARDIANS}).` : ""}
      </p>
    </div>
  );
}
