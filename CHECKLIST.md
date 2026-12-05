# Payee build checklist

Everything [docs/PRD.md](docs/PRD.md) (v1.1) asks for, as tasks. IDs match the PRD. Priority tags: **[M]** Must, **[S]** Should, **[C]** Could. Items already done are checked, with where the evidence is.

**Gate:** acceptance 1–12 by **Sat Dec 5, 12:00 KL**. **Submission:** **Mon Dec 7, 01:00 KL**.

**If time runs short, cut in this order:** `PayeeVerifier` → resolver text records → live page → live challenge UX (Foundry tests with recorded proofs are enough). ERC-8004 link is boxed to 3 hours; if it slips, rewrite acceptance 10 and demo beat 6 openly.

---

## 0. Already verified (PRD section 11a)

- [x] ENS DNSSEC oracle on Sepolia verifies a real proof (`cloudflare.com`, alg 13, ~787k gas)
- [x] ENSv2 roles read from source; role constants confirmed at commit `07e55a0`
- [x] Sepolia USDC supports EIP-3009
- [x] x402 2.33.0 settles to an undeployed CREATE2 `payTo` (fork); guard refuses swap, `resource.url` trick and cross-host redirect
- [x] Current Sepolia ENSv2 addresses recorded; `payee` available, 45 MockUSDC for 10 years
- [x] Wildcard resolution end to end on a fork (multi-label hosts included)
- [x] Wallet support: viem and ethers v6 yes, ethers v5 no, MetaMask extension yes (from source), Rainbow no
- [x] TLD DS re-sign intervals measured (one snapshot)

## 1. Setup and accounts (Fri Dec 4)

- [x] Register `payee.eth` on Sepolia ENSv2 (owner `0x377a…B6FF`)
- [x] Renew `payee.eth` to 10 years
- [x] Create `vault.payee.eth` and `wallet.payee.eth` (owner `0x377a…B6FF`, no expiry)
- [ ] Buy team-owned `.com` demo domains on Cloudflare with DNSSEC on: 3 sellers, 1 attacker, 1 unclaimed (DEMO-1, 2, 4)
- [x] Proof recorder (`services` → `npm run proof -- <host>`), checked against the Sepolia oracle
- [ ] Start recording DNSSEC proofs for the demo domains (for Foundry tests)
- [x] Generate fresh keys: demo buyers, seller owner, guardian, facilitator, deployer, attacker (`services/keys.addresses.json`) (11.3)
- [x] Fund the keys (docs/SETUP.md §4)
- [x] Keys git-ignored (`services/.env.keys`, `.env*`), mode 600
- [ ] Keys in server env only on the droplet; redact from logs, verdicts and events (11.3)
- [ ] DigitalOcean droplet with pm2 for the off-chain services (section 8)
- [x] Pin `@x402/*` to 2.33.0 (`services/package.json`, `save-exact`) (FCL-4, risks)

## 2. Contracts (Solidity, Foundry, Solady; immutable, no proxy/owner/pause)

### 2.1 `PayeeFactory` [M]

- [x] FAC-1 `addressOf(host)` / `addressOfHash(hostHash)`: CREATE2 with salt `hostHash`, minimal clone of the vault implementation; versioned per factory
- [x] FAC-2 `deploy(hostHash)`: deploys and initialises in one tx; idempotent; anyone can call
- [x] FAC-3 Deploy through a keyless deterministic deployer (same address on every chain); claims are per chain (Sepolia: `0xec9E…b4e7`)
- [x] FAC-4 `claim(host, proof, guardian)`: `verifyRRSet` on the ENS oracle, parse TXT `_payee.<host>` for `payee=<address>`, require `== msg.sender`; algorithms 8 and 13
- [x] FAC-5 `freshness(proof)`: parse each step's inception; TLD DS signature first, TXT as tie-break; `V` = DS signature validity
- [x] FAC-6 Minimal challenge: one per host, fixed `WINDOW` constructor parameter (short in demo), no replacement
- [x] FAC-7 `defend(host, proof)`: anyone; proof for current owner with `freshness > startFreshness` cancels
- [x] FAC-8 `finalizeClaim(host, proof)`: after `end`, second proof with DS signature after `end − V`; records owner and guardian, deploys vault, cancels old owner's pending withdrawals
- [x] FAC-10 Views: `ownerOf`, `guardianOf`, `status` (`unclaimed | claimPending | claimed | changePending`, with challenger and `end`)
- [x] FAC-11 Typed events for challenge, defence, finalisation (and spec-only actions when built)
- Spec only, do not build: FAC-6 full rule (`max(14 days, V + 1 day)`, replacement), FAC-9 guardian `extend` and `setGuardian` through window, FAC-9a `handOver`

