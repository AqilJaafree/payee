# Deploying the Payee demo to a DigitalOcean droplet

This guide puts the whole Sepolia demo on one droplet:

- the web app;
- the events service that feeds `/live`;
- the x402 facilitator;
- the sellers;
- the attacker.

Caddy gives every host a real TLS certificate. pm2 keeps the processes running.

It assumes the contracts are already on Sepolia (README → Deployments), `nizarsyahmi37.com` is claimed, and the demo keys are funded. It takes about 45 minutes.

## What runs where

| Public host | Process (pm2 name) | Local port | Role |
| --- | --- | --- | --- |
| `payee.nizarsyahmi37.com` | `web` | 3000 | Next.js app (`/vault`, `/wallet`, `/live`) |
| `events.nizarsyahmi37.com` | `events` | 4030 | Recorded verdicts for `/live` (EVT-1) |
| — (private) | `facilitator` | 4020 | x402 facilitator, pays settlement gas (FCL-4) |
| `nizarsyahmi37.com` | `seller-main` | 4101 | Honest seller on the claimed host, 0.01 USDC (DEMO-1) |
| `nizarsyahmi37.com` during the hijack | `attacker-hijack` | 4667 | Same host and price, but `payTo` is the attacker (DEMO-2) |
| `fresh.nizarsyahmi37.com` | `seller-fresh` | 4102 | Unclaimed host, vault not deployed, 0.005 USDC (DEMO-4) |
| `deals.nizarsyahmi37.com` | `seller-deals` | 4104 | Answers `/data` with a 302 to `evil.` (DEMO-7) |
| `evil.nizarsyahmi37.com` | `attacker-evil` | 4666 | Attacker's own host, 0.001 USDC (DEMO-2) |

Nothing listens publicly except Caddy on ports 80 and 443. The facilitator never gets a public host.

> **Before you start: the root domain.** The honest seller has to answer at `https://nizarsyahmi37.com/data`, because that host is the one claimed on Sepolia and its vault holds the evidence. Step 3 points the root domain at the droplet. If `nizarsyahmi37.com` already serves a website you want to keep, do one of these instead:
> - **Keep the site.** Leave the root record alone. In step 7, have Caddy proxy every path except `/data` and `/` to your current host (see the note there).
> - **Use a subdomain.** Claim `api.nizarsyahmi37.com` from `/vault` (TXT `_payee.api.nizarsyahmi37.com` = `payee=<owner address>`, then a 15-minute window). Then replace `nizarsyahmi37.com` with `api.nizarsyahmi37.com` everywhere below.

## 1. Create the droplet

1. In DigitalOcean, choose Create → Droplets:
   - Ubuntu 24.04 LTS, Basic, Regular;
   - **2 GB RAM / 1 vCPU** (the Next.js build needs the memory);
   - region Singapore;
   - authentication **SSH key only**.
2. Networking → Reserved IPs: assign one to the droplet. DNS then survives a rebuild.
3. Write down the IP. Below it is `DROPLET_IP`.

## 2. Prepare the server

SSH in as root once:

```sh
ssh root@DROPLET_IP
```

Then run:

```sh
# Updates, firewall, swap (the build is memory hungry on 2 GB)
apt-get update && apt-get -y upgrade
apt-get install -y git curl ufw debian-keyring debian-archive-keyring apt-transport-https
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# Node.js 26 (the version the demo was run and tested with) and pm2
curl -fsSL https://deb.nodesource.com/setup_26.x | bash -
apt-get install -y nodejs
npm i -g pm2

# Caddy (automatic HTTPS)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
apt-get update && apt-get install -y caddy

# A user that runs the services (not root)
adduser --disabled-password --gecos "" payee
mkdir -p /srv/payee && chown payee:payee /srv/payee
```

Check: `node -v` prints `v26.x`, and `caddy version` prints a version.

## 3. DNS records

