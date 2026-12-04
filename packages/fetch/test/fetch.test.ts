// SPDX-License-Identifier: MIT
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  PayeeRefusal,
  decodePaymentPayloadHeader,
  encodePaymentRequiredHeader,
  guardA2APayment,
  guardMcpPayment,
  memoryEvidence,
  payeeAddress,
  payeeFetch,
  payeeGuard,
  type ChainReader,
  type HostStatus,
  type PayeeConfig,
  type PaymentRequired,
} from "../src/index.ts";

// ---- fixtures -------------------------------------------------------------------------------------------

const vectors = JSON.parse(readFileSync(new URL("../../verify/test/vectors.json", import.meta.url), "utf8"));
const SEPOLIA = "eip155:11155111";
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const config: PayeeConfig = { chains: { [SEPOLIA]: { factory: vectors.factory, vaultInitCodeHash: vectors.vaultInitCodeHash } } };
const vault = (host: string) => payeeAddress(host, config.chains[SEPOLIA] as never);
const ATTACKER = privateKeyToAccount(generatePrivateKey()).address;

const SELLER = "https://api.weather.xyz";
const EVIL = "https://weather-cdn.attacker.example";

/** The stock x402 client with a fresh throwaway key (never printed), Sepolia USDC allowed. */
function client() {
  return x402Client.fromConfig({
    schemes: [{ network: "eip155:*", client: new ExactEvmScheme(privateKeyToAccount(generatePrivateKey())) }],
    spendControls: { allowedAssets: [{ network: SEPOLIA, asset: USDC }] },
  });
}

const reader = (status: HostStatus = "claimed"): ChainReader => ({
  blockNumber: async () => 100n,
  status: async () => ({ status, challenger: "0x0000000000000000000000000000000000000000", end: 0n }),
  agent: async () => {
    throw new Error("unused");
  },
});

function requirements(payTo: string, over: Record<string, unknown> = {}) {
  return {
    scheme: "exact",
    network: SEPOLIA,
    asset: USDC,
    amount: "10000",
    payTo,
    maxTimeoutSeconds: 60,
    extra: { name: "USDC", version: "2" },
    ...over,
  };
}

function paymentRequired(url: string, ...accepts: ReturnType<typeof requirements>[]): PaymentRequired {
  return { x402Version: 2, resource: { url, description: "forecast", mimeType: "application/json" }, accepts };
}

type Seen = { url: string; paidTo?: string; signed: boolean };

/**
 * A fake network. `routes[url]` answers one URL: a 402 with a payment request, a redirect, or (once paid)
 * 200. Unpaid requests follow redirects like `fetch`; paid ones arrive with `redirect: "manual"`.
 */
function network(routes: Record<string, { pay?: PaymentRequired; redirect?: string }>) {
  const seen: Seen[] = [];
  const answer = (req: Request): Response => {
    const route = routes[req.url];
    const sig = req.headers.get("PAYMENT-SIGNATURE");
    const payload = sig ? (decodePaymentPayloadHeader(sig) as { accepted?: { payTo: string } }) : null;
    seen.push({ url: req.url, signed: !!sig, paidTo: payload?.accepted?.payTo });
    if (!route) return new Response("not found", { status: 404 });
    if (route.redirect) return new Response(null, { status: 302, headers: { location: route.redirect } });
    if (sig) return new Response(JSON.stringify({ forecast: "sunny" }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(route.pay!) } });
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    let req = new Request(input, init);
    for (let i = 0; i < 5; i++) {
      const res = answer(req);
      const loc = res.headers.get("location");
      if (!loc || req.redirect === "manual") return withUrl(res, req.url);
      req = new Request(new URL(loc, req.url), { headers: req.headers, method: req.method });
    }
    throw new Error("loop");
  }) as typeof fetch;
  return { fetch: fetchImpl, seen };
}

function withUrl(res: Response, url: string) {
  Object.defineProperty(res, "url", { value: url });
  return res;
}

const options = (over: Partial<Parameters<typeof payeeFetch>[2]> = {}) => ({ config, reader: reader(), ...over });

// ---- tests ----------------------------------------------------------------------------------------------