### 2.2 `PayeeVault` [M]

- [x] VLT-1 Receives ETH and USDC before and after deployment
- [x] VLT-2 `requestWithdraw(token, to, amount)`: owner only (read live from factory); `WITHDRAW_DELAY` 24 h prod, 60 s demo
- [x] VLT-3 `cancelWithdraw` (owner or guardian), `executeWithdraw` (anyone after delay); auto-cancel on owner change
- [x] VLT-4 Restricted ERC-1271: `approveAgentWallet(registry, agentId, deadline)` stores the ERC-8004 digest; `isValidSignature` returns magic only for stored digests (`contracts/src/PayeeVault.sol`; `PayeeAgentLink.t.sol`)
- [x] VLT-5 [C] `setText(key, value)`, owner only, for resolver records (per owner epoch: a new owner starts with none)
- [x] VLT-6 No other fund movement, no admin; events for request, cancel, execute
- [x] VLT-7 Behaviour for unclaimed / unwanted funds documented (they stay) (NatSpec on `PayeeVault`: funds sent before a claim, or never claimed, stay in the vault until an owner withdraws; nobody else can move them)

### 2.3 `PayeeResolver` (ENS wildcard) [M]

- [x] RES-1 ENSIP-10 `resolve(name, data)` set on `vault.payee.eth`; strips suffix, remaining labels = host
- [x] RES-2 `addr(node)`, `addr(node, 60)` and ENSIP-11 coin types (incl. Sepolia `0x80000000 | 11155111`) return `factory.addressOf(host)`; on-chain, no CCIP-Read
- [x] RES-3 [S] Text: `payee.status`, `url`, `description`; for claimed hosts any record the owner set on the vault, including the ENSIP-25 link (key format still PRD Q3)
- [x] RES-4 ASCII labels only (punycode); others resolve to nothing
- [x] RES-5 Note: `payee.eth`'s subregistry is an upgradeable `UserRegistry` (UUPS); the upgrade role must be revoked too (it's a root role: the lock revokes all root roles)
- [ ] RES-5 Set resolver on `vault.` and `wallet.`, then revoke `ROLE_SET_RESOLVER(+_ADMIN)` and `ROLE_SET_SUBREGISTRY(+_ADMIN)` on `payee.eth`, `vault.payee.eth`, `wallet.payee.eth` (you, from `/admin` → ENS setup after deploy; rehearsed on a fork, see docs/SETUP.md §1) — **Linked Dec 5** (`vault.` / `wallet.` subregistries → PayeeNames registries; names resolve). Revocation deferred until after the hackathon by decision; say so on stage
- [x] RES-6 Check never reads ENS (confirmed: `@payee/verify` reads only `PayeeFactory.status` and, for agents, the ERC-8004 registry; no ENS call anywhere in `packages/`)
- [x] Re-run the wildcard fork test with the `vault.` branch before deploying (7.3): Dec 5, both branches through ENS's Universal Resolver via viem, before and after the lock

### 2.4 Passkey wallets: `PayeeAccountFactory` + `PayeeAccount` [S] (section 7.3a)

- [x] WAL-1 Factory records `<label>` → wallet; reverts if taken, reserved or malformed
- [x] WAL-2 Labels: `a–z 0–9 -`, 3–32 chars, no leading/trailing hyphen, no dots (on-chain)
- [x] WAL-3 Fixed reserved list (on-chain)
- [x] WAL-4 Only the passkey controls the wallet; no admin take/reassign/delete
- [x] WAL-7 Passkey (WebAuthn P-256) smart account; address = `CREATE2(name, passkey)`; relayer pays gas
- [x] WAL-8 Guardian recovery with a cancellable delay; guardian can't spend
- [x] 20 Foundry tests, also passing on a Sepolia fork (real P256VERIFY)
- [x] Web app: `/dashboard` (create, sign in, send, guardian, activity), `/recover` (new device + guardian approval), `/admin` (read-only ops), `/api/relay` (gas relayer)
- [x] End-to-end test with virtual authenticators: create two wallets, send, guardian recovery, old device locked out
- [x] Deploy `PayeeAccountFactory` on Sepolia and set `.env.local` (`0xc2CE…571c`, resolver `0x9a8e…de52`)
- [x] Fund the `RELAYER` key
- [x] `PayeeWalletResolver`: ENSIP-10 wildcard on `wallet.payee.eth` reading `accountOf(label)`; 6 tests; resolved through the real Sepolia ENSv2 stack on a fork (viem `getEnsAddress`)
- [x] `/admin` → ENS setup: owner points `wallet.payee.eth` at the resolver from MetaMask
- [x] Owner points `wallet.payee.eth` at Payee on Sepolia (subregistry = PayeeNames wallet registry; `nizarsyahmi37.wallet.payee.eth` resolves through the Universal Resolver, Dec 5)
- [x] WAL-5 Test: a `payTo` equal to someone's wallet is still `PAYTO_MISMATCH` (with `@payee/verify`) (`packages/fetch/test/fetch.test.ts` and `PayeeAgentLink.t.sol` on chain)
- [x] WAL-6 Wallet signs only payments whose `payTo` matches the paid host's vault (with `payeeFetch()`) (`packages/fetch/test/fetch.test.ts`, counting signer: no signature on mismatch)

