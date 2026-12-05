# Payee + Bloxchain: Product Requirements Document

|                                |                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Status                         | v1.2-bloxchain, Dec 6, 2026. Extends v1.1 (Dec 5, in this file's git history) with governed payments on Bloxchain for the ParticleCS prize. Everything from v1.1 still holds; additions are marked **[Bloxchain]** |
| Event                          | ETHGlobal Agentic Markets, Dec 3–10, 2026, From Scratch track (hacking Dec 4, 01:00 to Dec 7, 01:00 KL time)       |
| Source of truth for background | [IDEA.md](IDEA.md): prize details, prior art, research, references. This PRD says what to build; IDEA.md says why. |
| Confidentiality                | Internal to the team until submission                                                                              |

---

## 1. Summary

AI agents pay for services over x402: the seller's server answers `402 Payment Required` with a `payTo` address, and the agent pays it. If an attacker takes over the seller's domain or server, they swap `payTo` for their own address. Nothing in x402 ties `payTo` to the seller, and the standard x402 client even pays whoever answers after a cross-host redirect (verified, section 11a). Existing defences either look the address up somewhere and compare (x402 Doctor, vet402, the `x402payto1` DNS draft) or bind it to an agent identity through a signed wallet or delegation binding (the draft payee-verification ERC, ethereum/ERCs#2132).

**Payee makes the domain the payee.** For any host, `payeeAddress(host, version) = CREATE2(factory, keccak256(host), vault init code for that version)`. The address is computed from the domain the agent chose, so there is no published address for an attacker to replace. Honest payments need zero lookups: the buyer computes the address locally and pays only if `payTo` equals it. Telling a hijack from a seller who hasn't adopted takes one public read the website can't forge, or none if the agent refuses non-adopters; what blocks a swap is the buyer's policy, not the server. The address exists for every domain before its owner does anything; money sent there waits in a vault until the owner claims it with an on-chain DNSSEC proof, and after that ownership changes only through a public challenge window of at least 14 days. ENS resolves `<host>.vault.payee.eth` to the same address for every domain through one wildcard resolver.

The parts (CREATE2, counterfactual addresses, wildcard resolvers, DNSSEC proofs, time-locks) are not new; the combination is (IDEA.md section 4). Closest relatives: ZK Email (identity → claimable address), Drips (funds wait for a repo's owner), ENS Verifiable Factory.

**Why one address per domain:** an x402 `payTo` is a bare address and the EIP-3009 transfer carries no memo, so one shared escrow can't tell which domain a payment was for. Computing a per-domain address with nothing stored gives both the offline check and payment before the domain joins.

**Why not a DNS payout record (`x402payto1`):** with a DNS record, a hijack pays out instantly. With a claimed Payee vault, a hijack has to last weeks, in public, and the owner can contest it. (First claims have no defender, and a long enough hijack still wins.)

**[Bloxchain] Governed payments.** The core check runs in the buyer's own code (`payeeFetch()`), so a fooled or compromised agent can skip it. With Bloxchain, the rule is also enforced **on-chain**, and authority is split across several actors and two governed Accounts:

- **The buyer's Bloxchain Account** holds the agent's spending money. The agent's narrow role may only call `PayeeRouter.payHost`, which pays `payeeAddress(host)` and nothing else, within a per-payment limit. Larger payments, budget raises and limit changes wait behind the Account's time-lock for a human to approve or cancel. The agent never holds the Owner or Broadcaster key.
- **The seller's treasury Account** claims and owns the seller's Payee vault; payouts wait for review.

Bloxchain's guard checks which contract and function are called, but not the recipient: its docs say whitelisting a token's `transfer` "permits any amount to any recipient the call names". Payee supplies the recipient rule. **Bloxchain decides who may do what; Payee decides where the money may go.** Details: sections 7.6, 7.7, 8.8.

**Opening line:** "Your domain already has an address." **Closing line:** others check whether `payTo` was swapped; with Payee, there's no published address for an attacker to replace.

---

## 2. Goals and non-goals

### Goals

1. A buyer agent never pays a hijacker for a seller that uses Payee. Honest payments need no network access; a mismatch needs at most one public read.
2. Every domain has a payment address on day one, with no signup; its owner can claim the funds later with a DNSSEC proof.
3. `<host>.vault.payee.eth` resolves for every domain, so any wallet or agent that supports ENSv2 (the MetaMask extension does today) can find and pay it.
4. The rule is one sentence that anyone can implement without Payee code.
5. Every refusal is data with evidence that anyone can re-check.
6. The demo buyer is visibly an agent: a budget, a choice among sellers, refusals in its own trace. The deterministic check decides pass or fail, never an LLM.
7. Win: ENS ($5k) and ETHGlobal Finalist. **[Bloxchain]** Also ParticleCS Best Governed Agentic App ($1,750).
8. Align with the Ethereum Foundation's CROPS properties and pass the walkaway test (section 11a).
9. **[Bloxchain]** Agent payments governed on-chain: the agent can pay only the host's derived address, within limits it cannot change; sensitive actions wait for human review. At least one allowed and one rejected action are enforced on-chain and shown with Etherscan links.

### Non-goals (for the hackathon)

- Protecting sellers who don't use their derived address as `payTo` (their mismatches read as `NOT_ADOPTED`).
- Claims for domains without DNSSEC (next step).
- Custody, fiat, refunds or disputes.
- The validation marketplace, integrity scanner, Tachi, agent-wallet plug-in (section 17, next steps).
- Hedera (all prizes), Uniswap. (ParticleCS is now in scope through Bloxchain: sections 7.6, 7.7, 8.8.)
- **[Bloxchain]** Forking, patching or extending Bloxchain contracts (optional for the prize, not needed); giving the agent the Owner, Broadcaster or Recovery role; Bloxchain on networks other than Sepolia.
- Hosts on shared platforms (private Public Suffix List entries).
- Handover, guardian extension, challenge replacement and validity-scaled windows (specified in 7.1, not built).
- Making x402 payments private (they stay public transfers; Payee adds no new exposure).
- Payments with no host or no recipient address: local (stdio) MCP servers, and network-settled schemes whose `payTo` is a role constant such as `"merchant"`.
- Telling whether the buyer chose the right host (lookalike domains): Payee binds payment to the host chosen; choosing it is discovery's job.

---

## 3. Users

| User                                                   | What they want                                                                                                                        | What they touch                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Buyer agent developer**                              | Their agent never pays the wrong address; one-line integration                                                                        | `payeeFetch()`, `@payee/verify`                               |
| **Agent wallets (services that sign for many agents)** | Refuse hijacked payments for every agent they sign for. With the agent itself, the only place the rule can be enforced (section 11.2) | `@payee/verify`                                               |
| **Seller (x402 API provider)**                         | Buyers can trust their address; get paid; no hosting                                                                                  | Claim app, vault, ERC-8004 link                               |
| **Domain owner who hasn't joined**                     | Collect money already sent to their domain                                                                                            | Claim app                                                     |
| **People, and agents without a domain**                | A unique, readable wallet name that refuses hijacked payments                                                                         | `<name>.wallet.payee.eth` (section 7.3a)                      |
| **Wallets and ENS apps**                               | Show where a domain is paid                                                                                                           | `<host>.vault.payee.eth`                                      |
| **Contracts (escrow, marketplaces)**                   | Check a payee on-chain                                                                                                                | `PayeeVerifier`                                               |
| **[Bloxchain] Agent owner (human reviewer)**           | Let an agent pay on its own within limits; review and approve or cancel anything larger                                               | Buyer Bloxchain Account, `/governance`                        |
| **[Bloxchain] Seller treasury**                        | Vault payouts reviewed before they settle                                                                                             | Seller Bloxchain Account, `/governance`                       |
| **Hackathon judges**                                   | Verify every claim quickly                                                                                                            | Live demo URL, README claims table with explorer links, video |

---

## 4. User journeys

### J1. Anyone looks up a domain's address

1. User types `api.weather.xyz` into the app, or resolves `api.weather.xyz.vault.payee.eth` in any ENS client.
2. The app shows the address (computed in the browser), its balance, its status (unclaimed / claimed / change pending), and the ENS name. No transaction.

### J2. Seller adopts and claims

1. Seller sets `payTo` in their x402 responses to `payeeAddress("api.weather.xyz")`. They can do this before claiming; funds accumulate safely.
2. Seller enables DNSSEC (if not already) and publishes TXT `_payee.api.weather.xyz` = `payee=<seller address>`.
3. The claim app builds the DNSSEC proof in the browser (`@ensdomains/dnsprovejs` over DNS-over-HTTPS) and the seller's wallet calls `claim(host, proof, guardian)`.
4. After the first-claim delay, anyone calls `finalizeClaim(host)`: the vault is deployed (if not already) and the owner and guardian are recorded.
5. Optional: link an ERC-8004 agent (`agentWallet` = vault, section 7.3) and set the ENSIP-25 link.

### J3. Buyer agent pays safely

1. Agent calls `payeeFetch("https://api.weather.xyz/forecast")`.
2. Server answers 402. The check (section 6) runs before any signature is created, using the host of the URL the agent asked for (not the URL after redirects, not the server's `resource.url`).
3. Pass: the agent signs and pays the matching `accepts` entry. Fail: no signature; `PayeeRefusal { reason, verdict }` is thrown, and an agent records the reason in its trace and moves to its next seller (DEMO-8).
4. Same flow over A2A (payment request in task metadata; host = the agent endpoint the buyer sends to) and remote MCP (payment request in the tool result; host = the configured server URL).

### J4. Hijack attempt

1. Attacker takes over the seller's DNS or server and serves a 402 with their own `payTo`.
2. Buyer's base check: `payTo ≠ payeeAddress(host)`. The status read shows the host is claimed → `PAYTO_MISMATCH`, refused, evidence stored.
3. If the attacker also submits a claim with a DNSSEC proof from the hijacked DNS, it opens a challenge window of at least 14 days (FAC-6), shows as pending in the app and event stream, and fails if the owner submits a fresher proof once DNS is restored, or if the attacker no longer controls DNS at the window's end.

### J5. Paid before joining

1. A buyer pays `payeeAddress("newsite.xyz")` before its owner has heard of Payee.
2. Later the owner runs J2 and withdraws (time-locked, guardian veto).

J5 is the pitch's second moment, not its spine. Unrequested payments to domains that never signed up (e.g. pay-per-crawl) are a second product (section 17).

### J6. A person or a domainless agent gets a wallet

1. They choose a name, e.g. `alice`. The app shows whether `alice.wallet.payee.eth` is free and suggests others if not.
2. They register it (WAL-1); the name points to their wallet. If someone registered it first, the transaction reverts.
3. Their wallet checks every `payTo` against the derived vault of the host it pays (WAL-6).
4. A domainless agent that earns money sends it to its owner directly. An owner who wants to withdraw from a vault needs a domain (section 7.3a).

### J7. [Bloxchain] Governed agent pays

1. The owner mints a Bloxchain Account through the official factory, gives the agent's key the `PAYEE_AGENT` role (may call `PayeeRouter.payHost` only), funds it with USDC and sets the budget (USDC allowance to the router) and routine limit on the time-locked path.
2. The agent gets a 402, runs `payeeFetch()`'s check, signs a meta-transaction for `payHost(host, payTo, USDC, amount, requestId)`; the broadcaster submits it. The router pays `payeeAddress(host)`; the seller verifies the `Paid` event and serves.
3. A direct `USDC.transfer` by the agent is rejected by Bloxchain; a `payTo` that isn't the host's vault is rejected by the router; a payment above the routine limit is rejected, and the agent can request it through `payHostHeld`, which waits for the owner to approve or cancel.

### J8. [Bloxchain] Seller treasury owns the vault

1. The seller mints a treasury Account and publishes TXT `_payee.<host>` = `payee=<treasury Account>`.
2. The treasury claims the vault with a governed call to `PayeeFactory.claim`; after finalising, `ownerOf(host)` is the treasury.
3. Payouts from the vault are requested through the Account and wait for review (the Account's time-lock) on top of the vault's own delay and guardian.

---

## 5. Scope and phases

| Phase  | Chain                                         | Purpose           | Gate                                                    |
| ------ | --------------------------------------------- | ----------------- | ------------------------------------------------------- |
| **P1** | Ethereum Sepolia (optional repeat on Mainnet) | The whole product | Acceptance 1–12 (section 13) by **Sat Dec 5, 12:00 KL** |
| **P1b** [Bloxchain] | Ethereum Sepolia | Governed payments (ParticleCS) | Acceptance B1–B9 (section 13) before submission; core P1 items keep priority |

Hedera is out of scope: the check is free and offline, so a profitable-agent story would be bolted on. The time goes to the core demo.

**Cut order if time runs short:** `PayeeVerifier` first, then resolver text records, then the live page, then the live challenge UX (Foundry tests with recorded proofs and a warped clock are enough). The ERC-8004 link is time-boxed to 3 hours; if it slips, acceptance criterion 10 and demo beat 6 are rewritten openly, not left unmet.

### Priority (MoSCoW)

| Priority               | Item                                                                                                                                               | Phase |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Must                   | `PayeeFactory`: `addressOf(host, version)`, DNSSEC claim, **minimal** challenge (one per host, fixed demo window, DS-freshness defence, finalise)  | P1    |
| Must                   | `PayeeVault`: time-locked withdrawals, restricted ERC-1271                                                                                         | P1    |
| Must                   | `PayeeResolver`: wildcard resolution of `<host>.vault.payee.eth`, roles given up                                                                   | P1    |
| Must                   | `@payee/verify` (`payeeAddress`, check, verdict) and `payeeFetch()`                                                                                | P1    |
| Must                   | Claim app (lookup, proof in browser, claim, withdraw)                                                                                              | P1    |
| Must                   | Self-hosted x402 facilitator on Sepolia                                                                                                            | P1    |
| Must                   | Demo sellers, attacker server, plain buyer and agent buyer (DEMO-1–3, 8)                                                                           | P1    |
| Must                   | Agent buyer: budget, three sellers, trace of refusals and seller switches (DEMO-8)                                                                 | P1    |
| Must (time-boxed, 3 h) | ERC-8004 link for the demo seller (`setAgentWallet` to the vault)                                                                                  | P1    |
| Must                   | CROPS: immutable contracts, no admin, offline check, MIT (section 11a)                                                                             | P1    |
| Must                   | Live demo URL and README claims table                                                                                                              | All   |
| Must                   | README: why one address per domain, the `x402payto1` answer, real and demo window lengths, prior-art table claiming only the combination (NFR-6)   | All   |
| Must                   | Redirect beat rehearsed with a fallback video (DEMO-7); hijack rehearsal: low DNS TTL, buyer resolver we control, valid TLS on the attacker server | P1    |
| Must                   | Report the redirect behaviour privately to the x402 maintainers before the public demo (SPEC-3)                                                    | P1    |
| Must                   | Demo beat with an unmodified ENS-aware wallet paying `<host>.vault.payee.eth`                                                                      | P1    |
| Should                 | Wallet names: `<name>.wallet.payee.eth`, unique, first come first served (section 7.3a); landing page has the layout only                          | P1    |
| Should (cut first)     | `PayeeVerifier` view contract                                                                                                                      | P1    |
| Should                 | Resolver text records (`payee.status`, `url`, ENSIP-25 link)                                                                                       | P1    |
| Should                 | Live page of challenges, defences and refusals from the event stream                                                                               | P1    |
| Should                 | Spec of the rule in the repo; comments on x402 #4320 and wg-domain-discovery #17                                                                   | P1    |
| Could                  | Ethereum Mainnet repeat (ENS bonus)                                                                                                                | P1    |
| Could                  | ENSIP-26 / ENSIP-31 records set by the owner via the vault                                                                                         | P1    |
| Must [Bloxchain]       | `PayeeRouter` (`payHost`, `payHostHeld`, `setRoutineLimit`), deployed and verified                                                                 | P1b   |
| Must [Bloxchain]       | Buyer Bloxchain Account minted through the official factory; `PAYEE_AGENT` role; guards allow only the router; budget and limit on the time-locked path | P1b   |
| Must [Bloxchain]       | Agent Bloxchain mode, broadcaster, `payee-onchain` scheme in seller and facilitator                                                                | P1b   |
| Must [Bloxchain]       | Flows A1, R1, R2, R3, H1 on Sepolia (section 14.1); root `FEEDBACK.md`; feedback form; 2–4 minute video                                            | P1b   |
| Should [Bloxchain]     | Seller treasury Account owning a claimed vault (J8); flows H2, H3, R4, S1; `/governance` review console                                            | P1b   |
| Could [Bloxchain]      | Account address shown before mint (`predictClone`); a second buyer Account                                                                         | P1b   |
| Won't (spec only)      | Handover, guardian extension, challenge replacement, validity-scaled windows (FAC-6, 9, 9a)                                                        | —     |
| Won't (next steps)     | Hedera, validation marketplace, integrity scanner, Tachi, agent-wallet plug-in, non-DNSSEC claims, path-scoped salts                               | —     |
| Won't [Bloxchain]      | Forking or extending Bloxchain; agent-held Owner/Broadcaster keys; Bloxchain on other networks                                                     | —     |

---

## 6. The Payee check (core algorithm)

Deterministic; no LLM is involved in pass or fail.

### 6.1 Inputs

- `requestUrl`: the URL the buyer asked for, **before** any redirect. The host comes **only** from here, never from `paymentRequired.resource.url` (server-supplied). Per transport: HTTP = the request URL; A2A = the JSON-RPC endpoint the buyer sends messages to; MCP = the configured remote server URL.
- `paymentRequired`: the parsed x402 payment request (v2: base64 `PAYMENT-REQUIRED` header; v1: response body; A2A: `x402.payment.required` task metadata; MCP: `structuredContent` of the tool result).
- `finalUrl` (HTTP only): the URL that actually answered, after redirects.
- `policy`: `level` (`offline` | `status`, default `status`), `mode` (`strict` | `warn`, default `strict`), allowed networks and assets, per-call and per-period caps.
- Optional `agentRef` (`agentRegistry` + `agentId`).

### 6.2 Steps

| #   | Step                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Fails with                                                          |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 1   | **Host.** Normalise the host of `requestUrl` (section 6.4). If `finalUrl`'s host differs (a cross-host redirect), or an A2A agent card names an endpoint on a different host from the card's, refuse. If there is no host (stdio MCP server), refuse in `strict`. If the host is under a **private** Public Suffix List entry (`*.vercel.app`, `*.workers.dev`, `*.github.io`, …), refuse: the platform controls its DNS and could claim every tenant's vault. | `REDIRECT_HOST_CHANGED`, `NO_HOST`, `SHARED_HOST`                   |
| 2   | **Derive.** `expected = payeeAddress(host, v)` for each vault version `v` in the buyer's accepted set (v1 only at the hackathon), computed locally.                                                                                                                                                                                                                                                                                                            | —                                                                   |
| 3   | **Agent (if `agentRef` given).** The agent's registration file names a web endpoint on `host`, and `getAgentWallet(agentId) == expected`.                                                                                                                                                                                                                                                                                                                      | `AGENT_HOST_MISMATCH`, `AGENT_WALLET_MISMATCH`                      |
| 4   | **Match.** Keep `accepts` entries with `payTo == expected` on a network where the factory is deployed and with an allowed asset. An entry whose `payTo` is not an address (e.g. `"merchant"`) never matches.                                                                                                                                                                                                                                                   | (go to step 5 if none) `NETWORK_NOT_SUPPORTED`, `ASSET_NOT_ALLOWED` |
| 5   | **Mismatch, explain.** If no entry matched: with `level = status`, read `status(hostHash)`. Claimed → `PAYTO_MISMATCH`. Unclaimed → `NOT_ADOPTED` (refuse in `strict`; in `warn`, return it and let the caller decide). With `level = offline` → `PAYTO_MISMATCH_UNVERIFIED` (refuse in `strict`).                                                                                                                                                             | as listed                                                           |
| 6   | **Pending change (status level).** If an owner change is pending, return warning `OWNER_CHANGE_PENDING` (payment still allowed: funds land in the vault, which the owner and guardian control during the window).                                                                                                                                                                                                                                              | warning only                                                        |
| 7   | **Policy limits.** Amount within caps.                                                                                                                                                                                                                                                                                                                                                                                                                         | `AMOUNT_OVER_LIMIT`                                                 |
| 8   | **Pass.** Return the chosen entry and the verdict.                                                                                                                                                                                                                                                                                                                                                                                                             | —                                                                   |

Rules:

- **Fail closed:** in `status` level, a chain read that errors or times out is `CHAIN_UNREACHABLE`, a refusal in `strict`.
- Status reads are pinned to one block, recorded in the verdict.
- Address comparison is on checksummed EVM addresses.
- A refusal produces no signature at all.
- The server can return any `payTo` it likes; the protection is the buyer's refusal of a non-matching one.
- The check runs where the payment is **signed** (the agent or its wallet). A facilitator can't enforce it against a hijack: the attacker runs the server, picks its own facilitator, and anyone holding a signed EIP-3009 transfer can submit it on-chain.
- Wording: `NOT_ADOPTED` means "this seller isn't using Payee", never "fraud". Traces, logs and the demo say so.
- Not built, not pitched: buyers remembering hosts seen to adopt (trust on first use) would make the mismatch case offline after the first payment. Mention only if asked.

### 6.3 Output: verdict file

```json
{
  "version": "payee-verdict/2",
  "id": "0x…",
  "checkedAt": "2026-12-05T03:12:44Z",
  "host": "api.weather.xyz",
  "expected": "0xVault…",
  "result": "fail",
  "reason": "PAYTO_MISMATCH",
  "steps": [
    {
      "kind": "compute",
      "path": "payeeAddress(api.weather.xyz)",
      "read": "0xVault…",
      "holds": true
    },
    {
      "kind": "http",
      "path": "GET https://api.weather.xyz/forecast",
      "field": "accepts[0].payTo",
      "expect": { "equals": "0xVault…" },
      "read": "0xAttacker…",
      "holds": false,
      "evidence": ["evidence/402-response.json"]
    },
    {
      "kind": "chain",
      "chain": "eip155:11155111",
      "block": 7712345,
      "path": "PayeeFactory.status(hostHash)",
      "read": "claimed",
      "holds": true
    }
  ],
  "evidence": ["evidence/402-response.json"],
  "findingId": "0x…"
}
```

- `id` = `keccak256` of the canonical JSON; `findingId` = `keccak256(host, reason, observed payTo)`, stable across repeats (hedera-harness pattern).
- Evidence is saved before a refusal is reported or alerted. Verdicts are never re-rolled.
- Verdicts contain no buyer identity.

### 6.4 Host normalisation

Lowercase; IDNA to punycode (`xn--`); strip scheme, port, path, query, userinfo and trailing dot; reject IP addresses and wildcards. `hostHash = keccak256(bytes(normalisedHost))`. Subdomains are distinct (`api.weather.xyz` ≠ `weather.xyz`). The TypeScript and Solidity implementations must agree on a shared test vector file.

### 6.5 Reason codes

`OK`, `REDIRECT_HOST_CHANGED`, `NO_HOST`, `SHARED_HOST`, `AGENT_HOST_MISMATCH`, `AGENT_WALLET_MISMATCH`, `NETWORK_NOT_SUPPORTED`, `ASSET_NOT_ALLOWED`, `PAYTO_MISMATCH`, `PAYTO_MISMATCH_UNVERIFIED`, `NOT_ADOPTED`, `AMOUNT_OVER_LIMIT`, `CHAIN_UNREACHABLE`. Warning only: `OWNER_CHANGE_PENDING`.

### 6.6 [Bloxchain] The `payee-onchain` scheme

A Bloxchain Account can't produce an x402 `exact` (EIP-3009) signature itself: owner signatures are ECDSA only and the Account has no ERC-1271 signing. Governed payments therefore settle on-chain through `PayeeRouter`, under a scheme named for what it is.

- Seller `accepts` entry: `scheme: "payee-onchain"`, `network: "eip155:11155111"`, `asset` = Sepolia USDC, `payTo = payeeAddress(host)`, `amount`, `extra.requestId` (fresh nonce), `extra.router` (`PayeeRouter` address). Sellers keep their `exact` entry for ordinary buyers.
- The check (6.2) applies unchanged: `payTo` must equal `payeeAddress(host)`; the scheme name doesn't matter to it. Tests prove `payee-onchain` entries are matched and refused exactly like `exact`.
- Buyer: after the governed `payHost` call completes, retry with the transaction hash in `PAYMENT-SIGNATURE`.
- Seller (through the facilitator's `payee-onchain` scheme): verify a `Paid` event from the known router with its `requestId`, its vault as recipient and enough amount; accept each `requestId` once; settle is a no-op (the payment already happened).

---

## 7. Functional requirements: contracts

Solidity, Foundry, Solady. Deployed and verified on Sepolia in P1. All contracts are immutable: no proxy, no owner, no pause.

### 7.1 `PayeeFactory`

| ID     | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------- | ------------------------------------------- |
| FAC-1  | `addressOf(string host)` and `addressOfHash(bytes32 hostHash)`: CREATE2 address with salt `hostHash` and the init code of a minimal clone of this factory's `PayeeVault` implementation. **Versioned:** each vault version has its own factory/implementation, so the address is `f(host, version)`; a v2 never breaks v1 addresses, and buyers accept a set of versions.                                                                                                                                                                                                                                                                                                                                                            |
| FAC-2  | `deploy(bytes32 hostHash)`: deploys the vault at `addressOfHash` and initialises it with `hostHash` in the same transaction; idempotent; callable by anyone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| FAC-3  | Deployed through a keyless deterministic deployer so the factory (and so every derived address) is the same on every chain it is deployed to. **Claims are per chain:** owning a host's vault on Sepolia says nothing about the same address elsewhere.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| FAC-4  | `claim(bytes host, bytes proof, address guardian)`. The proof is a DNSSEC RRset chain for TXT `_payee.<host>`; the factory calls the ENS DNSSEC oracle's view `verifyRRSet(proof)` (Sepolia `0xe634932ea96ee07a3461c6c78968928a56bd39ec`, mainnet `0x668ad4467129d49ecbe6274d95197797c0e262aa`), parses the TXT for `payee=<address>`, and requires that address to equal `msg.sender`. Algorithms 8 and 13 (not 15). Gas about 0.8M.                                                                                                                                                                                                                                                                                                |
| FAC-5  | **Built.** **Proof freshness:** `freshness(proof)` = (inception of the TLD's signature on the domain's DS record, then inception of the TXT signature as a tie-break), parsed from the proof's `RRSetWithSignature` steps. The TLD part can't be forged by the domain owner or by a hijacker holding the domain's keys. `V` = that DS signature's validity (expiration − inception), also read from the proof; every signature must be unexpired (oracle rule). Measured Dec 4: TLDs re-sign DS records anywhere from hours to weeks apart (section 11a), so there is no fixed age limit; `V` sets the tolerance per proof.                                                                                                          |
| FAC-6  | **Built in minimal form:** one challenge per host, fixed `WINDOW` (constructor parameter; short in the demo), no replacement. **Full spec:** a valid proof naming address `X ≠ ownerOf(host)` (or any `X` for an unclaimed host) opens a challenge `{X, guardian, start = now, startFreshness, end = now + WINDOW}` `WINDOW = max(14 days, V + 1 day)` (V from the opening proof; e.g. `.com` 8 days → 14 days, `.xyz` 30 days → 31 days, `.uk` 35 days → 36 days; demo: short, constructor parameter). Only one challenge per host at a time; a proof that is fresher, for a different address, replaces it and restarts the window. **First claims** (no owner yet) can't be defended, only replaced by a fresher competing proof. |
| FAC-7  | **Built.** **Defence:** `defend(host, proof)`, callable by anyone: a proof naming the current owner with `freshness > startFreshness` cancels the challenge. Not available for unclaimed hosts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| FAC-8  | **Built** (with the fixed window). **Finalise:** `finalizeClaim(host, proof)`, callable by anyone after `end`: requires a second proof naming `X` whose DS signature was made after `end − V` (always possible, since the TLD must re-sign before the old signature expires), and therefore after the challenge started. It records owner `X` and the challenger's guardian, deploys the vault if needed, and cancels the old owner's pending withdrawals.                                                                                                                                                                                                                                                                           |
| FAC-9  | **Spec only.** **Guardian:** the current guardian can `extend(host)` once per challenge, by up to 30 days; it cannot cancel. `setGuardian` is owner only and itself goes through `WINDOW`, so a stolen owner key can't swap the guardian quickly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| FAC-9a | **Spec only.** **Cooperative handover:** `handOver(host, newOwner, newGuardian)`: current owner only; takes effect after `WITHDRAW_DELAY`; the guardian can veto it (protects against a stolen owner key).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| FAC-10 | Views: `ownerOf(hostHash)`, `guardianOf(hostHash)`, `status(hostHash)` returning `unclaimed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | claimPending | claimed | changePending`with the challenger and`end`. |
| FAC-11 | Typed events for every challenge, replacement, defence, extension, finalisation, handover and guardian change (feed the event stream, section 8.6).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### 7.2 `PayeeVault`

| ID    | Requirement                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VLT-1 | Receives ETH and ERC-20 (USDC) at its derived address, before and after deployment.                                                                                                                                                                                                                                                                                                                         |
| VLT-2 | `requestWithdraw(token, to, amount)`: only `factory.ownerOf(hostHash)`, read live. `executeAt = now + WITHDRAW_DELAY` (production 24 h, demo 60 s).                                                                                                                                                                                                                                                         |
| VLT-3 | `cancelWithdraw(id)`: owner or guardian. `executeWithdraw(id)`: anyone after the delay. Pending withdrawals are cancelled automatically if the owner changes.                                                                                                                                                                                                                                               |
| VLT-4 | **Restricted ERC-1271:** `approveAgentWallet(registry, agentId, deadline)`, owner only, computes the ERC-8004 `AgentWalletSet(agentId, newWallet=this, owner, deadline)` digest using the registry's EIP-712 domain (`"ERC8004IdentityRegistry"`, version `"1"`, chain ID, registry address) and stores it. `isValidSignature(digest, sig)` returns `0x1626ba7e` only for stored digests and ignores `sig`. |
| VLT-5 | Optional records for the resolver: `setText(key, value)` (owner only, not time-locked), used for ENSIP-25/26/31 records (Could).                                                                                                                                                                                                                                                                            |
| VLT-6 | No other function moves funds. No admin. Events for every request, cancel and execution.                                                                                                                                                                                                                                                                                                                    |
| VLT-7 | Anyone can send anything to any vault. Funds in a vault whose host is never claimed stay there forever; unwanted or tainted funds sent to a vault are the owner's choice to claim or leave.                                                                                                                                                                                                                 |

**`setAgentWallet` sequence (ERC-8004, from source, `ref/erc8004` commit `b9e466c`):**

1. Owner calls `vault.approveAgentWallet(identityRegistry, agentId, deadline)` with `deadline ≤ now + 5 min`.
2. Agent NFT owner calls `IdentityRegistry.setAgentWallet(agentId, vault, deadline, 0x)`.
3. Registry tries ECDSA (fails), then `vault.isValidSignature(digest, 0x)` → magic value → `agentWallet = vault`.

The claim app batches both within the 5-minute window.

### 7.3 `PayeeResolver` (ENS wildcard)

| ID    | Requirement                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| RES-1 | Implements ENSIP-10 `resolve(bytes name, bytes data)` and is set as the resolver of `vault.payee.eth`. For `<host>.vault.payee.eth` it strips the `vault.payee.eth` suffix from the DNS-encoded name and treats the remaining labels as the host.                                                                                                                                                         |
| RES-2 | `addr(node)` / `addr(node, 60)` and ENSIP-11 coin types of chains where the factory is deployed (including Sepolia's, `0x80000000                                                                                                                                                                                                                                                       | 11155111`, which wallets like Rainbow ask for) return `factory.addressOf(host)`. Computed on-chain; no storage, no off-chain lookup (no CCIP-Read). |
| RES-3 | Text: `payee.status` (from `factory.status`), `url` = `https://<host>`; for claimed hosts, the ENSIP-25 agent-registry link and any records the owner set on the vault (VLT-5).                                                                                                                                                                                                         |
| RES-4 | Accepts only ASCII labels (punycode for international names); others resolve to nothing.                                                                                                                                                                                                                                                                                                |
| RES-5 | **Roles given up after setup** (ENSv2, see section 11a): the team creates `vault.payee.eth` and `wallet.payee.eth`, sets the resolver on `vault.payee.eth` and the registrar (section 7.3a) as the subregistry of `wallet.payee.eth`, then revokes `ROLE_SET_RESOLVER`, `ROLE_SET_RESOLVER_ADMIN`, `ROLE_SET_SUBREGISTRY` and `ROLE_SET_SUBREGISTRY_ADMIN` on `payee.eth`, `vault.payee.eth` and `wallet.payee.eth`, so no one can repoint either branch or create explicit subnames that override the vault wildcard. `payee.eth` is registered for 10 years; anyone can renew it. |
| RES-6 | The check (section 6) never reads ENS. ENS is for finding and paying the address, not for trusting it. To show ENS isn't cosmetic, the demo uses an **unmodified ENS-aware wallet** to pay `<judge's domain>.vault.payee.eth` with nothing registered. ENSIP-26/31 records are a stretch goal.                                                                                                |

**Wildcard resolution is verified** on the current Sepolia ENSv2 deployment: see the verification log in section 11a. The log tested names directly under `payee.eth`; the move to `vault.payee.eth` adds one label, and multi-label names (`a.b.c.d.example.org.payee.eth`) already resolved, so the same mechanism applies. Re-run the fork test with the `vault.` branch before deploying.

### 7.3a Names: vaults and wallets

Payee names live in two separate ENS branches, so a vault name and a wallet name can never be the same name.

| Branch                    | Who                                 | How the name is made                            | Unique because                                              |
| ------------------------- | ----------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| `<host>.vault.payee.eth`  | Sellers and agents with a domain    | Derived from the host; nothing is registered    | Hosts are already globally unique (DNS); one vault per host |
| `<name>.wallet.payee.eth` | People, and agents without a domain | Chosen and registered, first come, first served | The registrar refuses a name that is already registered     |

| ID    | Requirement                                                                                                                                                                                                                                                                                                                                                       |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WAL-1 | `PayeeAccountFactory` is the source of truth for wallet names. `createAccount(label, x, y, credentialId, guardian)` deploys the wallet and records `<label>` → wallet; it reverts if the label is taken, reserved or malformed. Uniqueness is enforced here, on-chain; any availability check in an app is advisory, since two people can pass it at the same moment. ENS resolution of `<label>.wallet.payee.eth` is a wildcard resolver on `wallet.payee.eth` that reads `accountOf(label)` (same pattern as vaults). |
| WAL-2 | Labels: lowercase `a–z`, `0–9` and `-`, 3 to 32 characters, no leading or trailing hyphen, no dots (so a wallet label can never look like a host).                                                                                                                                                                                                                |
| WAL-3 | Reserved labels that can't be registered, so no one can pose as Payee: `admin`, `api`, `app`, `docs`, `help`, `payee`, `root`, `security`, `support`, `system`, `vault`, `wallet`, `www`. The list is fixed at deployment.                                                                                                                                        |
| WAL-4 | Only the owner can change the wallet a name points to. No admin can take, reassign or delete a name.                                                                                                                                                                                                                                                              |
| WAL-5 | A wallet name is not a payee. The check (section 6) derives the payee only from the host the buyer called; a `payTo` that equals someone's wallet is still `PAYTO_MISMATCH` unless it is the host's vault.                                                                                                                                                        |
| WAL-6 | The wallet is where the check runs for its holder: it signs only payments whose `payTo` matches the derived vault of the host being paid (section 11.2).                                                                                                                                                                                                          |
| WAL-7 | **Passkey wallets.** The wallet is a smart account owned by a passkey (WebAuthn, P-256, verified on-chain with Solady `WebAuthn` and the P256VERIFY precompile). Its address is `CREATE2(salt = keccak256(abi.encode(keccak256(label), x, y)))`: computed from the name and the passkey, known before deployment, and controlled only by that passkey. The passkey signs; anyone can submit, so a relayer pays gas and the user needs no ETH. No seed phrase. |
| WAL-8 | **Guardian recovery.** The passkey sets a guardian (any address, including another Payee wallet). If access is lost, the guardian proposes a new passkey; it takes effect after `recoveryDelay` (production 2 days, demo short), and the current passkey or the guardian can cancel until then. A guardian can never spend. Like vault challenges, recovery only protects an owner who is watching; the app shows a banner as soon as one starts. |

**Agents without a domain.** An agent with no domain gets a wallet name, not a vault.

- It can pay other sellers, with the check, from its wallet.
- It can send its own funds to its owner at any time. No domain is needed for that, because the agent is the one sending.
- It can't have a vault. Money in a vault is released only to an owner who proves control of the domain with DNSSEC (FAC-4), so an owner who wants to withdraw an agent's earnings from a vault needs a domain.
- To sell over x402 with Payee protection, an agent needs a host, because buyers derive the payee from the host they call.

### 7.4 `PayeeVerifier` (Should, read-only)

| ID    | Requirement                                                                                                                                      |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| VER-1 | `check(string host, address payTo) view returns (bool ok, uint8 reason)`: `OK`, `PAYTO_MISMATCH` (claimed host), `NOT_ADOPTED` (unclaimed host). |
| VER-2 | `checkAgent(address identityRegistry, uint256 agentId, string host, address payTo)`: also requires `getAgentWallet(agentId) == addressOf(host)`. |

### 7.5 ERC-8004 registries

| ID    | Requirement                                                                                                                                                                               |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ERC-1 | Use the official Sepolia Identity (`0x8004A818…BD9e`) and Reputation (`0x8004B663…8713`) registries. Record the implementation address and version tested (they are upgradeable proxies). |

### 7.6 [Bloxchain] `PayeeRouter` (ours, MIT; no owner, admin, proxy or pause)

The allowlisted target that turns Payee's rule into part of an Account's governance. General: any account or EOA can use it.

| ID    | Requirement |
| ----- | ----------- |
| RTR-1 | `payHost(string host, address payTo, address token, uint256 amount, bytes32 requestId)`: `expected = PayeeFactory.addressOf(host)`; revert `PayToMismatch(host, expected, payTo)` if `payTo != expected`; revert `OverRoutineLimit(amount, limit)` if `amount > routineLimit[msg.sender][token]`; else `token.transferFrom(msg.sender, expected, amount)` (result checked) and emit `Paid(payer, requestId, host, expected, token, amount, held=false)`. |
| RTR-2 | `payHostHeld(...)`: same arguments and recipient rule, no routine limit; emits `Paid(..., held=true)`. Allowlisted on the Account only on the time-locked path: the agent may request; only the Owner approves after the delay, or cancels. |
| RTR-3 | `setRoutineLimit(token, limit)`: keyed by `msg.sender`; allowlisted for the Account's Owner on the time-locked path only. |
| RTR-4 | `requestId` usable once per payer (`RequestReplayed`). |
| RTR-5 | Holds no funds; never pays anyone but `expected`; state is per-payer limits and used request IDs. |
| RTR-6 | Total budget = the Account's USDC allowance to the router (Owner only, time-locked path). |
| RTR-7 | Foundry tests: honest pay, mismatch, over limit, held pay, replay, insufficient allowance, token returning `false`; fork test driving a real `BasicAccount` clone from the official deployment. |
| RTR-8 | If Bloxchain can't register a schema with a `string` argument (QB3), add `payHostHash(bytes32 hostHash, …)` variants using `addressOfHash`; `@payee/verify` normalises and hashes off-chain. |

### 7.7 [Bloxchain] Governed Accounts (official contracts, unmodified)

From Bloxchain's docs: the guard checks `(target, selector)` only and "does not decode calldata"; paths are delayed release (time-locked, 1–90 days) and meta-transaction approval (skips the time-lock); agents use a narrowly permitted custom role, never Owner or Broadcaster.

| ID    | Requirement |
| ----- | ----------- |
| ACC-1 | Use the latest public `@bloxchain/contracts` and `@bloxchain/sdk` (pinned exactly) and read every Bloxchain address from `official-deployed-addresses.json`; never hard-code. A script checks code exists at each address on Sepolia. |
| ACC-2 | Mint the **buyer Account** (`BasicAccount` clone) through the official `BasicFactory` from the owner's EOA (`cloneBloxDeterministic` + `predictClone`; SDK gas-limit helper; a mint is ~16.2M gas, near Sepolia's per-tx cap). Shortest allowed time-lock for the demo, stated as such. |
| ACC-3 | Actors: Owner (human), Recovery (human), Broadcaster (relayer key on the droplet; no policy of its own), `PAYEE_AGENT` (agent key), and `PayeeRouter` as the automated on-chain check. |
| ACC-4 | Guards (Owner, `guardConfigBatchRequestAndApprove`): register schemas for `payHost`, `payHostHeld`, `setRoutineLimit` and `USDC.approve`; whitelist the router for its selectors and USDC for `approve`; **never** whitelist `USDC.transfer` or `transferFrom`. |
| ACC-5 | Roles (`roleConfigBatchRequestAndApprove`): `PAYEE_AGENT` signs and approves meta-transactions for `payHost` (QB1) and may only request `payHostHeld` (QB4); Owner approves or cancels `payHostHeld`, `setRoutineLimit` and `approve` on the time-locked path. |
| ACC-6 | Fund with Sepolia USDC; set allowance and routine limit through the time-locked path, staged at least one time-lock period before recording, with one further change left pending for the demo. |
| TRS-1 | [S] Mint the **seller treasury Account** the same way; roles Owner (seller), Operator, Broadcaster. |
| TRS-2 | [S] Whitelist `PayeeFactory.claim`, `PayeeVault.requestWithdraw`, `cancelWithdraw`, `executeWithdraw`; payouts to anywhere but the treasury itself are held for review. |
| TRS-3 | [S] The treasury claims a team domain's vault (TXT `payee=<treasury>`), finalises, and `ownerOf(host) == treasury` (QB5). |
| TRS-4 | [S] The seller's ERC-8004 agent wallet links to the same vault (VLT-4). |

---

## 8. Functional requirements: off-chain components

TypeScript, viem. Hosted on the DigitalOcean droplet (pm2) unless noted.

### 8.1 `@payee/verify` (library)

- VFY-1: `payeeAddress(host, chain?)`: pure, no network; constants are the factory address and init code hash. Must match `PayeeFactory.addressOf` on the shared test vectors (FAC-1).
- VFY-2: `check(...)`: section 6 exactly; returns a verdict object; no keys, no payments.
- VFY-3: RPC URL and addresses from config (no hard-coded values in the demo path; ENS rule).
- VFY-4: Depends on viem only.

### 8.2 `payeeFetch()` (x402 client wrapper)

- PF-1: Drop-in for the x402 fetch client. On 402, runs `check` before any signature is created.
- PF-2: Pays only the matched `accepts` entry. On refusal, throws `PayeeRefusal { reason, verdict }`.
- PF-3: Same-host redirects are followed; when the host that answers differs from the host asked for, refuses with `REDIRECT_HOST_CHANGED` before signing (step 1). Plain `wrapFetchWithPayment` follows redirects and pays whoever answers last (verified, section 11a).
- PF-4: Never calls Payee's servers; the RPC (status level only) is the user's choice.
- PF-5: Policy is the user's; Payee cannot change it remotely.
- PF-6: Implementation: wrap the **network fetch underneath** `@x402/fetch`'s `wrapFetchWithPayment` (`wrapFetchWithPayment(payeeGuard(fetch), client)`), not x402's `onPaymentRequired` hook. That hook receives `response.url`, the URL **after** redirects, so a check there passes the redirect attack. The guard decodes the v2 `PAYMENT-REQUIRED` header, refuses or rewrites it to the matching `accepts` entries, and never reads `resource.url` (server-supplied).
- PF-7: Other transports. A2A: host = the JSON-RPC endpoint the buyer sends to; an agent card whose endpoint is on another host counts as `REDIRECT_HOST_CHANGED`. MCP: host = the configured remote server URL; stdio servers have no host (`NO_HOST`, policy decides). Schemes: `exact` and `upto` name the recipient in `payTo`; `payTo: "merchant"` (network-settled batch schemes) is out of scope (`NETWORK_NOT_SUPPORTED`).

### 8.3 Claim app (Next.js)

- APP-1: Lookup: type a host → address (computed in the browser), balance, status, ENS name, explorer links.
- APP-2: Claim: shows the exact TXT record to publish; builds the DNSSEC proof in the browser with `@ensdomains/dnsprovejs` over DNS-over-HTTPS; submits `claim` from the user's wallet; shows the countdown and `finalizeClaim`.
- APP-3: Owner tools: request/cancel/execute withdrawals, defend a challenge (proof built in the browser), extend (guardian), hand over, set guardian, ERC-8004 link (section 7.2 sequence), text records (Could).
- APP-4: Everything the app does can be done directly against the contracts (documented in the README).

### 8.4 x402 facilitator

- FCL-1: Self-host raid-guild `x402-facilitator-go` (backup: Daydreams) for Sepolia; funded with Sepolia ETH.
- FCL-2: Confirm `/supported` lists `eip155:11155111` `exact` and settle one payment to an **undeployed** vault address before the demo.
- FCL-3: Mainnet (Could): Ultravioleta DAO after one tiny real payment.
- FCL-4: Fallback: the official TypeScript `x402Facilitator` with `ExactEvmScheme`, in-process in the seller (x402 "self-facilitation"). Verified on a Sepolia fork to settle to an undeployed vault (section 11a). Pin `@x402/*` to 2.33.0.

### 8.5 Demo actors

- DEMO-1: Seller servers on team-owned hosts (three for DEMO-8): x402 APIs with real responses. The Payee sellers use `payTo = payeeAddress(host)`; the main seller's host is claimed in advance.
- DEMO-2: Attacker server on a second team-owned domain; the hijack is replayed by switching the seller domain's DNS to it. **Team-owned domains only.**
- DEMO-3: Two buyers: unmodified `@x402/fetch` client and `payeeFetch()`. Buyer keys are freshly generated (public test keys carry EIP-7702 delegations on Sepolia and fail the facilitator's signature check).
- DEMO-4: An unclaimed team-owned domain that receives a payment before it is claimed live (J5).
- DEMO-5: **Rehearsal (day 1):** lower the seller domain's DNS TTL in advance; buyer agents use a DNS resolver we control so the switch takes effect at once; the attacker server has a valid TLS certificate (Caddy, automatic certificates); record a fallback video of the whole demo.
- DEMO-7: Redirect: the seller host returns a 302 to the attacker's domain. Plain buyer pays the attacker's host; `payeeFetch()` refuses `REDIRECT_HOST_CHANGED`. **This is the main on-stage refusal** (DEMO-8 seller 1): it is our finding and more reliable live than a DNS switch. The DNS switch (DEMO-2) stays in acceptance 4 and the video.
- DEMO-8: **Agent buyer.** A small agent loop with a USDC budget and a listing of three sellers on team-owned hosts, tried cheapest first: seller 1 redirects to the attacker's domain (`REDIRECT_HOST_CHANGED`); seller 2 doesn't use Payee (`NOT_ADOPTED`, shown as "seller isn't using Payee (not proof of fraud)", skipped under strict policy); seller 3 is paid at its undeployed vault. Each step is a trace line, e.g. `refused: REDIRECT_HOST_CHANGED, switching seller`, with spend against budget. An LLM may plan the task (Could), but pass or fail comes only from `check`.
- DEMO-6: The ENS-wallet beat uses the **MetaMask browser extension** on Sepolia, typing `<host>.vault.payee.eth` into the send field (Q4). Not Rainbow (reads mainnet ENS only); MetaMask Mobile unconfirmed.

### 8.6 Event stream and live page

- EVT-1: One typed event stream (data, never formatted strings): factory and vault events, verdicts, refusals.
- EVT-2: Live page: open challenges with countdowns, defences, withdrawals, refusals with links to verdicts.

### 8.7 Spec write-up (Should)

- SPEC-1: The rule (section 6), normalisation (6.4), reason codes (6.5) and verdict format (6.3) as a markdown spec in the repo, implementable without Payee code.
- SPEC-2: Comment on x402 issue #4320 and wg-domain-discovery #17 linking the spec.
- SPEC-3: Before any public demo, report `wrapFetchWithPayment`'s cross-host redirect behaviour privately to the x402 maintainers (GitHub security advisory, fork test as reproduction), not on the public issue tracker. On stage, say it was reported.

### 8.8 [Bloxchain] Governed payments components

- BLX-1: `services/demo/agent-blox.ts`, a mode of DEMO-8: same budget, sellers and trace; each trace line names the layer that decided (`check:` off-chain, `governance:` Bloxchain, `router:` Payee on-chain). Signing: `createMetaTxParams` → `generateUnsignedMetaTransactionForNew` → `signMetaTransactionWithWallet` (not viem's `signMessage`). Payments above the routine limit go out as time-locked requests.
- BLX-2: `services/demo/broadcaster.ts`: `requestAndApproveExecution` → `waitForTransactionAndAssertInner` → `readInnerOutcomes`; returns `COMPLETED` or `FAILED` with the named error. Signed payloads are bearer instruments: never in URLs or logs.
- BLX-3: Seller (`services/demo/seller.ts`) adds the `payee-onchain` entry next to `exact` (section 6.6).
- BLX-4: Facilitator (`services/demo/facilitator.ts`) registers the `payee-onchain` scheme: verify = `Paid` event check and replay guard; settle = no-op.
- BLX-5: `@payee/verify`: tests that `payee-onchain` entries are matched and refused like `exact` (no code change expected: the check ignores the scheme name).
- BLX-6: Setup scripts (`services/scripts/`): mint Accounts, configure guards and roles, stage time-locked actions; `blox-addresses.ts` checks `official-deployed-addresses.json` against Sepolia code.
- BLX-7: `/governance` page in the app: held actions on both Accounts with requester role, amount, payee host, vault and countdown; Owner Approve / Cancel (wallet-signed); history with Etherscan links. [S] Each held payment shows the Payee status of its host (claimed / unclaimed / change pending) so the reviewer sees whether the recipient adopted Payee.
- BLX-8: `/vault` shows when a vault's owner is a governed Account.
- BLX-9: Verdict files (`payee-verdict/2`) for on-chain refusals; a `chain` step points at the Bloxchain transaction record and its inner outcome.

---

## 9. Chains and data placement

| Data / component                        | Hackathon                                                     |
| --------------------------------------- | ------------------------------------------------------------- |
| `PayeeFactory`, vaults, `PayeeVerifier` | Sepolia (other chains later; same addresses, separate claims) |
| `payee.eth` and `PayeeResolver`         | Sepolia ENSv2 (current deployment, section 11a)               |
| DNSSEC oracle                           | ENS's `DNSSECImpl` on Sepolia                                 |
| ERC-8004 Identity, Reputation           | Official, Sepolia                                             |
| Buyer payments to sellers               | Sepolia USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`     |
| [Bloxchain] `PayeeRouter`               | Sepolia (ours)                                                |
| [Bloxchain] `BasicFactory`, `BasicAccount`, `EngineBlox`, definitions | Sepolia, official addresses read from `official-deployed-addresses.json` |
| [Bloxchain] Buyer and seller treasury Accounts | Sepolia, `BasicAccount` clones minted by the team       |

Why Sepolia, not Base: ENS and its DNSSEC oracle live on Ethereum. The address is the same on every chain where the factory exists, but claims are per chain.

---

## 10. Economic model (not built)

Honest position: Payee is a public good with paid conveniences around it. Possible revenue: claim relays (build the proof and pay the gas for a seller), hosted status APIs, paid monitoring for marketplaces (section 17), and alerts when a challenge opens on a domain you own (a challenge only protects an owner who notices it; section 11.1). **[Bloxchain]** A governed agent account with a domain-bound recipient rule is also a product for teams running agent treasuries (setup, review console, alerts on held actions). The Hedera "profitable agent" version of this (earning in Hedera USDC, HCS ledger) is a next step. Eventually the standard belongs to x402, agent frameworks and wallets; a startup can ship the reference implementation.

---

## 11. Security model

### 11.1 Trust assumptions (state in README)

- Ownership follows the domain's **signed DNS over time**: a change needs DNS to name the new owner at the start and end of a window of at least 14 days (longer for TLDs with long-lived signatures), and loses if DNS names the current owner in between (FAC-6–8).
- A hijacker who keeps DNS control for longer than the window plus any guardian extension can take the vault.
- The freshness clock is the TLD's signature on the domain's DS record. Its resolution is the TLD's re-signing interval (hours for `.com`, up to weeks for some TLDs), so the window scales with the signature validity `V`. If the hijack doesn't change the DS record (e.g. the attacker took over the DNS provider account), ordering falls back to the provider-signed TXT inception.
- **Someone has to watch.** A challenge only protects an owner who notices it within the window (themselves or a monitor). Where ordering falls back to the TXT inception (above), security rests on the owner recovering the provider account and defending in time.
- **Window lengths are stated every time:** `max(14 days, V + 1 day)`, so 14 days on `.com` and about 36 on `.uk`. The hackathon build uses a short fixed window; the demo and README say so.
- ENS's DNSSEC oracle has an owner (`0x0F32…2353` on Sepolia) who can change trust anchors and algorithms.
- ERC-8004 registries are upgradeable proxies; versions pinned.
- ENS resolution is for discovery only; the check doesn't depend on it.
- **[Bloxchain]** Governed Accounts rely on Bloxchain's audited core (Nethermind NM_0828 covers `contracts/core/`; `BasicAccount` and `BasicFactory` are outside that scope; say so). Meta-transaction paths skip the time-lock by design, so routine payments are bounded by the router's routine limit and the allowance, not by review. The demo time-lock is the shortest allowed; real deployments choose 1–90 days.

### 11.2 Threats

| Threat                                                                                           | Mitigation                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hijacker swaps `payTo` in the 402                                                                | Address derived from the requested host; no other address passes                                                                                                              |
| Hijacker redirects the request to their own domain                                               | Host taken from the request URL; cross-host redirects refused (`REDIRECT_HOST_CHANGED`). Plain x402 clients pay in this case (verified)                                       |
| Hijacker returns the vault of a domain it owns and names that domain in `resource.url`           | Host never taken from the 402; refused `PAYTO_MISMATCH` (verified)                                                                                                            |
| Hijacker uses its own facilitator, or submits the signed transfer on-chain itself                | Only the signer can stop it; the check runs before any signature exists. Facilitator-side enforcement would not help                                                          |
| A2A agent card points to an endpoint on another host                                             | Refused as a cross-host redirect (`REDIRECT_HOST_CHANGED`)                                                                                                                    |
| Buyer calls a lookalike host                                                                     | Not prevented: payment goes to the lookalike's vault. Known limit; host choice is discovery's job                                                                             |
| MCP gateway resells many sellers' tools                                                          | The gateway's host is paid; buyers trust the gateway. Known limit                                                                                                             |
| Hijacker controls DNS and claims a claimed host                                                  | Challenge window; the owner defends with a fresher proof once DNS is restored; the hijacker must still control DNS at the end (FAC-6–8)                                       |
| Attacker takes over the DNS provider account (DS record unchanged) and challenges a claimed host | Ordering falls back to the TXT signature time; the owner must recover the account and defend within the window. Depends on someone watching (11.1); alerts are a paid product |
| Hijacker controls DNS before the first claim                                                     | Same window applies to first claims; there is no owner to defend, so only a fresher proof for the real owner replaces the challenge (replacement is spec only; known limit)   |
| Hijacker swaps in their own DNSSEC keys and signs future-dated records                           | Freshness is the minimum over the chain, so it is capped by the TLD's DS signature, which they can't forge (FAC-5)                                                            |
| Replay of an old DNSSEC proof                                                                    | Defence needs a DS signature made after the challenge opened; finalise needs one made after `end − V` (FAC-5, 7, 8)                                                           |
| Old owner refuses to let a domain buyer take over                                                | No veto: the old owner can only defend with a fresh proof, which they can't get once DNS is sold; the guardian can only extend once (FAC-9)                                   |
| Old owner pre-captures proofs before selling                                                     | Defence needs freshness after the challenge started (FAC-7)                                                                                                                   |
| Stolen owner key drains the vault                                                                | Withdrawal delay with guardian veto (VLT-2/3)                                                                                                                                 |
| Stolen owner key signs a token `permit` via ERC-1271                                             | Vault approves only digests it computed (VLT-4)                                                                                                                               |
| Stolen key replaces the guardian                                                                 | Guardian changes go through the window (FAC-9)                                                                                                                                |
| ERC-8004 agent NFT transferred                                                                   | `agentWallet` cleared on transfer → `AGENT_WALLET_MISMATCH` until re-linked                                                                                                   |
| Team repoints `payee.eth`                                                                        | Resolver and subregistry roles revoked (RES-5); check doesn't use ENS anyway                                                                                                  |
| RPC lies about status                                                                            | Affects only the mismatch explanation; a match never needs the RPC; reads pinned and recorded                                                                                 |
| Payment on a chain without the factory                                                           | `NETWORK_NOT_SUPPORTED` (funds would be unclaimable there)                                                                                                                    |
| Shared platform (e.g. `*.vercel.app`) claims its tenants' vaults                                 | Hosts under private Public Suffix List entries refused (`SHARED_HOST`)                                                                                                        |
| x402 V2 seller changes `payTo` per request                                                       | The vault is the payee that doesn't change; any routing happens after withdrawal                                                                                              |
| A vault version has a bug                                                                        | New version = new factory = new addresses; buyers choose accepted versions (FAC-1)                                                                                            |
| [Bloxchain] Fooled or compromised agent skips the off-chain check                                | The Account allows only `PayeeRouter`; the router pays only `payeeAddress(host)` (`PayToMismatch`)                                                                            |
| [Bloxchain] Agent calls USDC directly                                                            | `USDC.transfer`/`transferFrom` never whitelisted; Bloxchain rejects (`NoPermission` / `TargetNotWhitelisted`)                                                                  |
| [Bloxchain] Agent raises its own limit or budget                                                 | `setRoutineLimit` and `approve` are Owner-only on the time-locked path                                                                                                       |
| [Bloxchain] Broadcaster key stolen                                                               | It can only submit what was signed; all rules are on-chain                                                                                                                    |
| [Bloxchain] Replay of a `Paid` proof to a seller                                                 | `requestId` is single-use in the router and in the seller's verifier                                                                                                          |

### 11.3 Key handling

- Keys only in server env; never in git, logs, verdicts or the event stream (redact at write).
- Separate keys: demo buyers, seller owner, guardian, facilitator.
- **[Bloxchain]** Separate keys for the buyer Account (Owner, Recovery, Broadcaster, `PAYEE_AGENT`) and the seller treasury (Owner, Operator); the agent never holds Owner, Broadcaster or Recovery.

---

## 11a. Ethereum Foundation CROPS alignment

The Ethereum Foundation's [mandate](https://ethereum.org/en/foundation/mandate/) (Mar 13, 2026) names four properties that must not be traded off: **C**ensorship resistance, **O**pen source and free, **P**rivacy, **S**ecurity. Its goal is the **walkaway test**: things keep working "even if the Foundation and today's core developers disappeared tomorrow".

### Censorship resistance

- Every domain has an address without asking anyone; claims need only a DNSSEC proof checked on-chain.
- No admin, no upgrades, no pause in any Payee contract (section 7).
- The team gives up control of `payee.eth`'s resolver and subregistry (RES-5).
- The check runs locally and free; Payee cannot refuse to check anyone.

### Open source and free

- **OS-1:** Every component is open source: contracts, `@payee/verify`, `payeeFetch()`, claim app, live page.
- **OS-2:** **MIT for everything.** `SPDX-License-Identifier: MIT` in every file, root `LICENSE`, README pledge never to relicense more restrictively. **[Bloxchain]** Bloxchain (MPL-2.0) is used as published packages and deployed contracts, unmodified; README lists dependency licences.
- **OS-3:** The rule is a public spec (SPEC-1); anyone can implement it without Payee code.
- **OS-4:** Every service is self-hostable; nothing needs a Payee account.

### Privacy

- **PRV-1:** The base check sends nothing anywhere; the status level reads one public value from the user's own RPC.
- **PRV-2:** Verdicts contain no buyer identity.
- **PRV-3:** Nothing is published about buyers by default.
- **Known limit:** x402 payments are public transfers.

### Security

- **SEC-1:** The check is a hash and a comparison; no LLM decides anything.
- **SEC-2:** Every refusal is re-checkable from its evidence and pinned block.
- **SEC-3:** No governance: fixed delays, no admin, no upgrades; ownership follows signed DNS over a challenge window; withdrawals time-locked with guardian veto.
- **SEC-4:** Minimal dependencies: Solady (contracts), viem (library), dnsprovejs (claim app only).
- **SEC-5:** README claims limited to what the acceptance criteria prove.

### Verification log (Dec 4, 2026)

- **ENS DNSSEC oracle on Sepolia works.** `DNSSECImpl` at `0xe634932ea96ee07a3461c6c78968928a56bd39ec` has algorithms 8 and 13, digests 1 and 2, and trust anchors set. A real proof for `cloudflare.com` TXT (6 steps, algorithm 13), built with `@ensdomains/dnsprovejs`, verified via `verifyRRSet`; gas estimate 786,783.
- **ENSv2 roles, read from ENS's own source** ([ensdomains/contracts-v2](https://github.com/ensdomains/contracts-v2)): roles on a registry's root resource apply to every name in it; granting a role needs its admin role, so with no admin roles held nothing can be granted again; `.eth` names registered through `ETHRegistrar` give the owner `ROLE_SET_SUBREGISTRY`(+admin), `ROLE_SET_RESOLVER`(+admin) and `ROLE_CAN_TRANSFER_ADMIN`; `renew` can only extend expiry; expired names return no resolver (hence 10-year registration). Role constants and `REGISTRATION_ROLE_BITMAP` confirmed at the deployed commit `07e55a0` (below).
- **Sepolia USDC** supports EIP-3009 (name `"USDC"`, version `"2"`).
- **x402 end to end with a derived, undeployed `payTo` (fork of Sepolia, Dec 4).** Official `@x402/*` 2.33.0 packages (express middleware, fetch client, in-process `x402Facilitator` with `ExactEvmScheme`), network `eip155:11155111`, real Sepolia USDC. The facilitator checks only that the signed recipient equals `payTo`; paying a codeless CREATE2 address settles fine. Results: honest seller, both buyers pay the vault (no code deployed). Server swapped to an attacker's `payTo`: plain buyer pays the attacker, guarded buyer refuses `PAYTO_MISMATCH`. Attacker returns the vault of its own domain and names that domain in `resource.url`: refused (host taken from the request URL). Seller host 302-redirects to the attacker's host: **plain `wrapFetchWithPayment` follows the redirect and pays the attacker's host**; guarded buyer refuses `REDIRECT_HOST_CHANGED`. Gotcha: the public anvil test keys carry EIP-7702 delegations on Sepolia, so the facilitator checks their signatures via ERC-1271 and rejects them; use fresh keys for demo buyers.
- **Current Sepolia ENSv2 deployment** (ENS [deployments page](https://docs.ens.domains/learn/deployments/), contracts-v2 commit `07e55a0`): RootRegistry `0xb458d6a3a77919449d03e7a6903c26827c1ec43f`, ETHRegistry `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4`, ETHRegistrar `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3`, UniversalResolverV2 `0x24e1d8e068620b647ca097f961a61055f4f42d72` (its `ROOT_REGISTRY` matches; reached through the standard proxy `0xeEeE…EeEe`), MockUSDC `0x240b0316df57887dbbe58b586508b19e633a14aa`. Earlier Sepolia ENSv2 deployments (e.g. `.eth` registry `0xDEDB…8B67`) are no longer read by the standard resolver; always take addresses from the deployments page.
- **`payee.eth` on the current deployment:** `isAvailable("payee")` = true. `getRegisterPrice("payee", 10 years, MockUSDC)` = 45.000118 MockUSDC (1 year = 8.000021), no premium. MockUSDC `mint` is public.
- **Wildcard resolution works, end to end (fork of Sepolia, Dec 4):**
  - Live: `UniversalResolverV2.findResolver("foo.bar.nick.eth")` returns nick.eth's resolver at offset 8, so a name with no subregistry is served by the nearest ancestor's resolver.
  - The resolver contract requires ENSIP-10 for any non-exact match (`AbstractUniversalResolver._checkResolver`).
  - On a local fork: deployed a minimal ENSIP-10 resolver that answers `addr` with a hash of the full name it receives. Registered a fresh `.eth` name through the real `ETHRegistrar` flow (mint MockUSDC, approve, `commit`, wait, `register` with that resolver; all succeeded). Then viem's standard `getEnsAddress` resolved both `<name>.eth` and `api.weather.xyz.<name>.eth`, and each result matched the hash of the exact name, so the resolver saw the full host.
  - Also registered `payee` directly on the fork (acting as the registrar), and `api.weather.xyz.payee.eth`, `example.com.payee.eth` and `a.b.c.d.example.org.payee.eth` all resolved correctly.
- **Roles at the deployed commit** match section 7.3: `ROLE_SET_SUBREGISTRY` = 1<<20, `ROLE_SET_RESOLVER` = 1<<24 (admins = role << 128); `REGISTRATION_ROLE_BITMAP` gives the owner those four plus `ROLE_CAN_TRANSFER_ADMIN`.
- **DNSSEC signature times** (proof chain for cloudflare.com, Dec 4): root key signed 100 h before; `.com` DS signed by the root 6.4 h before; **cloudflare.com DS signed by `.com` 4.5 h before, valid 164.7 h more**; cloudflare.com keys 95 h; TXT 25 h (valid 25 h more). The oracle returns only the last record's inception (`DNSSECImpl.verifyRRSet`), so `PayeeFactory` parses each step's inception itself (FAC-5).
- **Which wallets resolve Sepolia ENSv2 names** (Dec 4):
  - **Libraries, tested on a Sepolia fork** with a fresh `.eth` name registered through the real `ETHRegistrar` and a wildcard resolver: **viem** `getEnsAddress` (via the standard Universal Resolver proxy) and **ethers v6** `resolveName` both resolved `<name>.eth` and `api.weather.xyz.<name>.eth` correctly. **ethers v5** returned null for both (it still resolved the ENSv1 name `nick.eth`). ethers v6 works because the ENSv1 registry's `eth` resolver on Sepolia is ENS's `ENSV2Resolver` bridge (`0x1cF3…aCf`). ENS's readiness docs list viem ≥ 2.35 and ethers ≥ 6.17 as ENSv2-ready; ethers v5 isn't listed.
  - **MetaMask extension: yes.** Its send field resolves names through the preinstalled `@metamask/ens-resolver-snap` (extension `package.json`: `^1.2.0`). Snap 1.2.0 (released Apr 23, 2026) "Support ENS v2", switching to viem `^2.48.4`. On Sepolia it builds a Sepolia viem client and calls `getEnsAddress` for coin type 60: the same path that passed the fork test.
  - **MetaMask Mobile: unconfirmed.** It also bundles the snap, but still has a legacy mainnet-only ENS module (`ethjs-ens`).
  - **Rainbow: no.** It always resolves against **mainnet** ENS (viem with `mainnet`), asking for the destination chain's coin type, so Sepolia ENS names don't resolve.
  - **Rabby, Coinbase Wallet:** not checked (no public resolution code found).
  - The ENS app (sepolia.app.ens.domains) shows names but doesn't send funds.
- **How often TLDs re-sign DS records** (Dec 4, 04:39 UTC; queried each TLD's authoritative server directly with `dig +dnssec +norec` for DNSSEC-signed domains found in a sample of 100 common names per TLD; one snapshot, so ages are lower bounds on the re-sign interval):

  | TLD  | Signed DS found | DS signature age now (min / median / max, hours) | Signature validity (hours) | Algorithm | Pattern                          |
  | ---- | --------------- | ------------------------------------------------ | -------------------------- | --------- | -------------------------------- |
  | com  | 11              | 2.5 / 27.9 / 74.5                                | 169 (7 days)               | 13        | Rolling, per domain              |
  | net  | 4               | 25.6 / 37.6 / 73.6                               | 169                        | 13        | Rolling                          |
  | org  | 7               | 57.6 (all equal)                                 | 506 (21 days)              | 8         | Whole-zone batch                 |
  | io   | 6               | 57.6 (all equal)                                 | 506                        | 8         | Batch                            |
  | ai   | 7               | 57.6 (all equal)                                 | 506                        | 8         | Batch                            |
  | sh   | 4               | 51.0 / 57.5 / 57.5                               | 506                        | 8         | Batch                            |
  | me   | 7               | 197.5 (all equal)                                | 506                        | 8         | Batch, last 8 days ago           |
  | info | 5               | 224.5 (all equal)                                | 506                        | 8         | Batch, last 9 days ago           |
  | limo | 2               | 57.6 / 123.2 / 188.9                             | 506                        | 8         | Mixed                            |
  | dev  | 7               | 26.9 (all equal)                                 | 528 (22 days)              | 8         | Batch                            |
  | app  | 5               | 100.4 (all equal)                                | 528                        | 8         | Batch                            |
  | xyz  | 3               | 42.0 / 42.0 / 534.0                              | 722 (30 days)              | 8         | Mixed; one signature 22 days old |
  | co   | 5               | 138.1 (all equal)                                | 722                        | 8         | Batch                            |
  | de   | 7               | 94.9 (all equal)                                 | 338 (14 days)              | 8         | Batch                            |
  | nl   | 38              | 21.0 / 143.5 / 314.5                             | 662–685                    | 13        | Rolling, up to 13 days           |
  | uk   | 5               | 45.0 / 54.9 / 58.0                               | 840 (35 days)              | 8         | Batch                            |
  | fi   | 4               | 2.1 / 63.1 / 72.1                                | 495–511                    | 13        | Rolling                          |
  | so   | 0               | —                                                | —                          | —         | No signed DS in the sample       |

  Takeaways: a DS signature can be days to weeks old, so the freshness clock is coarse; a fixed 48-hour age limit would reject valid proofs on most TLDs; `.com` and `.net` re-sign most often and have the shortest validity (7 days), making them the best choice for the demo domains. Raw data: `ds_snapshot.json` (session scratchpad).

### Walkaway test

| Part                                    | Keeps working if the team disappears?                                       |
| --------------------------------------- | --------------------------------------------------------------------------- |
| Derived addresses and the buyer check   | Yes: pure function; no server, no RPC needed                                |
| Claims, challenges, vaults, withdrawals | Yes: immutable contracts, DNSSEC oracle                                     |
| `<host>.vault.payee.eth` resolution     | Yes while `payee.eth` is registered (10 years; anyone can renew)            |
| Claim app, live page                    | Stop, but open source and self-hostable; the contracts can be used directly |
| [Bloxchain] Governed Accounts and `PayeeRouter` | Yes: immutable router; Accounts are immutable clones controlled by their own keys |

---

## 12. Non-functional requirements

| ID    | Requirement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-1 | No hard-coded addresses or names in the demo path; everything from config and chain reads (ENS rule).                                                                                                                                                                                                                                                                                                                                                                                                                  |
| NFR-2 | Live demo URL reachable throughout judging (ENS rule).                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| NFR-3 | Offline check under 10 ms; status-level check p95 under 1 s with a warm RPC.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| NFR-4 | Contracts verified on Etherscan; addresses in the README.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| NFR-5 | Foundry tests for every requirement ID in section 7; TS tests for every reason code; shared host-normalisation and address test vectors run in both languages.                                                                                                                                                                                                                                                                                                                                                         |
| NFR-6 | Public repo; README with setup, architecture, the rule, why one address per domain (bare `payTo`, no memo), the `x402payto1` answer (time, not "no fetch"), real and demo window lengths, trust assumptions (including "someone has to watch"), known limits, a prior-art table naming at least GuardRail Pay, `x402payto1`, ZK Email, ethereum/ERCs#2132, Drips and ENS gasless DNSSEC and claiming only the combination, claims table, CROPS section, acknowledgement of ENSign as an idea reference (no code used). |
| NFR-8 | **[Bloxchain]** Root-level `FEEDBACK.md`; Bloxchain Builder Feedback Form completed with the repo URL and the `FEEDBACK.md` link; completion noted in the submission write-up. |
| NFR-9 | **[Bloxchain]** Latest public `@bloxchain/*` versions pinned (`npm view` recorded); current official deployment addresses only; README section "Governed payments (Bloxchain)" with setup, architecture and an explorer link for every demo flow. |
| NFR-7 | Small, frequent commits; nothing written before Dec 4, 01:00 KL.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

---

## 13. Acceptance criteria

Each is checked by reading a value. P1 items pass on Sepolia with hosts claimed during the run.

### P1 (gate: Sat Dec 5, 12:00 KL)

1. For a host typed in the app, `payeeAddress(host)` (TS, browser), `PayeeFactory.addressOf(host)` (Sepolia) and the ENS `addr` of `<host>.vault.payee.eth` are equal, for a host never seen before.
2. A Sepolia USDC payment settled by our facilitator to an **undeployed** derived address appears on Etherscan.
3. The `payeeFetch()` buyer pays the honest seller; the transfer to the seller's vault is on Etherscan and the buyer prints the API response.
4. After the DNS switch, the plain buyer's USDC goes to the attacker (Etherscan) and the `payeeFetch()` buyer throws `PAYTO_MISMATCH` with no transaction sent. With the seller host redirecting to the attacker's domain (DEMO-7), the plain buyer pays and `payeeFetch()` throws `REDIRECT_HOST_CHANGED`. The agent buyer's trace shows each refusal, the `NOT_ADOPTED` seller skipped, and the seller it finally paid (DEMO-8).
5. With the RPC blocked, the `payeeFetch()` buyer still refuses the step 4 payment (`PAYTO_MISMATCH_UNVERIFIED` in strict mode).
6. The step 4 verdict is stored; its hash matches its `id`; its evidence includes the saved 402 response.
7. A claim with a DNSSEC proof of `_payee.<host>` on a team-owned DNSSEC-signed domain opens a challenge, and after the (demo) window `finalizeClaim` with a second proof makes `ownerOf` return the claimant.
8. An attacker claim on the claimed seller host shows as `changePending` on Sepolia. In Foundry tests with recorded proofs and a warped clock: a fresher defence proof cancels it, a stale defence proof (captured before the challenge) is rejected, and finalising with a proof that isn't fresh at the window's end is rejected.
9. A domain that received a payment before being claimed (step 2) is claimed, and its owner withdraws the funds after the delay; a withdrawal can't execute early and can be cancelled by the guardian.
10. `vault.isValidSignature(<arbitrary hash>, sig)` does not return the magic value; `getAgentWallet(<seller agentId>)` on the Sepolia Identity Registry equals the seller's vault (time-boxed; if cut, this criterion is rewritten openly).
11. The factory, vault and resolver have no owner or admin functions and are not proxies (verified source); the team holds no resolver or subregistry roles on `payee.eth`, `vault.payee.eth` or `wallet.payee.eth`, and `PayeeWalletRegistrar` has no admin functions (role reads on Sepolia).
12. The SDK refuses a `*.vercel.app` host with `SHARED_HOST`; MetaMask (browser extension, unmodified) on Sepolia resolves `<new host>.vault.payee.eth` in its send field to `payeeAddress(host)`.

### P1b [Bloxchain]

- B1. Pinned `@bloxchain/contracts` and `@bloxchain/sdk` are the latest public versions; every Bloxchain address comes from `official-deployed-addresses.json` and has code on Sepolia (script output).
- B2. The buyer Account was minted through the official `BasicFactory`; roles and guards read back through the SDK match section 7.7.
- B3. `PayeeRouter` deployed and verified on Sepolia; RTR-7 tests pass.
- B4. Flows A1, R1, R2, R3, H1 (section 14.1) on Sepolia, each with an Etherscan link in the README; no USDC moves in any rejection.
- B5. [S] The seller treasury owns a claimed vault (`ownerOf(host) == treasury`); S1 is on hold.
- B6. [S] H2, H3, R4 on Sepolia.
- B7. Verdict files for R2 and R3 recompute to their `id`.
- B8. Root `FEEDBACK.md`; form submitted with the repo URL and `FEEDBACK.md` link; noted in the write-up.
- B9. A 2–4 minute video shows at least A1, R1, R2 and one held action.

### Submission

13. Live demo URL works; demo video ≤ 3 min plus a fallback recording; public repo with README per NFR-6.
14. **[Bloxchain]** Separate 2–4 minute Bloxchain video (section 14.1), `FEEDBACK.md`, form, write-up note (NFR-8, 9).

---

## 14. Demo script (≤ 3 minutes): one story

**Spine: the domain is the payee.**

1. A judge types their own domain; its address appears instantly (computed in the browser). MetaMask (browser extension, unmodified) pays `<their domain>.vault.payee.eth`. Nothing was registered. Must land in under a minute.
2. The agent buyer (DEMO-8) has a budget and three sellers; it tries the cheapest first.
3. Seller 1 redirects to the attacker's domain: the plain agent pays the attacker; the Payee agent's trace says `refused: REDIRECT_HOST_CHANGED, switching seller`. Seller 2 isn't using Payee (`NOT_ADOPTED`, "not proof of fraud", skipped). Seller 3 is paid at its undeployed vault (Etherscan). The check decides, not the LLM.

**Second moment: money already waiting.** 4. Our second domain never signed up but already holds a payment; its owner claims live with a DNSSEC proof and withdraws. Say: "The demo window is short so you can watch it run; the real design is 14 or more days." 5. (If time; always in the video) Full DNS hijack: the seller's domain points at the attacker server; the Payee agent refuses (`PAYTO_MISMATCH`); the attacker's DNSSEC claim opens a public challenge, and the Foundry test shows the owner's fresher proof defeating it. 6. (If the ERC-8004 link shipped) `agentWallet`, ENS address and `payTo` are one address.

**Close:** "Because every domain already has an address, agents could pay any site, even one that never set up payments." Then: "Others check whether `payTo` was swapped. With Payee, there's no published address for an attacker to replace."

**Protect at all costs:** beat 1, the undeployed-vault payment, the redirect refusal (fallback video), beat 4, and the README prior-art table.

The core video mentions governed payments in one sentence at most.

### 14.1 [Bloxchain] Video (2–4 minutes): every result is an on-chain transaction

| #  | Flow | Result | Decided by |
| -- | ---- | ------ | ---------- |
| A1 | Agent pays the honest seller $0.01 via `payHost` | **Allowed**: `COMPLETED`, USDC in the seller's vault | Bloxchain role + Payee router |
| R1 | Agent signs `USDC.transfer(attacker, …)` | **Rejected**: `NoPermission` / `TargetNotWhitelisted` | Bloxchain |
| R2 | Fooled agent (off-chain check bypassed on purpose) pays the hijacker's `payTo` | **Rejected**: `PayToMismatch`, record `FAILED` | Payee router, on-chain |
| R3 | Agent pays $5 when the routine limit is $1 | **Rejected**: `OverRoutineLimit` | Payee router, on-chain |
| H1 | Agent requests the $5 payment via `payHostHeld` | **On hold**: Owner reviews | Bloxchain time-lock |
| H2 | Owner approves H1 early | **Rejected**: `BeforeReleaseTime` | Bloxchain |
| H3 | Owner cancels a held payment to an unclaimed host after reading its status | **Cancelled** | Human, on-chain |
| R4 | Agent tries `setRoutineLimit` or `approve` | **Rejected**: `NoPermission` | Bloxchain |
| S1 | Seller treasury requests a vault payout to an outside address | **On hold** | Bloxchain + Payee vault |

Script: (0:00) "an allowlisted token can still pay a hijacker; the allowlist doesn't check the recipient" → (0:25) the two Accounts and their actors, Payee's rule in one sentence → (0:50) A1 → (1:20) R1, R2 ("the off-chain check would catch R2 too; we bypassed it to show the chain enforces it") → (2:00) H1–H3 → (2:50) S1 → (3:20) close: "Bloxchain decides who may do what. Payee decides where the money may go." State the demo time-lock and the real 1–90 day range.

---

## 15. Milestones

| When (KL time)            | Milestone                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fri Dec 4                 | Register `payee.eth` on Sepolia; `.com` demo domains with DNSSEC; start recording proofs; `PayeeFactory` (minimal challenge) and `PayeeVault` with tests; TS `payeeAddress` matching; facilitator up (x402 guard and undeployed-vault settlement already validated on a fork); seller and attacker servers; **redirect and hijack rehearsed** (DEMO-5, 7); redirect reported privately to x402 maintainers (SPEC-3) |
| Sat Dec 5, morning        | `PayeeResolver` and role renunciation; `payeeFetch()` (incl. `SHARED_HOST`); claim app; ENS-wallet beat; agent buyer (DEMO-8); ERC-8004 link (3-hour box)                                                                                                                                                                                                                                                           |
| **Sat Dec 5, 12:00**      | **Gate:** acceptance 1–12                                                                                                                                                                                                                                                                                                                                                                                           |
| Sat afternoon to Sun noon | Challenge tests with recorded proofs; live page; spec; x402 issue comments; `PayeeVerifier` only if everything else is done                                                                                                                                                                                                                                                                                         |
| Sun Dec 6, evening        | Demo video and fallback video, README (claims table, prior-art table, why one address per domain, window lengths), prior-art search repeated (Q5), live URL check                                                                                                                                                                                                                                                   |
| [Bloxchain] One time-lock period before recording | Fork answers QB1–QB5; `PayeeRouter` deployed; Accounts minted and configured; allowance and limit staged on the time-locked path |
| [Bloxchain] Before submission | Flows A1–R3, H1 on Sepolia; agent mode and broadcaster; `/governance`; README section; `FEEDBACK.md`; 2–4 min video; form |
| **Mon Dec 7, 01:00**      | **Submission deadline**                                                                                                                                                                                                                                                                                                                                                                                             |

---

## 16. Risks

| Risk                                                                                                  | Impact                                      | Mitigation                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sepolia ENSv2 is redeployed again during the event (it has been redeployed at least twice since May)  | ENS prize                                   | Read addresses from config; re-check the ENS deployments page before judging; registering takes minutes with public MockUSDC                                                                                                                                                  |
| TLD re-signs DS records rarely (measured: `.info` batch 9 days old, one `.xyz` signature 22 days old) | Slow defence and long windows on those TLDs | Window derived from `V` per proof (FAC-6); recommend `.com` for the demo (8-day validity, frequent re-signing)                                                                                                                                                                |
| DNSSEC proof edge cases (NSEC3, algorithm) on our domains                                             | Claims fail                                 | Use Cloudflare DNS (algorithm 13, already proven on Sepolia); test Friday                                                                                                                                                                                                     |
| Facilitator refuses undeployed `payTo` or fails at settle                                             | Pay-before-join demo                        | The official TypeScript facilitator settles to an undeployed address (verified on a fork, section 11a). Still test the self-hosted Go facilitator (FCL-2) Friday, or self-facilitate with the TypeScript one; deploy the vault first as last fallback and say so              |
| Judges say "sellers must adopt it" / "who is protected today?"                                        | Scoring                                     | Say it plainly: nobody until sellers adopt; a mismatch on an unclaimed host is `NOT_ADOPTED`, not fraud, and the demo says so. Forcing function: agent wallets and frameworks refusing non-Payee `payTo` on routes they allowlist; pull: paying by domain name in ENS wallets |
| Judges ask "why not a registry plus `x402payto1`?" (the question most likely to sink us)              | Scoring                                     | Section 1 answers: bare `payTo`, no memo → one address per domain; against a DNS record, time (a hijack has to last weeks, in public, contestable). Never claim a hijacker can't get paid                                                                                     |
| Judges see payments infrastructure, not an agent                                                      | Scoring                                     | DEMO-8: budget, seller choice, refusals in the agent's trace                                                                                                                                                                                                                  |
| Judges read the short demo window as the design                                                       | Credibility                                 | State `max(14 days, V + 1 day)` on stage and in the README                                                                                                                                                                                                                    |
| The redirect finding is shown publicly before x402 maintainers know                                   | Reputation                                  | Private report first (SPEC-3)                                                                                                                                                                                                                                                 |
| Judges break the "no lookup" claim                                                                    | Scoring                                     | Use the honest wording (section 1); have the Q&A ready (IDEA.md section 15)                                                                                                                                                                                                   |
| Hijack demo fails live (DNS caching, TLS)                                                             | Demo                                        | The redirect is the main live refusal (DEMO-7); the DNS hijack is "if time" and in the video; DEMO-5 rehearsal; fallback video                                                                                                                                                |
| Judges confuse it with existing payee checkers (GuardRail Pay and others demo the same refusal)       | Scoring                                     | Lead with "your domain already has an address", not the refusal; README prior-art table presenting Payee as a combination (IDEA.md section 4)                                                                                                                                 |
| x402 packages change during the event (fast-moving; 2.33.0 on Dec 4)                                  | Guard breaks                                | Pin `@x402/*` 2.33.0; the guard wraps the network fetch, not x402 internals                                                                                                                                                                                                   |
| Contract scope overruns (DNSSEC wire-format parsing, challenge logic)                                 | Core demo                                   | Minimal challenge only; spec-only items stay unbuilt; cut order in section 5                                                                                                                                                                                                  |
| [Bloxchain] The agent role can't self-approve a meta-transaction (QB1)                                 | Autonomy                                    | A second signer (Owner co-sign or an automated approver role) approves routine payments; still "several actors"; say so in the video                                                                                                                                          |
| [Bloxchain] Judges ask "isn't the router doing the governing?"                                         | Scoring                                     | Yes, by design: Bloxchain governs which functions the agent can call; Payee governs the recipient, which Bloxchain's docs say it doesn't check. Both are needed                                                                                                               |
| [Bloxchain] Judges see a custom scheme, not x402                                                       | Scoring                                     | Standard v2 headers and fields; scheme named honestly (6.6); sellers keep `exact`                                                                                                                                                                                              |
| [Bloxchain] Account mint gas near Sepolia's per-transaction cap                                        | Setup                                       | Direct EOA mint with the SDK's gas-limit helper; mint once, early                                                                                                                                                                                                              |
| [Bloxchain] The minimum time-lock delays staging                                                       | Demo                                        | Stage allowance, limit and the pending raise one time-lock period ahead; show pending state and the early-approval revert                                                                                                                                                     |
| [Bloxchain] SDK peer dependency conflicts with viem 2.58.10 (QB2)                                      | Build                                       | Separate `services/blox` package with its own lockfile                                                                                                                                                                                                                        |

---

## 17. Next steps (not in the hackathon build)

### 17.1 Validation marketplace (paid ERC-8004 validator)

- VAL-1: Watch the Validation Registry for requests naming Payee's validator address (only the agent's owner can request; ERC-8004 rule).
- VAL-2: Check that the agent's advertised `payTo`, its `agentWallet` and `payeeAddress(host)` agree; store the verdict; answer `validationResponse(requestHash, 100|0, verdictURI, verdictHash, "payee-integrity")`.
- VAL-3: Re-check opted-in agents on a schedule (e.g. every 6 h) with repeat responses under the same tag.
- VAL-4: Findings about agents that didn't opt in go out only as reputation feedback (tag `payee-integrity`), never as validations.
- VAL-5: Optional, opt-in list of verified paying clients for `getSummary`.
- Needs our own Validation Registry instance (no official deployment; spec section still changing). Proposed price $0.005 per response.

### 17.2 Integrity scanner

- SCN-1: List agents with `x402Support: true` in the ERC-8004 registry and Coinbase's x402 Bazaar listings.
- SCN-2: Request each service without paying; record liveness, x402 spec compliance, and whether `payTo` equals the agent's `agentWallet` and its derived address.
- SCN-3: Pay only on a small, budget-capped sample from a dedicated wallet.
- SCN-4: Output per-agent results, adoption of derived addresses over time, and findings for the validator.

### 17.3 Other

- Hedera Most Profitable Agent: Payee as an earning agent (claim relays, status APIs, HCS ledger).
- Pay any site (second product): agents paying domains that never set up payments, e.g. pay-per-crawl.
- Full challenge rule: validity-scaled windows, replacement, guardian extension, cooperative handover (FAC-6, 9, 9a).
- Second claim path for domains without DNSSEC: tokenised-domain proofs (3DNS, Doma, Namefi; to investigate) or plural attestors chosen by buyers with longer delays.
- Path-scoped salts for shared hosts.
- Seller liquidity: a payout address set at claim time (may differ from the owner key); withdrawals to it skip `WITHDRAW_DELAY`, other destinations wait, and changing it goes through the challenge window.
- Alerts and monitoring during challenge windows (the natural paid product, section 10).
- Trust on first use in `payeeFetch()` (mention only if asked).
- Tachi: factory at the same address on Bitcoin Signet; a spending check allowing payments only to derived addresses (not named PayeeGuard: GuardRail Pay uses that name); allowed/rejected demo.
- Agent-wallet plug-in: services that sign for many agents refuse to sign when the rule fails. Not facilitator middleware: the attacker picks the facilitator, and anyone can submit a signed EIP-3009 transfer.
- Factory, oracle copy and resolver on Base and Hedera EVM at the same addresses.
- Helios light client for the status read.
- Rule proposed as an x402 extension and an ERC.
- Ethereum Mainnet deployment with a mainnet parent name (Q1).
- **[Bloxchain]** Ask for (FEEDBACK.md): recipient-level guards for ERC-20 selectors, a calldata-predicate hook, and a role-scoped ERC-1271 path so governed Accounts can pay standard x402 `exact`. Fleets: many buyer Accounts sharing one policy and one review console.

---

## 18. Open questions

- **Q1. Mainnet parent name:** `payee.eth` is taken (owner `0xAb48EdD90bdF367d326D827758BAcD2460c59d17`, expires Jan 1, 2028); is that address ours? Available Dec 4: `payeeagent`, `payeeprotocol`, `getpayee`, `payeeid`, `payeecheck`, `paytoguard`. Price for 5+ characters: 0.0030993 ETH/year ($5), 10 years = 0.030993 ETH ($50) plus gas.
- **Q2. Keyless deterministic deployer** on each additional chain (for the same address everywhere).
- **Q3. ENSIP-25 key format** for the agent link (RES-3).
- **Q4. MetaMask live send:** the browser extension resolves Sepolia ENSv2 names (checked from source and a fork test, section 11a). Remaining: one live send once `payee.eth` and the resolver are deployed on Sepolia.
- **Q5. Prior-art check:** ETHGlobal showcase searched Dec 4 for "x402 payTo", "domain wallet" and "DNSSEC claim": adjacent refusal projects found (GuardRail Pay, Voxel Bench, Handshake, Agent's List), none with derive-then-claim. Repeat before submission, also against x402 issues, ERCs and the ENS forum.
- **Q6. A2A agent cards on another host:** refusing a card whose endpoint is on a different host is safe but may be too strict for how agents are hosted. Strict for the hackathon, labelled as a known tradeoff; later accept when both hosts are claimed by the same owner.
- **Q7. Brave Rewards** as prior art: older docs say tips to unverified creators are held and returned after 90 days; Brave has since changed the system. Confirm current rules before citing.
- **Q8. First enforcer:** which agent wallet or framework would refuse non-Payee `payTo` on routes it allowlists? Ask mentors and sponsors during the event.
- **Q9. DS re-sign intervals:** the TLD measurements in section 11a are one snapshot (lower bounds). A time series over several days would give real intervals; also confirm a TXT record newly published on Cloudflare gets a fresh signature soon after.

**[Bloxchain] Settle on a Sepolia fork first:**

- **QB1.** Can the custom `PAYEE_AGENT` role both request and approve `payHost` with one meta-transaction signature (the "Integration Signer" pattern)?
- **QB2.** Do `@bloxchain/sdk`'s peer dependencies accept viem 2.58.10?
- **QB3.** Can a schema with a `string` argument be registered and whitelisted like `transfer(address,uint256)`? If not, RTR-8.
- **QB4.** Can a role be allowed to *request* on the time-locked path while only the Owner *approves*, per function?
- **QB5.** Can an Account be the claimant in `PayeeFactory.claim` through a governed call (proof calldata size, gas)?

**Settled (evidence in section 11a):** ENSv2 wildcard resolution works end to end; current Sepolia ENSv2 addresses, price (45 MockUSDC for 10 years) and roles confirmed; the DNSSEC oracle on Sepolia works; ENSv2 parent control answered from source; sold domains are handled by the challenge window (FAC-5–9a); licence is MIT; the demo wallet is the MetaMask browser extension.

---

## 19. Prize traceability

| Prize requirement                                              | Covered by                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ENS: ENS clearly improves identity/discoverability             | Every domain gets a resolving `<host>.vault.payee.eth` that is its payment address; people and domainless agents get a unique `<name>.wallet.payee.eth` (RES-1–3); ENSIP-25 link to ERC-8004                                                                                                                           |
| ENS: names registered and resolving on Sepolia/Mainnet         | `payee.eth` registered; wildcard names resolve (acceptance 1)                                                                                                                                                                               |
| ENS: functional, no hard-coded values; live demo link          | NFR-1, NFR-2                                                                                                                                                                                                                                |
| [Bloxchain] ParticleCS: latest public packages, current official addresses | ACC-1, NFR-9, B1 |
| [Bloxchain] ParticleCS: at least one governed Account on a supported network | Buyer and seller treasury Accounts on Sepolia (ACC-2, TRS-1), B2 |
| [Bloxchain] ParticleCS: repo with setup, architecture, explorer/tx links | NFR-9 README section |
| [Bloxchain] ParticleCS: 2–4 min video, allowed and rejected actions enforced on-chain | Section 14.1, B4, B9 |
| [Bloxchain] ParticleCS: root `FEEDBACK.md`, form, write-up note | NFR-8, B8 |
| [Bloxchain] ParticleCS directions: multi-actor, fleets, review-before-settle, composable | Five actors on the buyer Account; buyer + treasury Accounts; held payments and payouts; Bloxchain + x402 + Payee + ERC-8004 + ENS |
| Finalist: original, one sharp hook, something real, verifiable | "The domain is the payee": a combination not found in prior art (IDEA.md section 4); one story (section 14) with a visibly agentic buyer (DEMO-8); a tested finding (the redirect); acceptance criteria; README claims and prior-art tables |

---

## 20. References

- [IDEA.md](IDEA.md): plan, prize texts, prior art, research.
- **[Bloxchain]** [Developer docs](https://docs.bloxchain.app/developers), [Bloxchain-Protocol](https://github.com/PracticalParticle/Bloxchain-Protocol) (`docs/getting-started.md`, `docs/guard-controller.md`), [official deployed addresses](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json), [Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7).
- `ref/ensign`: idea reference only, not a dependency or code source (IDEA.md section 13).
- `ref/erc8004`: official ERC-8004 contracts, commit `b9e466c` (IDEA.md section 6a).
- `ref/hederaharness`: verdicts as data, evidence first, one event stream (IDEA.md section 14).
- [EIP-8004](https://eips.ethereum.org/EIPS/eip-8004), [x402 docs](https://docs.x402.org), [ENSIP-10](https://docs.ens.domains/ensip/10), [ENSv2 docs](https://docs.ens.domains/ensv2/overview), [ENS Verifiable Factory](https://docs.ens.domains/ensv2/verifiable-factory/), [x402 issue #4320](https://github.com/x402-foundation/x402/issues/4320), [x402 v2 specification and A2A/MCP transports](https://github.com/x402-foundation/x402/tree/main/specs), [BIP 353](https://bips.dev/353/), [ENSIP-17 gasless DNSSEC](https://docs.ens.domains/ensip/17), [Drips: claim your repository](https://docs.drips.network/get-support/claim-your-repository).
