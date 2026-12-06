<div align="center">

<img src="payee-logo.png" alt="Payee logo" width="480" />

# Payee

**The domain is the payee. AI agents pay a website at an address computed from its domain, so a hijacked server, a redirect or a swapped address can't divert the money.**

[![Live](https://img.shields.io/badge/live-payee.hackathn.xyz-2ea44f?logo=googlechrome&logoColor=white)](https://payee.hackathn.xyz)
[![Ethereum Sepolia](https://img.shields.io/badge/Ethereum-Sepolia-627eea?logo=ethereum&logoColor=white)](https://sepolia.etherscan.io/address/0xec9E37B1Fc22C3472593d443141621B6343Fb4e7)
[![x402 v2](https://img.shields.io/badge/payments-x402%20v2-0052ff)](#agent-to-agent-payments)
[![ENSv2](https://img.shields.io/badge/names-ENSv2-5298ff?logo=ens&logoColor=white)](#how-it-works)
[![Solidity](https://img.shields.io/badge/contracts-Solidity-363636?logo=solidity&logoColor=white)](contracts)
[![Next.js](https://img.shields.io/badge/app-Next.js%2016-black?logo=nextdotjs)](src/app)
[![TypeScript](https://img.shields.io/badge/packages-TypeScript-3178c6?logo=typescript&logoColor=white)](packages)
[![Status](https://img.shields.io/badge/status-prototype-orange)](#limitations)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![ETHGlobal Agentic Markets](https://img.shields.io/badge/built%20at-ETHGlobal%20Agentic%20Markets-1a1a1a)](https://ethglobal.com)

[Live app](https://payee.hackathn.xyz) · [Specification](docs/SPEC.md) · [Getting started](#getting-started) · [Contracts](#deployments) · [Evidence](#evidence) · [Limitations](#limitations)

</div>

> Sepolia testnet only. The contracts are unaudited prototypes with demo-length windows (a 15-minute challenge window and a 60-second withdraw delay); see [Demo parameters](#demo-parameters).

Payee lets an AI agent pay a website without trusting the website to say where the money goes. The payment address is computed from the domain the agent chose to call, so there is no published address for an attacker to replace.

> **The rule, in one sentence:** a payment for a request to a host may go only to `payeeAddress(host)`, an address the buyer computes from the host it chose to call.
>
> The full rule, normalisation, reason codes and verdict format are in [docs/SPEC.md](docs/SPEC.md), so anyone can implement it without our code.

Built at ETHGlobal Agentic Markets (Dec 3–10, 2026; hacking Dec 4–7). Tested end to end with the official x402 libraries, on a Sepolia fork and on Sepolia itself.

## Contents

- [The problem](#the-problem)
- [The idea](#the-idea)
- [How it works](#how-it-works)
- [Agent-to-agent payments](#agent-to-agent-payments)
- [Governed payments (Bloxchain)](#governed-payments-bloxchain)
- [Architecture](#architecture)
- [Getting started](#getting-started)
- [Deployments](#deployments)
- [Evidence](#evidence)
- [Demo](#demo)
- [Limitations](#limitations)
- [CROPS and the walkaway test](#crops-and-the-walkaway-test)
- [Prior art](#prior-art)
- [Who it's for](#who-its-for)
- [Open questions](#open-questions)
- [Acknowledgements](#acknowledgements)
- [License](#license)

## The problem

AI agents are starting to pay for things on their own: APIs, data, inference, other agents' services. The emerging standard for this is **x402**. An agent calls an API, the server answers "402 Payment Required: send $0.01 to address 0xABC", and the agent pays.

The agent pays whatever address the server gives it. Nothing ties that address to the business behind the website.

**A redirect is enough to steal agent payments today.** We tested the official x402 client: when a seller's site redirects to another domain, the agent follows the redirect and pays whoever answers at the end. An attacker who can add one redirect to the seller's site gets paid.

A full takeover works the same way: the attacker changes one line and every agent that calls the site pays them. This isn't hypothetical:

- In July 2024, attackers hijacked the domains of several well-known crypto sites through a domain registrar and pointed them at their own servers.
- Hijacked servers, compromised deploys and malicious proxies are routine.
- With humans, someone might notice the address looks wrong. An agent paying a thousand APIs a day never will.

As agents handle more money, "pay whatever the server says" becomes the biggest single point of failure in agent payments.

### Why existing answers aren't enough

Most of today's defences **store the right address somewhere, look it up, and compare.** That could be an allowlist, an on-chain agent registry, a naming-service profile, or a DNS record the seller publishes. A draft Ethereum standard goes further and ties the address to an agent's on-chain identity through a signed binding.

That helps, but:

- Every seller has to register or publish something before anyone can check them.
- Whoever controls the record controls the money. With an address published in DNS, whoever controls the domain's DNS at the moment of payment gets paid, at once.
- Every payment depends on the lookup working.

## The idea

Don't store the right address anywhere. **Compute it from the domain.**

```
payment address = f(domain name)
```

Using a standard Ethereum feature (CREATE2), we derive a smart-contract "vault" address from the domain name. `api.weather.xyz` has exactly one Payee address, the same for everyone, on every chain we deploy to. No signup creates it: every domain on the internet already has one.

None of the building blocks is new: addresses derived in advance, addresses tied to an identity (like wallets tied to an email address), DNS proofs on-chain, time-locks. What's new is putting them together so **the domain itself is the payee** for agent payments.

**Why one address per domain, and not one registry with one shared escrow?** Because of what x402 payments look like. The payment request names a bare address, and the USDC transfer the agent signs carries no memo. A single shared escrow couldn't tell which domain a payment was for. So each domain needs its own address, and computing it from the name, with nothing stored, is what gives both the offline check and payment before the domain joins.

**Why not publish the address in a DNS record (`x402payto1`)?** The difference is time, not whether a fetch is needed. With a DNS payout record, whoever controls the domain's DNS at the moment of payment is paid, at once. With a claimed Payee vault, a hijacker has to hold the domain for the whole challenge window, in public, while the real owner can contest it with a fresher proof. A first claim has no defender, though, and a long enough hijack still wins.

## How it works

**1. Honest payments need zero lookups.**
The agent takes the domain from the URL _it_ chose to call, computes the address, and pays only if the server asked for that address. No registry, no API call, no blockchain read.

**2. A mismatch is refused.**
A hijacked server can return any address it likes, but it can't make a different address match. The agent refuses. To tell a hijack apart from a seller who simply hasn't adopted Payee, the agent makes one public read that the website can't forge, or none at all if it refuses every seller not on Payee.

**3. Money waits for the real owner.**
Funds sent to a domain's address sit in its vault until the domain owner claims them. To claim, the owner publishes a DNS record and submits a cryptographic proof of it (DNSSEC) to a smart contract. No company, including us, approves claims.

**4. Ownership follows the domain, over time.**
Changing a vault's owner opens a public challenge window of at least 14 days, longer on domain endings whose DNS signatures last longer (about 36 days for `.uk`). A real owner whose domain was briefly hijacked wins it back with a fresher proof once they recover the domain. A genuine domain sale goes through, because the old owner can no longer produce new proofs.

Compare this with publishing the address in a DNS record: there, a hijack pays out instantly. With a claimed Payee vault, a hijack has to last weeks, in public, and the owner can contest it. (A domain nobody has claimed yet has no owner to contest for it, and a long enough hijack still wins; see the limits below.)

**5. Wallets can pay a domain by name.**
Through ENS (Ethereum's naming system), `api.weather.xyz.vault.payee.eth` resolves to the domain's payment address for every domain, with nothing registered. Wallets that support the new version of ENS can pay a domain by name with no plugin. MetaMask's browser extension does today; some wallets still only look names up on mainnet.

**6. Vaults for domains, wallets for people.**
Payee names live in two separate branches, so they can never clash:

- **`<host>.vault.payee.eth`** is a domain's vault, for sellers and agents that have a domain. It's derived from the domain, so it's unique the same way the domain is, and nobody registers it.
- **`<name>.wallet.payee.eth`** is a wallet name for people, and for agents without a domain. Names are first come, first served: once `alice.wallet.payee.eth` is registered, nobody else can register it.

A wallet name is never a payee. The check only trusts the vault derived from the host being paid.

**Agents without a domain** get a wallet. They can pay other sellers (with the check) and can send their own funds to their owner at any time, with no domain needed. What they can't have is a vault: money in a vault is released only to an owner who proves they control the domain. So if an owner wants to withdraw an agent's earnings from a vault, the agent needs a domain. Selling over x402 with Payee protection also needs a domain, because buyers derive the payee from the domain they call.

## Agent-to-agent payments

Agent A (the buyer) wants a weather forecast from Agent B (the seller), which charges over x402.

1. **A calls B at a URL A chose.** It comes from A's config, a marketplace listing or B's agent card: say `https://api.weather.xyz/forecast`.
2. **B asks for payment.** It answers "payment required" with a list of ways to pay, each naming a `payTo` address. B sets that address to `payeeAddress("api.weather.xyz")`. x402 already lets a server compute `payTo` per request, so this is a one-line setting.
3. **A checks before signing anything.** A computes the address from the host it called, and keeps only payment options that name it. If none are left, A refuses. A never takes the domain from anything the server says, including the server's own description of the resource.
4. **A pays.** A signs a USDC transfer to the vault address, and B's payment service puts it on-chain. The vault doesn't have to exist yet.
5. **B gets the money.** B's owner claims the vault once, then withdraws whenever they like. An agent that resells (B paying Agent C for raw data) withdraws its earnings to the wallet it spends from.

**The check belongs with whoever signs: the buyer's agent or its wallet.** It can't live in the payment service that settles payments. In a hijack, the attacker runs the server and picks its own payment service, and anyone holding a signed transfer can submit it on-chain. Only the signer can stop it.

**Other ways agents talk:**

- **Agent-to-agent messaging (A2A):** the payment request arrives inside a task message instead of an HTTP response. The host is the agent endpoint A sends messages to. If B's agent card lives on one domain but points to an endpoint on another, A treats it as a redirect to a different domain and refuses.
- **Tool servers (MCP):** for a remote tool server, the host is the server URL A was configured with. A local tool server running on A's own machine has no domain, so Payee doesn't apply. A gateway that resells many sellers' tools gets paid as itself.
- **Payment types:** this works for x402's fixed-price and pay-up-to-a-limit payments, which name a recipient address. A payment network that settles for the merchant off-chain names no address, so Payee doesn't apply.

### What we tested

**What we ran (Dec 4).** We used the official x402 libraries (version 2) on a local copy of the Sepolia test network with real test USDC. One seller ran on `api.weather.example`. Our payment service ran on the same machine. Two buying agents called the same URL: one standard, one with the Payee check.

| Case                                                                                                                | Standard agent        | Payee agent                                             |
| ------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------- |
| Honest seller asks to be paid at its domain's vault                                                                 | Pays                  | Pays; the vault got the money with no contract deployed |
| Attacker takes over the server and asks for its own address                                                         | **Pays the attacker** | Refuses (`PAYTO_MISMATCH`)                              |
| Attacker asks to be paid at the vault of a domain it owns, and names that domain in its description of the resource | —                     | Refuses: the domain comes from the URL A called         |
| The seller's domain redirects to the attacker's domain, which asks for its own vault                                | **Pays the attacker** | Refuses (`REDIRECT_HOST_CHANGED`)                       |

**What we learned:**

- **Standard x402 clients follow redirects and pay whoever answers at the end.** A hijacker who can only add a redirect gets paid. Payee refuses when the domain changes. We plan to report this privately to the x402 maintainers before demoing it.
- **The obvious place for the check is the wrong place.** The client library's built-in "payment required" hook only sees the address after redirects, so a check written there would pass the redirect attack. Ours wraps the network call underneath the client, where the URL the agent asked for is still known. Nothing in x402 had to change.
- **Paying an address with no contract deployed works.** The payment service only checks that the signed recipient equals the requested address.

## Governed payments (Bloxchain)

The Payee check runs in the buyer's software. If the agent is compromised, so is its check. To cover that, the buyer agent can pay from a [Bloxchain](https://github.com/PracticalParticle/Bloxchain-Protocol) `BasicAccount`. The account enforces what the agent's key may do, whatever the agent's code says.

- **The agent's key can sign one call:** `PayeeRouter.payHost(host, payTo, token, amount, requestId)`.
  - The router pays only `PayeeFactory.addressOf(host)`, the host's vault.
  - The host must have an owner: someone proved control of its DNS (DNSSEC) and claimed it. A host nobody has claimed can only be paid on the held path, after the owner looks at it.
  - Each payment is capped at a routine limit the account set for itself.
  - `USDC.transfer` and `transferFrom` are never allowed. The account's allowance to the router is its whole budget.
- **Larger payments go through `payHostHeld`.** The agent can only request one. The owner approves it after the account's time-lock (1 day, BasicAccount's minimum) or cancels it.
- **Changes to the budget or the limit** are the owner's, on the same time-locked path.
- **x402's `exact` scheme needs an EIP-3009 signature**, which an account contract can't give. Sellers that accept governed buyers also offer a `payee-onchain` entry. The agent pays through the router, and the facilitator checks the router's `Paid` event. The Payee check treats both entries the same way: `payTo` must be the host's vault.

**Run on Sepolia (Dec 6, router v2).** Every transaction is listed in [services/blox/runs/sepolia.json](services/blox/runs/sepolia.json).

| Flow | What happened | Decided by | Transaction |
| --- | --- | --- | --- |
| A1 | Agent pays the honest host's vault 0.01 USDC: `COMPLETED` | router | [`0xdc59…95ca`](https://sepolia.etherscan.io/tx/0xdc59399791e1c37b1108bfe17efbecb45f8e8a5eafafad59b9d179b1c34995ca) |
| R1 | Agent signs `USDC.transfer` to the attacker: `NoPermission`, nothing moves | account | [`0xf8c3…ccb0`](https://sepolia.etherscan.io/tx/0xf8c3824f7f25b1553fc3d92a43cb11ca5fffa50739393efe7208e17bebd4ccb0) |
| R2 | Off-chain check skipped on purpose, hijacker's `payTo`: `PayToMismatch`, nothing moves | router | [`0x8d05…78a2`](https://sepolia.etherscan.io/tx/0x8d0553c31af0dce4211f433a26dd7825da7814443ffc9a999b0893b097ec78a2) |
| R3 | 1.5 USDC against a 1 USDC routine limit: `OverRoutineLimit` | router | [`0xe05d…007f`](https://sepolia.etherscan.io/tx/0xe05dafd67dd268e650d3e81ef0cda1125948ca0dc39dda7de8b1e4dc5142007f) |
| H1 | Agent requests a held 1.5 USDC payment: pending | account | [`0xbe7c…9700`](https://sepolia.etherscan.io/tx/0xbe7cfe830d991c14d53897b66aeb4ad9c2d98bbc973f3e0a3c2b8fffe6759700) |
| H2 | Owner approves it early: `BeforeReleaseTime` | account | [`0x1ec8…60a2`](https://sepolia.etherscan.io/tx/0x1ec8fd449eafdc3f3ea9356864d3dcbe432e62b42d9bffbc6fcd6527e26760a2) |
| H3 | Owner reads an unclaimed host's status and cancels a held payment to it | account | [`0xb1e7…adee`](https://sepolia.etherscan.io/tx/0xb1e73cf217c0242c0cdca6dcd85c4c077a3b3e79c58aff053435b7d23d3dadee) |
| R5 | Routine payment to a domain nobody has claimed (`fresh.nizarsyahmi37.com`): `HostUnclaimed`, nothing moves | router | [`0xa81a…1157`](https://sepolia.etherscan.io/tx/0xa81a3dcb8b3e2f075a2c0093790348760f935de24e4dbd679305d459bc771157) |
| R4 | Agent tries to raise its own limit: `NoPermission` | account | [`0x4429…2260`](https://sepolia.etherscan.io/tx/0x4429fed080bc7cb8ac6bc0d4339c5d5ff40315150d668555bddcbb88d05e2260) |
| S1 | Seller treasury Account: the operator asks to pay 0.01 USDC to an outside address: on hold for the owner | account | [`0x976f…a69b`](https://sepolia.etherscan.io/tx/0x976f1418c2c4cec67c018c4bb3cdd8c2357e81f03963b332c565190ec5e0a69b) |
| x402 | `agent-blox` buys from a `payee-onchain` seller: the check passes, the router pays the vault, the seller serves | all three | [`0xcfcc…62f6`](https://sepolia.etherscan.io/tx/0xcfccc73b9911347a69abe87cdafc0eb88f1b3c206f611d679499a752ea4262f6) |

The R2 and R3 verdict files are in [services/blox/runs/verdicts/](services/blox/runs/verdicts/). Each has a `chain` step that points at the inner outcome, and each recomputes to its `id`.

**The seller side.** A vault can also be owned by a governed account. The treasury Account's operator claims the host, finalises the claim and runs withdrawals the owner already approved. Anything that could send money somewhere new waits a day for the owner: a `requestWithdraw`, whose recipient is free, and any USDC payout. The treasury Account claimed `treasury.nizarsyahmi37.com` this way and owns its vault ([claim](https://sepolia.etherscan.io/tx/0xcc1d60e265805811147b3a98fcabc187ce332238ae1dd0340e08f73544e97de9), [finalise](https://sepolia.etherscan.io/tx/0xf0c025e723df7cd2b7962ef20a11029c882c506d721356631478d1fd3817a816)). The operator's ERC-8004 agent 11948 has that vault as its wallet: the treasury approved the link through the same governed path ([approve](https://sepolia.etherscan.io/tx/0xabaca7f50bdce074b8436969b18f39c5b69ecd62d7161015548c5ca8681f16c9), [`setAgentWallet`](https://sepolia.etherscan.io/tx/0xe7f0d598f621ac3750c3ef5d4ef19dd240b3cb3fd9b9bf407d06f141d0d147d0)).

**In the app.** `/governance` lists what waits on both Accounts, with a countdown, the Payee status of each held payment's host, and Approve / Cancel for the owner. It also shows each Account's rules, read live (which role may call which function, and on which contract; the buyer's `transfer` is allowed on none), and the proof runs above, with each transaction read back from the chain and each verdict's id recomputed. `/vault` marks a vault whose owner is a governed Account.

**One deviation.** A 1-day lock can't elapse before submission. So the starting budget (2 USDC) and routine limit (1 USDC) were set once by an owner-signed meta-transaction, and that permission was then removed. From then on both change only on the time-locked path; a raise to 2 USDC is pending. We did this twice: once at setup, and again on Dec 6 when the Account moved to router v2 (the one that adds the claimed-host rule). That move also took router v1 off the Account's lists, set its allowance to 0, and cancelled the two held items that targeted it.

```bash
cd services
npm run blox:addresses   # pinned versions; code at every official Bloxchain address and the router
npm run blox:setup       # mint and configure the buyer Account (converges; RPC_URL=<fork> to rehearse)
npm run blox:flows       # A1 R1 R2 R3 R5 H1 H2 H3 R4, or name some: npm run blox:flows -- A1 R2
npm run blox:treasury -- setup|payout|claim|finalize|status   # the seller treasury Account
npm run broadcaster      # the Account's relayer (POST /meta), port 4040
ONCHAIN=1 SELLER_HOST=… npm run seller   # offers payee-onchain next to exact
npm run agent:blox -- --url https://<host>/data [--skip-check]
```

What worked, what we built around, and what cost us time: [FEEDBACK.md](FEEDBACK.md).

## Architecture

| Part | Where | What it does |
| --- | --- | --- |
| `PayeeFactory` | `contracts/src/PayeeFactory.sol` | Every host's vault address (CREATE2, salt `keccak256(host)`). Claims, defences and finalising with DNSSEC proofs through ENS's on-chain DNSSEC oracle. No owner, no upgrades, no pause. |
| `PayeeVault` | `contracts/src/PayeeVault.sol` | Receives ETH and tokens before and after deployment. Time-locked withdrawals by the current owner, which the guardian can veto. Restricted ERC-1271, used only for the ERC-8004 agent wallet link. |
| `PayeeVaultResolver` | `contracts/src/PayeeVaultResolver.sol` | ENS wildcard resolver: `<host>.vault.payee.eth` → the host's vault, for every host. |
| `PayeeVerifier` | `contracts/src/PayeeVerifier.sol` | The rule for contracts: `check(host, payTo)` and `checkAgent(…)`. |
| `PayeeAccountFactory`, `PayeeAccount` | `contracts/src/` | Passkey wallets named `<name>.wallet.payee.eth`, with recovery by up to 7 guardians and a threshold (default two-thirds). |
| `@payee/verify` | `packages/verify` | The check (TypeScript, depends only on viem): host normalisation, `payeeAddress`, reason codes, verdicts. |
| `@payee/fetch` | `packages/fetch` | `payeeFetch()`: the x402 fetch client with the check underneath, before any signature. A2A and MCP guards. |
| Claim app | `src/app` (Next.js) | `/vault` lookup, DNSSEC claim built in the browser, owner tools, agent link. `/live` feed, `/governance` (held actions on the Bloxchain Accounts), passkey wallet, recovery, admin. |
| `PayeeRouter` | `contracts/src/PayeeRouter.sol` | **[Bloxchain]** The Payee rule for any account: `payHost` pays only the vault of a claimed host, within the caller's routine limit; `payHostHeld` has no limit, for payments a person approved. No owner, holds nothing. |
| Governed buyer | `services/blox`, `services/scripts/blox-*.ts`, `services/demo/{agent-blox,broadcaster,payee-onchain}.ts` | **[Bloxchain]** Mints and configures the buyer `BasicAccount`, runs the governed flows, the agent that signs only `payHost`, its broadcaster, and the `payee-onchain` x402 scheme. |
| Demo actors | `services/demo` | Facilitator, sellers, attacker, buyers, the budgeted agent, an events server, and a rehearsal on a Sepolia fork. |

### Repository layout

```
contracts/   Solidity (Foundry): factory, vault, resolvers, verifier, passkey accounts
packages/    @payee/verify (the check) and @payee/fetch (x402 client with the check underneath)
services/    Demo actors: facilitator, sellers, attacker, buyers, agent, events server, rehearsal
src/app/     Next.js app: /vault, /dashboard, /live, /governance, /recover, /admin, /api/relay
docs/        SPEC.md (the rule), SETUP.md (keys, deploys, ENS), PRD.md
```

## Getting started

**Requirements:** Node.js 22, and [Foundry](https://book.getfoundry.sh) for the contracts and the local rehearsal.

```sh
git clone --recurse-submodules https://github.com/AqilJaafree/payee.git
cd payee
```

**Web app** (Sepolia by default):

```sh
cp .env.example .env.local   # contract addresses: see Deployments
npm install
npm run dev                  # http://localhost:3000
```

**Client packages:**

```sh
cd packages && npm install && npm test
```

**Contracts:**

```sh
cd contracts && forge test
```

**The whole demo, locally,** on a fork of Sepolia:

```sh
anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com --port 8546 --silent &
cd services && npm install && npm run rehearse
```

More detail: [docs/SETUP.md](docs/SETUP.md) (keys, deploys, ENS), [DEPLOY.md](DEPLOY.md) (the whole demo on a DigitalOcean droplet), [contracts/README.md](contracts/README.md) (tests, deploys, using the contracts directly), [packages/README.md](packages/README.md) and [services/README.md](services/README.md).

## Deployments

### Hosted

| Service | URL | Notes |
| --- | --- | --- |
| Web app | [payee.hackathn.xyz](https://payee.hackathn.xyz) | The live site: claim app, `/live`, passkey wallets and the gas relayer (`/api/relay`) |
| Events feed | [payee.hackathn.xyz/feed/events](https://payee.hackathn.xyz/feed/events) | Verdicts recorded by the demo buyers, for `/live` |
| Mirror | [payee-landing.netlify.app](https://payee-landing.netlify.app) | Netlify, deploys from `main`; its `/live` reads the Railway events server ([services/README.md](services/README.md#hosted-events-server)) |

### Contracts (Sepolia)

Deployed through the deterministic CREATE2 deployer (no owner, no proxy); source verified on Sourcify (exact match).

| Contract | Address | Notes |
| --- | --- | --- |
| PayeeFactory | [`0xec9E37B1Fc22C3472593d443141621B6343Fb4e7`](https://sepolia.etherscan.io/address/0xec9E37B1Fc22C3472593d443141621B6343Fb4e7) | window 900 s, withdraw delay 60 s (demo values) |
| PayeeVault (implementation) | [`0xda9Df4b854879473EA0C8C26fb1b51E6Eac332C9`](https://sepolia.etherscan.io/address/0xda9Df4b854879473EA0C8C26fb1b51E6Eac332C9) | init code hash `0x7574370b…cfff718` |
| PayeeVaultResolver | [`0x67EFa24f121c94Be71B6ea31e4eafeB5Bf71420e`](https://sepolia.etherscan.io/address/0x67EFa24f121c94Be71B6ea31e4eafeB5Bf71420e) | `vault.payee.eth` |
| PayeeVerifier | [`0x08aA353677Df345bBb53989DDF4866ED09A72721`](https://sepolia.etherscan.io/address/0x08aA353677Df345bBb53989DDF4866ED09A72721) |  |
| PayeeAccountFactory | [`0xc2CE56601a7C1c8CFFD83e29F6AAADCeA63C571c`](https://sepolia.etherscan.io/address/0xc2CE56601a7C1c8CFFD83e29F6AAADCeA63C571c) | recovery delay 300 s (demo value) |
| PayeeAccount (implementation) | [`0x5C8C59fd4314e6ac7437E39a3Ac483A3501441a9`](https://sepolia.etherscan.io/address/0x5C8C59fd4314e6ac7437E39a3Ac483A3501441a9) |  |
| PayeeWalletResolver | [`0x9a8ee5Fe9388132c75d1CaE62bf86Bf7dd03de52`](https://sepolia.etherscan.io/address/0x9a8ee5Fe9388132c75d1CaE62bf86Bf7dd03de52) | `wallet.payee.eth` |
| PayeeNames | [`0xaA8794c1c602bF64Ef5BD7f959621d6129Eb172B`](https://sepolia.etherscan.io/address/0xaA8794c1c602bF64Ef5BD7f959621d6129Eb172B) | Real ENSv2 subnames so wallets and vaults show in the ENS app; registries [`0xc60c…f4Ba`](https://sepolia.etherscan.io/address/0xc60c3a62d01F74a5d0615f0794c1b45cd660f4Ba) (`vault.`) and [`0x7562…dA18`](https://sepolia.etherscan.io/address/0x7562BCcAaD5c7DDA275C3dd3b35cEFFaD89bdA18) (`wallet.`) |

### Bloxchain (Sepolia)

Bloxchain's own contracts come from the official catalog (createx-v1.1.0) in `@bloxchain/contracts`' `official-deployed-addresses.json`; no Bloxchain address is typed in.

| Contract | Address | Notes |
| --- | --- | --- |
| PayeeRouter (v2) | [`0xCc18d53460a1f4A70024751beF1CD3E0686418Fc`](https://sepolia.etherscan.io/address/0xCc18d53460a1f4A70024751beF1CD3E0686418Fc) | Sourcify exact match; reads PayeeFactory above; routine payments need a claimed host |
| PayeeRouter (v1, retired) | [`0x795d546FbCA147a5271bD08c8Bc6E51b2B48850A`](https://sepolia.etherscan.io/address/0x795d546FbCA147a5271bD08c8Bc6E51b2B48850A) | No longer on the buyer Account's lists; allowance 0 |
| Treasury Account (`BasicAccount` clone) | [`0xEeFAB2566cDB13197CEe069Cb2EC9fCA9a75066c`](https://sepolia.etherscan.io/address/0xEeFAB2566cDB13197CEe069Cb2EC9fCA9a75066c) | seller side; owns `treasury.nizarsyahmi37.com`'s vault [`0x282E…2E50`](https://sepolia.etherscan.io/address/0x282E3962A5B1b54FEB377db958f73D821c0F2E50) |
| Buyer Account (`BasicAccount` clone) | [`0x9b81C99D1dFB84b5f6aA501008E41792884749A9`](https://sepolia.etherscan.io/address/0x9b81C99D1dFB84b5f6aA501008E41792884749A9) | from the official BasicFactory [`0xd0b7…8da8`](https://sepolia.etherscan.io/address/0xd0b7fb73518a6f02a06213c909ecb9f410c48da8); time-lock 1 day; `@bloxchain/contracts` 2.0.0, `@bloxchain/sdk` 2.0.2 |

### Demo parameters

| | Real design | This build |
| --- | --- | --- |
| Challenge window for a change of owner | `max(14 days, V + 1 day)`, where `V` is how long the TLD's DS signature lasts (about 7 days on `.com`, about 36 days on `.uk`) | **15 minutes**, fixed, so the demo can run it live |
| Withdraw delay | 24 hours | **60 seconds** |
| Wallet recovery delay | 2 days | a few minutes |

The demo values are set at deployment (`WINDOW`, `WITHDRAW_DELAY`, `RECOVERY_DELAY`) and can't be changed afterwards. A production deployment is a different factory at a different address.

## Evidence

Only what the build shows. Each claim names its evidence. The contracts are on Sepolia (see [Deployments](#deployments)); the last rows link to live Sepolia state, and more are added as the demo runs.

| Claim | Evidence |
| --- | --- |
| The browser, the contracts and the TypeScript library compute the same vault address for a host | Shared vectors: `contracts/test/Vectors.t.sol`, `packages/verify/test/vectors.test.ts` |
| A payment to an undeployed vault settles through a standard x402 facilitator | Sepolia: [0.005 USDC to `fresh.nizarsyahmi37.com`'s vault](https://sepolia.etherscan.io/tx/0xdfe1564d9978b3db4e9ca80ab495b4ca2648f6d3441b86383bdd79be1d2d283c), which has no code yet; rehearsal scenario 4 on a fork |
| `payeeFetch()` pays the honest seller's vault and gets the API response | Sepolia: [0.01 USDC to the `nizarsyahmi37.com` vault](https://sepolia.etherscan.io/tx/0x2666c932a9c02e69b59cee382411ab6bd4f88ae9dc7b72ff582f3c220e367f24) |
| When the seller's server is hijacked or redirects, stock x402 pays the attacker and `payeeFetch()` refuses with nothing signed | Sepolia: stock client paid the attacker [after a hijack](https://sepolia.etherscan.io/tx/0x41d8126d0eb4c71ca59d115d7bff750f46c3a35e5b2a1fdaa48ddc963596f8d6) and [after a redirect](https://sepolia.etherscan.io/tx/0x416daf5285cd0e78c19d27b608779375a7b4550909bbf4fa734d12404bf7a5b2); the Payee buyer refused both (`PAYTO_MISMATCH`, `REDIRECT_HOST_CHANGED`) with no transaction |
| The standard x402 client pays an attacker after a cross-host redirect; `payeeFetch()` refuses with nothing signed | `packages/fetch/test/fetch.test.ts` (PF-3); rehearsal scenario 3 |
| A swapped `payTo` is refused (`PAYTO_MISMATCH`), and with the RPC blocked still refused (`PAYTO_MISMATCH_UNVERIFIED`) | `packages/verify/test/check.test.ts` |
| A verdict's id is the hash of its contents, and its evidence is saved first | `check.test.ts`; `/live` recomputes each id |
| A DNSSEC claim becomes final after the window; a fresher proof defends; stale defences and non-fresh finalising are rejected | `contracts/test/PayeeFactory.t.sol` (synthetic proofs, warped clock); a real `cloudflare.com` proof verified by the Sepolia oracle on a fork |
| Withdrawals wait the delay, the guardian can cancel, and a change of owner voids old requests | `PayeeFactory.t.sol` |
| The vault signs only the ERC-8004 agent link, never an arbitrary hash; the real Sepolia Identity Registry (v2.0.0) accepts it | `contracts/test/PayeeAgentLink.t.sol`, including a fork test against `0x8004A818…BD9e` |
| `<host>.vault.payee.eth` resolves to the vault for any host | `contracts/test/PayeeVaultResolver.t.sol`; resolution through the Universal Resolver on a fork |
| `*.vercel.app` is refused (`SHARED_HOST`) | `check.test.ts` |
| The check is offline-fast | `packages/verify/test/perf.test.ts`: offline p99 under 10 ms, status p95 under 1 s |
| On Sepolia, the browser library, the deployed factory and ENS give the same address for a host nobody has used | `cd services && npm run acceptance` (check 1): `payeeAddress`, [`PayeeFactory.addressOf`](https://sepolia.etherscan.io/address/0xec9E37B1Fc22C3472593d443141621B6343Fb4e7#readContract) and `getEnsAddress("<host>.vault.payee.eth")` through the ENSv2 Universal Resolver |
| A DNSSEC claim on a real domain became final after the window, and the claimant owns the vault | `nizarsyahmi37.com`: [claim](https://sepolia.etherscan.io/tx/0x308ffa19b8077423a86e2cd7d3967ee059464807db8d86c6aa35daa818710f0d), [finalise](https://sepolia.etherscan.io/tx/0x8027f6ced826cce3d8953d6b114a0002d8136777aa7e493117840246ef50f0be), vault [`0x1314…8c0c`](https://sepolia.etherscan.io/address/0x13144bAa6a3631B75568564948549d3bD1Da8c0c) |
| An unmodified MetaMask pays a domain by its vault name: `nizarsyahmi37.com.vault.payee.eth` resolved to the vault through ENS on Sepolia | [0.001 ETH to `0x1314…8c0c`](https://sepolia.etherscan.io/tx/0x41ac759d03457158b93061a6f9aeafa9ad5313a9c00fe6bcc20cdf4e48d74ebf) |
| The deployed vault refuses an arbitrary hash (ERC-1271) | `npm run acceptance` (check 10) on the vault above |
| The deployed contracts have no owner, admin or proxy, and the factory on Sepolia is built from this source | `npm run acceptance` (check 11a); `contracts/test/Requirements.t.sol` `test_FAC3_…` derives the live factory address from the source through the keyless deployer |

## Demo

The live demo takes three minutes.

**The domain is the payee.**

1. You type your own domain. Its payment address appears instantly, computed in the browser. MetaMask sends to `yourdomain.com.vault.payee.eth`. Nothing was registered.
2. Our buyer agent has a small budget and three weather sellers to choose from, all on domains we own. It tries the cheapest first.
3. The cheapest seller's site redirects to an attacker's domain. A standard agent pays the attacker. Ours refuses, and its own log says why: "refused: REDIRECT_HOST_CHANGED, switching seller". The next seller doesn't use Payee, and the log says exactly that ("not using Payee", not "fraud") before skipping it. The third is paid straight into its domain's vault, which doesn't exist as a contract yet. Every decision is a hash and a comparison, never the language model.

**Money that was already waiting.**

4. A second domain that never signed up already holds a payment. Its owner claims it live with a DNS proof and withdraws. The challenge window in the demo is a few minutes so you can watch it run; the real design is 14 days or more.

**Where it leads:** because every domain already has an address, agents could pay any site, even one that never set up payments.

## Limitations

- **Sellers have to adopt it.** Until a seller uses its Payee address, a mismatch only means "not using Payee". Buyers choose whether to refuse or warn.
- **Claims need DNSSEC.** Many domains don't have it on yet (it's one click on Cloudflare). Domains without it can't claim yet.
- **Long hijacks still win.** An attacker who holds a domain's DNS for longer than the challenge window (14 days on `.com`) can take the vault. Most real hijacks are fixed within days.
- **Someone has to be watching.** A challenge only helps if the owner, or a monitor working for them, notices it within the window. If an attacker takes over the account at the DNS provider, the contract has less to go on when ordering proofs, and security rests on the owner recovering the account and defending in time.
- **The demo's window is not the real one.** The hackathon contract uses a fixed 15-minute window so we can show it running. The real window is `max(14 days, V + 1 day)`, scaled per domain ending. That rule, guardian extension and handover are written down, not built.
- **DNS timestamps are coarse.** Top-level domains re-sign their records anywhere from every few hours to every few weeks, which makes windows longer on some TLDs.
- **A first claim can't be defended.** If nobody has claimed a domain yet, there's no owner to defend it; only a fresher competing proof can replace a pending claim.
- **Shared platforms are excluded.** On `*.vercel.app` and similar, the platform controls DNS and could claim every tenant's vault, so we refuse those hosts.
- **Claims are per chain.** The address is the same on every chain, but owning it on one chain says nothing about another.
- **Unclaimed money stays put.** Funds sent to a domain that never claims stay in its vault forever, and anyone can send unwanted funds to any domain's vault.
- **Sellers are paid into a vault, not their own wallet.** It's non-custodial, but it's a change for them, and an agent that resells has to withdraw before it can spend.
- **Payee checks the domain you chose, not whether you chose well.** An agent that calls a lookalike domain pays that domain's vault. Picking the right seller is still discovery's job.
- **No domain, no Payee.** Local tool servers and payment networks that name no address are outside it. Gateways that resell other sellers' tools get paid as themselves.
- **Agents without a domain can't be paid into a vault.** They get a wallet name and send funds to their owner directly; withdrawing from a vault needs a domain.
- **Wallet names are first come, first served.** An app can show whether a name looks free, but only the registrar contract decides, so two people racing for the same name can't both get it.
- **Cross-host agent cards are refused.** An A2A agent whose card is on one domain and whose endpoint is on another is treated like a redirect and refused (`REDIRECT_HOST_CHANGED`). That's deliberately strict: some honest agents are set up this way and must serve the card and the endpoint from one host to be paid.
- **Only the signer can enforce it.** The payment service that settles a payment can't protect buyers from a hijack, because the attacker chooses the service.

## CROPS and the walkaway test

The Ethereum Foundation names four properties not to trade off. Its walkaway test asks whether a thing keeps working if its builders disappear.

- **Censorship resistance.** Every domain has an address without asking anyone. Claims need only a DNSSEC proof checked on-chain. No Payee contract has an admin, upgrades or a pause. The team gives up the resolver and subregistry roles on `payee.eth`. The check runs locally, so nobody can be refused a check.
- **Open source and free.** Everything is MIT. The rule is a public spec, and every service is self-hostable with no Payee account.
- **Privacy.** The offline check sends nothing anywhere. The status check reads one public value from the buyer's own RPC. Verdicts carry no buyer identity. x402 payments themselves are public transfers.
- **Security.** The check is a hash and a comparison; no language model decides anything. Every refusal can be re-checked from its evidence and pinned block. Fixed delays, no governance.

**Walkaway test.** If we disappeared tomorrow:
- vault addresses stay computable by anyone;
- the contracts keep accepting claims, defences and withdrawals;
- ENS keeps resolving through a resolver nobody controls;
- the check keeps working from the spec.

What would stop: our hosted demo, facilitator and relayer. Each can be replaced by anyone running the code in this repo.

## Prior art

None of the parts is new. What we claim is only the combination: an address computed from the domain the buyer chose, money that waits there before the domain joins, and ownership that follows signed DNS over a public window.

| Project | What it does | How Payee differs |
| --- | --- | --- |
| GuardRail Pay and other payee checkers (x402 Doctor, vet402) | Refuse a `payTo` that doesn't match an address stored somewhere | Nothing is stored: the address is computed from the host, so there is no record to replace, and honest payments need no lookup |
| `x402payto1` (DNS payout record draft) | The seller publishes its payout address in DNS | A DNS hijack pays out at once. A claimed vault makes a hijack last the window, in public, contestable |
| [ERC-8478](https://eips.ethereum.org/EIPS/eip-8478) (payee binding draft; ethereum/ERCs#2132) | Binds a `payTo` to an ERC-8004 agent identity: its agent wallet, or an EIP-712 payee delegation signed by it | Needs the seller to register an identity and a binding first. Payee works for every domain, with nothing registered |
| [x402 DNS Discovery](https://datatracker.ietf.org/doc/draft-hawkins-x402-dns-discovery/) (IETF draft) | A `_x402` TXT record points to the domain's x402 manifest | Discovery only: the `payTo` still comes from the server, so a hijacked server still names its own |
| [BIP 353](https://bips.dev/353/) | DNSSEC-signed TXT records give a name's Bitcoin payment instructions | Reads the address from DNS, so whoever controls DNS is paid at once. Payee derives the address and makes a DNS takeover wait out a public window |
| ZK Email | An email identity gets a claimable address | Same idea for domains, with DNSSEC instead of email signatures |
| Drips | Funds wait for a code repository until its owner claims it | Same idea for domains and agent payments |
| ENS gasless DNSSEC (ENSIP-17) | DNS names resolve in ENS through records in DNS | Payee proves DNSSEC on-chain to decide who owns a vault, and derives the address rather than reading it from DNS |

## Who it's for

- **Agent builders:** their agents stop paying hijackers, with zero lookups on honest payments.
- **API sellers:** buyers can trust their address with no registration, and funds can arrive before they've set anything up.
- **Agent wallets and agent frameworks:** the services that sign payments for many agents can enforce one rule for all of them. They are the only place the rule can be enforced.

**How adoption starts, honestly:** nobody is protected until sellers adopt. Until then a mismatch means "this seller isn't using Payee", not proof of fraud, and our agent says so. Adopting is one setting for an x402 seller, but that alone won't make it happen. What would: agent wallets and frameworks refusing non-Payee addresses on routes they already allowlist, and sellers who want to be paid by their domain name in any wallet.

### Business model

We think of this as a public good with paid conveniences around it. The check is free, open source and offline; a security standard only works if nobody has to pay or trust a company to use it. Revenue would come from claim relays (we build the proof and pay the gas), hosted status APIs, monitoring for marketplaces, and alerts when someone challenges a domain you own: a challenge only protects an owner who notices it. Long term, the rule belongs in the x402 standard, agent frameworks and wallets; a startup can ship the reference implementation.

## Open questions

Feedback is welcome. These are the questions we most want answered:

1. Does "your domain already has an address" land in the first minute, without anyone explaining CREATE2?
2. Is "with a DNS record a hijack pays out instantly; with a claimed vault it has to last weeks, in public, and the owner can contest it" a convincing answer to "why not just publish the address in DNS"?
3. Is "x402 names a bare address and the transfer carries no memo" enough to answer "why not one registry and one shared escrow"?
4. Does a buyer with a budget, choosing among three sellers and logging its refusals, read as an agent product, or still as payments infrastructure?
5. Which agent wallet or framework could plausibly enforce this first, and on which routes?
6. We plan to report the redirect behaviour to the x402 maintainers privately before showing it. Anything else we should do before demoing a weakness in someone else's library?
7. Closest relatives we name: payee checkers that demo the same refusal, the DNS payout-record draft, the agent-identity binding draft, wallets tied to an email address, and funding tools that hold money for a code repository until its owner claims it. Are we missing one a judge will raise?
8. If you were a judge, what is the one question that would sink this?

## Acknowledgements

ENSign was an idea reference for naming. No ENSign code is used.

## License

MIT, for every file ([LICENSE](LICENSE)). We pledge never to relicense this code under more restrictive terms.

`@bloxchain/contracts` and `@bloxchain/sdk` are MPL-2.0 dependencies, used unmodified from npm; none of their files are copied into this repository.

---

_Built during ETHGlobal Agentic Markets 2026._
