# Payee contracts

Foundry, Solady, Solidity 0.8.31, `evm_version = osaka` (P256VERIFY precompile at `0x100`, EIP-7951; live on Sepolia). All contracts are immutable: no proxy, no owner, no pause.

## Passkey wallets: `<name>.wallet.payee.eth`

| Contract | What it does |
| --- | --- |
| `PayeeAccountFactory` | Creates wallets and is the source of truth for wallet names. Address = `CREATE2(salt = keccak256(abi.encode(keccak256(label), x, y)))`, so it is computed from the **name and the passkey**: known before deployment, and only that passkey can control it. Labels are unique, first come, first served; WAL-2 format rules and the WAL-3 reserved list are enforced on-chain. |
| `PayeeAccount` | The wallet (minimal clone). The passkey (WebAuthn, P-256) signs `executeDigest(calls, nonce, deadline)`; anyone can submit, so a relayer pays gas. ERC-1271 with a replay-safe hash. |

**Guardian recovery.** The passkey sets up to 7 guardians (any addresses, including other Payee wallets) and a threshold, with `setGuardians(guardians, threshold)`; the app defaults to a two-thirds supermajority (2 of 3, 3 of 4, 4 of 5). If the passkey is lost, each guardian calls `approveRecovery(newX, newY, newCredentialId)`. Once `threshold` guardians approve the same key, the recovery starts; after `recoveryDelay` anyone calls `finishRecovery()`. Until then the current passkey can `cancelRecovery()`, which also clears every approval, and any guardian can `revokeApproval()` (or approve another key); if that leaves the pending key short of the threshold, the recovery stops. Changing the guardians clears approvals and cancels a pending recovery. Guardians can never spend; a stolen guardian key only adds one approval, and a recovery that does start is one the owner sees and can cancel. Like vault challenges, this only protects an owner who is watching: the dashboard shows a banner the moment a recovery starts.

**Front-running a name.** Names are claimed when `createAccount` lands. Someone watching the mempool can take a name first with their own passkey; the address is then different (it includes the passkey), so no funds are at risk, only the name. The app deploys at signup so the window is one block.

## Vaults for domains: `<host>.vault.payee.eth`

| Contract | What it does |
| --- | --- |
| `PayeeFactory` | Every host has a vault address before anything is deployed: `CREATE2(factory, keccak256(host), clone of PayeeVault)`. `deploy(hostHash)` is idempotent and open to anyone. Records who owns each host, decided by DNSSEC. |
| `PayeeVault` | Receives ETH and tokens before and after deployment. Only the current owner (read live from the factory) can `requestWithdraw`; it executes after `WITHDRAW_DELAY`; the owner or guardian can cancel until then. A change of owner voids every pending withdrawal of the old owner. |
| `dnssec/DnssecProof` | Reads a proof verified by ENS's DNSSEC oracle: the `payee=0x…` string at `_payee.<host>` TXT, and the proof's freshness. |

**Claiming.** Publish `_payee.<host> TXT "payee=<your address>"` on a DNSSEC-signed domain, record a proof (`cd ../services && npm run proof -- <host>`) and call `claim(host, proof, guardian)` from that address. This opens a window of `WINDOW` seconds. During it anyone can `defend(host, proof)` with a proof that still names the current owner and is fresher; that cancels the claim. After it, anyone calls `finalizeClaim(host, proof)` with a proof that names the claimant and was signed after `end − V`. One open claim per host.

**Freshness.** The inception of the top-level domain's signature on the host's DS record, then the TXT signature's inception as a tie-break. The domain holder signs their own zone, so they can backdate or postdate TXT signatures; only the TLD can sign the DS record, so a fresher DS signature is evidence of who holds the domain now. `V` is that signature's validity (about 7 days for `.com`). Multi-label public suffixes (`co.uk`) aren't handled yet.

**Chains.** The oracle is chosen by chain id (Sepolia `0xE634…39ec`; `31337` expects one at `ORACLE_LOCAL`), so the factory's init code, and its address from the deterministic deployer, is the same on every chain. Claims are per chain. Other chains revert at deployment until they're added.

