# The Payee check

**Version:** `payee-verdict/2` · **Status:** draft for the hackathon build · **License:** MIT

This spec lets anyone implement Payee's buyer-side check without Payee's code. `@payee/verify` (TypeScript) and `PayeeVerifier` (Solidity) are reference implementations. Where they disagree with this document, this document is right and they have a bug.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. The rule

> A payment for a request to `host` may go only to `payeeAddress(host)`.

The buyer derives the address itself, from the host it chose to call, before it signs anything. Nothing the server sends can change the derived address. A server can still name any `payTo`. The protection is that the buyer refuses to sign a `payTo` that doesn't match.

The check runs where the payment is **signed**: the agent, or the wallet that signs for it. It doesn't help to run it at a facilitator. An attacker who controls the server also picks the facilitator, and anyone holding a signed EIP-3009 authorisation can submit it on-chain.

## 2. Host normalisation

Turn the URL the buyer asked for into a host as follows:

1. Trim whitespace. Refuse input that contains `*`.
2. If the input has no scheme, read it as `https://<input>`. Refuse a URL with a scheme but no authority (`mailto:`, `data:`). A bare `host:port` is allowed.
3. Parse with the WHATWG URL standard and take `hostname`. This lowercases, converts IDNA to punycode (`xn--…`), and drops userinfo, port, path, query and fragment.
4. Drop one trailing dot.
5. Refuse IPv6 literals (`[…]`) and dotted-quad IPv4 addresses.
6. The result MUST satisfy `isValidHost`:
   - 1 to 253 characters long;
   - at least two dot-separated labels;
   - each label 1 to 63 characters, using only `a-z`, `0-9` and `-`.

`hostHash = keccak256(utf8(host))`. Subdomains are distinct hosts: `api.weather.xyz` ≠ `weather.xyz`.

Shared test vectors: `packages/verify/test/vectors.inputs.json` holds inputs and expected hosts. `packages/verify/test/vectors.json` holds hosts and expected addresses, generated from the contracts.

## 3. The address

A host's vault address is fixed before anything is deployed:

```
payeeAddress(host) = CREATE2(deployer = factory, salt = hostHash, initCodeHash)
                   = address(keccak256(0xff ‖ factory ‖ hostHash ‖ initCodeHash)[12:])
initCode           = 0x602c3d8160093d39f3 ‖ 0x3d3d3d3d363d3d37363d73 ‖ implementation ‖ 0x5af43d3d93803e602a57fd5bf3
```

`initCode` is Solady's minimal proxy (`LibClone.clone`) of the vault implementation. A buyer needs only two constants per chain, `factory` and `initCodeHash`, which it can read from `PayeeFactory.vaultInitCodeHash()`. They are configuration, never fetched from the seller.

| Chain | `factory` | `initCodeHash` |
| --- | --- | --- |
| Sepolia (demo: 15-minute window, 60-second withdraw delay) | `0xec9E37B1Fc22C3472593d443141621B6343Fb4e7` (deployed, block 12273790) | `0x7574370b67178bdc7497e70fc2669e1ba855392908558674206e076fafcff718` |

## 4. Inputs

| Input | Meaning |
| --- | --- |
| `requestUrl` | The URL the buyer asked for, **before** any redirect. The host comes only from here, never from the server's `resource.url`. HTTP: the request URL. A2A: the JSON-RPC endpoint. MCP: the remote server URL; a stdio server has none. |
| `finalUrl` | HTTP only: the URL that answered, after redirects. |
| `paymentRequired` | The parsed x402 payment request. v2: the base64 `PAYMENT-REQUIRED` header. v1: the response body. A2A: `x402.payment.required` task metadata. MCP: the tool result's `structuredContent`. |
| `policy.level` | `status` (default) reads the chain to explain a mismatch. `offline` never reads the chain. |
| `policy.mode` | `strict` (default) refuses every soft failure. `warn` returns soft failures (`NO_HOST`, `NOT_ADOPTED`, `PAYTO_MISMATCH_UNVERIFIED`, `CHAIN_UNREACHABLE`) for the caller to decide. |
| `policy.networks`, `policy.assets` | Allowed CAIP-2 networks; allowed assets, each with optional `maxPerCall` and `maxPerPeriod` (default period 86400 s). |
| `agentRef` | Optional: an ERC-8004 `agentRegistry` (CAIP-10) and `agentId`. |

