// SPDX-License-Identifier: MIT
import { asPaymentRequired, check, type CheckResult, type PaymentRequired } from "@payee/verify";
import type { PayeeGuardOptions } from "./guard.ts";
import { PayeeRefusal } from "./refusal.ts";

type Options = Omit<PayeeGuardOptions, "maxRedirects">;

async function decide(result: CheckResult, url: string, paymentRequired: PaymentRequired, options: Options): Promise<PaymentRequired> {
  await options.onVerdict?.(result, url);
  const allowed = result.result === "pass" || (result.result === "warn" && (await options.onWarn?.(result, url)) === true);
  if (!allowed) throw new PayeeRefusal(result.reason, result.verdict);
  return { ...paymentRequired, accepts: result.accepts };
}

/**
 * PF-7, A2A. `endpoint` is the JSON-RPC URL the buyer sends messages to; `cardUrl`, if the endpoint came
 * from an agent card, is where that card was fetched (an endpoint on another host is refused as
 * `REDIRECT_HOST_CHANGED`). `paymentRequired` is the task's `x402.payment.required` metadata. Returns the
 * request with only the approved entries, to sign with your x402 client; throws `PayeeRefusal` otherwise.
 */
export async function guardA2APayment(
  args: { endpoint: string; cardUrl?: string; paymentRequired: unknown } & Options,
): Promise<PaymentRequired> {
  const paymentRequired = asPaymentRequired(args.paymentRequired);
  const result = await check({
    requestUrl: args.endpoint,
    paymentRequired,
    config: args.config,
    policy: args.policy,
    agentRef: args.agentRef,
    reader: args.reader,
    evidence: args.evidence,
    transport: { kind: "a2a", cardUrl: args.cardUrl },
    spentSince: args.ledger && ((n, a, s) => args.ledger!.spentSince(n, a, s)),
  });
  return decide(result, args.endpoint, paymentRequired, args);
}

/**
 * PF-7, MCP. `serverUrl` is the configured remote server URL; pass `null` for a stdio server (no host:
 * `NO_HOST`, refused unless the policy is `warn` and `onWarn` agrees). `structuredContent` is the tool
 * result's `structuredContent` carrying the x402 payment request.
 */
export async function guardMcpPayment(
  args: { serverUrl: string | null; structuredContent: unknown } & Options,
): Promise<PaymentRequired> {
  const sc = args.structuredContent as { accepts?: unknown; paymentRequired?: unknown } | null;
  const paymentRequired = asPaymentRequired(sc && "accepts" in sc ? sc : sc?.paymentRequired);
  const result = await check({
    requestUrl: args.serverUrl,
    paymentRequired,
    config: args.config,
    policy: args.policy,
    agentRef: args.agentRef,
    reader: args.reader,
    evidence: args.evidence,
    transport: { kind: "mcp" },
    spentSince: args.ledger && ((n, a, s) => args.ledger!.spentSince(n, a, s)),
  });
  return decide(result, args.serverUrl ?? "stdio", paymentRequired, args);
}