Add these at your DNS provider. In Cloudflare that's the `nizarsyahmi37.com` zone → DNS → Records. Use **DNS only** (grey cloud), not proxied: Caddy needs to receive the traffic itself to get certificates, and the buyer must see the real server.

| Type | Name | Value | TTL |
| --- | --- | --- | --- |
| A | `@` (`nizarsyahmi37.com`) | `DROPLET_IP` | 60 s (lowest) |
| A | `payee` | `DROPLET_IP` | Auto |
| A | `events` | `DROPLET_IP` | Auto |
| A | `fresh` | `DROPLET_IP` | 60 s |
| A | `deals` | `DROPLET_IP` | 60 s |
| A | `evil` | `DROPLET_IP` | 60 s |

**Don't touch** the existing `_payee` TXT record or the DNSSEC settings, because the claim depends on them. Adding A records doesn't affect either.

Check from your laptop:

```sh
for h in nizarsyahmi37.com payee events fresh deals evil; do
  n=$h; [ "$h" = nizarsyahmi37.com ] || n=$h.nizarsyahmi37.com
  printf '%-28s %s\n' "$n" "$(dig +short A $n)"
done
```

Every line should show `DROPLET_IP` before you go on to step 7.

## 4. Get the code

```sh
sudo -iu payee
cd /srv/payee
git clone https://github.com/AqilJaafree/payee.git app
cd app
npm ci                      # web app
(cd packages && npm ci)     # @payee/verify and @payee/fetch (sellers and buyers import their source)
(cd services && npm ci)     # facilitator, sellers, attacker, buyers, events
```

## 5. Secrets: only the keys each process needs (PRD 11.3)

**Don't copy `services/.env.keys` to the server.** It holds every role's key, including `DEPLOYER`, `SELLER_OWNER` and `GUARDIAN`, and none of those belong on a public machine. Give each process its own file with only its own key.

The files are created on the server; the key values come from your laptop's `services/.env.keys`.

```sh
# as payee, on the droplet
mkdir -p /srv/payee/secrets && chmod 700 /srv/payee/secrets
cd /srv/payee/secrets
umask 077
nano facilitator.env   # FACILITATOR_PRIVATE_KEY=0x…
nano buyers.env        # BUYER_PLAIN_PRIVATE_KEY=0x…  BUYER_PAYEE_PRIVATE_KEY=0x…  BUYER_AGENT_PRIVATE_KEY=0x…  (one per line)
ls -l                  # every file must be -rw------- payee payee
```

Settings shared by every service, which aren't secret:

```sh
cat > /srv/payee/secrets/common.env <<'EOF'
RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
CHAIN_ID=11155111
VAULT_FACTORY=0xec9E37B1Fc22C3472593d443141621B6343Fb4e7
VAULT_INIT_CODE_HASH=0x7574370b67178bdc7497e70fc2669e1ba855392908558674206e076fafcff718
USDC=0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238
FACILITATOR_URL=http://127.0.0.1:4020
VERDICT_DIR=/srv/payee/verdicts
EOF
mkdir -p /srv/payee/verdicts
```

For judging day, swap the public RPC for a dedicated one (Alchemy, Infura or QuickNode, Sepolia). Public nodes rate-limit.

The attacker needs no key: it only receives money, so it gets the `ATTACKER` address (`0xA133E3796d396998b104d36Ba05d1E06f45e3072`), not the key.

**Web app.** On your laptop, copy `.env.local` and change two lines:

```sh
scp .env.local payee@DROPLET_IP:/srv/payee/app/.env.local
ssh payee@DROPLET_IP 'chmod 600 /srv/payee/app/.env.local && nano /srv/payee/app/.env.local'
```

```
NEXT_PUBLIC_EVENTS_URL=https://events.nizarsyahmi37.com
NEXT_PUBLIC_RPC_URL=<the same RPC as above, if it's one you're happy to expose to browsers>
```