### 2.5 `PayeeVerifier` [S, cut first]

- [x] VER-1 `check(host, payTo)` → `OK | PAYTO_MISMATCH | NOT_ADOPTED` (`contracts/src/PayeeVerifier.sol`, deployed by `DeployFactory.s.sol`)
- [x] VER-2 `checkAgent(registry, agentId, host, payTo)` also requires `getAgentWallet == addressOf(host)` (`PayeeVerifier.checkAgent`)

### 2.6 ERC-8004 [M, 3-hour box]

- [x] ERC-1 Use official Sepolia Identity and Reputation registries; record implementation address and version (Identity proxy `0x8004A818BFB912233c491871b3d84c89A494BD9e` → impl `0x7274e874ca62410a93bd8bf61c69d8045e399c02`; Reputation proxy `0x8004B663056A597Dffe9eCcC1965A193B7388713` → impl `0x16e0fa7f7c56b9a767e34b192b51f921be31da34`; IdentityRegistry v2.0.0)
- [x] `setAgentWallet` sequence: `vault.approveAgentWallet` then `IdentityRegistry.setAgentWallet(agentId, vault, deadline, 0x)` within 5 minutes (`/vault` → Agent link; done on a Sepolia fork for agent 11653; fork test in `PayeeAgentLink.t.sol`)

### 2.7 Deployment

- [x] Deploy factory, vault implementation, resolver, registrar (and verifier) on Sepolia (README → Deployments)
- [ ] Verify all on Etherscan; addresses in README (NFR-4) (README done; all seven verified on Sourcify; Etherscan needs an API key)
- [x] `SPDX-License-Identifier: MIT` in every file (OS-2)

## 3. Off-chain (TypeScript, viem)

### 3.1 `@payee/verify` [M]

- [x] VFY-1 `payeeAddress(host, chain?)`: pure, matches `addressOf` on shared vectors
- [x] VFY-2 `check(...)` implements section 6 exactly; returns a verdict; no keys, no payments
- [x] VFY-3 RPC URL and addresses from config
- [x] VFY-4 Depends on viem only
- [x] Host normalisation (6.4): lowercase, IDNA → punycode, strip scheme/port/path/query/userinfo/trailing dot, reject IPs and wildcards
- [x] Check steps (6.2): host + redirect + `NO_HOST` + private PSL `SHARED_HOST`; derive; agent; match; mismatch explain (`status` / `offline`); pending warning; caps; pass
- [x] Rules: fail closed (`CHAIN_UNREACHABLE`), status reads pinned to one block, checksummed comparison, no signature on refusal
- [x] All reason codes (6.5) with a test each
- [x] Verdict file `payee-verdict/2` (6.3): `id` = keccak of canonical JSON, stable `findingId`, evidence saved before reporting, no buyer identity
- [x] Wording: `NOT_ADOPTED` = "seller isn't using Payee", never "fraud"

### 3.2 `payeeFetch()` [M]

- [x] PF-1 Drop-in for the x402 fetch client; `check` before any signature
- [x] PF-2 Pay only the matched entry; throw `PayeeRefusal { reason, verdict }`
- [x] PF-3 Follow same-host redirects; refuse cross-host with `REDIRECT_HOST_CHANGED`
- [x] PF-4 Never calls Payee servers
- [x] PF-5 Policy is the user's; no remote changes
- [x] PF-6 Wrap the network fetch under `wrapFetchWithPayment` (`payeeGuard(fetch)`), not `onPaymentRequired`; decode v2 `PAYMENT-REQUIRED`; never read `resource.url`
- [x] PF-7 A2A and remote MCP transports; stdio MCP = `NO_HOST`; `payTo: "merchant"` = `NETWORK_NOT_SUPPORTED`

