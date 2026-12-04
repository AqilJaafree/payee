// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import type { Address } from "viem";
import { payeeAddress, type ChainReader, type HostStatus, type PayeeConfig, type PaymentRequired } from "../src/index.ts";

const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"));

export const SEPOLIA = "eip155:11155111";
export const BASE_SEPOLIA = "eip155:84532";
export const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
export const ATTACKER = "0xA133E3796d396998b104d36Ba05d1E06f45e3072" as Address;

export const config: PayeeConfig = {
  chains: {
    [SEPOLIA]: { rpcUrl: "http://unused", factory: vectors.factory, vaultInitCodeHash: vectors.vaultInitCodeHash },
    [BASE_SEPOLIA]: { rpcUrl: "http://unused" }, // no factory: not a Payee network
  },
};

export const vault = (host: string) => payeeAddress(host, config.chains[SEPOLIA] as never);

export function pr(...accepts: Array<Partial<PaymentRequired["accepts"][number]>>): PaymentRequired {
  return {
    x402Version: 2,
    resource: { url: "https://evil.example/whatever" }, // server-supplied; must never be read
    accepts: accepts.map((a) => ({
      scheme: "exact",
      network: SEPOLIA,
      asset: USDC,
      amount: "10000",
      payTo: "0x0000000000000000000000000000000000000000",
      maxTimeoutSeconds: 60,
      extra: { name: "USDC", version: "2" },
      ...a,
    })),
  };
}

/** A chain reader with a fixed answer; counts calls. */
export function reader(status: HostStatus | "error", opts: { agent?: { uri: string; wallet: Address } } = {}) {
  const calls = { status: 0, block: 0 };
  const r: ChainReader & { calls: typeof calls } = {
    calls,
    async blockNumber() {
      calls.block++;
      if (status === "error") throw new Error("timeout");
      return 7712345n;
    },
    async status() {
      calls.status++;
      if (status === "error") throw new Error("timeout");
      return { status, challenger: "0x0000000000000000000000000000000000000000", end: 0n };
    },
    async agent() {
      if (!opts.agent) throw new Error("no agent");
      return opts.agent;
    },
  };
  return r;
}