`.env.local` already holds `RELAYER_PRIVATE_KEY`, which only the server half of the app reads (`/api/relay`). `NEXT_PUBLIC_*` values are built into the browser bundle, so change them **before** step 6. If you change one later, rebuild.

## 6. Build the web app

```sh
cd /srv/payee/app
npm run build
```

It takes a few minutes on 1 vCPU. If it dies with `Killed`, the swap from step 2 isn't on (`swapon --show`).

## 7. Caddy

The hijack switch (step 10) works by changing which local port `nizarsyahmi37.com` goes to. That target lives in its own small file, so the switch is a one-line change.

```sh
# as root
echo 'reverse_proxy 127.0.0.1:4101' > /etc/caddy/main-upstream.caddy

cat > /etc/caddy/Caddyfile <<'EOF'
{
	email you@example.com
}

payee.nizarsyahmi37.com {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}

events.nizarsyahmi37.com {
	reverse_proxy 127.0.0.1:4030
}

# The claimed host. Its upstream is the honest seller, or the attacker during the hijack demo.
nizarsyahmi37.com {
	import /etc/caddy/main-upstream.caddy
}

fresh.nizarsyahmi37.com {
	reverse_proxy 127.0.0.1:4102
}

deals.nizarsyahmi37.com {
	reverse_proxy 127.0.0.1:4104
}

evil.nizarsyahmi37.com {
	reverse_proxy 127.0.0.1:4666
}
EOF

caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy
```

Set `email` to a real address of yours: Let's Encrypt uses it for expiry notices. Caddy gets the certificates on the first request to each host. If that fails, run `journalctl -u caddy -n 50`. The cause is nearly always DNS not pointing at the droplet yet, or the record being proxied.

> **If you're keeping a website on `nizarsyahmi37.com`**, use this block for that host instead. Point `existing-site.example` at wherever the site is hosted now:
> ```
> nizarsyahmi37.com {
> 	@demo path / /data
> 	handle @demo {
> 		import /etc/caddy/main-upstream.caddy
> 	}
> 	handle {
> 		reverse_proxy https://existing-site.example {
> 			header_up Host {upstream_hostport}
> 		}
> 	}
> }
> ```

## 8. Start everything with pm2

```sh
# as payee
cat > /srv/payee/ecosystem.config.cjs <<'EOF'
// Each process loads common.env plus only its own secrets (node --env-file).
const S = "/srv/payee/secrets";
const svc = (name, file, env = {}, secrets = []) => ({
  name,
  cwd: "/srv/payee/app/services",
  script: "/usr/bin/node",
  interpreter: "none",
  args: [`--env-file=${S}/common.env`, ...secrets.map((s) => `--env-file=${S}/${s}`), "--conditions=source", file],
  env,
  max_restarts: 20,
  restart_delay: 3000,
});

module.exports = {
  apps: [
    svc("facilitator", "demo/facilitator.ts", { PORT: "4020" }, ["facilitator.env"]),
    svc("events", "demo/events.ts", { PORT: "4030", ALLOW_ORIGIN: "https://payee.nizarsyahmi37.com" }),
    svc("seller-main", "demo/seller.ts", { SELLER_HOST: "nizarsyahmi37.com", PORT: "4101", PRICE: "0.01", LABEL: "main" }),
    svc("seller-fresh", "demo/seller.ts", { SELLER_HOST: "fresh.nizarsyahmi37.com", PORT: "4102", PRICE: "0.005", LABEL: "fresh" }),
    svc("seller-deals", "demo/seller.ts", { SELLER_HOST: "deals.nizarsyahmi37.com", PORT: "4104", LABEL: "deals", REDIRECT_TO: "https://evil.nizarsyahmi37.com/data" }),
    svc("attacker-evil", "demo/attacker.ts", { SELLER_HOST: "evil.nizarsyahmi37.com", PORT: "4666", PRICE: "0.001", PAY_TO: "0xA133E3796d396998b104d36Ba05d1E06f45e3072", LABEL: "evil" }),
    svc("attacker-hijack", "demo/attacker.ts", { SELLER_HOST: "nizarsyahmi37.com", PORT: "4667", PRICE: "0.01", PAY_TO: "0xA133E3796d396998b104d36Ba05d1E06f45e3072", LABEL: "hijack" }),
    {
      name: "web",
      cwd: "/srv/payee/app",
      script: "node_modules/next/dist/bin/next",
      args: "start -p 3000 -H 127.0.0.1",
      env: { NODE_ENV: "production" },
    },
  ],
};
EOF

cd /srv/payee
pm2 start ecosystem.config.cjs --only facilitator
sleep 5 && curl -s http://127.0.0.1:4020/supported   # must list eip155:11155111 exact
pm2 start ecosystem.config.cjs                        # the rest, now that the facilitator answers
pm2 save
```

