# Payee services

Scripts and demo actors. Keys live in `.env.keys` (git-ignored, mode 600; `npm run keys` makes them). Every script reads `<ROLE>_PRIVATE_KEY` from the environment first, then from that file, and prints only addresses.

| Command | What it is |
| --- | --- |
| `npm run keys` | Generate the demo keys; writes `.env.keys` and `keys.addresses.json` |
| `npm run proof -- <host>` | Record a DNSSEC proof of `_payee.<host>` TXT into `proofs/<host>/` |
| `npm run acceptance` | Read-only checks against Sepolia for acceptance 1, 10 (non-magic signature), 11 (no owner/admin/proxy; ENS roles left after RES-5) and 12 (`SHARED_HOST`). No key, no transaction. `RPC_URL` optional |
| `npm run facilitator` | FCL-4: an x402 facilitator in process (`/supported`, `/verify`, `/settle`) for `exact` on one chain. Gas from `FACILITATOR` |
| `npm run seller` | DEMO-1: an ordinary x402 seller whose `payTo` is `payeeAddress(SELLER_HOST)`. `REDIRECT_TO` makes it 302 instead (DEMO-7) |
| `npm run attacker` | DEMO-2: the same seller asking to be paid to `ATTACKER` |
| `npm run buyer -- --mode plain\|payee --url <url>` | DEMO-3: stock `@x402/fetch` (`BUYER_PLAIN`), or the same client with the Payee check underneath (`BUYER_PAYEE`) |
| `npm run agent -- --budget 0.03 --calls 3 --sellers <url,…>` | DEMO-8: quotes every seller, checks each, pays the cheapest that passes within its budget |
| `npm run rehearse` | DEMO-5 (local): all of the above on an anvil fork of Sepolia, end to end |
| `npm run events` | EVT-1: serves the verdicts Payee buyers recorded (`GET /events`, `/verdicts/<id>.json`, `/evidence/<file>`) on `PORT` (4030) for the web app's `/live` page (`NEXT_PUBLIC_EVENTS_URL`). With `INGEST_TOKEN` set it also takes uploads at `POST /ingest` |
| `npm run buyer:live -- …`, `npm run agent:live -- …` | The same buyer and agent, also uploading each verdict and its evidence to the hosted events server named in `.env.events` (`EVENTS_INGEST_URL`, `EVENTS_TOKEN`; git-ignored) |

## Settings

All actors share these (defaults: the local rehearsal).

| Variable | Default |
| --- | --- |
| `RPC_URL`, `CHAIN_ID` | `http://127.0.0.1:8546`, `11155111` |
| `VAULT_FACTORY`, `VAULT_INIT_CODE_HASH` | the demo factory (`WINDOW` 900, `WITHDRAW_DELAY` 60) |
| `USDC`, `USDC_NAME`, `USDC_VERSION` | Sepolia USDC, `USDC`, `2` |
| `FACILITATOR_URL` | `http://127.0.0.1:4020` |
| `DEMO_HOSTS` | Local only: `host=port,…` sends those hosts to `127.0.0.1:<port>` and reports the logical URL, so the check runs on real host names without DNS |

| `VERDICT_DIR` | `services/verdicts/` (git-ignored). Every Payee check a buyer or the agent runs writes `verdicts/<id>.json`, its evidence, and a line in `events.jsonl` |

Seller: `SELLER_HOST` (required), `PORT` (4101), `PRICE` in USDC (0.01), `PAY_TO` (address or key role), `REDIRECT_TO`, `MAX_TIMEOUT` (120 s), `LABEL`.

## Hosted events server

`Dockerfile.events` (build context: the repo root) runs `npm run events` with `HOST=0.0.0.0` and `VERDICT_DIR=/data`; mount a volume there. Set `INGEST_TOKEN` and `ALLOW_ORIGIN` (the web app's origin) on the host, and put the same token in `.env.events` with `EVENTS_INGEST_URL`. Uploads are checked: evidence must hash to its content-addressed path, and a verdict's id must match its event. A failed upload is logged and never stops a buyer.

## Local rehearsal

```sh
anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com --port 8546 --silent &
npm run rehearse
```

It deploys the demo factory if it's missing, gives the demo keys fork ETH and 1 USDC each, and claims `api.weather.xyz` for `SELLER_OWNER` with a synthetic proof. To do that it replaces the fork's DNSSEC oracle with a mock, so the claim only exists on this fork. Then it starts the facilitator, four sellers and two attackers, and runs:

| Scenario | Plain x402 | Payee |
| --- | --- | --- |
| 1 Honest seller, claimed host | pays the vault | pays the vault |
| 2 Same host, hijacked server (`payTo` = attacker) | pays the attacker | refuses `PAYTO_MISMATCH` |
| 3 Paid request redirected to another host | pays the attacker | refuses `REDIRECT_HOST_CHANGED` |
| 4 Unclaimed host, vault not deployed | pays the vault address | pays the vault address |
| 5 Agent, 0.025 USDC budget | | skips the redirect and `NOT_ADOPTED`, pays the cheapest verified seller until the budget runs out |

It ends with what each vault and the attacker received. Scenario 4 is FCL-2: the facilitator settles to an address with no code, and the money is there when the owner claims.

The claim moves the fork's clock past the 15-minute window. A signed x402 payment is valid until wall-clock time plus `maxTimeoutSeconds`, so the rehearsal raises `MAX_TIMEOUT` by that skew.

## On Sepolia

Same actors, real network: deploy the factory (`../contracts`, Deploy), fund `FACILITATOR` with Sepolia ETH and the buyers with Sepolia USDC, and run each actor with `RPC_URL` set to a Sepolia RPC and `SELLER_HOST` set to a real domain behind TLS. Leave `DEMO_HOSTS` unset. Claim the main seller's domain from `/vault` beforehand.
