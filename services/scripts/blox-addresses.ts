// SPDX-License-Identifier: MIT
/**
 * [Bloxchain] B1 / BLX-6: the pinned package versions, and code at every official Bloxchain address for Sepolia
 * (all read from @bloxchain/contracts' official-deployed-addresses.json, none typed in), plus PayeeRouter.
 *
 *   npm run blox:addresses
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { keccak256, type Address } from "viem";
import * as B from "../blox/account.ts";

const require = createRequire(import.meta.url);
const version = async (pkg: string) => JSON.parse(await readFile(require.resolve(`${pkg}/package.json`), "utf8")).version as string;
const pinned = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).dependencies as Record<string, string>;

let ok = true;
for (const pkg of ["@bloxchain/contracts", "@bloxchain/sdk"]) {
  const v = await version(pkg);
  const exact = pinned[pkg] === v;
  ok &&= exact;
  console.log(`${exact ? "✓" : "✗"} ${pkg}@${v} (package.json: ${pinned[pkg]})`);
}

const entries = Object.entries(B.network as unknown as Record<string, unknown>).flatMap(([k, v]) => {
  if (typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v)) return [[k, v as Address] as const];
  if (v && typeof v === "object" && "address" in v) return [[k, (v as { address: Address }).address] as const];
  return [];
});
const contracts = (B.network as unknown as { contracts?: Record<string, { address: Address } | Address> }).contracts;
const list = contracts ? Object.entries(contracts).map(([k, v]) => [k, typeof v === "string" ? v : v.address] as const) : entries;
for (const [name, address] of [...list, ["PayeeRouter", B.ROUTER] as const]) {
  const code = await B.publicClient.getCode({ address });
  const has = !!code && code !== "0x";
  ok &&= has;
  console.log(`${has ? "✓" : "✗"} ${name.padEnd(28)} ${address} ${has ? `${(code!.length - 2) / 2} bytes, codehash ${keccak256(code!).slice(0, 18)}…` : "NO CODE"}`);
}
if (!ok) process.exitCode = 1;