The facilitator goes first because a seller asks it for `/supported` when it starts. A seller started before it logs "Failed to fetch supported kinds" and has to be restarted (`pm2 restart seller-main seller-fresh attacker-evil attacker-hijack`).

To bring everything back after a reboot, run `pm2 startup` as `payee`. It prints one `sudo env PATH=… pm2 startup systemd -u payee --hp /home/payee` line. Run that line as root, then `pm2 save` again as `payee`.

**Optional: show today's run on `/live`.** The Sepolia demo verdicts are on your laptop. Copy them over:

```sh
# from your laptop
rsync -av services/verdicts/ payee@DROPLET_IP:/srv/payee/verdicts/
```

## 9. Check that it works

From your laptop:

```sh
# Every host has TLS and answers
curl -s https://nizarsyahmi37.com/ | jq '{host, payTo, vault}'        # payTo = vault = 0x13144bAa…0c8c0c
curl -s https://fresh.nizarsyahmi37.com/ | jq '{host, payTo}'          # payTo = 0x1758FaBE…D653b
curl -sI https://deals.nizarsyahmi37.com/data | grep -i location       # https://evil.nizarsyahmi37.com/data
curl -s https://evil.nizarsyahmi37.com/ | jq '{payTo}'                 # 0xA133…3072, the attacker
curl -s -o /dev/null -w '%{http_code}\n' https://nizarsyahmi37.com/data  # 402
curl -s https://events.nizarsyahmi37.com/events | jq length
```

