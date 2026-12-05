// SPDX-License-Identifier: MIT
import { encodeAbiParameters, encodeFunctionData, keccak256, toHex, type Address, type Hex } from "viem";
import { accountAbi, factoryAbi } from "./abi";
import { accountFactory, publicClient } from "./chain";
import { labelOfHandle, signWithPasskey, type Passkey } from "./passkey";

export type Call = { target: Address; value: bigint; data: Hex };

function needFactory(): Address {
  if (!accountFactory) throw new Error("Wallets aren't deployed on this network yet (NEXT_PUBLIC_ACCOUNT_FACTORY is not set).");
  return accountFactory;
}

async function relay(body: Record<string, unknown>): Promise<{ hash: Hex; account?: Address }> {
  const res = await fetch("/api/relay", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Relay failed (${res.status}).`);
  return json;
}

async function confirm(hash: Hex) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction reverted.");
  return receipt;
}

// ------------------------------------------------------------------ reads

export const wallet = {
  async available(label: string) {
    return publicClient.readContract({ address: needFactory(), abi: factoryAbi, functionName: "available", args: [label] });
  },
  async isReserved(label: string) {
    return publicClient.readContract({ address: needFactory(), abi: factoryAbi, functionName: "isReserved", args: [label] });
  },
  async accountOf(label: string) {
    const a = await publicClient.readContract({ address: needFactory(), abi: factoryAbi, functionName: "accountOf", args: [label] });
    return a === "0x0000000000000000000000000000000000000000" ? null : a;
  },
  async addressOf(label: string, key: Passkey) {
    return publicClient.readContract({ address: needFactory(), abi: factoryAbi, functionName: "addressOf", args: [label, key.x, key.y] });
  },
  async state(account: Address) {
    const read = <F extends "label" | "guardians" | "threshold" | "nonce" | "keyX" | "credentialId" | "recoveryDelay" | "pendingRecovery">(functionName: F) =>
      publicClient.readContract({ address: account, abi: accountAbi, functionName } as never) as Promise<unknown>;
    const [label, guardians, threshold, nonce, keyX, credentialId, recoveryDelay, pending, balance, block] = await Promise.all([
      read("label"), read("guardians"), read("threshold"), read("nonce"), read("keyX"), read("credentialId"), read("recoveryDelay"), read("pendingRecovery"),
      publicClient.getBalance({ address: account }),
      publicClient.getBlock(),
    ]);
    return {
      label: label as string,
      guardians: guardians as readonly Address[],
      threshold: Number(threshold),
      nonce: nonce as bigint,
      keyX: keyX as Hex,
      credentialId: credentialId as Hex,
      recoveryDelay: recoveryDelay as bigint,
      pending: pending as { x: Hex; y: Hex; executeAfter: bigint; credentialId: Hex },
      balance,
      /** Chain time at read, and when we read it: recovery timers follow block time, not the browser clock. */
      chainTime: Number(block.timestamp),
      readAt: Math.floor(Date.now() / 1000),
    };
  },
  /** Which guardians approve moving `account` to `key` this round. */
  async approvalsFor(account: Address, guardians: readonly Address[], key: Passkey): Promise<Address[]> {
    const h = recoveryKeyHash(key);
    const of = await Promise.all(
      guardians.map((g) => publicClient.readContract({ address: account, abi: accountAbi, functionName: "approvalOf", args: [g] })),
    );
    return guardians.filter((_, i) => of[i].toLowerCase() === h.toLowerCase());
  },
  /** Name of a Payee wallet at `addr`, or null if it isn't one. */
  async nameOf(addr: Address): Promise<string | null> {
    try {
      const code = await publicClient.getCode({ address: addr });
      if (!code || code === "0x") return null;
      const label = (await publicClient.readContract({ address: addr, abi: accountAbi, functionName: "label" })) as string;
      const registered = await this.accountOf(label);
      return registered?.toLowerCase() === addr.toLowerCase() ? label : null;
    } catch {
      return null;
    }
  },
};

/** Most guardians a wallet can have (`PayeeAccount.MAX_GUARDIANS`). */
export const MAX_GUARDIANS = 7;

/** The default threshold: a two-thirds supermajority, rounded up (1 of 1, 2 of 2, 2 of 3, 3 of 4, 4 of 5). */
export const supermajority = (n: number) => (n === 0 ? 0 : Math.ceil((2 * n) / 3));

/** `PayeeAccount.recoveryKeyHash`, computed locally. */
export const recoveryKeyHash = (k: Passkey) =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }], [k.x, k.y, keccak256(k.credentialId)]));

/** Accepts `alice`, `alice.wallet.payee.eth` or `0x…`. */
export async function resolveRecipient(input: string): Promise<{ address: Address; name: string | null }> {
  const v = input.trim().toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(v)) return { address: v as Address, name: await wallet.nameOf(v as Address) };
  const label = v.replace(/\.wallet\.payee\.eth$/, "");
  const address = await wallet.accountOf(label);
  if (!address) throw new Error(`${label}.wallet.payee.eth isn't registered.`);
  return { address, name: label };
}

// ------------------------------------------------------------------ writes (passkey signs, relayer submits)

export async function createWallet(label: string, key: Passkey, guardians: Address[], threshold: number) {
  const { hash, account } = await relay({ action: "create", label, ...key, guardians, threshold });
  await confirm(hash);
  return { hash, account: account! };
}

/** Passkey-signs `calls` for `account` and submits them through the relayer. */
export async function execute(account: Address, credentialId: Hex, calls: Call[]) {
  const nonce = await publicClient.readContract({ address: account, abi: accountAbi, functionName: "nonce" });
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 10 * 60);
  const digest = await publicClient.readContract({
    address: account,
    abi: accountAbi,
    functionName: "executeDigest",
    args: [calls, nonce, deadline],
  });
  const { signature } = await signWithPasskey(digest, credentialId);
  const { hash } = await relay({ action: "execute", account, calls, deadline, signature });
  await confirm(hash);
  return hash;
}

