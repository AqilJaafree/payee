// SPDX-License-Identifier: MIT
// Generates fresh demo keys (PRD 11.3). Private keys go to services/.env.keys (git-ignored, mode 600);
// only public addresses are printed and written to services/keys.addresses.json.
// Fresh keys matter: public anvil test keys carry EIP-7702 delegations on Sepolia and fail x402 signature checks.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";

const ROLES = [
  "DEPLOYER", // deploys contracts; pays gas
  "SELLER_OWNER", // claims the seller hosts' vaults
  "GUARDIAN", // can cancel withdrawals (VLT-3)
  "FACILITATOR", // settles x402 payments on Sepolia (FCL-1)
  "BUYER_PLAIN", // unmodified @x402/fetch buyer (DEMO-3)
  "BUYER_PAYEE", // payeeFetch() buyer (DEMO-3)
  "BUYER_AGENT", // agent buyer with a budget (DEMO-8)
  "ATTACKER", // attacker server's payTo (DEMO-2)
  "RELAYER", // pays gas for passkey wallets in the web app; can't sign for any wallet
  // [Bloxchain] governed accounts (PRD 7.7, 11.3): the agent never holds Owner, Broadcaster or Recovery
  "BLOX_OWNER", // buyer Account owner: mints it, approves held payments, sets budget and limit
  "BLOX_RECOVERY", // buyer Account recovery
  "BLOX_BROADCASTER", // submits signed meta-transactions; no policy of its own
  "PAYEE_AGENT", // the agent: may sign payHost and request payHostHeld, nothing else
  "TREASURY_OWNER", // seller treasury Account owner
  "TREASURY_OPERATOR", // seller treasury operator
] as const;

const envPath = fileURLToPath(new URL("../.env.keys", import.meta.url));
const addrPath = fileURLToPath(new URL("../keys.addresses.json", import.meta.url));

// Existing keys are kept; only missing roles get a new key. --force replaces every key.
const force = process.argv.includes("--force");
const existing = new Map<string, string>();
if (existsSync(envPath) && !force)
  for (const line of readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)_PRIVATE_KEY=(0x[0-9a-f]{64})$/);
    if (m) existing.set(m[1], m[2]);
  }

const env: string[] = ["# Payee demo keys. Never commit, log or share this file.", ""];
const addresses: Record<string, string> = {};
let created = 0;
for (const role of ROLES) {
  const pk = (existing.get(role) as `0x${string}` | undefined) ?? (created++, generatePrivateKey());
  addresses[role] = privateKeyToAddress(pk);
  env.push(`${role}_PRIVATE_KEY=${pk}`);
}
writeFileSync(envPath, env.join("\n") + "\n", { mode: 0o600 });
writeFileSync(addrPath, JSON.stringify(addresses, null, 2) + "\n");

console.log(`${created} new key(s), ${ROLES.length - created} kept, in services/.env.keys (mode 600). Addresses:`);
for (const [role, addr] of Object.entries(addresses)) console.log(`  ${role.padEnd(13)} ${addr}`);
