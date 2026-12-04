# Setup runbook (checklist section 1)

What's done, and the steps only a team member can do (wallets, purchases, servers). Addresses for this run are in `services/keys.addresses.json`; private keys are in `services/.env.keys` (git-ignored, mode 600). Never paste a private key into chat, an issue or a log.

```sh
R=https://ethereum-sepolia-rpc.publicnode.com
REGISTRAR=0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3   # ETHRegistrar (Sepolia ENSv2, commit 07e55a0)
MOCKUSDC=0x240b0316df57887dbbe58b586508b19e633a14aa    # public mint, 6 decimals
```

## 1. `payee.eth` (Sepolia ENSv2)

Status read on Dec 5: registered, owner `0x377a3ec069CFc69780A6a02D3A3aDE83377DB6FF`, **expires Dec 4, 2027 (1 year)**. The PRD wants 10 years (RES-5, walkaway test). Anyone can renew, so the deployer key can do it:

```sh
set -a; . services/.env.keys; set +a
D=$(cast wallet address $DEPLOYER_PRIVATE_KEY)
NINE_YEARS=$((9*365*86400))
PRICE=$(cast call $REGISTRAR "getRenewPrice(string,uint64,address)(uint256)" payee $NINE_YEARS $MOCKUSDC --rpc-url $R | cut -d' ' -f1)   # 40.5 MockUSDC on Dec 5
cast send $MOCKUSDC "mint(address,uint256)" $D $PRICE --private-key $DEPLOYER_PRIVATE_KEY --rpc-url $R
cast send $MOCKUSDC "approve(address,uint256)" $REGISTRAR $PRICE --private-key $DEPLOYER_PRIVATE_KEY --rpc-url $R
cast send $REGISTRAR "renew((string,uint64,bytes32),address)" "(payee,$NINE_YEARS,0x0000000000000000000000000000000000000000000000000000000000000000)" $MOCKUSDC --private-key $DEPLOYER_PRIVATE_KEY --rpc-url $R
```

Needs Sepolia ETH on the deployer first (section 4).

**`vault.payee.eth` and `wallet.payee.eth`** exist (no expiry), owned by `0x377a…B6FF`. Once `DeployFactory` and `DeployAccounts` have run and `NEXT_PUBLIC_VAULT_RESOLVER` / `NEXT_PUBLIC_WALLET_RESOLVER` are set, open `/admin` → ENS setup in the browser with that MetaMask account:

1. **Set with owner wallet** on each row (one `setResolver` per branch).
2. Check a few names resolve: `example.com.vault.payee.eth`, `<your wallet>.wallet.payee.eth` (any ENS-aware wallet or `viem.getEnsAddress`).
3. **Lock (RES-5), permanent.** "Check owner roles", tick the box, "Lock with owner wallet". Up to four transactions:
   - every role on `vault.` and `wallet.` in the `payee.eth` subregistry (resolver, subregistry, unregister, transfer, …);
   - every registry-wide (root) role on that subregistry. Root roles apply to every name in it, and include `ROLE_UPGRADE` (the subregistry is a UUPS `UserRegistry`) and `ROLE_REGISTRAR`, so no new `*.payee.eth` names afterwards;
   - `ROLE_SET_RESOLVER`, `ROLE_SET_SUBREGISTRY` and their admin roles on `payee.eth` in the ETH registry. Transfer and renewal are untouched.

Rehearsed on a Sepolia fork (Dec 5): after the lock, `setResolver`, `unregister`, `grantRoles` on `vault.`, and `setResolver` / `setSubregistry` on `payee.eth` all revert for the owner, the owner holds no root roles, and both branches still resolve. What stays outside our control: ENS's own `ETHRegistry` and Universal Resolver.

## 2. Demo domains (you)

Buy five `.com` domains on **Cloudflare Registrar** (`.com` re-signs DS every few hours and has 7-day signatures, the best case for freshness; PRD section 11a). Pick names that read well on stage, for example:

