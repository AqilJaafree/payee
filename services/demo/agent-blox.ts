// SPDX-License-Identifier: MIT
import { encodeFunctionData, type Address, type Hex } from "viem";
import { REASON_TEXT, amountOf, check, decodePaymentRequiredHeader, normalizeHost, type PaymentRequirements } from "../../packages/fetch/src/index.ts";
import * as B from "../blox/account.ts";
import { devFetch } from "./devfetch.ts";
import { arg, payeeConfig, usdc } from "./env.ts";
import { SCHEME, encodeOnchainPayment } from "./payee-onchain.ts";
import { verdictRecorder } from "./verdicts.ts";

/**
 * [Bloxchain] BLX-1, DEMO-8 with a governed wallet. The agent holds only the PAYEE_AGENT key of the buyer
 * Account: it can sign `PayeeRouter.payHost` and nothing else. Each trace line names the layer that decided:
 *   check:       the Payee check (off-chain, before anything is signed)
 *   governance:  the Account (role, guard, signature; Bloxchain's inner outcome)
 *   router:      PayeeRouter (vault rule, routine limit, replay)
 *
 *   node --conditions=source demo/agent-blox.ts --url https://api.weather.xyz/data [--skip-check]
 *
 *   --skip-check  R2: skip the off-chain check on purpose; the router still refuses a wrong payTo
 *   BROADCASTER_URL  the broadcaster (demo/broadcaster.ts); without it this process submits as the broadcaster
 * The signed meta-transaction goes to the broadcaster in a POST body only, never in a URL or a log.
 */
const url = arg("url") ?? process.env.SELLER_URL;
if (!url) {
  console.error("usage: agent-blox.ts --url <seller url> [--skip-check]");
  process.exit(1);
}
const skipCheck = process.argv.includes("--skip-check");
const BROADCASTER_URL = process.env.BROADCASTER_URL?.replace(/\/+$/, "");
const trace = (layer: string, ...parts: string[]) => console.log(`[agent-blox] ${layer.padEnd(11)} ${parts.join(" · ")}`);
const http = devFetch();

const account = await buyerAccount();
trace("setup", `Account ${account}`, `agent ${B.agent().account.address}`, `router ${B.ROUTER}`);

// 1. Ask for the price.
const first = await http(url);
const header = first.headers.get("PAYMENT-REQUIRED");
if (first.status !== 402 || !header) {
  trace("seller", `no x402 price (HTTP ${first.status})`);
  process.exit(1);
}
const pr = decodePaymentRequiredHeader(header);
const host = normalizeHost(new URL(first.url || url).hostname)!;

// 2. The Payee check, unless skipped on purpose.
let entry: PaymentRequirements | undefined;
if (skipCheck) {
  entry = pr.accepts.find((a) => a.scheme === SCHEME);
  trace("check:", "SKIPPED on purpose (R2): paying whatever payTo the server named", entry ? `payTo ${entry.payTo}` : "");
} else {
  const record = verdictRecorder("agent-blox");
  const r = await check({ requestUrl: url, finalUrl: first.url || url, paymentRequired: pr, config: payeeConfig, evidence: record.evidence });
  await record.onVerdict(r, url);
  trace("check:", r.result.toUpperCase(), `${r.reason}: ${REASON_TEXT[r.reason]}`, `verdict ${r.verdict.id.slice(0, 10)}…`);
  if (r.result !== "pass") process.exit(2);
  entry = r.accepts.find((a) => a.scheme === SCHEME);
}
if (!entry) {
  trace("seller", `no ${SCHEME} entry: this seller only takes EIP-3009 payments, which a governed account can't sign`);
  process.exit(1);
}
const amount = amountOf(entry)!;
const requestId = (entry.extra as { requestId: Hex }).requestId;

// 3. Sign payHost as PAYEE_AGENT; the broadcaster submits it.
const args = B.argsOf(encodeFunctionData({ abi: B.routerAbi, functionName: "payHost", args: [host, entry.payTo as Address, entry.asset as Address, amount, requestId] }));
const signed = await B.signMetaExecute(account, B.agent(), B.ROUTER, B.SEL.payHost, B.OP.payHost, args);
trace("governance:", `signed payHost(${host}, ${entry.payTo}, ${usdc(amount)}) as PAYEE_AGENT`);
const sent = await broadcast(account, signed);
if (!sent.hash) {
  trace("governance:", "REFUSED before sending", sent.error ?? "");
  process.exit(3);
}
trace("governance:", sent.status, B.tx(sent.hash));
if (sent.status !== "COMPLETED") {
  const layer = /PayToMismatch|OverRoutineLimit|RequestReplayed|InvalidHost|ZeroAmount|TransferFrom/.test(sent.outcomes ?? sent.error ?? "") ? "router:" : "governance:";
  trace(layer, "REFUSED", sent.outcomes || sent.error || "", "no USDC moved");
  process.exit(3);
}
trace("router:", `Paid ${usdc(amount)} to ${entry.payTo} (the vault of ${host})`);

// 4. Present the transaction as the payment.
const paid = await http(url, { headers: { "PAYMENT-SIGNATURE": encodeOnchainPayment(entry, sent.hash) } });
const body = await paid.text();
trace("seller", `HTTP ${paid.status}`, paid.ok ? body.slice(0, 160) : body);
if (!paid.ok) process.exitCode = 4;

async function buyerAccount(): Promise<Address> {
  const { BasicFactory, basicFactorySendGasLimit } = await import("@bloxchain/sdk");
  const owner = B.owner();
  const f = new BasicFactory(B.publicClient as never, owner as never, B.mint.factory as Address, B.chain, basicFactorySendGasLimit(B.network));
  return (process.env.BLOX_BUYER_ACCOUNT as Address) ?? ((await f.predictClone({ deployer: owner.account.address, initialOwner: owner.account.address, index: B.ACCOUNT_INDEX })) as Address);
}

async function broadcast(account: Address, signed: unknown): Promise<{ hash?: Hex; status: string; outcomes?: string; error?: string }> {
  if (BROADCASTER_URL) {
    const res = await fetch(`${BROADCASTER_URL}/meta`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ account, signed: B.metaToJson(signed) }) });
    return res.json();
  }
  try {
    const hash = await B.submitMetaExecute(account, signed);
    const receipt = await B.publicClient.waitForTransactionReceipt({ hash });
    const o = B.outcomes(account, receipt);
    return { hash, status: o[0]?.statusName ?? receipt.status, outcomes: B.describeOutcomes(o) };
  } catch (e) {
    return { status: "REFUSED", error: (e as Error).message.split("\n")[0] };
  }
}

