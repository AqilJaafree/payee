// SPDX-License-Identifier: MIT
/**
 * [Bloxchain] Mints and configures the buyer Account (ACC-2 … ACC-6). Converges: every step reads back first
 * and sends nothing when the account already matches. Run with RPC_URL pointing at a fork to rehearse.
 *
 *   npm run blox:setup
 *
 * 1. Gas for the owner, broadcaster and agent keys (from DEPLOYER), when they're low.
 * 2. Mint: BasicFactory.cloneBloxDeterministic from BLOX_OWNER (index 0); broadcaster BLOX_BROADCASTER,
 *    recovery BLOX_RECOVERY, time-lock 1 day (BasicAccount's shortest).
 * 3. Guard batch: schemas for payHost, payHostHeld, setRoutineLimit, USDC.approve; whitelist PayeeRouter for
 *    the first three and USDC for approve. USDC.transfer / transferFrom are never whitelisted.
 * 4. Role batch: PAYEE_AGENT may sign payHost (broadcaster submits) and request payHostHeld; the owner approves
 *    or cancels payHostHeld; setRoutineLimit and approve are the owner's.
 * 5. USDC for the account (from BUYER_AGENT), then the starting budget and routine limit. A 1-day time-lock
 *    can't be waited out before submission, so these two are set once with an owner-signed meta-transaction
 *    and that grant is then removed: from then on both are time-locked. A raise is left pending (ACC-6).
 *
 * Moving to a new PayeeRouter (B.ROUTER; earlier ones in B.LEGACY_ROUTERS) runs the same steps: held items that
 * target an old router are cancelled, the old router comes off the Account's lists, the new one goes on, and the
 * budget and limit are set on it the same one-time way, with the old router's allowance set to zero.
 */
import { BasicFactory, RoleConfigActionType, GuardConfigActionType, basicFactorySendGasLimit, encodeAddFunctionToRole, encodeAddTargetToWhitelist, encodeAddWallet, encodeRemoveTargetFromWhitelist, encodeCreateRole, encodeRegisterFunction, encodeRemoveFunctionFromRole, resolveHandlerForSelectors } from "@bloxchain/sdk";
import { encodeFunctionData, parseAbi, formatEther, formatUnits, parseEther, parseUnits, type Address, type Hex } from "viem";
import * as B from "../blox/account.ts";

const OWNER = B.owner();
const BROADCASTER = B.broadcaster();
const AGENT = B.agent();
const RECOVERY = B.wallet("BLOX_RECOVERY").account.address;
const TIMELOCK = BigInt(process.env.BLOX_TIMELOCK ?? 86_400);
const BUDGET = parseUnits(process.env.BLOX_BUDGET ?? "2", 6); // allowance to the router
const LIMIT = parseUnits(process.env.BLOX_LIMIT ?? "1", 6); // per routine payment
const RAISE = parseUnits(process.env.BLOX_RAISE ?? "2", 6); // left pending on the time-locked path
const FUND = parseUnits(process.env.BLOX_FUND ?? "3", 6); // USDC the account holds

const say = (s: string) => console.log(s);
const usdc = (v: bigint) => `${formatUnits(v, 6)} USDC`;

// 1. Gas
async function gas() {
  const deployer = B.wallet("DEPLOYER");
  for (const [w, want] of [
    [OWNER, parseEther("0.02")],
    [BROADCASTER, parseEther("0.02")],
    [AGENT, parseEther("0.005")],
    [B.wallet("BUYER_AGENT"), parseEther("0.002")],
  ] as const) {
    const bal = await B.publicClient.getBalance({ address: w.account.address });
    if (bal >= want / 2n) continue;
    const hash = await deployer.sendTransaction({ to: w.account.address, value: want - bal });
    await B.publicClient.waitForTransactionReceipt({ hash });
    say(`gas: ${formatEther(want - bal)} ETH → ${w.account.address} ${B.tx(hash)}`);
  }
}

