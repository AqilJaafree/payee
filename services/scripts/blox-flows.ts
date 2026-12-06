// SPDX-License-Identifier: MIT
/**
 * [Bloxchain] The governed-payment flows (PRD 8.8) against the buyer Account that blox-setup.ts made.
 *
 *   npm run blox:flows                 every flow
 *   npm run blox:flows -- A1 R2 H1     just these
 *
 *   A1  agent signs payHost for the honest host → COMPLETED, USDC in the host's vault
 *   R1  agent signs USDC.transfer to the attacker → the account refuses (never whitelisted)
 *   R2  off-chain check skipped on purpose, hijacker's payTo → router reverts PayToMismatch (inner FAILED)
 *   R3  over the routine limit → OverRoutineLimit (inner FAILED)
 *   H1  agent requests payHostHeld → PENDING on the time-locked path
 *   H2  owner approves H1 before the time-lock ends → BeforeReleaseTime
 *   H3  agent requests payHostHeld to an unclaimed host; owner reads its status and cancels → CANCELLED
 *   R4  agent signs setRoutineLimit → the account refuses (no permission)
 *   R5  agent signs a routine payHost to a host nobody has claimed → router reverts HostUnclaimed (inner FAILED);
 *       the same payment can still go on the held path for the owner (H3)
 *
 * Refusals are force-sent (no pre-flight simulation, explicit gas) so each one is a transaction on Etherscan.
 * R2 and R3 also write a payee-verdict/2 file whose `chain` step points at the inner outcome (BLX-9, B7).
 * Results go to services/blox/runs/<sepolia|fork>.json (R2/R3 verdicts from Sepolia also to blox/runs/verdicts/). Only addresses and hashes are printed.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData, formatUnits, getAddress, keccak256, parseUnits, toBytes, type Address, type Hex, type TransactionReceipt } from "viem";
import { STATUS, payeeFactoryAbi } from "../../src/lib/vault/abi.ts";
import { verdictId, type Verdict } from "../../packages/verify/src/verdict.ts";
import { VERDICT_DIR } from "../demo/verdicts.ts";
import * as B from "../blox/account.ts";

const HONEST = process.env.BLOX_HOST ?? "nizarsyahmi37.com";
const UNCLAIMED = process.env.BLOX_UNCLAIMED_HOST ?? "fresh.nizarsyahmi37.com";
const ATTACKER = B.wallet("ATTACKER").account.address;
const ROUTINE = parseUnits(process.env.BLOX_ROUTINE ?? "0.01", 6);
const OVER = parseUnits(process.env.BLOX_OVER ?? "1.5", 6);
const HELD = parseUnits(process.env.BLOX_HELD ?? "1.5", 6);
const FORK = /127\.0\.0\.1|localhost/.test(B.RPC_URL);
const CHAIN = `eip155:${B.chain.id}`;

const OWNER = B.owner();
const AGENT = B.agent();
const usdc = (v: bigint) => `${formatUnits(v, 6)} USDC`;
/** USDC balance at a block (RPC nodes behind a load balancer can lag "latest"; pin reads to the receipt). */
const balance = (a: Address, blockNumber?: bigint) => B.publicClient.readContract({ address: B.USDC, abi: B.erc20, functionName: "balanceOf", args: [a], blockNumber });
/** How much `a` gained in the block of `r`. */
const gained = async (a: Address, r?: TransactionReceipt) => (r ? (await balance(a, r.blockNumber)) - (await balance(a, r.blockNumber - 1n)) : 0n);
const vaultOf = (host: string) => B.publicClient.readContract({ address: B.ROUTER, abi: B.routerAbi, functionName: "vaultOf", args: [host] });
const requestId = (label: string) => keccak256(toBytes(`payee-blox:${label}:${Date.now()}`));

