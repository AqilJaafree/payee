// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { check, type PayeeConfig } from "../src/index.ts";
import { ATTACKER, pr, vault } from "./helpers.ts";

/**
 * Against a real PayeeFactory through viem: anvil with the demo factory deployed at the vector address
 * (contracts/README.md, Local). Skipped when no such chain is running. PAYEE_TEST_RPC overrides the URL.
 */
const RPC = process.env.PAYEE_TEST_RPC ?? "http://127.0.0.1:8545";
const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"));

async function live(): Promise<string | null> {
  try {
    const c = createPublicClient({ transport: http(RPC, { timeout: 1500, retryCount: 0 }) });
    const id = await c.getChainId();
    const code = await c.getCode({ address: vectors.factory });
    return code && code !== "0x" ? `eip155:${id}` : null;
  } catch {
    return null;
  }
}

test("viemReader: real status read, pinned block, fail closed on a dead RPC", async (t) => {
  const network = await live();
  if (!network) return t.skip(`no PayeeFactory at ${vectors.factory} on ${RPC}`);
  const config: PayeeConfig = { chains: { [network]: { rpcUrl: RPC, factory: vectors.factory, vaultInitCodeHash: vectors.vaultInitCodeHash } } };
  const host = "api.weather.xyz";
  const url = `https://${host}/forecast`;

  const ok = await check({ requestUrl: url, finalUrl: url, config, paymentRequired: pr({ network, payTo: vault(host) }) });
  assert.equal(ok.reason, "OK");
  const step = ok.verdict.steps.find((s) => s.kind === "chain");
  assert.ok(step && step.kind === "chain" && step.block! > 0 && step.read === "unclaimed");

  const mismatch = await check({ requestUrl: url, finalUrl: url, config, paymentRequired: pr({ network, payTo: ATTACKER }) });
  assert.equal(mismatch.reason, "NOT_ADOPTED");

  const dead: PayeeConfig = { chains: { [network]: { ...config.chains[network], rpcUrl: "http://127.0.0.1:1", timeoutMs: 500 } } };
  const down = await check({ requestUrl: url, finalUrl: url, config: dead, paymentRequired: pr({ network, payTo: vault(host) }) });
  assert.equal(down.reason, "CHAIN_UNREACHABLE");
  assert.equal(down.result, "fail");
});