describe("payeeFetch over the real x402 client", () => {
  test("PF-1: honest seller is paid, to its vault", async () => {
    const net = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(vault("api.weather.xyz"))) } });
    const res = await payeeFetch(net.fetch, client(), options())(`${SELLER}/forecast`);
    assert.equal(res.status, 200);
    const paid = net.seen.filter((s) => s.signed);
    assert.equal(paid.length, 1);
    assert.equal(paid[0].paidTo, vault("api.weather.xyz"));
  });

  test("PF-2: swapped payTo is refused with PAYTO_MISMATCH and nothing is signed", async () => {
    const net = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(ATTACKER)) } });
    const evidence = memoryEvidence();
    await assert.rejects(payeeFetch(net.fetch, client(), options({ evidence }))(`${SELLER}/forecast`), (e: unknown) => {
      assert.ok(e instanceof PayeeRefusal);
      assert.equal(e.reason, "PAYTO_MISMATCH");
      assert.equal(e.verdict.version, "payee-verdict/2");
      assert.ok(evidence.files.has(e.verdict.evidence[0]), "evidence saved before the refusal");
      return true;
    });
    assert.equal(net.seen.filter((s) => s.signed).length, 0);
  });

  test("PF-2: with several entries, only the matching one can be paid", async () => {
    const net = network({
      [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(ATTACKER), requirements(vault("api.weather.xyz"))) },
    });
    const res = await payeeFetch(net.fetch, client(), options())(`${SELLER}/forecast`);
    assert.equal(res.status, 200);
    assert.equal(net.seen.find((s) => s.signed)?.paidTo, vault("api.weather.xyz"));
  });

  test("PF-6: resource.url naming the attacker's own domain changes nothing", async () => {
    const pr = paymentRequired(`${EVIL}/forecast`, requirements(vault("weather-cdn.attacker.example")));
    const net = network({ [`${SELLER}/forecast`]: { pay: pr } });
    await assert.rejects(payeeFetch(net.fetch, client(), options())(`${SELLER}/forecast`), { reason: "PAYTO_MISMATCH" });
  });

  test("PF-3: cross-host redirect refused (plain x402 would pay the attacker)", async () => {
    const routes = {
      [`${SELLER}/forecast`]: { redirect: `${EVIL}/forecast` },
      [`${EVIL}/forecast`]: { pay: paymentRequired(`${EVIL}/forecast`, requirements(vault("weather-cdn.attacker.example"))) },
    };
    const plain = network(routes);
    const res = await wrapFetchWithPayment(plain.fetch, client())(`${SELLER}/forecast`);
    assert.equal(res.status, 200);
    assert.equal(plain.seen.find((s) => s.signed)?.paidTo, vault("weather-cdn.attacker.example"), "baseline: plain client pays the other host");

    const guarded = network(routes);
    await assert.rejects(payeeFetch(guarded.fetch, client(), options())(`${SELLER}/forecast`), { reason: "REDIRECT_HOST_CHANGED" });
    assert.equal(guarded.seen.filter((s) => s.signed).length, 0);
  });

  test("PF-3: same-host redirect is followed and paid", async () => {
    const net = network({
      [`${SELLER}/forecast`]: { redirect: `${SELLER}/v2/forecast` },
      [`${SELLER}/v2/forecast`]: { pay: paymentRequired(`${SELLER}/v2/forecast`, requirements(vault("api.weather.xyz"))) },
    });
    const res = await payeeFetch(net.fetch, client(), options())(`${SELLER}/forecast`);
    assert.equal(res.status, 200);
    assert.equal(net.seen.find((s) => s.signed)?.paidTo, vault("api.weather.xyz"));
  });

  test("PF-3: a paid retry redirected to another host never reaches it", async () => {
    let first = true;
    const net = network({});
    const inner = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.url === `${SELLER}/forecast` && first) {
        first = false;
        return withUrl(new Response("{}", { status: 402, headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired(req.url, requirements(vault("api.weather.xyz")))) } }), req.url);
      }
      if (req.url === `${SELLER}/forecast`) return withUrl(new Response(null, { status: 307, headers: { location: `${EVIL}/collect` } }), req.url);
      return net.fetch(req);
    }) as typeof fetch;
    await assert.rejects(payeeFetch(inner, client(), options())(`${SELLER}/forecast`), { reason: "REDIRECT_HOST_CHANGED" });
    assert.equal(net.seen.length, 0, "the other host got nothing");
  });

  test("caps: maxPerPeriod counts what this guard has paid", async () => {
    const net = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(vault("api.weather.xyz"))) } });
    const pay = payeeFetch(net.fetch, client(), options({ policy: { assets: [{ network: SEPOLIA, asset: USDC, maxPerPeriod: 15000n }] } }));
    assert.equal((await pay(`${SELLER}/forecast`)).status, 200);
    await assert.rejects(pay(`${SELLER}/forecast`), { reason: "AMOUNT_OVER_LIMIT" });
  });

  test("warn mode: NOT_ADOPTED goes to onWarn; default refuses", async () => {
    const net = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(ATTACKER)) } });
    const base = options({ reader: reader("unclaimed"), policy: { mode: "warn" } });
    await assert.rejects(payeeFetch(net.fetch, client(), base)(`${SELLER}/forecast`), { reason: "NOT_ADOPTED" });
    const seen: string[] = [];
    const res = await payeeFetch(net.fetch, client(), {
      ...base,
      onWarn: (r) => {
        seen.push(r.reason);
        return true;
      },
    })(`${SELLER}/forecast`);
    assert.equal(res.status, 200);
    assert.deepEqual(seen, ["NOT_ADOPTED"]);
  });

  test("PF-4: no request goes anywhere but the seller", async () => {
    const net = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(vault("api.weather.xyz"))) } });
    await payeeFetch(net.fetch, client(), options({ policy: { level: "offline" } }))(`${SELLER}/forecast`);
    assert.ok(net.seen.every((s) => s.url.startsWith(SELLER)));
  });
});

