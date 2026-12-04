// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from "node:fs";
import { defineChain, formatUnits, getAddress, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { payeeAddress, type PayeeConfig } from "../../packages/fetch/src/index.ts";

/**
 * Settings shared by every demo actor. All come from the environment; the defaults are the local
 * rehearsal (an anvil fork of Sepolia on 8546, the demo factory, Sepolia USDC).
 */
export const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8546";
export const CHAIN_ID = Number(process.env.CHAIN_ID ?? 11155111);
export const NETWORK = `eip155:${CHAIN_ID}`;
export const FACTORY = getAddress(process.env.VAULT_FACTORY ?? "0xec9E37B1Fc22C3472593d443141621B6343Fb4e7");
export const VAULT_INIT_CODE_HASH = (process.env.VAULT_INIT_CODE_HASH ??
  "0x7574370b67178bdc7497e70fc2669e1ba855392908558674206e076fafcff718") as Hex;
export const USDC = getAddress(process.env.USDC ?? "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238");
/** EIP-712 domain of the token, for `transferWithAuthorization` (Sepolia USDC: "USDC", "2"). */
export const USDC_DOMAIN = { name: process.env.USDC_NAME ?? "USDC", version: process.env.USDC_VERSION ?? "2" };
export const FACILITATOR_URL = process.env.FACILITATOR_URL ?? "http://127.0.0.1:4020";

export const chain =
  CHAIN_ID === sepolia.id
    ? { ...sepolia, rpcUrls: { default: { http: [RPC_URL] } } }
    : defineChain({
        id: CHAIN_ID,
        name: `Chain ${CHAIN_ID}`,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: { default: { http: [RPC_URL] } },
      });

/** The buyer's Payee config: the chain to check and where to read it. Nothing points at Payee's servers. */
export const payeeConfig: PayeeConfig = {
  chains: { [NETWORK]: { rpcUrl: RPC_URL, factory: FACTORY, vaultInitCodeHash: VAULT_INIT_CODE_HASH } },
};

export const vaultOf = (host: string): Address =>
  payeeAddress(host, { factory: FACTORY, vaultInitCodeHash: VAULT_INIT_CODE_HASH });

export const usdc = (atomic: bigint | string) => `${formatUnits(BigInt(atomic), 6)} USDC`;

/** USDC amount ("0.01") to atomic units. */
export function usdcAtomic(amount: string): string {
  if (!/^\d+(\.\d{1,6})?$/.test(amount)) throw new Error(`Not a USDC amount: ${amount}`);
  const [whole, frac = ""] = amount.split(".");
  return (BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, "0"))).toString();
}

const KEYS_FILE = new URL("../.env.keys", import.meta.url);
let fileKeys: Record<string, string> | undefined;

/**
 * A demo key by role (`BUYER_PLAIN`, `FACILITATOR`, …): `<ROLE>_PRIVATE_KEY` from the environment, else
 * from services/.env.keys. Never printed; callers log only the address.
 */
export function keyFor(role: string): Hex {
  const name = `${role}_PRIVATE_KEY`;
  if (process.env[name]) return process.env[name] as Hex;
  if (!fileKeys) {
    fileKeys = {};
    if (existsSync(KEYS_FILE)) {
      for (const line of readFileSync(KEYS_FILE, "utf8").split("\n")) {
        const m = /^([A-Z0-9_]+)=(0x[0-9a-fA-F]{64})\s*$/.exec(line);
        if (m) fileKeys[m[1]] = m[2];
      }
    }
  }
  const k = fileKeys[name];
  if (!k) throw new Error(`${name} is not set (environment or services/.env.keys; npm run keys makes them)`);
  return k as Hex;
}

export const accountFor = (role: string) => privateKeyToAccount(keyFor(role));

export const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
