# Bloxchain feedback from the Payee build

Payee makes sure an x402 payment for a host goes only to that host's vault. For the Bloxchain track, our buyer agent pays from a `BasicAccount` clone, where its key can do one thing: call `PayeeRouter.payHost`. This file covers what worked, what we had to build around, and what tripped us up. Everything here comes from runs on Sepolia (December 6, 2026) and an anvil fork of it.

## Versions and addresses

| | |
|---|---|
| `@bloxchain/contracts` | 2.0.0 (pinned exactly) |
| `@bloxchain/sdk` | 2.0.2 (pinned exactly; peer `viem ^2.49.4`, we run 2.58.10) |
| Catalog | createx-v1.1.0, Sepolia `official` (from `official-deployed-addresses.json`; we hard-code no Bloxchain address) |
| BasicFactory | `0xd0b7fb73518a6f02a06213c909ecb9f410c48da8` |
| Buyer Account | `0x9b81C99D1dFB84b5f6aA501008E41792884749A9` (index 0 of the owner's deterministic mints, 1-day time-lock) |
| Treasury Account | `0xEeFAB2566cDB13197CEe069Cb2EC9fCA9a75066c` (seller side; operator, owner, shared broadcaster) |
| PayeeRouter | `0xCc18d53460a1f4A70024751beF1CD3E0686418Fc` (v2, Sourcify exact match; v1 `0x795d546FbCA147a5271bD08c8Bc6E51b2B48850A` retired) |

Every transaction is listed in [services/blox/runs/sepolia.json](services/blox/runs/sepolia.json). `npm run blox:addresses` confirms there is code at each official address.

## What worked

- **The official factory and deterministic clones.** We predicted the address with `predictClone`, minted with `cloneBloxDeterministic`, and the account landed at the predicted address. Our setup script reads that address back on every run, so it converges.
- **Batched configuration.** It took one owner-signed guard batch (4 schemas, 4 whitelist entries) and one role batch (a new role, its wallet, 9 grants). The readback calls (`getSupportedFunctions`, `getFunctionWhitelistTargets`, `getActiveRolePermissions`) let the script skip whatever was already in place.
- **Inner outcomes.** `readInnerOutcomes` with our router's error ABI decoded `PayToMismatch(host, expected, payTo)` and `OverRoutineLimit(amount, limit)` straight from the receipt. That is what our verdict files cite.
- **Refusals that name a reason.**
  - The agent signing `USDC.transfer`, `setRoutineLimit`, or an approval of its own held request gets `NoPermission`.
  - An early approval gets `BeforeReleaseTime(release, now)`.

  Each of these is a failed transaction on Etherscan.
- **The agent guidance.** "Five things the revert will teach you" and the integrator checklist predicted most of our first errors. One example is `ConflictingMetaTxPermissions` when a single role held both meta-sign and meta-execute on the same selector.

## Gaps we built around

1. **Guards check only (target, selector).** A whitelisted `transfer` can go to any recipient for any amount. So we never whitelist `transfer` or `transferFrom`. The account allowlists a small router instead (MIT, no owner, holds nothing): `PayeeRouter.payHost` pays only `PayeeFactory.addressOf(host)` and caps each call at a routine limit the account sets for itself. **Suggestion:** per-selector recipient allowlists, or a calldata-predicate hook (a view contract the guard calls with the calldata), so integrators don't each need a router.
2. **The Account can't pay with x402 `exact`.** That scheme needs an EIP-3009 `transferWithAuthorization` signature from the payer, and a `BasicAccount` has no ERC-1271 path a role could sign through. We added a `payee-onchain` scheme: the agent calls the router, and the seller's facilitator verifies the router's `Paid` event. **Suggestion:** a role-scoped ERC-1271 `isValidSignature`, limited to typed data for whitelisted tokens and recipients.
3. **The 1-day minimum time-lock.** We couldn't wait out a 1-day lock before our deadline, so the starting allowance and routine limit were set once by an owner-signed meta-transaction. We then removed that grant, and from then on both can change only through the time-locked path (one raise is pending). A shorter minimum on testnets, or a documented "bootstrap then lock" pattern, would help demos. Moving the Account to a new router meant doing it again: a new router starts with no allowance and no limit, and the only way to set them that day was to grant the owner's one-time meta-transaction again, then remove it. **Suggestion:** a documented way to move an Account's allowlisted target to a new contract version (for example, carrying over a time-locked setting), so an upgrade doesn't need the bootstrap path.

## Answers to our open questions

| | Answer | How we know |
|---|---|---|
| QB1: can `PAYEE_AGENT` approve its own held request? | No. `approveTimeLockExecution` from the agent reverts `NoPermission`. | Fork, on the H1 request |
| QB2: does the SDK work with viem 2.58.10? | Yes. No separate lockfile needed. | Peer range, plus all runs |
| QB3: can a function with a `string` argument be registered? | Yes. `payHost(string,address,address,uint256,bytes32)` registers and runs. | A1 on Sepolia |
| QB4: can a role hold only the time-locked request action? | Yes. The agent holds only `EXECUTE_TIME_DELAY_REQUEST` on `payHostHeld`. | H1 on Sepolia |
| QB5: can an Account be the claimant of a Payee vault? | Yes. The treasury Account claimed `treasury.nizarsyahmi37.com` (operator-signed meta-transactions for `claim` and `finalizeClaim`) and owns its vault. `claim(string,(bytes,bytes)[],address)` registers as a schema, so tuple-array arguments work. | Treasury Account on Sepolia |

## Things that cost us time

- **Pre-flight simulation of the mint fails on Sepolia.**
  - `BasicFactory.cloneBloxDeterministic` simulates without a gas limit, and the public RPC's default `eth_call` cap is below the ~76.7M gas the clone needs. The result is a bare `OperationFailed()`.
  - The same call through `eth_call` with `gas: 100_000_000` returns the predicted address.
  - We now simulate at `basicFactorySendGasLimit(network)` ourselves and send with `simulationMode: "skip"`. **Suggestion:** have the SDK pass the send gas limit to its own simulation.
- **Gas estimation can starve the inner call.**
  - `eth_estimateGas` finds the least gas at which the outer call doesn't revert. A Blox records an inner failure without reverting, so an estimated limit can leave the inner call out of gas.
  - What you see is status `FAILED`, `result: 0x`, and no reason. Our first guard batch on Sepolia did exactly this: 11.6M used of a 17.6M estimate.
  - **Suggestion:** a default gas margin in the SDK for `*RequestAndApprove` calls, and a `failure` of "out of gas (empty returndata)" in `readInnerOutcomes`.
- **Fork rehearsals understate gas.** On anvil the mint took 16.2M gas and the guard batch 3.8M. On Sepolia they took 76.7M and about 12M, because Sepolia now charges more for new state. A note in the getting-started guide would save the next team a failed run.
- **Small rules that took a revert each to learn** (all documented, but easy to miss):
  - a runtime-registered selector's grant must list itself in `handlerForSelectors`;
  - protected roles can't `ADD_WALLET`, so the agent needs a runtime role;
  - registry views need a caller that holds a role;
  - a mined receipt is not success: check the inner status.
- **`transfer` is already registered.** `BasicAccount` ships `transfer(address,uint256)` as a protected built-in schema (`ERC20_TRANSFER`, all actions). The only thing keeping it from being used is an empty whitelist. We expected "not registered", and our first acceptance check said so wrongly. Saying this near the guard docs would help integrators who reason "I never registered it".
- **Load-balanced public RPCs disagree with each other.** Right after a mint, some backends still report no code at the new account, and some cap `eth_call` gas below 100M. Either one makes a converging setup script try to mint twice. We retry the simulation and re-read records until they appear. SDK helpers that wait for a block before reading would avoid this.
- We didn't hit the `signMessage` vs `signMetaTransactionWithWallet` inconsistency we had noted from the docs. `signMetaTransactionWithWallet` worked for every signer we used.

## Where it is in the repo

| What | Where |
|---|---|
| Account setup | [services/scripts/blox-setup.ts](services/scripts/blox-setup.ts) |
| Flows A1, R1–R5, H1–H3 | [services/scripts/blox-flows.ts](services/scripts/blox-flows.ts) |
| Shared helpers | [services/blox/account.ts](services/blox/account.ts) |
| Agent and broadcaster | [services/demo/agent-blox.ts](services/demo/agent-blox.ts), [services/demo/broadcaster.ts](services/demo/broadcaster.ts) |
| The `payee-onchain` scheme | [services/demo/payee-onchain.ts](services/demo/payee-onchain.ts) |
| Router and its tests | [contracts/src/PayeeRouter.sol](contracts/src/PayeeRouter.sol), [contracts/test/PayeeRouter.t.sol](contracts/test/PayeeRouter.t.sol) |