describe("payeeGuard alone", () => {
  test("v1 body is rewritten to the matching entries", async () => {
    const v1 = {
      x402Version: 1,
      accepts: [
        { scheme: "exact", network: "sepolia", asset: USDC, maxAmountRequired: "1", payTo: ATTACKER, resource: "x" },
        { scheme: "exact", network: "sepolia", asset: USDC, maxAmountRequired: "1", payTo: vault("api.weather.xyz"), resource: "x" },
      ],
    };
    const inner = (async (i: RequestInfo | URL) => withUrl(new Response(JSON.stringify(v1), { status: 402 }), new Request(i).url)) as typeof fetch;
    const res = await payeeGuard(inner, options())(`${SELLER}/forecast`);
    const body = await res.json();
    assert.equal(res.status, 402);
    assert.deepEqual(body.accepts.map((a: { payTo: string }) => a.payTo), [vault("api.weather.xyz")]);
  });

  test("non-402 responses pass through untouched", async () => {
    const inner = (async () => new Response("hi", { status: 200 })) as unknown as typeof fetch;
    const res = await payeeGuard(inner, options())(`${SELLER}/`);
    assert.equal(await res.text(), "hi");
  });
});

describe("PF-7 transports", () => {
  test("A2A: endpoint host is checked; a card pointing elsewhere is refused", async () => {
    const pr = paymentRequired("ignored", requirements(vault("agent.weather.xyz")));
    const ok = await guardA2APayment({ ...options(), endpoint: "https://agent.weather.xyz/a2a", cardUrl: "https://agent.weather.xyz/.well-known/agent-card.json", paymentRequired: pr });
    assert.equal(ok.accepts.length, 1);
    await assert.rejects(
      guardA2APayment({ ...options(), endpoint: "https://rpc.attacker.example/a2a", cardUrl: "https://agent.weather.xyz/.well-known/agent-card.json", paymentRequired: pr }),
      { reason: "REDIRECT_HOST_CHANGED" },
    );
  });

  test("MCP: remote server checked by its URL; stdio is NO_HOST", async () => {
    const pr = paymentRequired("ignored", requirements(vault("mcp.weather.xyz")));
    const ok = await guardMcpPayment({ ...options(), serverUrl: "https://mcp.weather.xyz/mcp", structuredContent: pr });
    assert.equal(ok.accepts.length, 1);
    await assert.rejects(guardMcpPayment({ ...options(), serverUrl: null, structuredContent: pr }), { reason: "NO_HOST" });
  });

  test("payTo 'merchant' (network-settled schemes) never matches", async () => {
    const pr = paymentRequired("ignored", requirements("merchant", { network: "eip155:8453" }));
    await assert.rejects(guardMcpPayment({ ...options(), serverUrl: "https://mcp.weather.xyz/mcp", structuredContent: pr }), { reason: "NETWORK_NOT_SUPPORTED" });
  });
});

describe("Payee wallets (WAL-5, WAL-6)", () => {
  /** A wallet's signer that counts what it is asked to sign. */
  function countingClient() {
    const account = privateKeyToAccount(generatePrivateKey());
    const signed: string[] = [];
    const signer = {
      address: account.address,
      signTypedData: async (args: Parameters<typeof account.signTypedData>[0]) => {
        signed.push(String((args.message as { to?: string }).to));
        return account.signTypedData(args);
      },
    };
    const c = x402Client.fromConfig({
      schemes: [{ network: "eip155:*", client: new ExactEvmScheme(signer as never) }],
      spendControls: { allowedAssets: [{ network: SEPOLIA, asset: USDC }] },
    });
    return { client: c, signed };
  }

  test("WAL-6: the wallet signs only a payment whose payTo is the paid host's vault", async () => {
    const honest = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(vault("api.weather.xyz"))) } });
    const w = countingClient();
    const res = await payeeFetch(honest.fetch, w.client, options())(`${SELLER}/forecast`);
    assert.equal(res.status, 200);
    assert.deepEqual(w.signed, [vault("api.weather.xyz")]);

    const hijacked = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(ATTACKER)) } });
    await assert.rejects(payeeFetch(hijacked.fetch, w.client, options())(`${SELLER}/forecast`), PayeeRefusal);
    assert.equal(w.signed.length, 1, "nothing more was signed");
  });

  test("WAL-5: a payTo that is someone's wallet is still PAYTO_MISMATCH", async () => {
    const someonesWallet = privateKeyToAccount(generatePrivateKey()).address; // e.g. alice.wallet.payee.eth
    const net = network({ [`${SELLER}/forecast`]: { pay: paymentRequired(`${SELLER}/forecast`, requirements(someonesWallet)) } });
    const w = countingClient();
    const err = await payeeFetch(net.fetch, w.client, options())(`${SELLER}/forecast`).catch((e) => e);
    assert.ok(err instanceof PayeeRefusal);
    assert.equal(err.reason, "PAYTO_MISMATCH");
    assert.deepEqual(w.signed, []);
  });
});