type Result = { flow: string; ok: boolean; expected: string; got: string; tx?: Hex; link?: string; txId?: string; moved?: string; note?: string; verdict?: string };
const results: Result[] = [];
function record(r: Result) {
  results.push(r);
  console.log(`${r.ok ? "✓" : "✗"} ${r.flow}: expected ${r.expected}; got ${r.got}${r.moved ? ` · ${r.moved}` : ""}${r.link ? ` ${r.link}` : ""}`);
}

/** The inner outcome of a governed call, or the outer revert when the account refused it outright. */
function verdictOf(account: Address, r: TransactionReceipt) {
  if (r.status !== "success") return { status: "REVERTED", text: "reverted" };
  const o = B.outcomes(account, r);
  return { status: o[0]?.statusName ?? "none", text: B.describeOutcomes(o), txId: o[0]?.txId };
}

/** Error name from a thrown viem error or a reverted receipt (replayed as a call at its block). */
async function revertName(e: unknown): Promise<string> {
  const x = e as { cause?: unknown; shortMessage?: string; message?: string };
  let c: unknown = x;
  while (c) {
    const d = c as { data?: { errorName?: string; args?: unknown[] }; cause?: unknown };
    if (d.data?.errorName) return `${d.data.errorName}(${(d.data.args ?? []).map(String).join(", ")})`;
    c = d.cause;
  }
  return (x.shortMessage ?? x.message ?? String(e)).split("\n")[0];
}
async function replayRevert(r: TransactionReceipt): Promise<string> {
  const t = await B.publicClient.getTransaction({ hash: r.transactionHash });
  try {
    await B.publicClient.call({ account: t.from, to: t.to!, data: t.input, gas: t.gas, blockNumber: r.blockNumber - 1n });
    return "reverted (replay passed)";
  } catch (e) {
    const { decodeErrorResult } = await import("viem");
    let c: unknown = e;
    while (c) {
      const d = c as { data?: Hex | { data?: Hex }; cause?: unknown };
      const raw = typeof d.data === "string" ? d.data : d.data?.data;
      if (raw && raw.length >= 10) {
        try {
          const dec = decodeErrorResult({ abi: B.ERRORS, data: raw });
          return `${dec.errorName}(${(dec.args ?? []).map(String).join(", ")})`;
        } catch {
          return `revert ${raw.slice(0, 10)}`;
        }
      }
      c = d.cause;
    }
    return await revertName(e);
  }
}

/** Sends `send`; a refusal either reverts on chain (forced) or is refused before sending. Both count. */
async function refused(account: Address, send: () => Promise<TransactionReceipt>) {
  try {
    const r = await send();
    if (r.status !== "success") return { r, why: await replayRevert(r) };
    const v = verdictOf(account, r);
    return { r, why: v.text || v.status, inner: v.status };
  } catch (e) {
    return { why: `refused before sending: ${await revertName(e)}` };
  }
}

async function account(): Promise<Address> {
  const { BasicFactory, basicFactorySendGasLimit } = await import("@bloxchain/sdk");
  const f = new BasicFactory(B.publicClient as never, OWNER as never, B.mint.factory as Address, B.chain, basicFactorySendGasLimit(B.network));
  const a = (await f.predictClone({ deployer: OWNER.account.address, initialOwner: OWNER.account.address, index: B.ACCOUNT_INDEX })) as Address;
  const code = await B.publicClient.getCode({ address: a });
  if (!code || code === "0x") throw new Error(`No buyer Account at ${a}. Run npm run blox:setup first.`);
  return getAddress(a);
}

const payArgs = (fn: "payHost" | "payHostHeld", host: string, payTo: Address, amount: bigint, id: Hex) =>
  B.argsOf(encodeFunctionData({ abi: B.routerAbi, functionName: fn, args: [host, payTo, B.USDC, amount, id] }));

