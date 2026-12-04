// SPDX-License-Identifier: MIT
import { bytesToHex, type Hex } from "viem";

export type ProofStep = { type: string; name: string; signer: string; algorithm: number; inception: number; expiration: number };
export type BuiltProof = { name: string; txt: string[]; payee: string | null; steps: ProofStep[]; proof: { rrset: Hex; sig: Hex }[] };

export const DEFAULT_DOH = "https://cloudflare-dns.com/dns-query";

/**
 * APP-2. Builds the DNSSEC proof for `_payee.<host>` TXT in this browser, over DNS-over-HTTPS, in the shape
 * `PayeeFactory.claim` takes. No Payee server is involved.
 */
export async function buildProof(host: string, doh = DEFAULT_DOH): Promise<BuiltProof> {
  const { DNSProver } = await import("@ensdomains/dnsprovejs");
  const name = `_payee.${host}`;
  const result = await DNSProver.create(doh).queryWithProof("TXT", name);
  if (!result) throw new Error(`No DNSSEC-signed TXT record at ${name}. Is DNSSEC on, and is the record published?`);
  const sets = [...result.proofs, result.answer];
  const dec = new TextDecoder();
  const txt = result.answer.records.flatMap((r) =>
    (Array.isArray(r.data) ? r.data : [r.data]).map((d) => (typeof d === "string" ? d : dec.decode(d as Uint8Array))),
  );
  const payee = txt.find((t) => /^payee=0x[0-9a-fA-F]{40}$/.test(t))?.slice(6) ?? null;
  return {
    name,
    txt,
    payee,
    steps: sets.map((s) => {
      const sig = s.signature.data;
      return {
        type: String(s.records[0]?.type ?? "?"),
        name: s.records[0]?.name || ".",
        signer: sig.signersName || ".",
        algorithm: sig.algorithm,
        inception: sig.inception,
        expiration: sig.expiration,
      };
    }),
    proof: sets.map((s) => ({ rrset: bytesToHex(s.toWire(true)), sig: bytesToHex(s.signature.data.signature) })),
  };
}

/** FAC-5 freshness as the contract reads it: the TLD's DS signature (signer with one label). */
export function dsFreshness(steps: ProofStep[]) {
  const ds = [...steps].reverse().find((s) => s.type === "DS" && s.signer !== "." && !s.signer.includes("."));
  return ds ? { inception: ds.inception, validity: ds.expiration - ds.inception } : null;
}