| Role (PRD)                   | Example                 | Host used in the demo        |
| ---------------------------- | ----------------------- | ---------------------------- |
| Seller 1, redirects (DEMO-7) | `payee-weather-demo.com`  | `api.payee-weather-demo.com` |
| Seller 2, not adopted        | `payee-maps-demo.com`     | `api.payee-maps-demo.com`    |
| Seller 3, paid (DEMO-1)      | `payee-forecast-demo.com` | `api.payee-forecast-demo.com` |
| Attacker (DEMO-2)            | any unrelated `.com`    | `api.<attacker>.com`         |
| Unclaimed, paid early (DEMO-4) | any `.com`            | `api.<unclaimed>.com`        |

For each domain in the Cloudflare dashboard:

1. **DNS → Settings → DNSSEC → Enable.** On Cloudflare Registrar the DS record is added at the registry for you; it shows "Active" after the `.com` zone picks it up (minutes to an hour).
2. Check: `dig +dnssec DS <domain> @a.gtld-servers.net` returns a DS and an RRSIG.
3. **TTL:** set records you'll switch in the hijack demo (seller A/AAAA) to the lowest TTL now (DEMO-5).

Then send me the five domain names; I'll give you the exact TXT records. For the seller hosts it will be `_payee.api.<domain>` = `payee=<SELLER_OWNER address>`.

## 3. Record proofs (once the TXT records are live)

```sh
cd services
npm run proof -- api.<domain>.com
```

Saves `services/proofs/<host>/<time>.json`: the oracle-ready proof plus each step's signature inception and validity (FAC-5). Run it at least once a day per domain until submission, and right after any DNS change, so the Foundry tests have fresh, stale and pre-challenge proofs. The recorder was checked against the real Sepolia oracle (`verifyRRSet` accepted a 6-step `cloudflare.com` proof, saved as a fixture).

## 4. Fund the demo keys (you)

| Key            | Needs                               | Why                                                     |
| -------------- | ----------------------------------- | ------------------------------------------------------- |
| `DEPLOYER`     | ~0.3 Sepolia ETH                    | Deploy contracts, renew `payee.eth`                     |
| `FACILITATOR`  | ~0.2 Sepolia ETH                    | Pays gas to settle x402 payments                        |
| `SELLER_OWNER` | ~0.1 Sepolia ETH                    | `claim` (~0.8M gas), `finalizeClaim`, withdrawals       |
| `ATTACKER`     | ~0.05 Sepolia ETH                   | Hijack claim (acceptance 8)                             |
| `GUARDIAN`     | ~0.02 Sepolia ETH                   | Cancel a withdrawal (acceptance 9)                      |
| `RELAYER`      | ~0.2 Sepolia ETH                    | Pays gas for passkey wallets in the web app             |
| Buyers (3)     | Sepolia USDC only, ~5 each          | EIP-3009 payments are gasless for the buyer             |

Sepolia USDC (`0x1c7D…7238`) comes from Circle's faucet (faucet.circle.com). Sepolia ETH from any Sepolia faucet, or send it from the `payee.eth` owner wallet, which holds ~13 Sepolia ETH.

## 5. Droplet (you create it, then I can give exact commands)

1. DigitalOcean → Create Droplet: Ubuntu 24.04, Basic, 2 GB / 1 vCPU is enough, region Singapore, **SSH key auth only**.
2. Point a subdomain you own (e.g. `demo.<one of the domains>.com`) at its IP; also the seller and attacker `api.` hosts.
3. On the droplet:

```sh
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs
sudo npm i -g pm2 && pm2 startup
sudo apt-get install -y caddy   # automatic TLS for seller and attacker hosts (DEMO-5)
```

4. Copy keys with `scp services/.env.keys root@<ip>:/srv/payee/.env.keys && ssh root@<ip> chmod 600 /srv/payee/.env.keys`. Only the keys each service needs should be loaded into that service (11.3).

## 6. Pins

`services/package.json` pins `@x402/core`, `@x402/fetch`, `@x402/express`, `@x402/evm` to **2.33.0** and `@ensdomains/dnsprovejs` to 1.0.1, with `save-exact=true` so later installs don't drift.