async function writeVerdict(flow: string, host: string, expected: Address, payTo: Address, reason: Verdict["reason"], r: TransactionReceipt, inner: string) {
  const v: Omit<Verdict, "id"> = {
    version: "payee-verdict/2",
    checkedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    host,
    network: CHAIN,
    expected,
    result: "fail",
    reason,
    warnings: [],
    steps: [
      { kind: "host", path: `host(${host})`, read: host, holds: true, note: `${flow}: off-chain check skipped on purpose` },
      { kind: "compute", path: `PayeeRouter.vaultOf(${host})`, chain: CHAIN, read: expected, holds: true },
      {
        kind: "chain",
        chain: CHAIN,
        block: Number(r.blockNumber),
        path: `GuardController.requestAndApproveExecution ${r.transactionHash} → PayeeRouter.payHost(${host}, ${payTo})`,
        read: inner,
        expect: { equals: "COMPLETED" },
        holds: false,
      },
    ],
    evidence: [],
  };
  const verdict: Verdict = { id: verdictId(v), ...v };
  await mkdir(join(VERDICT_DIR, "verdicts"), { recursive: true });
  await writeFile(join(VERDICT_DIR, "verdicts", `${verdict.id}.json`), JSON.stringify(verdict, null, 2) + "\n");
  // Kept with the run too (services/verdicts/ is runtime output and git-ignored), so B7 can be checked from the repo.
  if (!FORK) {
    const kept = fileURLToPath(new URL("../blox/runs/verdicts/", import.meta.url));
    await mkdir(kept, { recursive: true });
    await writeFile(join(kept, `${verdict.id}.json`), JSON.stringify(verdict, null, 2) + "\n");
  }
  return verdict.id;
}

