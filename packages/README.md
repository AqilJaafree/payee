# Payee client packages

| Package | What it is | Depends on |
| --- | --- | --- |
| `@payee/verify` | The Payee check (PRD §6): derive a host's vault address, compare it with an x402 `payTo`, explain a mismatch, write a `payee-verdict/2`. No keys, no payments. | viem |
| `@payee/fetch` | `payeeFetch()`: the x402 fetch client with the check before any signature, plus A2A and MCP helpers. | `@payee/verify`; `@x402/fetch` (peer) |

## Use

```ts
import { x402Client } from "@x402/core/client";
import { payeeFetch, PayeeRefusal } from "@payee/fetch";

const config = {
  chains: {
    "eip155:11155111": {
      rpcUrl: process.env.RPC_URL,                 // yours; only used at `status` level
      factory: process.env.PAYEE_FACTORY,          // PayeeFactory
      vaultInitCodeHash: process.env.PAYEE_VAULT_INIT_CODE_HASH, // PayeeFactory.vaultInitCodeHash()
    },
  },
};

const pay = payeeFetch(fetch, client, {
  config,
  policy: {
    level: "status",   // or "offline": never reads a chain
    mode: "strict",    // or "warn": NOT_ADOPTED etc. go to onWarn
    assets: [{ network: "eip155:11155111", asset: USDC, maxPerCall: 1_000_000n, maxPerPeriod: 10_000_000n }],
  },
});

try {
  const res = await pay("https://api.weather.xyz/forecast");
} catch (e) {
  if (e instanceof PayeeRefusal) console.log(e.reason, e.verdict); // nothing was signed
}
```

`payeeFetch(fetch, client, options)` is `wrapFetchWithPayment(payeeGuard(fetch, options), client)`. The guard sits **under** x402, so it sees the URL that was asked and the URL that answered; x402's own `onPaymentRequired` hook only gets the URL after redirects. On a 402 it runs `check`, then either throws `PayeeRefusal { reason, verdict }` or passes x402 a payment request listing only the entries whose `payTo` is the host's vault. A paid retry is never sent to another host. It never reads `resource.url` and never calls Payee's servers.

Other transports:

- `guardA2APayment({ endpoint, cardUrl, paymentRequired, ...options })`: the task's `x402.payment.required`; an agent card whose endpoint is on another host is `REDIRECT_HOST_CHANGED`.
- `guardMcpPayment({ serverUrl, structuredContent, ...options })`: `serverUrl: null` for stdio (`NO_HOST`).

Both return the filtered payment request to sign with your x402 client, or throw `PayeeRefusal`.

`@payee/verify` on its own: `normalizeHost(input)`, `payeeAddress(host, { factory, vaultInitCodeHash })`, `check({ requestUrl, finalUrl, paymentRequired, config, policy, agentRef?, transport? })`, `verifyVerdictId(verdict)`, `REASON_TEXT`.

## Verdicts

`check` saves the payment request it was shown (and an agent's registration file, if any) to the evidence store before it returns, and cites the paths in the verdict. `id` is keccak256 of the canonical JSON (sorted keys, no whitespace) of the verdict without `id`; `findingId` = keccak256(abi.encode(host, reason, observed payTo)), the same for the same finding. No buyer address or other identity is recorded. `fileEvidence(dir)` (Node) writes the files under `dir`.

## Shared vectors

`verify/test/vectors.inputs.json` lists host inputs and their normalised form. `contracts/script/Vectors.s.sol` turns the normalised hosts into `verify/test/vectors.json` (hostHash, `isValidHost`, `addressOf` from a demo `PayeeFactory` at its deterministic address); `contracts/test/Vectors.t.sol` fails when the contracts drift from that file, and the TypeScript tests check `normalizeHost` and `payeeAddress` against it.

```sh
cd contracts && forge script script/Vectors.s.sol   # after a contract change
cd packages && npm install && npm test              # 29 + 15 tests; the live-chain test needs anvil with the demo factory
```

## Notes

- Shared hosting (`SHARED_HOST`) uses a curated list of platform suffixes, mostly from the Public Suffix List's private section; extend it with `config.sharedSuffixes`.
- Agent checks read ERC-8004 `tokenURI(agentId)` and `getAgentWallet(agentId)`, and accept a registration whose `services[]` or `endpoints[]` has an http(s) endpoint on the host.
- `PayeeFactory.isValidHost` accepts dotted-quad strings; `normalizeHost` rejects IP addresses first, so the library never derives a vault for one.
