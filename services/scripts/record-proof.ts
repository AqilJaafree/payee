// SPDX-License-Identifier: MIT
// Records a DNSSEC proof for TXT _payee.<host> in the shape ENS's DNSSEC oracle takes
// (RRSetWithSignature[]), plus each step's signature times for FAC-5 freshness tests.
// Usage: npm run proof -- <host> [--name <full TXT name>] [--doh <url>]
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DNSProver } from "@ensdomains/dnsprovejs";

const args = process.argv.slice(2);
const opt = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const host = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"))?.toLowerCase().replace(/\.$/, "");
if (!host) {
  console.error("Usage: npm run proof -- <host> [--name <full TXT name>] [--doh <url>]");
  process.exit(1);
}
const name = opt("--name") ?? `_payee.${host}`;
const doh = opt("--doh") ?? "https://cloudflare-dns.com/dns-query";

const hex = (b: Uint8Array) => "0x" + Buffer.from(b).toString("hex");
const iso = (s: number) => new Date(s * 1000).toISOString();

const prover = DNSProver.create(doh);
const result = await prover.queryWithProof("TXT", name);
if (!result) {
  console.error(`No signed TXT record at ${name}. Is DNSSEC on and the record published?`);
  process.exit(2);
}

const sets = [...result.proofs, result.answer];
const steps = sets.map((set) => {
  const sig = set.signature.data;
  return {
    type: set.records[0]?.type,
    name: set.records[0]?.name || ".",
    signer: sig.signersName || ".",
    algorithm: sig.algorithm,
    inception: iso(sig.inception),
    expiration: iso(sig.expiration),
    validityHours: +((sig.expiration - sig.inception) / 3600).toFixed(1),
  };
});
const txt = result.answer.records.flatMap((r) =>
  (Array.isArray(r.data) ? r.data : [r.data]).map((d) => Buffer.from(d as Uint8Array | string).toString()),
);

const recordedAt = new Date().toISOString();
const out = {
  name,
  recordedAt,
  doh,
  txt,
  steps,
  // Pass `proof` as-is to DNSSECImpl.verifyRRSet / PayeeFactory.claim.
  proof: sets.map((set) => ({ rrset: hex(set.toWire(true)), sig: hex(set.signature.data.signature) })),
};

const dir = fileURLToPath(new URL(`../proofs/${host}/`, import.meta.url));
mkdirSync(dir, { recursive: true });
const file = `${dir}${recordedAt.replace(/[:.]/g, "-")}.json`;
writeFileSync(file, JSON.stringify(out, null, 2) + "\n");

console.log(`Saved ${steps.length}-step proof for ${name} to services/proofs/${host}/`);
console.table(steps.map(({ type, name, algorithm, inception, validityHours }) => ({ type, name, algorithm, inception, validityHours })));
console.log("TXT:", txt);
