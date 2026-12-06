// SPDX-License-Identifier: MIT
import { randomBytes } from "node:crypto";
import { decodeEventLog, getAddress, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import type { PaymentRequirements } from "../../packages/fetch/src/index.ts";

/**
 * [Bloxchain] The `payee-onchain` x402 scheme (PRD 7.6, BLX-3/4). For buyers that pay from a governed account
 * and can't sign EIP-3009: the buyer calls `PayeeRouter.payHost(host, payTo, asset, amount, requestId)` itself
 * and sends the transaction hash as its payment. The facilitator verifies the router's `Paid` event and that
 * the request id is used once; settling is a no-op because the money already moved.
 *
 *   402 entry:  { scheme: "payee-onchain", network, asset, amount, payTo: <host's vault>,
 *                 extra: { router, requestId } }
 *   payment:    PAYMENT-SIGNATURE = base64 { x402Version: 2, accepted: <entry>, payload: { transaction } }
 *
 * The Payee check treats these entries exactly like `exact` ones: it compares `payTo` with the host's vault and
 * never reads `extra`. The router enforces the same rule on chain.
 */
export const SCHEME = "payee-onchain";
export const ROUTER = getAddress(process.env.PAYEE_ROUTER ?? "0xCc18d53460a1f4A70024751beF1CD3E0686418Fc");

const paidAbi = parseAbi([
  "event Paid(address indexed payer, bytes32 indexed requestId, string host, address indexed vault, address token, uint256 amount, bool held)",
]);

export function onchainEntry(o: { network: string; asset: Address; amount: string; payTo: Address; maxTimeoutSeconds: number }): PaymentRequirements {
  return {
    scheme: SCHEME,
    network: o.network,
    asset: o.asset,
    amount: o.amount,
    payTo: o.payTo,
    maxTimeoutSeconds: o.maxTimeoutSeconds,
    extra: { router: ROUTER, requestId: `0x${randomBytes(32).toString("hex")}` },
  };
}

export type OnchainPayment = { x402Version: number; accepted: PaymentRequirements; payload: { transaction: Hex } };

export function encodeOnchainPayment(accepted: PaymentRequirements, transaction: Hex): string {
  return Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload: { transaction } } satisfies OnchainPayment)).toString("base64");
}

export function decodeOnchainPayment(header: string | undefined): OnchainPayment | null {
  if (!header) return null;
  try {
    const p = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as OnchainPayment;
    return p?.accepted?.scheme === SCHEME && /^0x[0-9a-fA-F]{64}$/.test(String(p.payload?.transaction)) ? p : null;
  } catch {
    return null;
  }
}

export type OnchainVerdict = { isValid: true; payer: Address; transaction: Hex } | { isValid: false; invalidReason: string };

/**
 * BLX-4. A `Paid` event from the router in a successful transaction, for this host, vault, asset, request id
 * and at least this amount, from a request id not seen before. `seen` is the replay guard (payer:requestId).
 */
export async function verifyOnchain(
  client: PublicClient,
  host: string,
  r: PaymentRequirements,
  transaction: Hex,
  seen: Set<string>,
): Promise<OnchainVerdict> {
  const extra = (r.extra ?? {}) as { router?: string; requestId?: string };
  if (!extra.requestId || !extra.router || getAddress(extra.router) !== ROUTER) return { isValid: false, invalidReason: "unknown_router" };
  const receipt = await client.getTransactionReceipt({ hash: transaction }).catch(() => null);
  if (!receipt) return { isValid: false, invalidReason: "transaction_not_found" };
  if (receipt.status !== "success") return { isValid: false, invalidReason: "transaction_reverted" };
  for (const log of receipt.logs) {
    if (getAddress(log.address) !== ROUTER) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: paidAbi, data: log.data, topics: log.topics });
    } catch {
      continue;
    }
    const a = ev.args;
    if (a.requestId.toLowerCase() !== extra.requestId.toLowerCase()) continue;
    if (a.host !== host) return { isValid: false, invalidReason: "host_mismatch" };
    if (getAddress(a.vault) !== getAddress(r.payTo)) return { isValid: false, invalidReason: "payto_mismatch" };
    if (getAddress(a.token) !== getAddress(r.asset)) return { isValid: false, invalidReason: "asset_mismatch" };
    if (a.amount < BigInt(String(r.amount ?? r.maxAmountRequired ?? "0"))) return { isValid: false, invalidReason: "amount_too_low" };
    const key = `${a.payer.toLowerCase()}:${a.requestId.toLowerCase()}`;
    if (seen.has(key)) return { isValid: false, invalidReason: "replayed" };
    seen.add(key);
    return { isValid: true, payer: getAddress(a.payer), transaction };
  }
  // No Paid event: the router refused (PayToMismatch, OverRoutineLimit) or the account did (inner FAILED).
  return { isValid: false, invalidReason: "no_paid_event" };
}
