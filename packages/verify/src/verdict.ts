// SPDX-License-Identifier: MIT
import { encodeAbiParameters, keccak256, toBytes, type Address, type Hex } from "viem";

export type Reason =
  | "OK"
  | "REDIRECT_HOST_CHANGED"
  | "NO_HOST"
  | "SHARED_HOST"
  | "AGENT_HOST_MISMATCH"
  | "AGENT_WALLET_MISMATCH"
  | "NETWORK_NOT_SUPPORTED"
  | "ASSET_NOT_ALLOWED"
  | "PAYTO_MISMATCH"
  | "PAYTO_MISMATCH_UNVERIFIED"
  | "NOT_ADOPTED"
  | "AMOUNT_OVER_LIMIT"
  | "CHAIN_UNREACHABLE";

export type Warning = "OWNER_CHANGE_PENDING";

/** One-line, plain wording for each reason. `NOT_ADOPTED` is never called fraud. */
export const REASON_TEXT: Record<Reason | Warning, string> = {
  OK: "The payment address is this host's Payee vault.",
  REDIRECT_HOST_CHANGED: "The answer came from a different host than the one asked.",
  NO_HOST: "There is no host to check (for example a local stdio server).",
  SHARED_HOST: "The host is on a shared platform whose owner controls every tenant's DNS.",
  AGENT_HOST_MISMATCH: "The agent's registration doesn't name an endpoint on this host.",
  AGENT_WALLET_MISMATCH: "The agent's registered wallet isn't this host's Payee vault.",
  NETWORK_NOT_SUPPORTED: "None of the payment options is on a network Payee can check.",
  ASSET_NOT_ALLOWED: "The matching payment option uses an asset your policy doesn't allow.",
  PAYTO_MISMATCH: "This host uses Payee, but the server asked to be paid somewhere else.",
  PAYTO_MISMATCH_UNVERIFIED: "The payment address isn't this host's Payee vault (not checked on-chain).",
  NOT_ADOPTED: "This seller isn't using Payee, so the payment address can't be checked.",
  AMOUNT_OVER_LIMIT: "The amount is over your limit.",
  CHAIN_UNREACHABLE: "The chain couldn't be read, so the check couldn't finish.",
  OWNER_CHANGE_PENDING: "Someone is claiming this host. Payments still land in its vault.",
};

export type Step =
  | { kind: "host"; path: string; read: string | null; expect?: unknown; holds: boolean; note?: string }
  | { kind: "compute"; path: string; chain?: string; read: string; holds: boolean }
  | { kind: "http"; path: string; field: string; expect: unknown; read: unknown; holds: boolean; evidence?: string[]; note?: string }
  | { kind: "chain"; chain: string; block: number | null; path: string; read: unknown; expect?: unknown; holds: boolean; error?: string }
  | { kind: "agent"; path: string; read: unknown; expect?: unknown; holds: boolean; evidence?: string[]; error?: string }
  | { kind: "policy"; path: string; read: unknown; expect: unknown; holds: boolean };

export type VerdictResult = "pass" | "warn" | "fail";

/** `payee-verdict/2` (PRD 6.3). Contains no buyer identity. */
export type Verdict = {
  version: "payee-verdict/2";
  id: Hex;
  checkedAt: string;
  host: string | null;
  network: string | null;
  expected: Address | null;
  result: VerdictResult;
  reason: Reason;
  warnings: Warning[];
  steps: Step[];
  evidence: string[];
  findingId?: Hex;
};

/** JSON with keys sorted at every level, no whitespace; bigints as decimal strings. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortKeys(x);
    }
    return out;
  }
  return v;
}

/** `id` = keccak256 of the canonical JSON of the verdict without `id`. */
export function verdictId(v: Omit<Verdict, "id">): Hex {
  return keccak256(toBytes(canonicalJson(v)));
}

/** `findingId` = keccak256(host, reason, observed payTo): the same finding repeated gets the same id. */
export function findingId(host: string, reason: Reason, observedPayTo: string): Hex {
  return keccak256(
    encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "string" }], [host, reason, observedPayTo]),
  );
}

/** Re-computes `id` and compares: true if the verdict wasn't edited after it was made. */
export function verifyVerdictId(v: Verdict): boolean {
  const { id, ...rest } = v;
  return verdictId(rest) === id;
}