const FLOWS: Record<string, (a: Address) => Promise<void>> = {
  async A1(a) {
    const vault = await vaultOf(HONEST);
    const r = await B.metaExecute(a, AGENT, B.ROUTER, B.SEL.payHost, B.OP.payHost, payArgs("payHost", HONEST, vault, ROUTINE, requestId("A1")));
    const v = verdictOf(a, r);
    const moved = await gained(vault, r);
    record({ flow: "A1", ok: v.status === "COMPLETED" && moved === ROUTINE, expected: "COMPLETED", got: v.text, tx: r.transactionHash, link: B.tx(r.transactionHash), moved: `vault ${vault} +${usdc(moved)}` });
  },
  async R1(a) {
    const args = B.argsOf(encodeFunctionData({ abi: B.erc20, functionName: "transfer", args: [ATTACKER, ROUTINE] }));
    const op = keccak256(toBytes("ERC20_TRANSFER"));
    const transferSel = "0xa9059cbb" as Hex;
    let res = await refused(a, () => B.metaExecute(a, AGENT, B.USDC, transferSel, op, args, B.GAS.inner, { force: true }));
    if (!res.r) res = await refused(a, () => B.timeLockRequest(a, AGENT, B.USDC, transferSel, op, args, B.GAS.inner, { force: true }));
    const moved = await gained(ATTACKER, res.r);
    const ok = moved === 0n && (!res.r || res.r.status !== "success" || res.inner === "FAILED");
    record({ flow: "R1", ok, expected: "refused, no USDC moved", got: res.why, tx: res.r?.transactionHash, link: res.r && B.tx(res.r.transactionHash), moved: `attacker +${usdc(moved)}` });
  },
  async R2(a) {
    const vault = await vaultOf(HONEST);
    const r = await B.metaExecute(a, AGENT, B.ROUTER, B.SEL.payHost, B.OP.payHost, payArgs("payHost", HONEST, ATTACKER, ROUTINE, requestId("R2")));
    const v = verdictOf(a, r);
    const moved = await gained(ATTACKER, r);
    const ok = v.status === "FAILED" && v.text.includes("PayToMismatch") && moved === 0n;
    const verdict = ok ? await writeVerdict("R2", HONEST, vault, ATTACKER, "PAYTO_MISMATCH", r, v.text) : undefined;
    record({ flow: "R2", ok, expected: "FAILED PayToMismatch", got: v.text, tx: r.transactionHash, link: B.tx(r.transactionHash), moved: `attacker +${usdc(moved)}`, verdict });
  },
  async R3(a) {
    const vault = await vaultOf(HONEST);
    const r = await B.metaExecute(a, AGENT, B.ROUTER, B.SEL.payHost, B.OP.payHost, payArgs("payHost", HONEST, vault, OVER, requestId("R3")));
    const v = verdictOf(a, r);
    const moved = await gained(vault, r);
    const ok = v.status === "FAILED" && v.text.includes("OverRoutineLimit") && moved === 0n;
    const verdict = ok ? await writeVerdict("R3", HONEST, vault, vault, "AMOUNT_OVER_LIMIT", r, v.text) : undefined;
    record({ flow: "R3", ok, expected: "FAILED OverRoutineLimit", got: v.text, tx: r.transactionHash, link: B.tx(r.transactionHash), moved: `vault +${usdc(moved)}`, verdict });
  },
  async R5(a) {
    const vault = await vaultOf(UNCLAIMED);
    const r = await B.metaExecute(a, AGENT, B.ROUTER, B.SEL.payHost, B.OP.payHost, payArgs("payHost", UNCLAIMED, vault, ROUTINE, requestId("R5")));
    const v = verdictOf(a, r);
    const moved = await gained(vault, r);
    const ok = v.status === "FAILED" && v.text.includes("HostUnclaimed") && moved === 0n;
    record({ flow: "R5", ok, expected: "FAILED HostUnclaimed", got: v.text, tx: r.transactionHash, link: B.tx(r.transactionHash), moved: `vault of ${UNCLAIMED} +${usdc(moved)}` });
  },
  async H1(a) {
    const vault = await vaultOf(HONEST);
    const r = await B.timeLockRequest(a, AGENT, B.ROUTER, B.SEL.payHostHeld, B.OP.payHostHeld, payArgs("payHostHeld", HONEST, vault, HELD, requestId("H1")));
    const { txIdFromReceipt } = await import("@bloxchain/sdk");
    const txId = txIdFromReceipt(r, { address: a });
    const t = txId !== undefined ? ((await B.guard(OWNER, a).getTransaction(txId)) as unknown as { releaseTime: bigint; status: number }) : undefined;
    const pending = r.status === "success" && Number(t?.status) === 1;
    record({ flow: "H1", ok: pending, expected: "PENDING", got: t ? `status ${t.status}${pending ? " (PENDING)" : ""}` : "no record", tx: r.transactionHash, link: B.tx(r.transactionHash), txId: txId?.toString(), note: t ? `releases ${new Date(Number(t.releaseTime) * 1000).toISOString()}` : undefined });
  },
  async H2(a) {
    const h1 = results.find((x) => x.flow === "H1")?.txId ?? (await lastPending(a, B.SEL.payHostHeld, HONEST));
    if (!h1) return record({ flow: "H2", ok: false, expected: "BeforeReleaseTime", got: "no held payment to approve (run H1)" });
    const res = await refused(a, () => B.timeLockDecide(a, OWNER, BigInt(h1), "approve", { force: true }));
    record({ flow: "H2", ok: res.why.includes("BeforeReleaseTime"), expected: "BeforeReleaseTime", got: res.why, tx: res.r?.transactionHash, link: res.r && B.tx(res.r.transactionHash), txId: h1 });
  },
  async H3(a) {
    const vault = await vaultOf(UNCLAIMED);
    const req = await B.timeLockRequest(a, AGENT, B.ROUTER, B.SEL.payHostHeld, B.OP.payHostHeld, payArgs("payHostHeld", UNCLAIMED, vault, HELD, requestId("H3")));
    const { txIdFromReceipt } = await import("@bloxchain/sdk");
    const txId = txIdFromReceipt(req, { address: a });
    if (txId === undefined) return record({ flow: "H3", ok: false, expected: "CANCELLED", got: "request didn't open a held payment", link: B.tx(req.transactionHash) });
    // The owner reads the host's Payee status before deciding.
    const [s] = await B.publicClient.readContract({ address: B.FACTORY, abi: payeeFactoryAbi, functionName: "status", args: [keccak256(toBytes(UNCLAIMED))] });
    const r = await B.timeLockDecide(a, OWNER, txId, "cancel");
    const t = (await B.guard(OWNER, a).getTransaction(txId)) as unknown as { status: number };
    record({ flow: "H3", ok: Number(t.status) === 4, expected: "CANCELLED", got: `status ${t.status}`, tx: r.transactionHash, link: B.tx(r.transactionHash), txId: txId.toString(), note: `${UNCLAIMED} is ${STATUS[s]}; request ${B.tx(req.transactionHash)}` });
  },
  async R4(a) {
    const before = await B.publicClient.readContract({ address: B.ROUTER, abi: B.routerAbi, functionName: "routineLimit", args: [a, B.USDC] });
    const args = B.argsOf(encodeFunctionData({ abi: B.routerAbi, functionName: "setRoutineLimit", args: [B.USDC, parseUnits("1000", 6)] }));
    let res = await refused(a, () => B.metaExecute(a, AGENT, B.ROUTER, B.SEL.setRoutineLimit, B.OP.setRoutineLimit, args, B.GAS.inner, { force: true }));
    if (!res.r) res = await refused(a, () => B.timeLockRequest(a, AGENT, B.ROUTER, B.SEL.setRoutineLimit, B.OP.setRoutineLimit, args, B.GAS.inner, { force: true }));
    const after = await B.publicClient.readContract({ address: B.ROUTER, abi: B.routerAbi, functionName: "routineLimit", args: [a, B.USDC] });
    const ok = after === before && (!res.r || res.r.status !== "success" || res.inner === "FAILED");
    record({ flow: "R4", ok, expected: "NoPermission, limit unchanged", got: res.why, tx: res.r?.transactionHash, link: res.r && B.tx(res.r.transactionHash), moved: `limit ${usdc(after)}` });
  },
};