export const selfCall = (account: Address, data: Hex): Call => ({ target: account, value: 0n, data });

export const encode = {
  setGuardians: (g: Address[], threshold: number) => encodeFunctionData({ abi: accountAbi, functionName: "setGuardians", args: [g, threshold] }),
  cancelRecovery: () => encodeFunctionData({ abi: accountAbi, functionName: "cancelRecovery" }),
  approveRecovery: (k: Passkey) => encodeFunctionData({ abi: accountAbi, functionName: "approveRecovery", args: [k.x, k.y, k.credentialId] }),
  revokeApproval: () => encodeFunctionData({ abi: accountAbi, functionName: "revokeApproval" }),
};

export async function finishRecovery(account: Address) {
  const { hash } = await relay({ action: "finishRecovery", account });
  await confirm(hash);
  return hash;
}

/** Signs in with any Payee passkey on this device: the passkey's user handle is the wallet label. */
export async function signIn() {
  const { credentialId, userHandle } = await signWithPasskey(keccak256(toHex(crypto.getRandomValues(new Uint8Array(32)))));
  if (!userHandle) throw new Error("This passkey doesn't name a wallet.");
  const label = labelOfHandle(userHandle);
  const account = await wallet.accountOf(label);
  if (!account) throw new Error(`${label}.wallet.payee.eth isn't registered.`);
  const onChain = (await publicClient.readContract({ address: account, abi: accountAbi, functionName: "credentialId" })) as Hex;
  if (onChain.toLowerCase() !== credentialId.toLowerCase())
    throw new Error("This passkey no longer controls the wallet (it was replaced by a recovery).");
  return { label, account, credentialId };
}

/** Current chain time estimated from a state read; what `finishRecovery` will be checked against. */
export const chainNow = (s: { chainTime: number; readAt: number }, browserNow: number) => s.chainTime + Math.max(0, browserNow - s.readAt);