**Lapse.** A claim nobody finalises within another `WINDOW` after `end` lapses: it stops showing in `status`, can't be finalised, and the next `claim` replaces it (`ClaimLapsed`). Otherwise a claimant whose TXT record disappeared would block the host forever.

**ENS: `<host>.vault.payee.eth`.** `PayeeVaultResolver` is an ENSIP-10 wildcard resolver for `vault.payee.eth`. It turns the labels in front of `vault.payee.eth` into the host and answers `addr` (coin 60 and this chain's ENSIP-11 coin type) with `factory.addressOf(host)`, for every host, claimed or not, deployed or not. Text: `payee.status`, `url`, `description`, and for claimed hosts any record the owner set with `PayeeVault.setText` (ENSIP-25 link, `avatar`, …; records are kept per owner, so a new owner starts with none). Hosts the factory doesn't accept (non-ASCII, uppercase, single label) resolve to nothing; use punycode. No storage, no owner, no CCIP-Read. Payee's check never reads ENS.

**Not built (spec only).** The full window rule `max(14 days, V + 1 day)` and replacing a claim with a fresher one; guardian `extend` and `setGuardian` during a window; `handOver`.

## Without the app

Everything `/vault` does is a plain contract call; the app holds no keys and adds no rules. With Foundry's `cast` (`--account` is a keystore from `cast wallet import`; any signer works):

```sh
R=https://ethereum-sepolia-rpc.publicnode.com
F=0x…                                   # PayeeFactory (NEXT_PUBLIC_VAULT_FACTORY)
USDC=0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238
H=api.example.com                       # lowercase ASCII, punycode for IDNs
HASH=$(cast keccak "$H")
V=$(cast call $F "addressOf(string)(address)" $H --rpc-url $R)
```

**Look up.** The address is known before anything happens; anyone can pay it.

```sh
echo $V
cast call $F "status(bytes32)(uint8,address,uint64)" $HASH --rpc-url $R   # 0 unclaimed · 1 claim pending · 2 claimed · 3 change pending; challenger; window end
cast call $F "ownerOf(bytes32)(address)" $HASH --rpc-url $R
cast balance $V --ether --rpc-url $R
cast call $USDC "balanceOf(address)(uint256)" $V --rpc-url $R
cast code $V --rpc-url $R                                                  # 0x until someone deploys it
cast resolve-name $H.vault.payee.eth --rpc-url $R                          # same address, through ENS
```

**Claim.** Publish `_payee.$H TXT "payee=<your address>"` on the DNSSEC-signed domain, then record a proof and open the claim from that address:

```sh
(cd ../services && npm run proof -- $H)
proof() { jq -r '"[" + ([.proof[] | "(" + .rrset + "," + .sig + ")"] | join(",")) + "]"' "$(ls -t ../services/proofs/$H/*.json | head -1)"; }
cast send $F "claim(string,(bytes,bytes)[],address)" $H "$(proof)" 0x0000000000000000000000000000000000000000 --account me --rpc-url $R
cast call $F "challengeOf(bytes32)((address,address,uint64,uint64))" $HASH --rpc-url $R   # challenger, guardian, freshness, end
```

Pass a guardian instead of the zero address to let it cancel withdrawals. After `end`, record a new proof (the DS signature must postdate `end − V`; it usually does by then) and finalise. Anyone can send it:

```sh
(cd ../services && npm run proof -- $H)
cast send $F "finalizeClaim(string,(bytes,bytes)[])" $H "$(proof)" --account me --rpc-url $R
```

**Defend.** If someone else opens a claim on your host, any fresher proof that still names you cancels it. Anyone can send it, within the window:

```sh
(cd ../services && npm run proof -- $H)
cast send $F "defend(string,(bytes,bytes)[])" $H "$(proof)" --account me --rpc-url $R
```

**Own.** Withdrawals wait `WITHDRAW_DELAY`; the owner or guardian can cancel until then; anyone can execute after. Token `0x0…0` is ETH.

```sh
cast send $F "deploy(bytes32)" $HASH --account me --rpc-url $R                          # if `cast code` was 0x; finalizeClaim does it too
cast send $V "requestWithdraw(address,address,uint256)" $USDC <to> 1000000 --account me --rpc-url $R   # 1 USDC
cast call $V "withdrawals(uint256)(address,address,uint256,uint64,uint64,bool)" 0 --rpc-url $R      # token, to, amount, executeAt, epoch, done
cast send $V "cancelWithdraw(uint256)" 0 --account me --rpc-url $R
cast send $V "executeWithdraw(uint256)" 0 --account me --rpc-url $R
cast send $V "setText(string,string)" url https://$H --account me --rpc-url $R          # shows on $H.vault.payee.eth
cast call $V "text(string)(string)" url --rpc-url $R
```

## Test

```sh
forge test                                   # local EVM (osaka)
R=https://ethereum-sepolia-rpc.publicnode.com
forge test --fork-url $R --fork-block-number $(( $(cast block-number --rpc-url $R) - 20 ))   # real Sepolia P256 + DNSSEC oracle
```

`PayeeFactory.t.sol` (25 tests) uses a mock oracle (checks signature validity windows, not signatures) with synthetic proofs shaped like real ones: first claim through the window, caller must be named, wrong name, one claim at a time, stale proofs, hijack defended by a fresher proof, defence closes with the window, change of owner voids old withdrawals, withdraw delay and guardian cancel, tokens sent before deployment, host rules, abandoned claims lapse. It also parses the recorded `cloudflare.com` proof from `../services/proofs`, and on a Sepolia fork verifies it through the real oracle.

`PayeeVaultResolver.t.sol` (9 tests): any host resolves to its vault, subdomains distinct, coin types, punycode only, parent and foreign names, text records and owner records reset on change of owner.

`Vectors.t.sol`: the shared vectors in `../packages/verify/test/vectors.json` still match the contracts (factory at its deterministic address, `addressOf`, `isValidHost`). After any change to `PayeeFactory` or `PayeeVault`, regenerate with `forge script script/Vectors.s.sol`.

`PayeeAgentLink.t.sol` (13 tests): VLT-4 and VER-1/2. The vault's restricted ERC-1271 signs only the ERC-8004 `AgentWalletSet` digest its owner approved (arbitrary hashes are not magic, owner only, deadline at most 5 minutes, approval expires, a change of owner voids it, digest bound to the agent's owner), linked through a mock registry with the same logic and, on a Sepolia fork, through the official Identity Registry. `PayeeVerifier`: unclaimed host `NOT_ADOPTED`, claimed host `OK` / `PAYTO_MISMATCH` (including someone's Payee wallet as `payTo`, WAL-5), invalid host, and `checkAgent` requiring `getAgentWallet == addressOf(host)`.

`PayeeNames.t.sol` (8 tests, Sepolia fork only: `forge test --match-contract PayeeNamesForkTest --fork-url $R`): against the real ENSv2 `UserRegistry` and Universal Resolver, a published host and wallet become real subnames with an exact resolver match and the same address; levels in between are shared and each names its parent; unpublished hosts still resolve by wildcard; publishing twice and invalid hosts revert; nobody, including the `payee.eth` owner, can register, repoint, unregister or upgrade in the new registries.

`PayeeAccount.t.sol` (26 tests): address known before deploy, address depends on name and key, pre-deploy funds usable, unique and reserved names, label rules, passkey execute, wrong key, replay, tampered calls, expiry, failed call rollback, ERC-1271, guardians set only by passkey, guardian list rules (threshold range, duplicates, zero, at most 7), recovery only at the threshold and without restarting the clock, approvals for different keys don't add up, a guardian withdrawing or switching stops a recovery that falls short, withdrawing above the threshold doesn't, owner cancels and clears approvals, changing guardians clears and cancels, only guardians approve, a single guardian, a guardian that is another passkey wallet, fuzz: only the passkey moves funds.

`Requirements.t.sol` (12 tests): one test per PRD section 7 requirement the other suites covered only in passing. FAC-3: through the keyless CREATE2 deployer the factory lands at the same address on a local chain and on Sepolia, and that address is the live Sepolia deployment (so the deployed bytecode is this source); FAC-10: every view through unclaimed, claim pending, claimed and change pending; FAC-11: the claim, deploy, finalise, defence and lapse events; VLT-1 to VLT-3: ETH and tokens before and after deployment, only the live owner requests, the delay is fixed, anyone executes, owner or guardian cancels, a new owner voids old requests; VLT-5: text records owner only, no delay, reset for a new owner; VLT-6 (fuzz): no call by a stranger moves funds; VLT-7: an unclaimed host's funds stay.

### Requirement coverage

Every PRD section 7 ID and where it is tested. Off-chain IDs are tested in TypeScript; spec-only IDs aren't built.

| ID | Tests |
| --- | --- |
| FAC-1 | `PayeeFactory.t.sol` `test_addressIsCounterfactualAndDeployIsIdempotent`, `test_differentFactoriesGiveDifferentAddresses`; `Vectors.t.sol` |
| FAC-2 | `test_addressIsCounterfactualAndDeployIsIdempotent`, `test_vaultCannotBeReinitialised` |
| FAC-3 | `Requirements.t.sol` `test_FAC3_sameFactoryOnEveryChainThroughTheKeylessDeployer` |
| FAC-4 | `test_firstClaimThroughWindow`, `test_claimRequiresCallerNamedInProof`, `test_claimRejectsInvalidHost`, `test_proofForAnotherHostFails`, `test_payeeParsing`, `test_fork_realOracle` |
| FAC-5 | `test_freshnessUsesTldSignedDs`, `test_freshnessOfRecordedProof`, `test_claimMustBeFresherThanOwnersProof` |
| FAC-6 | `test_oneChallengeAtATime`, `test_abandonedClaimLapses` |
| FAC-7 | `test_hijackIsDefendedWithFresherProof`, `test_defenceClosesWithWindow`, `test_noDefenceWithoutOwner` |
| FAC-8 | `test_finalizeNeedsProofSignedAfterEndMinusV`, `test_finalizeMustNameChallenger`, `test_undefendedChangeVoidsOldOwnersWithdrawals`, `test_ownerCannotReclaim` |
| FAC-9, FAC-9a | Spec only (not built) |
| FAC-10 | `test_FAC10_viewsThroughEveryStatus` |
| FAC-11 | `test_FAC11_eventsForEveryClaimStep`, `test_FAC11_abandonedClaimLapsesWithAnEvent` (extension, handover and guardian-change events belong to FAC-9/9a, spec only) |
| VLT-1 | `test_VLT1_receivesEthAndTokensBeforeAndAfterDeployment`, `test_vaultHoldsTokensSentBeforeDeployment` |
| VLT-2 | `test_VLT2_onlyTheLiveOwnerRequestsAndTheDelayIsFixed`, `test_vaultWithdrawDelayAndGuardianCancel` |
| VLT-3 | `test_VLT3_anyoneExecutesAfterTheDelayOwnerOrGuardianCancels`, `test_VLT3_changeOfOwnerVoidsPendingWithdrawals`, `test_vaultWithdrawDelayAndGuardianCancel` |
| VLT-4 | `PayeeAgentLink.t.sol` (all) |
| VLT-5 | `test_VLT5_ownerSetsTextRecordsWithoutDelay`, `test_VLT5_noTextBeforeAClaim`; `PayeeVaultResolver.t.sol` `test_textRecords` |
| VLT-6 | `testFuzz_VLT6_noOtherFunctionMovesFunds`; events in the VLT-2 and VLT-3 tests |
| VLT-7 | `test_VLT7_fundsOfAnUnclaimedHostStay` |
| RES-1 | `PayeeVaultResolver.t.sol` `test_anyHostResolvesToItsVault`, `test_supportsEnsip10`, `test_rejectsNamesOutsideParent`, `test_parentResolvesToNothing` |
| RES-2 | `test_coinTypes` |
| RES-3 | `test_textRecords`, `test_statusDuringClaim`, `test_unsupportedRecordReverts` |
| RES-4 | `test_onlyAsciiHostsResolve` |
| RES-5 | `PayeeNames.t.sol` (fork): nobody, the owner included, can repoint, register or upgrade in the Payee registries. The owner's own revocation on `payee.eth` is read on Sepolia by `services` → `npm run acceptance` (check 11b) |
| RES-6 | Off-chain: the check reads no ENS (`packages/verify`) |
| WAL-1 | `PayeeAccount.t.sol` `test_namesAreUnique`, `test_addressIsKnownBeforeDeploy`; `PayeeWalletResolver.t.sol` |
| WAL-2 | `test_labelRules` |
| WAL-3 | `test_reservedLabelReverts` |
| WAL-4 | `test_addressDependsOnNameAndKey`, `test_onlyFactoryInitialises`, `testFuzz_onlyPasskeyMovesFunds` (no function repoints a name) |
| WAL-5 | `PayeeAgentLink.t.sol` (verifier: someone's wallet as `payTo` is `PAYTO_MISMATCH`) |
| WAL-6 | Off-chain: `packages/fetch/test/fetch.test.ts` (a counting signer: nothing signed on a mismatch) |
| WAL-7 | `test_executeWithPasskey`, `test_wrongPasskeyRejected`, `test_signatureNotReplayable`, `test_tamperedCallsRejected`, `test_expiredSignatureRejected`, `test_erc1271`, `test_fundsSentBeforeDeployArrive` |
| WAL-8 | The guardian tests in `PayeeAccount.t.sol` (13) |
| VER-1, VER-2 | `PayeeAgentLink.t.sol` |
| ERC-1 | `PayeeAgentLink.t.sol` fork test against the official Identity Registry `0x8004A818…BD9e` (v2.0.0) |

## Deploy

```sh
set -a; . ../services/.env.keys; set +a
# Demo: short recovery wait (say so on stage). Production: omit RECOVERY_DELAY (2 days).
RECOVERY_DELAY=300 forge script script/DeployAccounts.s.sol \
  --rpc-url https://ethereum-sepolia-rpc.publicnode.com --broadcast --private-key $DEPLOYER_PRIVATE_KEY
```

Deployed through the deterministic CREATE2 deployer, so the factory address depends only on the bytecode and the delay. Then set in the web app's `.env.local` (see `../.env.example`): `NEXT_PUBLIC_ACCOUNT_FACTORY`, `NEXT_PUBLIC_DEPLOY_BLOCK`, `RELAYER_PRIVATE_KEY` (the `RELAYER` key, funded with Sepolia ETH).

Vaults (`PayeeFactory`, its vault implementation, `PayeeVerifier` and `PayeeVaultResolver`; then set `NEXT_PUBLIC_VAULT_RESOLVER` and point `vault.payee.eth` at it from `/admin`):

```sh
# Demo: WINDOW=900 (15 min), WITHDRAW_DELAY=60. Production: WINDOW=1209600 (14 days), WITHDRAW_DELAY=86400.
WINDOW=900 WITHDRAW_DELAY=60 forge script script/DeployFactory.s.sol \
  --rpc-url https://ethereum-sepolia-rpc.publicnode.com --broadcast --private-key $DEPLOYER_PRIVATE_KEY
```

**Gas on Sepolia.** Sepolia now charges far more for creating contracts than Foundry's local simulation does: the factory takes ~31M gas there, the account factory ~18.7M. `forge script --broadcast` sets its limit from the simulation, so its transactions run out of gas and fail. Run the script without `--broadcast` (it writes `broadcast/<script>/11155111/dry-run/run-latest.json`), then send each transaction's `input` to the CREATE2 deployer `0x4e59b44847b379578588920cA78FbF26c0B4956C` with `cast send … --gas-limit <cast estimate × 1.2>`. The addresses are the same.

Verify (no API key needed): `forge verify-contract <address> src/<File>.sol:<Name> --chain 11155111 --verifier sourcify --constructor-args $(cast abi-encode …)`.

## Local

```sh
anvil --hardfork osaka --block-time 2
RECOVERY_DELAY=120 forge script script/DeployAccounts.s.sol --rpc-url http://127.0.0.1:8545 --broadcast \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80   # anvil account 0, local only
```

`--block-time 2` matters: recovery timers follow block time.
