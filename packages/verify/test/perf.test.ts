// SPDX-License-Identifier: MIT
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { check, type PayeeConfig } from "../src/index.ts";
import { ATTACKER, config, pr, vault } from "./helpers.ts";

/** NFR-3: offline check under 10 ms; status-level check p95 under 1 s with a warm RPC. */
const HOST = "api.weather.xyz";
const URL_ = `https://${HOST}/forecast`;

const p = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))];

test("NFR-3: offline check under 10 ms", async () => {
  const input = { requestUrl: URL_, finalUrl: URL_, config, policy: { level: "offline" as const } };
  for (let i = 0; i < 20; i++) await check({ ...input, paymentRequired: pr({ payTo: vault(HOST) }) }); // warm up
  const times: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t = performance.now();
    const r = await check({ ...input, paymentRequired: pr({ payTo: i % 2 ? vault(HOST) : ATTACKER }) });
    times.push(performance.now() - t);
    assert.ok(r.reason === "OK" || r.reason === "PAYTO_MISMATCH_UNVERIFIED");
  }
  const worst = p(times, 0.99);
  assert.ok(worst < 10, `p99 ${worst.toFixed(2)} ms`);
});

const RPC = process.env.PAYEE_TEST_RPC ?? "http://127.0.0.1:8545";
const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"));

test("NFR-3: status-level check p95 under 1 s with a warm RPC", async (t) => {
  const c = createPublicClient({ transport: http(RPC, { timeout: 1500, retryCount: 0 }) });
  let network: string;
  try {
    const code = await c.getCode({ address: vectors.factory });
    if (!code || code === "0x") return t.skip(`no PayeeFactory at ${vectors.factory} on ${RPC}`);
    network = `eip155:${await c.getChainId()}`;
  } catch {
    return t.skip(`no chain at ${RPC}`);
  }
  const live: PayeeConfig = { chains: { [network]: { rpcUrl: RPC, factory: vectors.factory, vaultInitCodeHash: vectors.vaultInitCodeHash } } };
  const run = () => check({ requestUrl: URL_, finalUrl: URL_, config: live, paymentRequired: pr({ network, payTo: ATTACKER }) });
  await run(); // warm
  const times: number[] = [];
  for (let i = 0; i < 40; i++) {
    const s = performance.now();
    await run();
    times.push(performance.now() - s);
  }
  const p95 = p(times, 0.95);
  assert.ok(p95 < 1000, `p95 ${p95.toFixed(1)} ms`);
});
