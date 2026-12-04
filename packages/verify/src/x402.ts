// SPDX-License-Identifier: MIT
/** The parts of x402 (v1 and v2) the check reads. Kept local so the library depends on viem only. */

export type PaymentRequirements = {
  scheme: string;
  network: string;
  asset: string;
  payTo: string;
  /** v2 */
  amount?: string;
  /** v1 */
  maxAmountRequired?: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
  [key: string]: unknown;
};

export type PaymentRequired = {
  x402Version: number;
  accepts: PaymentRequirements[];
  error?: string;
  /** Server-supplied. The check never reads it (PF-6). */
  resource?: unknown;
  [key: string]: unknown;
};

const V1_NETWORKS: Record<string, string> = {
  ethereum: "eip155:1",
  mainnet: "eip155:1",
  sepolia: "eip155:11155111",
  base: "eip155:8453",
  "base-sepolia": "eip155:84532",
  optimism: "eip155:10",
  "optimism-sepolia": "eip155:11155420",
  arbitrum: "eip155:42161",
  "arbitrum-sepolia": "eip155:421614",
  polygon: "eip155:137",
  "polygon-amoy": "eip155:80002",
  avalanche: "eip155:43114",
  "avalanche-fuji": "eip155:43113",
};

/** CAIP-2 id of an x402 network (v2 already uses CAIP-2; v1 uses names). */
export function networkId(network: string): string {
  return V1_NETWORKS[network] ?? network;
}

/** The amount an entry asks for, in the asset's smallest unit, or null if missing or malformed. */
export function amountOf(r: PaymentRequirements): bigint | null {
  const v = r.amount ?? r.maxAmountRequired;
  if (typeof v !== "string" || !/^\d{1,78}$/.test(v)) return null;
  return BigInt(v);
}

function b64encode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function b64decode(s: string): string {
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function decodePaymentRequiredHeader(header: string): PaymentRequired {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(header)) throw new Error("Invalid PAYMENT-REQUIRED header");
  return asPaymentRequired(JSON.parse(b64decode(header)));
}

export function encodePaymentRequiredHeader(p: PaymentRequired): string {
  return b64encode(JSON.stringify(p));
}

/** Validates the shape the check depends on; throws otherwise. */
export function asPaymentRequired(v: unknown): PaymentRequired {
  if (!v || typeof v !== "object") throw new Error("payment required: not an object");
  const p = v as PaymentRequired;
  if (typeof p.x402Version !== "number") throw new Error("payment required: no x402Version");
  if (!Array.isArray(p.accepts)) throw new Error("payment required: no accepts");
  for (const a of p.accepts) {
    if (!a || typeof a !== "object" || typeof a.network !== "string" || typeof a.asset !== "string") {
      throw new Error("payment required: malformed accepts entry");
    }
  }
  return p;
}

/** Decodes a `PAYMENT-SIGNATURE` / `X-PAYMENT` header far enough to read what was paid. */
export function decodePaymentPayloadHeader(header: string): { accepted?: PaymentRequirements } | null {
  try {
    return JSON.parse(b64decode(header));
  } catch {
    return null;
  }
}
