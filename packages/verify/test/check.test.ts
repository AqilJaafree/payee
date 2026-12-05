// SPDX-License-Identifier: MIT
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { check, memoryEvidence, verifyVerdictId, REASON_TEXT, type CheckInput } from "../src/index.ts";
import { ATTACKER, BASE_SEPOLIA, SEPOLIA, USDC, config, pr, reader, vault } from "./helpers.ts";

const HOST = "api.weather.xyz";
const URL_ = `https://${HOST}/forecast`;
const base = (over: Partial<CheckInput> = {}): CheckInput => ({
  requestUrl: URL_,
  finalUrl: URL_,
  paymentRequired: pr({ payTo: vault(HOST) }),
  config,
  reader: reader("claimed"),
  now: () => new Date("2026-12-05T03:12:44.123Z"),
  ...over,
});

describe("reason codes (6.5), one test each", () => {
  test("OK: payTo is the host's vault", async () => {
    const r = await check(base());
    assert.equal(r.result, "pass");
    assert.equal(r.reason, "OK");
    assert.equal(r.accepts.length, 1);
    assert.equal(r.verdict.expected, vault(HOST));
    assert.equal(r.verdict.findingId, undefined);
  });

  test("REDIRECT_HOST_CHANGED: the 402 came from another host", async () => {
    const r = await check(base({ finalUrl: "https://attacker.example/pay" }));
    assert.equal(r.reason, "REDIRECT_HOST_CHANGED");
    assert.equal(r.result, "fail");
    assert.deepEqual(r.accepts, []);
  });

  test("REDIRECT_HOST_CHANGED: an A2A agent card names an endpoint on another host", async () => {
    const r = await check(base({ requestUrl: "https://rpc.attacker.example/a2a", finalUrl: undefined, transport: { kind: "a2a", cardUrl: `https://${HOST}/.well-known/agent-card.json` } }));
    assert.equal(r.reason, "REDIRECT_HOST_CHANGED");
  });

  test("NO_HOST: stdio MCP server refused in strict, handed to the caller in warn", async () => {
    const strict = await check(base({ requestUrl: null, finalUrl: undefined, transport: { kind: "mcp" } }));
    assert.equal(strict.reason, "NO_HOST");
    assert.equal(strict.result, "fail");
    const warn = await check(base({ requestUrl: null, finalUrl: undefined, transport: { kind: "mcp" }, policy: { mode: "warn" } }));
    assert.equal(warn.result, "warn");
    assert.equal(warn.accepts.length, 1);
  });

  test("SHARED_HOST: a tenant of a shared platform", async () => {
    const u = "https://my-agent.vercel.app/api";
    const r = await check(base({ requestUrl: u, finalUrl: u, paymentRequired: pr({ payTo: vault("my-agent.vercel.app") }) }));
    assert.equal(r.reason, "SHARED_HOST");
    const custom = await check(base({ config: { ...config, sharedSuffixes: ["weather.xyz"] } }));
    assert.equal(custom.reason, "SHARED_HOST");
  });

  test("AGENT_HOST_MISMATCH: registration names no endpoint on the host", async () => {
    const reg = { services: [{ name: "web", endpoint: "https://other.example/" }] };
    const r = await check(base({ agentRef: agent(), reader: reader("claimed", { agent: { uri: dataUri(reg), wallet: vault(HOST) } }) }));
    assert.equal(r.reason, "AGENT_HOST_MISMATCH");
    assert.equal(r.verdict.evidence.length, 2); // 402 + registration
  });

  test("AGENT_WALLET_MISMATCH: agentWallet isn't the vault", async () => {
    const reg = { services: [{ name: "A2A", endpoint: `https://${HOST}/a2a` }] };
    const r = await check(base({ agentRef: agent(), reader: reader("claimed", { agent: { uri: dataUri(reg), wallet: ATTACKER } }) }));
    assert.equal(r.reason, "AGENT_WALLET_MISMATCH");
  });

  test("agent with a matching registration and wallet passes", async () => {
    const reg = { endpoints: [{ name: "web", endpoint: `https://${HOST}/` }] };
    const r = await check(base({ agentRef: agent(), reader: reader("claimed", { agent: { uri: dataUri(reg), wallet: vault(HOST) } }) }));
    assert.equal(r.reason, "OK");
  });

  test("NETWORK_NOT_SUPPORTED: only offered on a chain without a factory, or payTo 'merchant'", async () => {
    const r = await check(base({ paymentRequired: pr({ network: BASE_SEPOLIA, payTo: vault(HOST) }) }));
    assert.equal(r.reason, "NETWORK_NOT_SUPPORTED");
    const v1 = await check(base({ paymentRequired: { x402Version: 1, accepts: [{ scheme: "exact", network: "base-sepolia", asset: USDC, payTo: vault(HOST), maxAmountRequired: "1" }] } }));
    assert.equal(v1.reason, "NETWORK_NOT_SUPPORTED");
    const merchant = await check(base({ paymentRequired: pr({ payTo: "merchant" }) }));
    assert.notEqual(merchant.result, "pass"); // never matches; on a Payee network it is a mismatch
    const merchantElsewhere = await check(base({ paymentRequired: pr({ network: BASE_SEPOLIA, payTo: "merchant" }) }));
    assert.equal(merchantElsewhere.reason, "NETWORK_NOT_SUPPORTED");
  });

  test("ASSET_NOT_ALLOWED: right payTo, asset outside the policy", async () => {
    const r = await check(base({ policy: { assets: [{ network: SEPOLIA, asset: "0x0000000000000000000000000000000000000001" }] } }));
    assert.equal(r.reason, "ASSET_NOT_ALLOWED");
  });

  test("PAYTO_MISMATCH: host has claimed, server asks for another address", async () => {
    const r = await check(base({ paymentRequired: pr({ payTo: ATTACKER }) }));
    assert.equal(r.reason, "PAYTO_MISMATCH");
    assert.equal(r.result, "fail");
    const warn = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), policy: { mode: "warn" } }));
    assert.equal(warn.result, "fail", "a claimed host's mismatch is refused even in warn mode");
  });

  test("PAYTO_MISMATCH_UNVERIFIED: offline level, no chain read", async () => {
    const rd = reader("claimed");
    const r = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), policy: { level: "offline" }, reader: rd }));
    assert.equal(r.reason, "PAYTO_MISMATCH_UNVERIFIED");
    assert.equal(r.result, "fail");
    assert.equal(rd.calls.status + rd.calls.block, 0);
  });

  test("NOT_ADOPTED: unclaimed host; strict refuses, warn hands it over", async () => {
    const r = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), reader: reader("unclaimed") }));
    assert.equal(r.reason, "NOT_ADOPTED");
    assert.equal(r.result, "fail");
    const w = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), reader: reader("claimPending"), policy: { mode: "warn" } }));
    assert.equal(w.reason, "NOT_ADOPTED");
    assert.equal(w.result, "warn");
    assert.equal(w.accepts[0].payTo, ATTACKER);
  });

  test("AMOUNT_OVER_LIMIT: per call and per period", async () => {
    const rule = { network: SEPOLIA, asset: USDC.toLowerCase(), maxPerCall: 5000n };
    const r = await check(base({ policy: { assets: [rule] } }));
    assert.equal(r.reason, "AMOUNT_OVER_LIMIT");
    const period = await check(base({ policy: { assets: [{ network: SEPOLIA, asset: USDC, maxPerPeriod: "15000" }] }, spentSince: () => 6000n }));
    assert.equal(period.reason, "AMOUNT_OVER_LIMIT");
    const ok = await check(base({ policy: { assets: [{ network: SEPOLIA, asset: USDC, maxPerCall: 10000n, maxPerPeriod: "15000" }] }, spentSince: () => 5000n }));
    assert.equal(ok.reason, "OK");
  });

  test("CHAIN_UNREACHABLE: status level fails closed", async () => {
    const r = await check(base({ reader: reader("error") }));
    assert.equal(r.reason, "CHAIN_UNREACHABLE");
    assert.equal(r.result, "fail");
    // Acceptance 5: with the RPC blocked, a wrong payTo is still refused, as the offline answer.
    const mismatch = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), reader: reader("error") }));
    assert.equal(mismatch.reason, "PAYTO_MISMATCH_UNVERIFIED");
    assert.equal(mismatch.result, "fail");
    assert.ok(mismatch.verdict.steps.some((s) => s.kind === "chain" && !s.holds));
  });

  test("OWNER_CHANGE_PENDING: warning only, payment still allowed", async () => {
    const r = await check(base({ reader: reader("changePending") }));
    assert.equal(r.result, "pass");
    assert.deepEqual(r.warnings, ["OWNER_CHANGE_PENDING"]);
    const mismatch = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), reader: reader("changePending") }));
    assert.equal(mismatch.reason, "PAYTO_MISMATCH");
  });
});