Then open `https://payee.nizarsyahmi37.com`. Check `/vault`, `/wallet` (create a passkey wallet; passkeys made on `localhost` don't carry over) and `/live`.

The payments, on the droplet as `payee`:

```sh
cd /srv/payee/app/services
run() { node --env-file=/srv/payee/secrets/common.env --env-file=/srv/payee/secrets/buyers.env --conditions=source "$@"; }

run demo/buyer.ts --mode payee --url https://nizarsyahmi37.com/data         # pays the vault, prints the data (acceptance 3)
run demo/buyer.ts --mode plain --url https://fresh.nizarsyahmi37.com/data   # settles to an undeployed vault (acceptance 2)
run demo/buyer.ts --mode plain --url https://deals.nizarsyahmi37.com/data   # plain pays evil after the 302
run demo/buyer.ts --mode payee --url https://deals.nizarsyahmi37.com/data   # refuses REDIRECT_HOST_CHANGED, nothing signed
run demo/agent.ts --budget 0.025 --calls 3 \
  --sellers https://deals.nizarsyahmi37.com/data,https://evil.nizarsyahmi37.com/data,https://fresh.nizarsyahmi37.com/data
```

Each paid line prints a Sepolia transaction hash. Each Payee check shows up on `/live` within a few seconds.

Leave `DEMO_HOSTS` unset here: the buyers now reach the real hosts over DNS and TLS. That turns acceptance #3 and #4 from run on a laptop into live.

## 10. The hijack switch (acceptance 4, DEMO-2)

This simulates the claimed host's server being taken over: same name, same TLS, but the 402 asks to be paid to the attacker. Install the switch once, as root:

```sh
cat > /usr/local/bin/payee-hijack <<'EOF'
#!/bin/sh
# payee-hijack on|off: send nizarsyahmi37.com to the attacker (4667) or back to the honest seller (4101)
case "$1" in
  on)  port=4667 ;;
  off) port=4101 ;;
  *)   echo "usage: payee-hijack on|off"; exit 1 ;;
esac
echo "reverse_proxy 127.0.0.1:$port" > /etc/caddy/main-upstream.caddy
systemctl reload caddy && echo "nizarsyahmi37.com → 127.0.0.1:$port"
EOF
chmod 755 /usr/local/bin/payee-hijack
echo 'payee ALL=(root) NOPASSWD: /usr/local/bin/payee-hijack' > /etc/sudoers.d/payee-hijack
```

On stage, as `payee`:

```sh
sudo payee-hijack on
run demo/buyer.ts --mode plain --url https://nizarsyahmi37.com/data   # pays the attacker
run demo/buyer.ts --mode payee --url https://nizarsyahmi37.com/data   # PAYTO_MISMATCH, nothing signed
sudo payee-hijack off
```

The switch takes effect at once, so there's no DNS cache to wait for. A true DNS switch would need a second IP: a second droplet running only `attacker-hijack`, with the root A record changed to it (the TTL is already 60 s). That's optional; the buyers see exactly the same thing either way.

**Always run `payee-hijack off` afterwards.** While it's on, anyone paying `nizarsyahmi37.com` pays the attacker key.

## 11. Before judging

- Check balances. The facilitator pays all settlement gas (keep it above 0.05 Sepolia ETH). Each buyer needs a few Sepolia USDC.
  ```sh
  curl -s https://ethereum-sepolia-rpc.publicnode.com -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"eth_getBalance","params":["0xd8075987E9Eed20A56238Faf4A3a952c55bd8b43","latest"]}'
  ```
- Run `cd /srv/payee/app/services && npm run acceptance`: everything passes except 11b, which waits for RES-5.
- Run `pm2 status`: every process is `online` with a low restart count.
- Run `payee-hijack off`.
- Record the fallback video against these live URLs.

## Updating

```sh
# as payee
cd /srv/payee/app && git pull
npm ci && (cd packages && npm ci) && (cd services && npm ci)
npm run build                       # only if the web app or a NEXT_PUBLIC_* value changed
cd /srv/payee && pm2 reload ecosystem.config.cjs && pm2 save
```

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Browser shows a certificate error, or `curl` fails on TLS | DNS isn't pointing at the droplet yet, or the record is proxied (orange cloud). Fix the record, then `systemctl reload caddy`, then `journalctl -u caddy -n 50` |
| `502` from a host | Its process isn't running: `pm2 status`, then `pm2 logs <name> --lines 50` |
| Seller logs "Failed to fetch supported kinds" | It started before the facilitator: `pm2 restart seller-main seller-fresh attacker-evil attacker-hijack` |
| Payment fails at settle | Facilitator is out of Sepolia ETH, or the RPC is rate-limiting (use a dedicated RPC in `common.env`, then `pm2 reload ecosystem.config.cjs`) |
| `/live` is empty | `NEXT_PUBLIC_EVENTS_URL` wasn't set before the build (rebuild), or `ALLOW_ORIGIN` doesn't match the app's URL |
| `npm run build` is `Killed` | Out of memory: check `swapon --show` |
| Payee buyer says `PAYTO_MISMATCH` on the honest seller | The hijack is still on: `sudo payee-hijack off` |
| `… _PRIVATE_KEY is not set` | That process's secrets file is missing the line, or isn't readable by `payee` |