## 5. Steps

Run them in order. The first failure is the verdict.

1. **Host.** Normalise the host of `requestUrl` (section 2).
   - No host: `NO_HOST` (soft).
   - `finalUrl`'s host differs from it: `REDIRECT_HOST_CHANGED`. The same applies when an A2A agent card names an endpoint on a different host from the card's.
   - The host is under a shared-hosting suffix (the private section of the Public Suffix List: `vercel.app`, `workers.dev`, `github.io`, …): `SHARED_HOST`. The platform controls that DNS, so it could claim every tenant's vault.
2. **Derive.** `expected = payeeAddress(host)` on every configured chain with a factory. This is computed locally and needs no network.
3. **Agent** (only with `agentRef`).
   - The agent's registration file MUST name an endpoint on `host`, otherwise `AGENT_HOST_MISMATCH`.
   - `getAgentWallet(agentId)` MUST equal `expected`, otherwise `AGENT_WALLET_MISMATCH`.
4. **Match.** Keep the `accepts` entries that meet all of these:
   - `payTo` equals `expected`, compared as checksummed EVM addresses;
   - the network has a factory;
   - the asset is allowed.

   A `payTo` that isn't an address (for example `"merchant"`) never matches. If nothing matches:
   - no entry was on a Payee network: `NETWORK_NOT_SUPPORTED`;
   - only the asset was wrong: `ASSET_NOT_ALLOWED`;
   - otherwise go to step 5.
5. **Explain a mismatch.** The `payTo` is already known not to be the vault; this step says why.
   - `offline`: `PAYTO_MISMATCH_UNVERIFIED` (soft).
   - `status`: read `PayeeFactory.status(hostHash)` at one pinned block.
     - `claimed` or `changePending`: `PAYTO_MISMATCH`. The host uses Payee, and this isn't its vault.
     - `unclaimed` or `claimPending`: `NOT_ADOPTED` (soft). The seller isn't using Payee.
     - The read fails or times out: `PAYTO_MISMATCH_UNVERIFIED` (soft), the same as offline.
6. **Pending change** (`status` level, on a match).
   - Read `status` at one pinned block. If the read fails: `CHAIN_UNREACHABLE` (soft). This fails closed.
   - `changePending` adds the warning `OWNER_CHANGE_PENDING`, and the payment is still allowed. Funds land in the vault, and nobody can withdraw them before the change is final. The owner and guardian control the vault during the window.
7. **Limits.** The amount MUST be within `maxPerCall` and, together with what this buyer has paid on the same network and asset in the period, within `maxPerPeriod`. Otherwise `AMOUNT_OVER_LIMIT`.
8. **Pass.** `OK`, with the matching entries. Only these may be handed to the signer.

Further requirements:

- A refusal MUST produce no signature at all.
- A paid request MUST NOT follow a redirect to another host.
- The check MUST NOT contact Payee's servers. Its only network access is the chain RPC the buyer configured, and only in `status` level.

## 6. Reason codes