describe("[Bloxchain] payee-onchain entries (BLX-5)", () => {
  const ROUTER = "0x795d546FbCA147a5271bD08c8Bc6E51b2B48850A";
  const onchain = (payTo: string) => ({ scheme: "payee-onchain", payTo, extra: { router: ROUTER, requestId: `0x${"ab".repeat(32)}` } });

  test("matched like exact when payTo is the host's vault", async () => {
    const r = await check(base({ paymentRequired: pr(onchain(vault(HOST))) }));
    assert.equal(r.reason, "OK");
    assert.deepEqual(r.accepts.map((a) => a.scheme), ["payee-onchain"]);
  });

  test("refused like exact when payTo is someone else", async () => {
    const r = await check(base({ paymentRequired: pr(onchain(ATTACKER)) }));
    assert.equal(r.reason, "PAYTO_MISMATCH");
    assert.equal(r.result, "fail");
  });

  test("next to exact: only the entries that pay the vault survive, whatever their scheme", async () => {
    const r = await check(base({ paymentRequired: pr({ payTo: vault(HOST) }, onchain(ATTACKER), onchain(vault(HOST))) }));
    assert.equal(r.result, "pass");
    assert.deepEqual(r.accepts.map((a) => `${a.scheme}:${a.payTo}`), [`exact:${vault(HOST)}`, `payee-onchain:${vault(HOST)}`]);
  });

  test("the router in extra is never read for the decision", async () => {
    const r = await check(base({ paymentRequired: pr({ ...onchain(vault(HOST)), extra: { router: ATTACKER } }) }));
    assert.equal(r.reason, "OK", "the check compares payTo only; the router enforces the same rule on chain");
  });
});