### 3.3 Claim app (Next.js) [M]

- [x] APP-1 Lookup: host → address (in browser), balance, status, ENS name, explorer links (`/vault`; checked on a Sepolia fork)
- [ ] APP-2 Claim: show the TXT record, build the DNSSEC proof in the browser (`@ensdomains/dnsprovejs` over DoH), submit `claim`, countdown, `finalizeClaim` (built; DoH runs in the browser; a full claim needs a team domain with the TXT record)
- [x] APP-3 Owner tools: request/cancel/execute withdrawals, defend; ERC-8004 link (batched within 5 min); text records [C] (all built, ERC-8004 link included)
- [x] APP-4 README documents doing everything directly against the contracts (`contracts/README.md`, Without the app; commands checked on a fork)
- [x] Landing page with layout for vault lookup and wallet names (UI only, mocked availability)
- [x] Wallet names: replace the mocked `checkWalletName` with an on-chain registrar read; wire up registration [S] (`PayeeAccountFactory.available`; `/dashboard` registers; the landing form opens `/vault` or `/dashboard`)
- [x] Replace illustrative addresses on the landing page with real `payeeAddress` once constants exist (real once `NEXT_PUBLIC_VAULT_FACTORY` and `NEXT_PUBLIC_VAULT_INIT_CODE_HASH` are set)

### 3.4 x402 facilitator [M]

