// SPDX-License-Identifier: MIT
/**
 * DEMO-2. The attacker: the same seller code, but asking to be paid to the attacker's own address.
 * Run it for a host it doesn't control (as if it had hijacked that host's server or DNS), or as the
 * target of the redirect demo (DEMO-7). A plain x402 buyer pays it; a Payee buyer refuses.
 *
 *   SELLER_HOST (required) · PORT (default 4666) · PRICE · PAY_TO (default: the ATTACKER key's address)
 */
process.env.PAY_TO ??= "ATTACKER";
process.env.PORT ??= "4666";
process.env.LABEL ??= "attacker";
await import("./seller.ts");
