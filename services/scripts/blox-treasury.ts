// SPDX-License-Identifier: MIT
/**
 * [Bloxchain] The seller treasury Account (PRD 7.6, TRS-1 … TRS-3, S1). A seller's vault is owned by a governed
 * account instead of a person's key: an operator runs day-to-day work, and anything that could send money
 * somewhere new waits for the owner.
 *
 *   npm run blox:treasury -- setup      mint and configure (converges)
 *   npm run blox:treasury -- payout     S1: the operator asks to pay USDC to an outside address → on hold
 *   npm run blox:treasury -- claim      TRS-3: claim TREASURY_HOST through the Account (needs the TXT record)
 *   npm run blox:treasury -- finalize   after the factory's window
 *   npm run blox:treasury -- agent      TRS-4: link the operator's ERC-8004 agent to the treasury's vault
 *   npm run blox:treasury -- status
 *
 * Roles: Owner TREASURY_OWNER · Operator TREASURY_OPERATOR (runtime role) · Broadcaster BLOX_BROADCASTER ·
 * Recovery BLOX_RECOVERY. Time-lock 1 day (BasicAccount's minimum).
 *
 *   operator, meta-tx (no wait):  PayeeFactory.claim / finalizeClaim (the proof must name this Account, so a
 *                                 claim can only make the Account an owner), PayeeVault.executeWithdraw /
 *                                 cancelWithdraw (execute pays only the `to` fixed at request time),
 *                                 PayeeVault.approveAgentWallet (lets the ERC-8004 registry set this vault as an
 *                                 agent's wallet for up to 5 minutes; it moves no money)
 *   operator requests, owner approves after the time-lock:
 *                                 PayeeVault.requestWithdraw (its `to` is free, so it's held for review),
 *                                 USDC.transfer (any payout from the treasury)
 *
 *   TREASURY_HOST  the host the treasury claims (default treasury.nizarsyahmi37.com); it needs
 *                  TXT _payee.<host> = "payee=<treasury Account>" on a DNSSEC-signed zone
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { DNSProver } from "@ensdomains/dnsprovejs";
import {
  BasicFactory,
  GuardConfigActionType,
  RoleConfigActionType,
  basicFactorySendGasLimit,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  resolveHandlerForSelectors,
  txIdFromReceipt,
} from "@bloxchain/sdk";
import { encodeFunctionData, keccak256, parseAbi, parseEventLogs, parseUnits, toBytes, toFunctionSelector, type Address, type Hex } from "viem";
import { STATUS, payeeFactoryAbi, payeeVaultAbi } from "../../src/lib/vault/abi.ts";
import * as B from "../blox/account.ts";

const OWNER = B.wallet("TREASURY_OWNER");
const OPERATOR = B.wallet("TREASURY_OPERATOR");
const BROADCASTER = B.broadcaster();
const RECOVERY = B.wallet("BLOX_RECOVERY").account.address;
const OUTSIDE = B.wallet("ATTACKER").account.address; // "an outside address": any address that isn't a vault
const HOST = process.env.TREASURY_HOST ?? "treasury.nizarsyahmi37.com";
const TIMELOCK = BigInt(process.env.BLOX_TIMELOCK ?? 86_400);
const OPERATOR_ROLE = keccak256(toBytes("TREASURY_OPERATOR"));
const FORK = /127\.0\.0\.1|localhost/.test(B.RPC_URL);
const say = (s: string) => console.log(s);

const SIG = {
  claim: "claim(string,(bytes,bytes)[],address)",
  finalizeClaim: "finalizeClaim(string,(bytes,bytes)[])",
  requestWithdraw: "requestWithdraw(address,address,uint256)",
  cancelWithdraw: "cancelWithdraw(uint256)",
  executeWithdraw: "executeWithdraw(uint256)",
  transfer: "transfer(address,uint256)",
  approveAgentWallet: "approveAgentWallet(address,uint256,uint256)",
} as const;
type Fn = keyof typeof SIG;
const SEL = Object.fromEntries(Object.entries(SIG).map(([k, v]) => [k, toFunctionSelector(v)])) as Record<Fn, Hex>;
const OP_NAME: Record<Fn, string> = {
  claim: "PAYEE_CLAIM",
  finalizeClaim: "PAYEE_FINALIZE_CLAIM",
  requestWithdraw: "PAYEE_VAULT_REQUEST_WITHDRAW",
  cancelWithdraw: "PAYEE_VAULT_CANCEL_WITHDRAW",
  executeWithdraw: "PAYEE_VAULT_EXECUTE_WITHDRAW",
  transfer: "ERC20_TRANSFER", // BasicAccount's built-in schema
  approveAgentWallet: "PAYEE_VAULT_APPROVE_AGENT_WALLET",
};
const OP = Object.fromEntries(Object.entries(OP_NAME).map(([k, v]) => [k, keccak256(toBytes(v))])) as Record<Fn, Hex>;
const A = B.TxAction;
const META = [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE];
const HELD = [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL];

const factory = () => new BasicFactory(B.publicClient as never, OWNER as never, B.mint.factory as Address, B.chain, basicFactorySendGasLimit(B.network));
const hostHash = keccak256(toBytes(HOST));
const vaultOf = () => B.publicClient.readContract({ address: B.FACTORY, abi: payeeFactoryAbi, functionName: "addressOfHash", args: [hostHash] });

async function treasury(): Promise<Address> {
  return (await factory().predictClone({ deployer: OWNER.account.address, initialOwner: OWNER.account.address, index: 0n })) as Address;
}

function check(label: string, account: Address, r: Awaited<ReturnType<typeof B.guardBatch>>) {
  const o = B.outcomes(account, r);
  const ok = r.status === "success" && o.length > 0 && o.every((x) => x.status === 5);
  say(`${ok ? "✓" : "✗"} ${label}: ${B.describeOutcomes(o) || r.status} ${B.tx(r.transactionHash)}`);
  if (!ok) throw new Error(`${label} failed`);
  return r;
}

// TRS-1
async function gas() {
  const deployer = B.wallet("DEPLOYER");
  for (const [w, want] of [[OWNER, "0.02"], [OPERATOR, "0.005"]] as const) {
    const bal = await B.publicClient.getBalance({ address: w.account.address });
    const v = parseUnits(want, 18);
    if (bal >= v / 2n) continue;
    const hash = await deployer.sendTransaction({ to: w.account.address, value: v - bal });
    await B.publicClient.waitForTransactionReceipt({ hash });
    say(`gas: ${want} ETH → ${w.account.address} ${B.tx(hash)}`);
  }
}

async function mint(): Promise<Address> {
  const predicted = await treasury();
  const code = await B.publicClient.getCode({ address: predicted });
  if (code && code !== "0x") return predicted;
  const limit = basicFactorySendGasLimit(B.network);
  // Simulate at the send limit (the SDK's own simulation runs uncapped and fails on Sepolia: FEEDBACK.md).
  // Some backends behind a public RPC cap eth_call gas lower and answer OperationFailed: try a few times.
  for (let i = 1; ; i++) {
    try {
      await simulateMint(limit);
      break;
    } catch (e) {
      if (i === 5) throw e;
    }
  }
  const res = await factory().cloneBloxDeterministic(
    { initialOwner: OWNER.account.address, broadcaster: BROADCASTER.account.address, recovery: RECOVERY, timeLockPeriodSec: TIMELOCK, index: 0n },
    { from: OWNER.account.address, gas: limit, simulationMode: "skip" } as never,
  );
  const r = await B.publicClient.waitForTransactionReceipt({ hash: res.hash });
  if (r.status !== "success") throw new Error(`mint reverted ${B.tx(res.hash)}`);
  say(`treasury: minted ${predicted} through the official BasicFactory, gas ${r.gasUsed} ${B.tx(res.hash)}`);
  return predicted;
}

function simulateMint(limit: bigint) {
  return B.publicClient.call({
    account: OWNER.account.address,
    to: B.mint.factory as Address,
    gas: BigInt(limit as never),
    data: encodeFunctionData({
      abi: parseAbi(["function cloneBloxDeterministic(address,address,address,uint256,uint256,bytes32) returns (address)"]),
      args: [OWNER.account.address, BROADCASTER.account.address, RECOVERY, TIMELOCK, 0n, `0x${"0".repeat(64)}`],
    }),
  });
}

// TRS-2
async function guards(account: Address) {
  const g = B.guard(OWNER, account);
  const supported = new Set(((await g.getSupportedFunctions()) as Hex[]).map((s) => s.toLowerCase()));
  const vault = await vaultOf();
  const want: [Fn, number[], Address][] = [
    ["claim", META, B.FACTORY],
    ["finalizeClaim", META, B.FACTORY],
    ["requestWithdraw", HELD, vault],
    ["cancelWithdraw", META, vault],
    ["executeWithdraw", META, vault],
    ["transfer", HELD, B.USDC], // built in; registered already
    ["approveAgentWallet", META, vault],
  ];
  const actions = [];
  for (const [k, acts] of want)
    if (!supported.has(SEL[k].toLowerCase()))
      actions.push({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(B.publicClient as never, B.GUARD_DEFS, SIG[k], OP_NAME[k], acts as never) });
  for (const [k, , target] of want) {
    const listed = supported.has(SEL[k].toLowerCase()) ? ((await g.getFunctionWhitelistTargets(SEL[k])) as Address[]) : [];
    if (!listed.some((t) => t.toLowerCase() === target.toLowerCase()))
      actions.push({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(B.publicClient as never, B.GUARD_DEFS, SEL[k], target) });
  }
  if (!actions.length) return say("guards: already configured");
  check(`guard batch (${actions.length} actions; vault ${vault})`, account, await B.guardBatch(account, actions, OWNER));
}

async function roles(account: Address) {
  const r = B.rbac(OWNER, account);
  const g = B.guard(OWNER, account);
  const exists = ((await r.getSupportedRoles()) as Hex[]).some((h) => h.toLowerCase() === OPERATOR_ROLE.toLowerCase());
  const held = async (role: Hex) => new Set(((await r.getActiveRolePermissions(role)) as { functionSelector: Hex }[]).map((p) => p.functionSelector.toLowerCase()));
  const have: Record<string, Set<string>> = {
    [OPERATOR_ROLE]: exists ? await held(OPERATOR_ROLE) : new Set(),
    [B.OWNER_ROLE]: await held(B.OWNER_ROLE),
    [B.BROADCASTER_ROLE]: await held(B.BROADCASTER_ROLE),
  };
  const grant = async (role: Hex, selector: Hex, actions: number[]) => {
    if (have[role].has(selector.toLowerCase())) return [];
    const handlerForSelectors = await resolveHandlerForSelectors(g as never, selector);
    return [{ actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE, data: encodeAddFunctionToRole(B.publicClient as never, B.RBAC_DEFS, role, { functionSelector: selector, grantedActionsBitmap: B.bit(...actions), handlerForSelectors } as never) }];
  };
  const GC = B.GC;
  const actions = [
    ...(exists ? [] : [
      { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(B.publicClient as never, B.RBAC_DEFS, "TREASURY_OPERATOR", 1n) },
      { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(B.publicClient as never, B.RBAC_DEFS, OPERATOR_ROLE, OPERATOR.account.address) },
    ]),
    // Day-to-day: the operator signs, the broadcaster submits.
    ...(await grant(OPERATOR_ROLE, GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant(OPERATOR_ROLE, SEL.claim, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant(OPERATOR_ROLE, SEL.finalizeClaim, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant(OPERATOR_ROLE, SEL.cancelWithdraw, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant(OPERATOR_ROLE, SEL.executeWithdraw, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant(B.BROADCASTER_ROLE, SEL.claim, [A.EXECUTE_META_REQUEST_AND_APPROVE])),
    ...(await grant(B.BROADCASTER_ROLE, SEL.finalizeClaim, [A.EXECUTE_META_REQUEST_AND_APPROVE])),
    ...(await grant(B.BROADCASTER_ROLE, SEL.cancelWithdraw, [A.EXECUTE_META_REQUEST_AND_APPROVE])),
    ...(await grant(B.BROADCASTER_ROLE, SEL.executeWithdraw, [A.EXECUTE_META_REQUEST_AND_APPROVE])),
    ...(await grant(OPERATOR_ROLE, SEL.approveAgentWallet, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant(B.BROADCASTER_ROLE, SEL.approveAgentWallet, [A.EXECUTE_META_REQUEST_AND_APPROVE])),
    // Money to a new place: the operator requests, the owner approves after the time-lock or cancels.
    ...(await grant(OPERATOR_ROLE, GC.EXECUTE_WITH_TIMELOCK_SELECTOR, [A.EXECUTE_TIME_DELAY_REQUEST])),
    ...(await grant(OPERATOR_ROLE, SEL.requestWithdraw, [A.EXECUTE_TIME_DELAY_REQUEST])),
    ...(await grant(OPERATOR_ROLE, SEL.transfer, [A.EXECUTE_TIME_DELAY_REQUEST])),
    ...(await grant(B.OWNER_ROLE, SEL.requestWithdraw, [A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL])),
    ...(await grant(B.OWNER_ROLE, SEL.transfer, [A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL])),
  ];
  if (!actions.length) return say("roles: already configured");
  check(`role batch (${actions.length} actions)`, account, await B.roleBatch(account, actions as never, OWNER));
}

// S1
async function payout(account: Address) {
  const amount = parseUnits(process.env.TREASURY_PAYOUT ?? "0.01", 6);
  const args = B.argsOf(encodeFunctionData({ abi: B.erc20, functionName: "transfer", args: [OUTSIDE, amount] }));
  const g = B.guard(OWNER, account);
  type Rec = { status: number; releaseTime: bigint; params: { executionSelector: Hex } };
  // Converges: a payout already on hold is reported, not requested again.
  let txId: bigint | undefined;
  let hash: Hex | undefined;
  for (const id of (await g.getPendingTransactions()) as bigint[]) {
    const t = (await g.getTransaction(id)) as unknown as Rec;
    if (t.params.executionSelector.toLowerCase() === SEL.transfer.toLowerCase()) txId = id;
  }
  if (txId === undefined) {
    const r = await B.timeLockRequest(account, OPERATOR, B.USDC, SEL.transfer, OP.transfer, args);
    if (r.status !== "success") throw new Error(`payout request reverted ${B.tx(r.transactionHash)}`);
    hash = r.transactionHash;
    txId = txIdFromReceipt(r, { address: account });
  }
  // Public RPC backends can lag the receipt: read the record until it shows up.
  let t: Rec | undefined;
  for (let i = 0; i < 10 && Number(t?.status ?? 0) === 0; i++) {
    t = (await g.getTransaction(txId!)) as unknown as Rec;
    if (Number(t.status) === 0) await new Promise((res) => setTimeout(res, 3000));
  }
  const ok = Number(t?.status) === 1;
  say(`${ok ? "✓" : "✗"} S1 payout to ${OUTSIDE}: ${ok ? `on hold (record ${txId}) until ${new Date(Number(t!.releaseTime) * 1000).toISOString()}` : `status ${t?.status}`}${hash ? ` ${B.tx(hash)}` : " (already requested)"}`);
  // The operator can't skip the wait: a meta-transaction for the same call is refused.
  let direct = "";
  try {
    await B.metaExecute(account, OPERATOR, B.USDC, SEL.transfer, OP.transfer, args, B.GAS.inner, { force: true }).then((x) => (direct = `${x.status} ${B.tx(x.transactionHash)}`));
  } catch (e) {
    direct = `refused: ${(e as Error).message.split("\n").find((l) => /Error: \w+/.test(l))?.trim() ?? (e as Error).message.split("\n")[0]}`;
  }
  say(`  operator paying it now instead (meta-tx): ${direct}`);
  const prev = JSON.parse(await readFile(fileURLToPath(new URL("../blox/runs/treasury-sepolia.json", import.meta.url)), "utf8").catch(() => "{}")) as { flows?: { S1?: { tx?: Hex } } };
  const tx = hash ?? prev.flows?.S1?.tx;
  await record({ S1: { ok, tx, link: tx && B.tx(tx), txId: txId?.toString(), to: OUTSIDE, amount: amount.toString(), direct } });
}

// TRS-3
async function proof() {
  const result = await DNSProver.create("https://cloudflare-dns.com/dns-query").queryWithProof("TXT", `_payee.${HOST}`);
  if (!result) return null;
  const sets = [...result.proofs, result.answer];
  const txt = result.answer.records.flatMap((r) => (Array.isArray(r.data) ? r.data : [r.data]).map((d) => Buffer.from(d as Uint8Array | string).toString()));
  const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString("hex")}` as Hex;
  return { txt, proof: sets.map((s) => ({ rrset: hex(s.toWire(true)), sig: hex(s.signature.data.signature) })) };
}

async function claimStep(account: Address, step: "claim" | "finalizeClaim") {
  const p = await proof();
  const want = `payee=${account}`;
  if (!p || !p.txt.some((t) => t.toLowerCase() === want.toLowerCase())) {
    say(`TXT _payee.${HOST} must be "${want}" (found: ${p ? p.txt.join(" ") : "nothing signed"}). Add it in Cloudflare and run this again.`);
    process.exitCode = 2;
    return;
  }
  const args = B.argsOf(
    step === "claim"
      ? encodeFunctionData({ abi: payeeFactoryAbi, functionName: "claim", args: [HOST, p.proof, OWNER.account.address] })
      : encodeFunctionData({ abi: payeeFactoryAbi, functionName: "finalizeClaim", args: [HOST, p.proof] }),
  );
  const r = check(`${step} ${HOST} as the treasury (guardian ${OWNER.account.address})`, account, await B.metaExecute(account, OPERATOR, B.FACTORY, SEL[step], OP[step], args, 12_000_000n, { gas: 30_000_000n }));
  await record({ [step]: { ok: true, tx: r.transactionHash, link: B.tx(r.transactionHash) } });
  await status(account);
}

// TRS-4
const REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e" as Address;
const registryAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function ownerOf(uint256 agentId) view returns (address)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);
const runsFile = () => fileURLToPath(new URL("../blox/runs/treasury-sepolia.json", import.meta.url));

async function agentLink(account: Address) {
  const vault = await vaultOf();
  const o = await B.publicClient.readContract({ address: B.FACTORY, abi: payeeFactoryAbi, functionName: "ownerOf", args: [hostHash] });
  if (o.toLowerCase() !== account.toLowerCase()) throw new Error(`${HOST} isn't owned by the treasury yet (owner ${o}). Run claim and finalize first.`);
  const operator = OPERATOR.account.address;
  // Converges: reuse the agent recorded earlier, if the operator still owns it.
  const prev = JSON.parse(await readFile(runsFile(), "utf8").catch(() => "{}")) as { flows?: { TRS4?: { agentId?: string; register?: Hex } } };
  let agentId = prev.flows?.TRS4?.agentId ? BigInt(prev.flows.TRS4.agentId) : undefined;
  let register = prev.flows?.TRS4?.register;
  if (agentId !== undefined) {
    const holder = await B.publicClient.readContract({ address: REGISTRY, abi: registryAbi, functionName: "ownerOf", args: [agentId] }).catch(() => undefined);
    if (holder?.toLowerCase() !== operator.toLowerCase()) agentId = undefined;
  }
  if (agentId === undefined) {
    const hash = await OPERATOR.writeContract({ address: REGISTRY, abi: registryAbi, functionName: "register", args: [`https://${HOST}/.well-known/agent-card.json`] });
    const r = await B.publicClient.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`register reverted ${B.tx(hash)}`);
    const mint = parseEventLogs({ abi: registryAbi, eventName: "Transfer", logs: r.logs }).find((l) => l.address.toLowerCase() === REGISTRY.toLowerCase());
    if (!mint) throw new Error("No Transfer event: can't read the agent id");
    agentId = mint.args.tokenId;
    register = hash;
    say(`✓ operator registered ERC-8004 agent ${agentId} ${B.tx(hash)}`);
    await record({ TRS4: { ok: false, agentId: agentId.toString(), register, link: B.tx(hash) } });
  } else say(`agent ${agentId} (registered earlier, owned by the operator)`);

  const current = await B.publicClient.readContract({ address: REGISTRY, abi: registryAbi, functionName: "getAgentWallet", args: [agentId] });
  if (current.toLowerCase() === vault.toLowerCase()) return say(`✓ getAgentWallet(${agentId}) = ${vault}: already linked`);

  // The vault approves the link (operator-signed meta-transaction through the Account), then the agent's owner
  // asks the registry to set it. The registry checks the vault's ERC-1271 answer, valid for at most 5 minutes.
  const deadline = (await B.publicClient.getBlock()).timestamp + 270n;
  const args = B.argsOf(encodeFunctionData({ abi: payeeVaultAbi, functionName: "approveAgentWallet", args: [REGISTRY, agentId, deadline] }));
  const approve = check(`vault.approveAgentWallet(agent ${agentId}) through the treasury`, account, await B.metaExecute(account, OPERATOR, vault, SEL.approveAgentWallet, OP.approveAgentWallet, args));
  const hash = await OPERATOR.writeContract({ address: REGISTRY, abi: registryAbi, functionName: "setAgentWallet", args: [agentId, vault, deadline, "0x"], gas: 300_000n });
  const r = await B.publicClient.waitForTransactionReceipt({ hash });
  say(`${r.status === "success" ? "✓" : "✗"} registry.setAgentWallet(${agentId}, vault) ${B.tx(hash)}`);
  let wallet: Address = current;
  for (let i = 0; i < 10 && wallet.toLowerCase() !== vault.toLowerCase(); i++) {
    if (i) await new Promise((res) => setTimeout(res, 3000));
    wallet = await B.publicClient.readContract({ address: REGISTRY, abi: registryAbi, functionName: "getAgentWallet", args: [agentId], blockNumber: r.blockNumber });
  }
  const ok = wallet.toLowerCase() === vault.toLowerCase();
  say(`${ok ? "✓" : "✗"} getAgentWallet(${agentId}) = ${wallet} (vault ${vault})`);
  await record({ TRS4: { ok, agentId: agentId.toString(), register, approve: approve.transactionHash, setAgentWallet: hash, link: B.tx(hash) } });
}

async function status(account: Address) {
  const [[s, challenger, end], o, vault, tl] = await Promise.all([
    B.publicClient.readContract({ address: B.FACTORY, abi: payeeFactoryAbi, functionName: "status", args: [hostHash] }),
    B.publicClient.readContract({ address: B.FACTORY, abi: payeeFactoryAbi, functionName: "ownerOf", args: [hostHash] }),
    vaultOf(),
    B.guard(OWNER, account).getTimeLockPeriodSec(),
  ]);
  say(`\ntreasury Account ${account} (time-lock ${tl}s)`);
  say(`  owner ${OWNER.account.address} · operator ${OPERATOR.account.address} · broadcaster ${BROADCASTER.account.address} · recovery ${RECOVERY}`);
  say(`  ${HOST}: ${STATUS[s]} · vault ${vault} · owner ${o}${Number(end) ? ` · claim by ${challenger}, window ends ${new Date(Number(end) * 1000).toISOString()}` : ""}`);
  say(`  ownerOf(${HOST}) == treasury: ${o.toLowerCase() === account.toLowerCase()}`);
  void payeeVaultAbi;
}

async function record(entry: Record<string, unknown>) {
  if (FORK) return;
  const dir = fileURLToPath(new URL("../blox/runs/", import.meta.url));
  await mkdir(dir, { recursive: true });
  const file = `${dir}treasury-sepolia.json`;
  const prev = JSON.parse(await readFile(file, "utf8").catch(() => "{}")) as { flows?: Record<string, unknown> };
  const at = new Date().toISOString();
  const flows = { ...(prev.flows ?? {}), ...Object.fromEntries(Object.entries(entry).map(([k, v]) => [k, { ...(v as object), at }])) };
  await writeFile(file, JSON.stringify({ account: await treasury(), host: HOST, vault: await vaultOf(), flows }, null, 2) + "\n");
}

const cmd = process.argv[2] ?? "status";
if (cmd === "setup") {
  await gas();
  const a = await mint();
  await guards(a);
  await roles(a);
  await record({ setup: { ok: true } });
  await status(a);
} else {
  const a = await treasury();
  const code = await B.publicClient.getCode({ address: a });
  if (!code || code === "0x") throw new Error(`No treasury Account at ${a}. Run: npm run blox:treasury -- setup`);
  if (cmd === "payout") await payout(a);
  else if (cmd === "claim") await claimStep(a, "claim");
  else if (cmd === "finalize") await claimStep(a, "finalizeClaim");
  else if (cmd === "agent") await agentLink(a);
  else if (cmd === "status") await status(a);
  else throw new Error("usage: blox-treasury.ts <setup|payout|claim|finalize|agent|status>");
}
