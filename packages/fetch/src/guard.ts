// SPDX-License-Identifier: MIT
import {
  asPaymentRequired,
  check,
  decodePaymentPayloadHeader,
  decodePaymentRequiredHeader,
  encodePaymentRequiredHeader,
  amountOf,
  networkId,
  normalizeHost,
  type AgentRef,
  type ChainReader,
  type CheckResult,
  type EvidenceStore,
  type PayeeConfig,
  type PaymentRequired,
  type Policy,
} from "@payee/verify";
import { memoryLedger, type SpendLedger } from "./ledger.ts";
import { PayeeRefusal } from "./refusal.ts";

type Fetch = typeof fetch;

export type PayeeGuardOptions = {
  config: PayeeConfig;
  /** PF-5. The buyer's own policy; nothing remote can change it. */
  policy?: Policy;
  agentRef?: AgentRef;
  reader?: ChainReader;
  evidence?: EvidenceStore;
  ledger?: SpendLedger;
  /** Called with every verdict, pass or not, after its evidence is saved. */
  onVerdict?: (result: CheckResult, requestUrl: string) => void | Promise<void>;
  /** `warn` mode: return true to pay anyway. Default: refuse. */
  onWarn?: (result: CheckResult, requestUrl: string) => boolean | Promise<boolean>;
  /** Same-host redirects followed for a paid request. Default 5. */
  maxRedirects?: number;
};

const MAX_402_BYTES = 1 << 20;

/**
 * PF-6. Wraps the network fetch *underneath* x402's `wrapFetchWithPayment`, so it sees the URL the buyer
 * asked for and the URL that answered, before x402 creates any signature. On a 402 it runs the Payee
 * check and either throws `PayeeRefusal` or hands x402 a payment request that lists only the matching
 * entries. It never reads `resource.url` and never calls Payee's servers (PF-4).
 *
 *   wrapFetchWithPayment(payeeGuard(fetch, options), client)
 */
export function payeeGuard(inner: Fetch = fetch, options: PayeeGuardOptions): Fetch {
  const ledger = options.ledger ?? memoryLedger();
  const approved = new Map<string, PaymentRequired>();

  const run = async (requestUrl: string, finalUrl: string, paymentRequired: PaymentRequired, method: string) => {
    const result = await check({
      requestUrl,
      finalUrl,
      paymentRequired,
      config: options.config,
      policy: options.policy,
      agentRef: options.agentRef,
      reader: options.reader,
      evidence: options.evidence,
      transport: { kind: "http", method },
      spentSince: (network, asset, since) => ledger.spentSince(network, asset, since),
    });
    await options.onVerdict?.(result, requestUrl);
    return result;
  };

  return async (input, init) => {
    const request = new Request(input, init);
    if (request.headers.has("PAYMENT-SIGNATURE") || request.headers.has("X-PAYMENT")) {
      return paid(request);
    }

    const response = await inner(request);
    if (response.status !== 402) return response;

    const text = await readCapped(response);
    const header = response.headers.get("PAYMENT-REQUIRED");
    let paymentRequired: PaymentRequired;
    try {
      if (header) paymentRequired = decodePaymentRequiredHeader(header);
      else {
        const body = JSON.parse(text);
        if (body?.x402Version !== 1) throw new Error("not x402 v1");
        paymentRequired = asPaymentRequired(body);
      }
    } catch {
      // Not an x402 payment request: pass it on unchanged; x402 won't pay what it can't parse either.
      return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
    }

    // PF-3: a plain fetch followed any redirects; `response.url` is the URL that answered.
    const result = await run(request.url, response.url || request.url, paymentRequired, request.method);
    const allowed = result.result === "pass" || (result.result === "warn" && (await options.onWarn?.(result, request.url)) === true);
    if (!allowed) throw new PayeeRefusal(result.reason, result.verdict);

    // PF-2: x402 only ever sees the entries the check approved.
    const filtered: PaymentRequired = { ...paymentRequired, accepts: result.accepts };
    approved.set(request.url, filtered);
    const headers = new Headers(response.headers);
    let body = text;
    if (header) headers.set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(filtered));
    else body = JSON.stringify(filtered);
    headers.delete("content-length");
    return new Response(body, { status: 402, statusText: response.statusText, headers });
  };

  /**
   * The retry that carries the signature. Redirects are followed by hand so a cross-host redirect never
   * receives it (PF-3); the payment itself can only go to the approved vault anyway.
   */
  async function paid(request: Request): Promise<Response> {
    const asked = request.url;
    const host = normalizeHost(asked);
    const noBody = (m: string) => m === "GET" || m === "HEAD";
    const body = noBody(request.method) ? undefined : await request.clone().arrayBuffer();
    let url = asked;
    let method = request.method;
    for (let hop = 0; ; hop++) {
      const res = await inner(
        new Request(url, { method, headers: request.headers, body: noBody(method) ? undefined : body, redirect: "manual", signal: request.signal }),
      );
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) {
        if (res.ok) await recordSpend(request);
        return res;
      }
      if (hop >= (options.maxRedirects ?? 5)) throw new Error("Too many redirects");
      const next = new URL(location, url).toString();
      if (normalizeHost(next) !== host) {
        const pr = approved.get(asked);
        const result = pr ? await run(asked, next, pr, request.method) : null;
        if (result) throw new PayeeRefusal("REDIRECT_HOST_CHANGED", result.verdict);
        throw new Error(`Payee: paid request redirected to another host (${next})`);
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) method = "GET";
      url = next;
    }
  }

  async function recordSpend(request: Request) {
    const header = request.headers.get("PAYMENT-SIGNATURE") ?? request.headers.get("X-PAYMENT");
    const payload = header ? decodePaymentPayloadHeader(header) : null;
    const entry =
      payload?.accepted ??
      approved.get(request.url)?.accepts.find((a) => networkId(a.network) === networkId(String((payload as { network?: string })?.network ?? "")));
    const amount = entry ? amountOf(entry) : null;
    if (entry && amount !== null) await ledger.record(networkId(entry.network), entry.asset, amount);
  }
}

async function readCapped(response: Response): Promise<string> {
  const text = await response.text();
  if (text.length > MAX_402_BYTES) throw new Error("402 response too large");
  return text;
}
