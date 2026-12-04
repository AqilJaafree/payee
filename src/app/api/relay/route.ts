// SPDX-License-Identifier: MIT
import { createWalletClient, http, isAddress, isHex, BaseError, ContractFunctionRevertedError, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { accountAbi, factoryAbi } from "@/lib/wallet/abi";
import { accountFactory, chain, publicClient } from "@/lib/wallet/chain";

/**
 * Gas relayer for passkey wallets. It pays gas and nothing else: every action it submits is either
 * already authorised by a passkey signature that the wallet contract checks, or permissionless
 * (`createAccount`, `finishRecovery`). It only ever calls the factory and wallets the factory created.
 */

const key = process.env.RELAYER_PRIVATE_KEY as Hex | undefined;
const relayer = key && isHex(key) && key.length === 66 ? privateKeyToAccount(key) : null;
const walletClient = relayer
  ? createWalletClient({ account: relayer, chain, transport: http(process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL) })
  : null;

// Naive per-IP limit; enough to keep a demo relayer from being drained by one script.
const hits = new Map<string, number[]>();
function limited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 20;
}

const bad = (error: string, status = 400) => Response.json({ error }, { status });
const hex32 = (v: unknown): v is Hex => isHex(v) && v.length === 66;
const addr = (v: unknown): v is Address => typeof v === "string" && isAddress(v);

async function isPayeeWallet(account: Address) {
  try {
    const label = await publicClient.readContract({ address: account, abi: accountAbi, functionName: "label" });
    const registered = await publicClient.readContract({ address: accountFactory!, abi: factoryAbi, functionName: "accountOf", args: [label] });
    return registered.toLowerCase() === account.toLowerCase();
  } catch {
    return false;
  }
}

function reason(e: unknown) {
  if (e instanceof BaseError) {
    const revert = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (revert?.data?.errorName) return revert.data.errorName;
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : "Unknown error";
}

export async function GET() {
  if (!relayer) return Response.json({ configured: false });
  const balance = await publicClient.getBalance({ address: relayer.address });
  return Response.json({ configured: true, address: relayer.address, balance: balance.toString(), chainId: chain.id });
}

export async function POST(request: Request) {
  if (!walletClient || !relayer) return bad("The relayer isn't configured (RELAYER_PRIVATE_KEY).", 503);
  if (!accountFactory) return bad("NEXT_PUBLIC_ACCOUNT_FACTORY isn't set.", 503);
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  if (limited(ip)) return bad("Too many requests. Try again in a minute.", 429);

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return bad("Expected a JSON body.");

  try {
    if (body.action === "create") {
      const { label, x, y, credentialId, guardian } = body;
      if (typeof label !== "string" || !hex32(x) || !hex32(y) || !isHex(credentialId) || !addr(guardian)) return bad("Invalid wallet details.");
      const { request: tx, result } = await publicClient.simulateContract({
        account: relayer,
        address: accountFactory,
        abi: factoryAbi,
        functionName: "createAccount",
        args: [label, x, y, credentialId, guardian],
      });
      const hash = await walletClient.writeContract(tx);
      return Response.json({ hash, account: result });
    }

    if (body.action === "execute") {
      const { account, calls, deadline, signature } = body;
      if (!addr(account) || !Array.isArray(calls) || calls.length === 0 || calls.length > 8 || !isHex(signature)) return bad("Invalid request.");
      if (!(await isPayeeWallet(account))) return bad("Not a Payee wallet.");
      const parsed = calls.map((c: { target: unknown; value: unknown; data: unknown }) => {
        if (!addr(c.target) || !isHex(c.data)) throw new Error("Invalid call.");
        return { target: c.target, value: BigInt(String(c.value ?? 0)), data: c.data };
      });
      const { request: tx } = await publicClient.simulateContract({
        account: relayer,
        address: account,
        abi: accountAbi,
        functionName: "execute",
        args: [parsed, BigInt(String(deadline)), signature],
      });
      return Response.json({ hash: await walletClient.writeContract(tx) });
    }

    if (body.action === "finishRecovery") {
      const { account } = body;
      if (!addr(account) || !(await isPayeeWallet(account))) return bad("Not a Payee wallet.");
      const { request: tx } = await publicClient.simulateContract({
        account: relayer,
        address: account,
        abi: accountAbi,
        functionName: "finishRecovery",
      });
      return Response.json({ hash: await walletClient.writeContract(tx) });
    }

    return bad("Unknown action.");
  } catch (e) {
    return bad(reason(e), 422);
  }
}