- [x] ~~FCL-1 Self-host raid-guild `x402-facilitator-go` (backup Daydreams) on Sepolia, funded~~ superseded by FCL-4: our own facilitator, funded on Sepolia, settled every demo payment (FCL-2)
- [x] FCL-2 `/supported` lists `eip155:11155111` `exact`; settle one payment to an undeployed vault (done on a Sepolia fork with the FCL-4 facilitator, `npm run rehearse`; repeat on Sepolia) — **Done on Sepolia Dec 5** with the FCL-4 facilitator: `/supported` lists `eip155:11155111` `exact`; `0xdfe1…283c` settled 0.005 USDC to the undeployed vault of `fresh.nizarsyahmi37.com`
- [ ] FCL-3 [C] Mainnet via Ultravioleta DAO after one tiny real payment (after the hackathon: needs real money, the owner's call)
- [x] FCL-4 Fallback ready: in-process TS `x402Facilitator` with `ExactEvmScheme` (`services/demo/facilitator.ts`)

### 3.5 Demo actors [M]

- [ ] DEMO-1 Three seller servers on team hosts with real responses; `payTo = payeeAddress(host)`; main seller claimed in advance (`services/demo/seller.ts`; runs locally; needs the domains)
- [ ] DEMO-2 Attacker server on a second team domain (team-owned domains only) (`services/demo/attacker.ts`; needs the domain)
- [x] DEMO-3 Plain `@x402/fetch` buyer and `payeeFetch()` buyer, fresh keys (`services/demo/buyer.ts`)
- [ ] DEMO-4 Unclaimed team domain that receives a payment before being claimed live (passes locally; needs the domain)
- [ ] DEMO-5 Rehearsal: low DNS TTL, buyer resolver we control, valid TLS on attacker (Caddy), fallback video (local rehearsal passes: `npm run rehearse`)
- [x] DEMO-6 MetaMask extension on Sepolia sends to `<host>.vault.payee.eth` (Q4 live check) (Dec 5: MetaMask on Sepolia resolved `nizarsyahmi37.com.vault.payee.eth` and sent 0.001 ETH to the vault `0x1314…8c0c`, tx `0x41ac…4ebf`)
- [ ] DEMO-7 Seller 302s to attacker: plain buyer pays, `payeeFetch()` refuses `REDIRECT_HOST_CHANGED` (main live refusal) (passes locally; needs the domains)
- [x] DEMO-8 Agent buyer: USDC budget, three sellers cheapest first (redirect → `NOT_ADOPTED` skipped → paid at undeployed vault), trace lines with spend; LLM may plan [C], never decides (`services/demo/agent.ts`)

### 3.6 Event stream and live page [S]

- [x] EVT-1 One typed event stream: factory and vault events, verdicts, refusals (`src/lib/vault/events.ts`, `services/demo/verdicts.ts`, `services/demo/events.ts`)
- [x] EVT-2 Live page: open challenges with countdowns, defences, withdrawals, refusals linked to verdicts (`/live`)

### 3.7 Spec and disclosure

- [ ] SPEC-3 [M] **Before any public demo:** report the `wrapFetchWithPayment` cross-host redirect privately (GitHub security advisory with fork test); say on stage it was reported (advisory drafted; you submit it)
- [x] SPEC-1 [S] Rule, normalisation, reason codes and verdict format as a markdown spec in the repo (`docs/SPEC.md`)
- [ ] SPEC-2 [S] Comment on x402 #4320 and wg-domain-discovery #17 linking the spec

## 4. Tests (NFR-5)

- [x] Foundry tests for every requirement ID in section 7 (`contracts/README.md` → Requirement coverage; `Requirements.t.sol` fills FAC-3, FAC-10, FAC-11, VLT-1–3, 5–7; spec-only FAC-9/9a not built; RES-6, WAL-6 tested in TS)
- [x] TS tests for every reason code (`packages/verify/test/check.test.ts`)
- [x] Shared host-normalisation and address test vectors run in both TS and Solidity (`packages/verify/test/vectors.json`; `vectors.test.ts` and `Vectors.t.sol`)
- [x] Challenge tests with recorded proofs and a warped clock: fresher defence cancels, stale defence rejected, non-fresh finalise rejected (`PayeeFactory.t.sol`, with synthetic proofs shaped like real ones and the recorded `cloudflare.com` proof verified through the real oracle on a fork)
- [x] Offline check < 10 ms; status check p95 < 1 s with a warm RPC (NFR-3) (`packages/verify/test/perf.test.ts`)

## 5. Acceptance criteria (gate: Sat Dec 5, 12:00 KL)

- [x] 1. `payeeAddress` (browser) = `PayeeFactory.addressOf` (Sepolia) = ENS `addr` of `<host>.vault.payee.eth`, for a new host (`services` → `npm run acceptance`, check 1)
- [x] 2. Sepolia USDC payment settled by our facilitator to an undeployed vault on Etherscan (`0xdfe1…283c`, gas paid by FACILITATOR; vault `0x1758…653b` still has no code)
- [x] 3. `payeeFetch()` pays the honest seller's vault (Etherscan) and prints the API response (`0x2666…7f24` to the `nizarsyahmi37.com` vault, API response printed) (sellers run on this machine with the hosts mapped to local ports, not public DNS yet)
- [x] 4. DNS switch: plain buyer pays attacker, `payeeFetch()` throws `PAYTO_MISMATCH` with no tx; redirect: plain pays, `payeeFetch()` throws `REDIRECT_HOST_CHANGED`; agent trace shows refusals, `NOT_ADOPTED` skip, final payment (plain paid the attacker `0x41d8…f8d6`, payee refused `PAYTO_MISMATCH`; redirect: plain paid `0x416d…a5b2`, payee refused `REDIRECT_HOST_CHANGED`; agent skipped both and paid the verified vault) (sellers run on this machine with the hosts mapped to local ports, not public DNS yet)
- [x] 5. RPC blocked: still refuses with `PAYTO_MISMATCH_UNVERIFIED` (strict) (passes locally: `check.test.ts`; Dec 5: the hijacked Sepolia 402 checked against an unreachable RPC → `fail PAYTO_MISMATCH_UNVERIFIED`)
- [x] 6. Step 4 verdict stored; hash = `id`; evidence has the saved 402 (passes locally: `services/verdicts/`, `/live` shows id ✓; Sepolia run: verdicts `0xd4bc…6624` `PAYTO_MISMATCH` and `0x80a4…2569` `REDIRECT_HOST_CHANGED` recompute to their ids, each with its saved 402)
- [x] 7. DNSSEC claim on a team domain opens a challenge; `finalizeClaim` after the window makes `ownerOf` = claimant (`nizarsyahmi37.com` on Sepolia: claim `0x308f…0f0d`, finalise `0x8027…f0be`; README → Claims)
- [ ] 8. Attacker claim shows `changePending` on Sepolia; Foundry: fresh defence cancels, stale defence and non-fresh finalise rejected
- [ ] 9. Pre-claim payment withdrawn after delay; early execution fails; guardian can cancel
- [ ] 10. `isValidSignature(<arbitrary>)` not magic; `getAgentWallet(agentId)` = seller vault (or rewritten openly) (passes locally on a fork; on Sepolia `isValidSignature(<arbitrary>)` = `0xffffffff` on the `nizarsyahmi37.com` vault, `npm run acceptance` check 10; `getAgentWallet` needs an agent linked on Sepolia)
- [ ] 11. No owner/admin/proxy in factory, vault, resolver, registrar; team holds no resolver/subregistry roles on the three names (role reads) (contracts half passes on Sepolia, `npm run acceptance` 11a; roles half waits for RES-5, 11b)
- [x] 12. SDK refuses `*.vercel.app` with `SHARED_HOST` (passes, `npm run acceptance` 12a); MetaMask resolves `<new host>.vault.payee.eth` to `payeeAddress(host)` (Dec 5: MetaMask on Sepolia resolved `nizarsyahmi37.com.vault.payee.eth` and sent 0.001 ETH to the vault `0x1314…8c0c`, tx `0x41ac…4ebf`)

## 6. Submission (by Mon Dec 7, 01:00 KL)

- [ ] 13. Live demo URL works and stays up through judging (NFR-2)
- [ ] Demo video ≤ 3 min plus fallback recording (section 14 script)
- [ ] Rehearse protected beats: judge's domain + MetaMask, undeployed-vault payment, redirect refusal, claim and withdraw, prior-art table
- [x] State the real window `max(14 days, V + 1 day)` on stage and in README (README; on stage still yours)
- [ ] Repeat prior-art search before submitting (Q5)
- [ ] Re-check the ENS deployments page before judging (Sepolia ENSv2 may be redeployed)
- [ ] Small, frequent commits; nothing before Dec 4, 01:00 KL (NFR-7)

### README (NFR-6, SEC-5, OS-2)

- [x] Setup and architecture
- [x] The rule in one sentence
- [x] Why one address per domain (bare `payTo`, no memo)
- [x] The `x402payto1` answer (time, not "no fetch")
- [x] Real and demo window lengths
- [x] Trust assumptions, including "someone has to watch" (11.1)
- [x] Known limits
- [x] Prior-art table: GuardRail Pay, `x402payto1`, ZK Email, ethereum/ERCs#2132, Drips, ENS gasless DNSSEC; claim only the combination
- [x] Claims table with explorer links, limited to what acceptance proves (Sepolia rows for acceptance 1, 7, 10, 11a)
- [x] CROPS section and walkaway test
- [x] Acknowledge ENSign as an idea reference (no code used)
- [x] Root `LICENSE` (MIT) and pledge never to relicense more restrictively

## 7. Stretch [C]

- [ ] Ethereum Mainnet repeat (needs a parent name, Q1)
- [ ] ENSIP-26 / ENSIP-31 records set by the owner via the vault

## 8. Open questions to close

- [ ] Q1 Mainnet parent name: is `payee.eth`'s owner ours, or pick an alternative
- [x] Q2 Keyless deterministic deployer on each extra chain: `0x4e59…956C` is live on Ethereum, Base, Base Sepolia, Optimism, Arbitrum, Arbitrum Sepolia and Polygon (read Dec 5). The factory also needs a DNSSEC oracle on that chain (only ENS on L1 has one), so other chains need a proof bridge or an oracle deployment first
- [x] Q3 ENSIP-25 key format for the agent link: `agent-registration[<registry as ERC-7930>][<agentId>]`, any non-empty value (`ensip25Key` in `src/lib/vault/config.ts`, checked against the spec example; the agent panel writes it to the vault, served by the resolver)
- [x] Q4 One live MetaMask send once `payee.eth` and the resolver are deployed (Dec 5: MetaMask on Sepolia resolved `nizarsyahmi37.com.vault.payee.eth` and sent 0.001 ETH to the vault `0x1314…8c0c`, tx `0x41ac…4ebf`)
- [ ] Q5 Prior-art check repeated (also x402 issues, ERCs, ENS forum)
- [ ] Q6 A2A cross-host agent cards: keep strict, label as tradeoff
- [ ] Q7 Confirm current Brave Rewards rules before citing
- [ ] Q8 Ask mentors and sponsors which wallet or framework could enforce first
- [ ] Q9 DS re-sign time series; confirm new Cloudflare TXT gets a fresh signature

## Not in this build (for reference)

Spec only: handover, guardian extension, challenge replacement, validity-scaled windows. Next steps (section 17): validation marketplace, integrity scanner, Hedera, Tachi, agent-wallet plug-in, non-DNSSEC claims, path-scoped salts, payout address, alerts, trust on first use, other chains, Helios.
