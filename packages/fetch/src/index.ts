// SPDX-License-Identifier: MIT
import { wrapFetchWithPayment } from "@x402/fetch";
import { payeeGuard, type PayeeGuardOptions } from "./guard.ts";

/**
 * PF-1. Drop-in for `wrapFetchWithPayment(fetch, client)` from `@x402/fetch`: the same, with the Payee
 * check before any signature. Throws `PayeeRefusal` instead of paying an address that isn't the host's
 * vault.
 *
 *   const pay = payeeFetch(fetch, client, { config, policy });
 *   const res = await pay("https://api.weather.xyz/forecast");
 */
export function payeeFetch(
  fetchImpl: typeof fetch,
  client: Parameters<typeof wrapFetchWithPayment>[1],
  options: PayeeGuardOptions,
): typeof fetch {
  return wrapFetchWithPayment(payeeGuard(fetchImpl, options), client) as typeof fetch;
}

export { payeeGuard, type PayeeGuardOptions } from "./guard.ts";
export { PayeeRefusal } from "./refusal.ts";
export { guardA2APayment, guardMcpPayment } from "./transports.ts";
export { memoryLedger, type SpendLedger } from "./ledger.ts";
export { fileEvidence } from "./evidence-fs.ts";
export * from "@payee/verify";