// 2. Mint
async function mintAccount(): Promise<Address> {
  const factory = new BasicFactory(B.publicClient as never, OWNER as never, B.mint.factory as Address, B.chain, basicFactorySendGasLimit(B.network));
  const inputs = { deployer: OWNER.account.address, initialOwner: OWNER.account.address, index: B.ACCOUNT_INDEX };
  const predicted = (await factory.predictClone(inputs)) as Address;
  const code = await B.publicClient.getCode({ address: predicted });
  if (code && code !== "0x") {
    say(`account: ${predicted} (already minted)`);
    return predicted;
  }
  const sim = { initialOwner: OWNER.account.address, broadcaster: BROADCASTER.account.address, recovery: RECOVERY, timeLockPeriodSec: TIMELOCK, index: B.ACCOUNT_INDEX };
  await B.publicClient.call({
    account: OWNER.account.address,
    to: B.mint.factory as Address,
    gas: BigInt(basicFactorySendGasLimit(B.network) as never),
    data: encodeFunctionData({
      abi: parseAbi(["function cloneBloxDeterministic(address,address,address,uint256,uint256,bytes32) returns (address)"]),
      args: [sim.initialOwner, sim.broadcaster, sim.recovery, sim.timeLockPeriodSec, sim.index, `0x${"0".repeat(64)}`],
    }),
  });
  const res = await factory.cloneBloxDeterministic(
    { initialOwner: OWNER.account.address, broadcaster: BROADCASTER.account.address, recovery: RECOVERY, timeLockPeriodSec: TIMELOCK, index: B.ACCOUNT_INDEX },
    // The SDK's pre-flight simulation runs without a gas limit and the RPC's default cap is below the ~76.7M
    // the clone needs on Sepolia, so it fails with OperationFailed. Simulate here at the send limit instead.
    { from: OWNER.account.address, gas: basicFactorySendGasLimit(B.network), simulationMode: "skip" } as never,
  );
  const r = await B.publicClient.waitForTransactionReceipt({ hash: res.hash });
  if (r.status !== "success") throw new Error(`mint reverted ${B.tx(res.hash)}`);
  say(`account: minted ${predicted} through the official BasicFactory ${B.mint.factory}, gas ${r.gasUsed} ${B.tx(res.hash)}`);
  return predicted;
}

function check(label: string, account: Address, r: Awaited<ReturnType<typeof B.guardBatch>>) {
  const o = B.outcomes(account, r);
  const ok = r.status === "success" && o.length > 0 && o.every((x) => (x as { status: number }).status === 5);
  say(`${ok ? "✓" : "✗"} ${label}: ${B.describeOutcomes(o) || r.status} ${B.tx(r.transactionHash)}`);
  if (!ok) throw new Error(`${label} failed`);
}

// 3. Guard batch
async function guards(account: Address) {
  const g = B.guard(OWNER, account);
  const supported = new Set(((await g.getSupportedFunctions()) as Hex[]).map((s) => s.toLowerCase()));
  const A = B.TxAction;
  const want: [keyof typeof B.SIG, number[]][] = [
    ["payHost", [A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE]],
    ["payHostHeld", [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL]],
    ["setRoutineLimit", [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE]],
    ["approve", [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_REQUEST_AND_APPROVE, A.EXECUTE_META_REQUEST_AND_APPROVE]],
  ];
  const actions = [];
  for (const [k, acts] of want)
    if (!supported.has(B.SEL[k].toLowerCase()))
      actions.push({ actionType: GuardConfigActionType.REGISTER_FUNCTION, data: encodeRegisterFunction(B.publicClient as never, B.GUARD_DEFS, B.SIG[k], B.OP_NAME[k], acts as never) });
  const targets: [keyof typeof B.SIG, Address][] = [
    ["payHost", B.ROUTER],
    ["payHostHeld", B.ROUTER],
    ["setRoutineLimit", B.ROUTER],
    ["approve", B.USDC],
  ];
  const legacy = new Set(B.LEGACY_ROUTERS.map((a) => a.toLowerCase()));
  for (const [k, target] of targets) {
    const listed = supported.has(B.SEL[k].toLowerCase()) ? ((await g.getFunctionWhitelistTargets(B.SEL[k])) as Address[]) : [];
    if (!listed.some((t) => t.toLowerCase() === target.toLowerCase()))
      actions.push({ actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST, data: encodeAddTargetToWhitelist(B.publicClient as never, B.GUARD_DEFS, B.SEL[k], target) });
    // An old router comes off the list: only the current one may be paid through.
    for (const old of listed.filter((t) => legacy.has(t.toLowerCase())))
      actions.push({ actionType: GuardConfigActionType.REMOVE_TARGET_FROM_WHITELIST, data: encodeRemoveTargetFromWhitelist(B.publicClient as never, B.GUARD_DEFS, B.SEL[k], old) });
  }
  if (!actions.length) return say("guards: already configured");
  check(`guard batch (${actions.length} actions)`, account, await B.guardBatch(account, actions));
}