describe("rules", () => {
  test("host comes only from requestUrl, never resource.url", async () => {
    // The attacker returns its own domain's vault and names that domain in resource.url.
    const p = pr({ payTo: vault("attacker.example") });
    p.resource = { url: "https://attacker.example/forecast" };
    const r = await check(base({ paymentRequired: p }));
    assert.equal(r.reason, "PAYTO_MISMATCH");
  });

  test("only matching entries are returned", async () => {
    const r = await check(base({ paymentRequired: pr({ payTo: ATTACKER }, { payTo: vault(HOST) }, { network: BASE_SEPOLIA, payTo: ATTACKER }) }));
    assert.equal(r.result, "pass");
    assert.deepEqual(r.accepts.map((a) => a.payTo), [vault(HOST)]);
  });

  test("addresses compare checksummed: lowercase payTo still matches", async () => {
    const r = await check(base({ paymentRequired: pr({ payTo: vault(HOST).toLowerCase() }) }));
    assert.equal(r.reason, "OK");
  });

  test("status read is pinned to one block, recorded in the verdict", async () => {
    const r = await check(base({ paymentRequired: pr({ payTo: ATTACKER }) }));
    const step = r.verdict.steps.find((s) => s.kind === "chain");
    assert.ok(step && step.kind === "chain");
    assert.equal(step.block, 7712345);
    assert.equal(step.read, "claimed");
  });

  test("offline pass needs no chain", async () => {
    const rd = reader("error");
    const r = await check(base({ policy: { level: "offline" }, reader: rd }));
    assert.equal(r.reason, "OK");
    assert.equal(rd.calls.block, 0);
  });

  test("evidence is saved before the verdict is returned, and cited", async () => {
    const store = memoryEvidence();
    const r = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), evidence: store }));
    assert.equal(store.files.size, 1);
    const [path] = r.verdict.evidence;
    assert.ok(store.files.has(path));
    assert.match(path, /^evidence\/[0-9a-f]{8}-402-response\.json$/);
    const http = r.verdict.steps.find((s) => s.kind === "http");
    assert.ok(http && http.kind === "http");
    assert.deepEqual(http.evidence, [path]);
    assert.equal(http.read, ATTACKER);
  });

  test("verdict: payee-verdict/2, id over canonical JSON, stable findingId, no buyer identity", async () => {
    const a = await check(base({ paymentRequired: pr({ payTo: ATTACKER }) }));
    const b = await check(base({ paymentRequired: pr({ payTo: ATTACKER }), now: () => new Date("2026-12-06T00:00:00Z") }));
    assert.equal(a.verdict.version, "payee-verdict/2");
    assert.equal(a.verdict.checkedAt, "2026-12-05T03:12:44Z");
    assert.ok(verifyVerdictId(a.verdict));
    assert.notEqual(a.verdict.id, b.verdict.id); // different time, different verdict
    assert.equal(a.verdict.findingId, b.verdict.findingId); // same finding
    assert.ok(!verifyVerdictId({ ...a.verdict, reason: "OK" }));
    const json = JSON.stringify(a.verdict);
    assert.ok(!/buyer|signer|from/i.test(Object.keys(a.verdict).join(",")));
    assert.ok(!json.includes("0x9285d92Cb167e999dcfB4668667855277c587382"));
  });

  test("wording: NOT_ADOPTED says the seller isn't using Payee, never fraud", () => {
    assert.match(REASON_TEXT.NOT_ADOPTED, /isn't using Payee/);
    for (const t of Object.values(REASON_TEXT)) assert.doesNotMatch(t, /fraud|scam/i);
  });
});

function agent() {
  return { agentRegistry: `${SEPOLIA}:0x8004A818BFB912233c491871b3d84c89A494BD9e`, agentId: 7 };
}

function dataUri(o: unknown) {
  return "data:application/json;base64," + Buffer.from(JSON.stringify(o)).toString("base64");
}