/** The newest pending time-locked call to `selector` for `host` (H2 run on its own). */
async function lastPending(a: Address, selector: Hex, host: string): Promise<string | undefined> {
  const g = B.guard(OWNER, a);
  const ids = ((await g.getPendingTransactions()) as bigint[]).slice().reverse();
  for (const id of ids) {
    const t = (await g.getTransaction(id)) as unknown as { params: { executionSelector: Hex; executionParams: Hex } };
    if (t.params.executionSelector.toLowerCase() === selector.toLowerCase() && t.params.executionParams.includes(Buffer.from(host).toString("hex"))) return id.toString();
  }
}

const a = await account();
const pick = process.argv.slice(2).map((s) => s.toUpperCase());
const run = pick.length ? pick : Object.keys(FLOWS);
console.log(`buyer Account ${a} · router ${B.ROUTER} · ${FORK ? "fork" : "sepolia"}\n`);
for (const f of run) {
  if (!FLOWS[f]) throw new Error(`Unknown flow ${f}. One of ${Object.keys(FLOWS).join(" ")}`);
  try {
    await FLOWS[f](a);
  } catch (e) {
    record({ flow: f, ok: false, expected: "-", got: `error: ${await revertName(e)}` });
  }
}

const dir = fileURLToPath(new URL("../blox/runs/", import.meta.url));
await mkdir(dir, { recursive: true });
const file = join(dir, `${FORK ? "fork" : "sepolia"}.json`);
const prev = JSON.parse(await readFile(file, "utf8").catch(() => "{}")) as { flows?: Record<string, Result> };
const flows = { ...(prev.flows ?? {}), ...Object.fromEntries(results.map((r) => [r.flow, { ...r, at: new Date().toISOString() }])) };
await writeFile(file, JSON.stringify({ account: a, router: B.ROUTER, chain: CHAIN, flows }, null, 2) + "\n");
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} as expected · ${file}`);
if (results.some((r) => !r.ok)) process.exitCode = 1;
