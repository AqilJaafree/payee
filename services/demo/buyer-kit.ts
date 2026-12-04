// SPDX-License-Identifier: MIT
import { createPublicClient, erc20Abi, http, type Address } from "viem";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { payeeGuard, type CheckResult, type Policy } from "../../packages/fetch/src/index.ts";
import { devFetch } from "./devfetch.ts";
import { verdictRecorder } from "./verdicts.ts";
import { NETWORK, USDC, accountFor, chain, payeeConfig } from "./env.ts";

export const publicClient = createPublicClient({ chain, transport: http() });

export const usdcBalance = (owner: Address) =>
  publicClient.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [owner] });

/** The standard x402 client for a demo key: signs `exact` payments in Sepolia USDC. */
export function clientFor(role: string) {
  const account = accountFor(role);
  const client = x402Client.fromConfig({
    schemes: [{ network: "eip155:*", client: new ExactEvmScheme(account) }],
    spendControls: { allowedAssets: [{ network: NETWORK as `${string}:${string}`, asset: USDC }] },
  });
  return { account, client };
}

/** A plain x402 buyer: pays whatever `payTo` the server names. */
export function plainFetch(role: string) {
  const { account, client } = clientFor(role);
  return { account, fetch: wrapFetchWithPayment(devFetch(), client) as typeof fetch };
}

/** The same buyer with the Payee check underneath x402 (what `payeeFetch` does). Verdicts and evidence are
 * saved under services/verdicts (see verdicts.ts). */
export function guardedFetch(
  role: string,
  policy: Policy = {},
  onVerdict?: (r: CheckResult, url: string) => void,
) {
  const { account, client } = clientFor(role);
  const record = verdictRecorder(role.toLowerCase());
  const guard = payeeGuard(devFetch(), {
    config: payeeConfig,
    policy,
    evidence: record.evidence,
    onVerdict: async (r, url) => {
      await record.onVerdict(r, url);
      onVerdict?.(r, url);
    },
  });
  return { account, fetch: wrapFetchWithPayment(guard, client) as typeof fetch };
}

/** The settlement x402 reports back in `PAYMENT-RESPONSE`, if any. */
export function settlementOf(res: Response): { transaction?: string; payer?: string } | null {
  const h = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
  if (!h) return null;
  try {
    return JSON.parse(Buffer.from(h, "base64").toString("utf8"));
  } catch {
    return null;
  }
}
