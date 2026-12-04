// SPDX-License-Identifier: MIT
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileEvidence, type CheckResult } from "../../packages/fetch/src/index.ts";

/**
 * Where demo buyers keep what they checked (acceptance 6, EVT-1). Under VERDICT_DIR (default
 * services/verdicts):
 *   evidence/…           what the check saw (the 402 response, agent files), saved before the verdict
 *   verdicts/<id>.json   each verdict; keccak256 of its canonical JSON is its id
 *   events.jsonl         one typed event per verdict, for the live page (demo/events.ts serves it)
 * Verdicts carry no buyer identity; `actor` is the demo role name, never a key or address.
 */
export const VERDICT_DIR = process.env.VERDICT_DIR ?? fileURLToPath(new URL("../verdicts/", import.meta.url));

export type VerdictEvent = {
  type: "verdict";
  at: string;
  actor: string;
  url: string;
  id: string;
  host: string | null;
  network: string | null;
  expected: string | null;
  payTo: string | null;
  result: CheckResult["result"];
  reason: CheckResult["reason"];
  warnings: CheckResult["warnings"];
};

export function verdictRecorder(actor: string) {
  const evidence = fileEvidence(VERDICT_DIR);
  const onVerdict = async (r: CheckResult, url: string) => {
    const v = r.verdict;
    await mkdir(join(VERDICT_DIR, "verdicts"), { recursive: true });
    await writeFile(join(VERDICT_DIR, "verdicts", `${v.id}.json`), JSON.stringify(v, null, 2) + "\n");
    const event: VerdictEvent = {
      type: "verdict",
      at: v.checkedAt,
      actor,
      url,
      id: v.id,
      host: v.host,
      network: v.network,
      expected: v.expected,
      payTo: observedPayTo(r),
      result: v.result,
      reason: v.reason,
      warnings: v.warnings,
    };
    await appendFile(join(VERDICT_DIR, "events.jsonl"), JSON.stringify(event) + "\n");
  };
  return { evidence, onVerdict };
}

function observedPayTo(r: CheckResult): string | null {
  for (const s of r.verdict.steps) {
    if (s.kind === "http" && s.field.endsWith("payTo")) {
      const read = s.read as unknown;
      if (typeof read === "string") return read;
      if (read && typeof read === "object" && "payTo" in read) return String((read as { payTo: unknown }).payTo);
    }
  }
  return null;
}