| Code | Kind | Meaning |
| --- | --- | --- |
| `OK` | pass | The payment address is this host's Payee vault. |
| `REDIRECT_HOST_CHANGED` | fail | The answer came from a different host than the one asked. |
| `NO_HOST` | soft | There is no host to check (for example a local stdio server). |
| `SHARED_HOST` | fail | The host is on a shared platform whose owner controls every tenant's DNS. |
| `AGENT_HOST_MISMATCH` | fail | The agent's registration doesn't name an endpoint on this host. |
| `AGENT_WALLET_MISMATCH` | fail | The agent's registered wallet isn't this host's Payee vault. |
| `NETWORK_NOT_SUPPORTED` | fail | None of the payment options is on a network Payee can check. |
| `ASSET_NOT_ALLOWED` | fail | The matching payment option uses an asset the policy doesn't allow. |
| `PAYTO_MISMATCH` | fail | This host uses Payee, but the server asked to be paid somewhere else. |
| `PAYTO_MISMATCH_UNVERIFIED` | soft | The payment address isn't this host's Payee vault (not checked on-chain). |
| `NOT_ADOPTED` | soft | This seller isn't using Payee, so the payment address can't be checked. |
| `AMOUNT_OVER_LIMIT` | fail | The amount is over the limit. |
| `CHAIN_UNREACHABLE` | soft | The chain couldn't be read, so the check couldn't finish. |
| `OWNER_CHANGE_PENDING` | warning | Someone is claiming this host. Payments still land in its vault. |

"Soft" means a refusal in `strict` mode and a decision for the caller in `warn` mode. `NOT_ADOPTED` means the seller isn't using Payee. Implementations MUST NOT word it as fraud.

On-chain (`PayeeVerifier`), `check(host, payTo)` returns `OK = 0`, `PAYTO_MISMATCH = 1`, `NOT_ADOPTED = 2`, `AGENT_WALLET_MISMATCH = 3` (from `checkAgent`), or `INVALID_HOST = 4`. The caller normalises the host.

## 7. Verdict format

Every check produces a verdict, pass or fail:

```json
{
  "version": "payee-verdict/2",
  "id": "0x…",
  "checkedAt": "2026-12-05T03:12:44.123Z",
  "host": "api.weather.xyz",
  "network": "eip155:11155111",
  "expected": "0xVault…",
  "result": "fail",
  "reason": "PAYTO_MISMATCH",
  "warnings": [],
  "steps": [
    { "kind": "compute", "path": "payeeAddress(api.weather.xyz)", "chain": "eip155:11155111", "read": "0xVault…", "holds": true },
    { "kind": "http", "path": "GET https://api.weather.xyz/forecast", "field": "accepts[0].payTo",
      "expect": { "equals": "0xVault…" }, "read": "0xAttacker…", "holds": false, "evidence": ["evidence/1a2b3c4d-402-response.json"] },
    { "kind": "chain", "chain": "eip155:11155111", "block": 7712345, "path": "PayeeFactory.status(hostHash)", "read": "claimed", "holds": true }
  ],
  "evidence": ["evidence/1a2b3c4d-402-response.json"],
  "findingId": "0x…"
}
```

- **`id`** is `keccak256(utf8(canonicalJson(verdict without id)))`. Canonical JSON means:
  - keys are sorted at every level;
  - there is no whitespace;
  - bigints are written as decimal strings;
  - `undefined` fields are omitted.

  Anyone can recompute `id`, so an edited verdict is detectable.
- **`findingId`**, on failures only, is `keccak256(abi.encode(string host, string reason, string observedPayTo))`. The same finding repeated gets the same id.
- **`steps[].kind`** is one of `host`, `compute`, `http`, `chain`, `agent` or `policy`. Each step records what was read, what was expected, and whether it held.
- **Evidence:**
  - Evidence (the payment request as received, agent registration files) is saved **before** a verdict is returned or a refusal reported.
  - Evidence is content-addressed: `evidence/<first 8 hex of keccak256(content)>-<name>.json`.
  - Verdicts are never re-rolled.
- Verdicts contain **no buyer identity**: no buyer address, key or request headers.

## 8. What this does not cover

- **Claiming a host.** That is DNSSEC proof of a `_payee.<host> TXT "payee=0x…"` record, a challenge window, then finalising. It is defined by `PayeeFactory` (see `contracts/README.md`). A buyer only needs sections 2 to 7.
- **Multi-label public suffixes** such as `co.uk`. They are not treated specially yet.
- **Trust on first use** (remembering hosts that have adopted Payee). It is not part of the rule.