// 4. Role batch
async function roles(account: Address) {
  const r = B.rbac(OWNER, account);
  const g = B.guard(OWNER, account);
  const A = B.TxAction;
  const roleExists = ((await r.getSupportedRoles()) as Hex[]).some((h) => h.toLowerCase() === B.PAYEE_AGENT_ROLE.toLowerCase());
  const held = async (role: Hex) => new Set(((await r.getActiveRolePermissions(role)) as { functionSelector: Hex }[]).map((p) => p.functionSelector.toLowerCase()));
  const have = {
    agent: roleExists ? await held(B.PAYEE_AGENT_ROLE) : new Set<string>(),
    owner: await held(B.OWNER_ROLE),
    broadcaster: await held(B.BROADCASTER_ROLE),
  };
  const grant = async (who: keyof typeof have, role: Hex, selector: Hex, actions: number[]) => {
    if (have[who].has(selector.toLowerCase())) return [];
    const handlerForSelectors = await resolveHandlerForSelectors(g as never, selector);
    return [{ actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE, data: encodeAddFunctionToRole(B.publicClient as never, B.RBAC_DEFS, role, { functionSelector: selector, grantedActionsBitmap: B.bit(...actions), handlerForSelectors } as never) }];
  };
  const GC = B.GC;
  const actions = [
    ...(roleExists ? [] : [
      { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(B.publicClient as never, B.RBAC_DEFS, "PAYEE_AGENT", 1n) },
      { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(B.publicClient as never, B.RBAC_DEFS, B.PAYEE_AGENT_ROLE, AGENT.account.address) },
    ]),
    // The agent signs routine payments; the broadcaster submits them. Handlers too.
    ...(await grant("agent", B.PAYEE_AGENT_ROLE, GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant("agent", B.PAYEE_AGENT_ROLE, B.SEL.payHost, [A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant("broadcaster", B.BROADCASTER_ROLE, B.SEL.payHost, [A.EXECUTE_META_REQUEST_AND_APPROVE])),
    // The agent may only request a held payment; the owner approves or cancels it.
    ...(await grant("agent", B.PAYEE_AGENT_ROLE, GC.EXECUTE_WITH_TIMELOCK_SELECTOR, [A.EXECUTE_TIME_DELAY_REQUEST])),
    ...(await grant("agent", B.PAYEE_AGENT_ROLE, B.SEL.payHostHeld, [A.EXECUTE_TIME_DELAY_REQUEST])),
    ...(await grant("owner", B.OWNER_ROLE, B.SEL.payHostHeld, [A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL])),
    // Budget and limit: the owner's, time-locked; plus a one-time meta grant to set the starting values (the
    // broadcaster's half of it is added in money(), only while it's needed).
    ...(await grant("owner", B.OWNER_ROLE, B.SEL.setRoutineLimit, [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_REQUEST_AND_APPROVE])),
    ...(await grant("owner", B.OWNER_ROLE, B.SEL.approve, [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_REQUEST_AND_APPROVE])),
  ];
  if (!actions.length) return say("roles: already configured");
  check(`role batch (${actions.length} actions)`, account, await B.roleBatch(account, actions as never));
}

// 5. Money
async function money(account: Address) {
  const bal = await B.publicClient.readContract({ address: B.USDC, abi: B.erc20, functionName: "balanceOf", args: [account] });
  if (bal < FUND / 2n) {
    const from = B.wallet("BUYER_AGENT");
    const hash = await from.writeContract({ address: B.USDC, abi: B.erc20, functionName: "transfer", args: [account, FUND - bal] });
    await B.publicClient.waitForTransactionReceipt({ hash });
    say(`fund: ${usdc(FUND - bal)} → account ${B.tx(hash)}`);
  }
  const allowance = await B.publicClient.readContract({ address: B.USDC, abi: B.erc20, functionName: "allowance", args: [account, B.ROUTER] });
  const limit = await B.publicClient.readContract({ address: B.ROUTER, abi: B.routerAbi, functionName: "routineLimit", args: [account, B.USDC] });
  const rbac = B.rbac(OWNER, account);
  const ownerGrants = (await rbac.getActiveRolePermissions(B.OWNER_ROLE)) as { functionSelector: Hex; grantedActionsBitmap: number }[];
  let metaLeft = ownerGrants.some((p) => [B.SEL.approve, B.SEL.setRoutineLimit].includes(p.functionSelector.toLowerCase() as Hex) && (Number(p.grantedActionsBitmap) & B.bit(B.TxAction.SIGN_META_REQUEST_AND_APPROVE)));
  const legacyAllowances = await Promise.all(B.LEGACY_ROUTERS.map(async (r) => [r, await B.publicClient.readContract({ address: B.USDC, abi: B.erc20, functionName: "allowance", args: [account, r] })] as const));
  const needsSetup = allowance === 0n || limit === 0n || legacyAllowances.some(([, a]) => a > 0n);
  if (needsSetup) {
    // First setup or a new router: the one-time owner meta-transaction; it's removed below once the values are set.
    const A = B.TxAction;
    const g = B.guard(OWNER, account);
    const regrant = async (role: Hex, sel: Hex, actions: number[]) => [
      { actionType: RoleConfigActionType.REMOVE_FUNCTION_FROM_ROLE, data: encodeRemoveFunctionFromRole(B.publicClient as never, B.RBAC_DEFS, role, sel) },
      { actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE, data: encodeAddFunctionToRole(B.publicClient as never, B.RBAC_DEFS, role, { functionSelector: sel, grantedActionsBitmap: B.bit(...actions), handlerForSelectors: await resolveHandlerForSelectors(g as never, sel) } as never) },
    ];
    const ownerActs = [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL, A.SIGN_META_REQUEST_AND_APPROVE];
    const actions = metaLeft
      ? []
      : [...(await regrant(B.OWNER_ROLE, B.SEL.setRoutineLimit, ownerActs)), ...(await regrant(B.OWNER_ROLE, B.SEL.approve, ownerActs))];
    // The broadcaster submits them; the role step above may have granted that already.
    const bcast = new Set(((await rbac.getActiveRolePermissions(B.BROADCASTER_ROLE)) as { functionSelector: Hex }[]).map((p) => p.functionSelector.toLowerCase()));
    for (const sel of [B.SEL.setRoutineLimit, B.SEL.approve])
      if (!bcast.has(sel.toLowerCase()))
        actions.push({ actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE, data: encodeAddFunctionToRole(B.publicClient as never, B.RBAC_DEFS, B.BROADCASTER_ROLE, { functionSelector: sel, grantedActionsBitmap: B.bit(A.EXECUTE_META_REQUEST_AND_APPROVE), handlerForSelectors: await resolveHandlerForSelectors(g as never, sel) } as never) });
    if (actions.length) check("one-time owner meta grant for budget and limit", account, await B.roleBatch(account, actions as never));
    metaLeft = true;
  }
  for (const [old, a] of legacyAllowances)
    if (a > 0n && metaLeft) {
      const r = await B.metaExecute(account, OWNER, B.USDC, B.SEL.approve, B.OP.approve, B.argsOf(encodeFunctionData({ abi: B.erc20, functionName: "approve", args: [old, 0n] })));
      check(`old router ${old}: allowance ${usdc(a)} → 0`, account, r);
    }
  if (allowance === 0n && metaLeft) {
    const r = await B.metaExecute(account, OWNER, B.USDC, B.SEL.approve, B.OP.approve, B.argsOf(encodeFunctionData({ abi: B.erc20, functionName: "approve", args: [B.ROUTER, BUDGET] })));
    check(`budget: approve(router, ${usdc(BUDGET)}), owner-signed once`, account, r);
  }
  if (limit === 0n && metaLeft) {
    const r = await B.metaExecute(account, OWNER, B.ROUTER, B.SEL.setRoutineLimit, B.OP.setRoutineLimit, B.argsOf(encodeFunctionData({ abi: B.routerAbi, functionName: "setRoutineLimit", args: [B.USDC, LIMIT] })));
    check(`routine limit: setRoutineLimit(USDC, ${usdc(LIMIT)}), owner-signed once`, account, r);
  }
  if (metaLeft) {
    // From now on, budget and limit move only on the time-locked path.
    const A = B.TxAction;
    const g = B.guard(OWNER, account);
    const relock = async (role: Hex, sel: Hex, actions: number[]) => [
      { actionType: RoleConfigActionType.REMOVE_FUNCTION_FROM_ROLE, data: encodeRemoveFunctionFromRole(B.publicClient as never, B.RBAC_DEFS, role, sel) },
      ...(actions.length ? [{ actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE, data: encodeAddFunctionToRole(B.publicClient as never, B.RBAC_DEFS, role, { functionSelector: sel, grantedActionsBitmap: B.bit(...actions), handlerForSelectors: await resolveHandlerForSelectors(g as never, sel) } as never) }] : []),
    ];
    const timeLocked = [A.EXECUTE_TIME_DELAY_REQUEST, A.EXECUTE_TIME_DELAY_APPROVE, A.EXECUTE_TIME_DELAY_CANCEL];
    const actions = [
      ...(await relock(B.OWNER_ROLE, B.SEL.setRoutineLimit, timeLocked)),
      ...(await relock(B.OWNER_ROLE, B.SEL.approve, timeLocked)),
      ...(await relock(B.BROADCASTER_ROLE, B.SEL.setRoutineLimit, [])),
      ...(await relock(B.BROADCASTER_ROLE, B.SEL.approve, [])),
    ];
    check("lock: budget and limit now time-locked only (meta grants removed)", account, await B.roleBatch(account, actions as never));
  }
  // ACC-6: one raise left pending for the demo.
  const pending = (await B.guard(OWNER, account).getPendingTransactions()) as bigint[];
  let raisePending = false;
  for (const id of pending) {
    const t = (await B.guard(OWNER, account).getTransaction(id)) as unknown as { params: { executionSelector: Hex; target: Address } };
    if (t.params.executionSelector.toLowerCase() === B.SEL.setRoutineLimit.toLowerCase() && t.params.target.toLowerCase() === B.ROUTER.toLowerCase()) raisePending = true;
  }
  if (!raisePending) {
    const r = await B.timeLockRequest(account, OWNER, B.ROUTER, B.SEL.setRoutineLimit, B.OP.setRoutineLimit, B.argsOf(encodeFunctionData({ abi: B.routerAbi, functionName: "setRoutineLimit", args: [B.USDC, RAISE] })));
    say(`${r.status === "success" ? "✓" : "✗"} pending: owner requests setRoutineLimit(USDC, ${usdc(RAISE)}) on the time-locked path ${B.tx(r.transactionHash)}`);
  }
}

// Held items that would run against an old router can't do anything useful once it's off the lists: cancel them.
async function retireLegacy(account: Address) {
  const g = B.guard(OWNER, account);
  const legacy = new Set(B.LEGACY_ROUTERS.map((a) => a.toLowerCase()));
  for (const id of (await g.getPendingTransactions()) as bigint[]) {
    const t = (await g.getTransaction(id)) as unknown as { params: { target: Address; executionSelector: Hex } };
    if (!legacy.has(t.params.target.toLowerCase())) continue;
    const r = await B.timeLockDecide(account, OWNER, id, "cancel");
    say(`${r.status === "success" ? "✓" : "✗"} cancelled held #${id} (it targets old router ${t.params.target}) ${B.tx(r.transactionHash)}`);
  }
}

async function summary(account: Address) {
  const [bal, allowance, limit, tl] = await Promise.all([
    B.publicClient.readContract({ address: B.USDC, abi: B.erc20, functionName: "balanceOf", args: [account] }),
    B.publicClient.readContract({ address: B.USDC, abi: B.erc20, functionName: "allowance", args: [account, B.ROUTER] }),
    B.publicClient.readContract({ address: B.ROUTER, abi: B.routerAbi, functionName: "routineLimit", args: [account, B.USDC] }),
    B.guard(OWNER, account).getTimeLockPeriodSec(),
  ]);
  say(`\nbuyer Account ${account}`);
  say(`  owner ${OWNER.account.address} · broadcaster ${BROADCASTER.account.address} · recovery ${RECOVERY} · agent ${AGENT.account.address}`);
  say(`  time-lock ${tl}s · ${usdc(bal)} held · budget (allowance to router) ${usdc(allowance)} · routine limit ${usdc(limit)}`);
  say(`  router ${B.ROUTER}`);
}

await gas();
const account = await mintAccount();
await retireLegacy(account);
await guards(account);
await roles(account);
await money(account);
await summary(account);
