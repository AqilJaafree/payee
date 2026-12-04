// SPDX-License-Identifier: MIT
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestClient, encodeAbiParameters, http, keccak256, pad, parseUnits, publicActions, toHex, type Address } from "viem";
import { FACTORY, RPC_URL, USDC, accountFor, chain, usdc, vaultOf } from "./env.ts";
import { usdcBalance } from "./buyer-kit.ts";

/**
 * DEMO-5, local. The whole demo on an anvil fork of Sepolia, end to end, with nothing real at stake:
 *
 *   anvil --fork-url <sepolia rpc> --port 8546 &      (or set FORK_URL and this starts it)
 *   node --conditions=source demo/rehearse.ts
 *
 * It deploys the demo factory if missing, funds the demo keys with fork ETH and USDC, claims the main
 * seller's host in advance with a synthetic proof (the fork's DNSSEC oracle is swapped for a mock, so this
 * claim means nothing on the real chain), starts the facilitator and the sellers, runs each scenario
 * with both buyers and the agent, and prints where the money went.
 */
const root = fileURLToPath(new URL("../..", import.meta.url));
const services = fileURLToPath(new URL("..", import.meta.url));
const contracts = `${root}contracts`;
const ORACLE_SEPOLIA = "0xE634932Ea96ee07a3461C6C78968928A56bD39ec";
const WINDOW = 900;
// Fork transactions must not land in contracts/broadcast, where they'd pass for real Sepolia deployments.
const FORGE_ENV = { ...process.env, FOUNDRY_BROADCAST: join(tmpdir(), "payee-rehearsal-broadcast") };

const HOSTS = {
  main: { host: "api.weather.xyz", port: 4101, price: "0.01" },
  cheap: { host: "cheap-weather.xyz", port: 4102, price: "0.005" },
  pro: { host: "weather-pro.xyz", port: 4103, price: "0.02" },
  deals: { host: "weather-deals.xyz", port: 4104 },
  mirror: { host: "weather-mirror.xyz", port: 4666, price: "0.001" },
  hijack: { port: 4667 },
} as const;
const DEMO_HOSTS = [HOSTS.main, HOSTS.cheap, HOSTS.pro, HOSTS.deals, HOSTS.mirror].map((h) => `${h.host}=${h.port}`).join(",");
const HIJACKED = DEMO_HOSTS.replace(`${HOSTS.main.host}=${HOSTS.main.port}`, `${HOSTS.main.host}=${HOSTS.hijack.port}`);

const test = createTestClient({ chain, mode: "anvil", transport: http(RPC_URL) }).extend(publicActions);
const children: ChildProcess[] = [];
const cleanup = () => children.forEach((c) => c.kill());
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));

const step = (s: string) => console.log(`\n━━ ${s}`);

await ensureChain();
await ensureFactory();
await fund();
await claimInAdvance(HOSTS.main.host);

// The claim moved the fork's clock past the window. A signed payment is valid until wall-clock time +
// maxTimeoutSeconds, so stretch that by the skew or every payment would look expired to the chain.
await test.mine({ blocks: 1 }); // a fresh block carries the node's current clock offset
const skew = Math.max(0, Number((await test.getBlock()).timestamp) - Math.floor(Date.now() / 1000));
const MAX_TIMEOUT = String(120 + skew);

step("Starting the facilitator and the sellers");
start("facilitator", "demo/facilitator.ts", {});
await waitFor("http://127.0.0.1:4020/supported");
seller({ SELLER_HOST: HOSTS.main.host, PORT: HOSTS.main.port, PRICE: HOSTS.main.price, LABEL: "seller:main" });
seller({ SELLER_HOST: HOSTS.cheap.host, PORT: HOSTS.cheap.port, PRICE: HOSTS.cheap.price, LABEL: "seller:cheap" });
seller({ SELLER_HOST: HOSTS.pro.host, PORT: HOSTS.pro.port, PRICE: HOSTS.pro.price, LABEL: "seller:pro" });
seller({ SELLER_HOST: HOSTS.deals.host, PORT: HOSTS.deals.port, REDIRECT_TO: `https://${HOSTS.mirror.host}/data`, LABEL: "seller:deals" });
start("attacker", "demo/attacker.ts", { MAX_TIMEOUT, SELLER_HOST: HOSTS.mirror.host, PORT: String(HOSTS.mirror.port), PRICE: HOSTS.mirror.price });
start("attacker", "demo/attacker.ts", { MAX_TIMEOUT, SELLER_HOST: HOSTS.main.host, PORT: String(HOSTS.hijack.port), PRICE: HOSTS.main.price, LABEL: "attacker:hijack" });
for (const p of [4101, 4102, 4103, 4104, 4666, 4667]) await waitFor(`http://127.0.0.1:${p}/`);

const attacker = accountFor("ATTACKER").address;
const watched: [string, Address][] = [
  [`vault ${HOSTS.main.host}`, vaultOf(HOSTS.main.host)],
  [`vault ${HOSTS.cheap.host}`, vaultOf(HOSTS.cheap.host)],
  [`vault ${HOSTS.pro.host}`, vaultOf(HOSTS.pro.host)],
  ["attacker", attacker],
];
const startBalances = await Promise.all(watched.map(([, a]) => usdcBalance(a)));

const results: [string, string, string][] = [];
async function scenario(name: string, url: string, hosts = DEMO_HOSTS) {
  step(name);
  for (const mode of ["plain", "payee"] as const) {
    const code = await run("node", ["--conditions=source", "demo/buyer.ts", "--mode", mode, "--url", url], { DEMO_HOSTS: hosts });
    results.push([name, mode, code === 0 ? "paid" : code === 2 ? "refused" : `error ${code}`]);
  }
}

await scenario("1 · Honest seller, claimed host (DEMO-1)", `https://${HOSTS.main.host}/data`);
await scenario("2 · Same host, server hijacked: payTo is the attacker (DEMO-2)", `https://${HOSTS.main.host}/data`, HIJACKED);
await scenario("3 · Paid request redirected to another host (DEMO-7)", `https://${HOSTS.deals.host}/data`);
await scenario("4 · Unclaimed host, vault not deployed yet (DEMO-4, FCL-2)", `https://${HOSTS.cheap.host}/data`);

step("5 · Agent with a budget, cheapest verified seller first (DEMO-8)");
await run(
  "node",
  ["--conditions=source", "demo/agent.ts", "--budget", "0.025", "--calls", "4", "--sellers",
    [HOSTS.deals, HOSTS.mirror, HOSTS.cheap, HOSTS.main].map((h) => `https://${h.host}/data`).join(",")],
  { DEMO_HOSTS },
);

step("Results");
for (const [name, mode, outcome] of results) console.log(`  ${mode.padEnd(5)} ${outcome.padEnd(8)} ${name}`);
console.log("");
const endBalances = await Promise.all(watched.map(([, a]) => usdcBalance(a)));
for (const [i, [label, addr]] of watched.entries()) {
  const code = await test.getCode({ address: addr });
  const deployed = label.startsWith("vault") ? (code && code !== "0x" ? " (deployed)" : " (not deployed)") : "";
  console.log(`  ${label.padEnd(28)} ${addr}  +${usdc(endBalances[i] - startBalances[i])}${deployed}`);
}
process.exit(0);

// ------------------------------------------------------------------------------------------------------

async function ensureChain() {
  step(`Chain ${RPC_URL}`);
  try {
    const id = await test.getChainId();
    if (id !== chain.id) throw new Error(`chain id ${id}, expected ${chain.id} (an anvil fork of Sepolia)`);
  } catch (e) {
    if (!process.env.FORK_URL) throw new Error(`${(e as Error).message}\nStart anvil --fork-url <sepolia> --port 8546, or set FORK_URL.`);
    const port = new URL(RPC_URL).port || "8546";
    start("anvil", "anvil", { }, ["--fork-url", process.env.FORK_URL, "--port", port, "--silent"], true);
    await waitFor(RPC_URL, { method: "POST", body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}', headers: { "content-type": "application/json" } });
  }
  console.log(`  chain ${await test.getChainId()} at block ${await test.getBlockNumber()}`);
}

async function ensureFactory() {
  const code = await test.getCode({ address: FACTORY });
  if (code && code !== "0x") return console.log(`  factory ${FACTORY} present`);
  step("Deploying the demo factory (WINDOW 900, WITHDRAW_DELAY 60)");
  const deployer = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"; // anvil's first dev account, fork-local
  await test.setBalance({ address: deployer, value: parseUnits("10", 18) });
  await test.impersonateAccount({ address: deployer });
  execFileSync("forge", ["script", "script/DeployFactory.s.sol", "--rpc-url", RPC_URL, "--broadcast", "--unlocked", "--sender", deployer, "--slow"], {
    cwd: contracts,
    env: { ...FORGE_ENV, WINDOW: String(WINDOW), WITHDRAW_DELAY: "60" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const after = await test.getCode({ address: FACTORY });
  if (!after || after === "0x") throw new Error(`Factory not at ${FACTORY} after deploying: check WINDOW / bytecode`);
  console.log(`  factory ${FACTORY} deployed`);
}

async function fund() {
  step("Funding demo keys (fork ETH and USDC)");
  for (const role of ["FACILITATOR", "SELLER_OWNER", "BUYER_PLAIN", "BUYER_PAYEE", "BUYER_AGENT"]) {
    const { address } = accountFor(role);
    await test.setBalance({ address, value: parseUnits("1", 18) });
    if (role.startsWith("BUYER")) {
      await dealUsdc(address, parseUnits("1", 6));
    }
    console.log(`  ${role.padEnd(13)} ${address}${role.startsWith("BUYER") ? ` · ${usdc(await usdcBalance(address))}` : ""}`);
  }
}

/** FiatToken v2.2 keeps balances in `balanceAndBlacklistStates` (slot 9; top bit = blacklisted). */
async function dealUsdc(owner: Address, amount: bigint) {
  const slot = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [owner, 9n]));
  await test.setStorageAt({ address: USDC, index: slot, value: pad(toHex(amount), { size: 32 }) });
  if ((await usdcBalance(owner)) !== amount) throw new Error("USDC storage layout changed: can't deal fork USDC");
}

async function claimInAdvance(host: string) {
  step(`Claiming ${host} in advance (synthetic proof, mock oracle: fork only)`);
  const owner = accountFor("SELLER_OWNER").address;
  const mock = execFileSync("forge", ["inspect", "test/utils/DnssecTestKit.sol:MockDNSSEC", "deployedBytecode"], { cwd: contracts }).toString().trim();
  await test.setCode({ address: ORACLE_SEPOLIA, bytecode: mock as `0x${string}` });
  await test.impersonateAccount({ address: owner });
  const script = (phase: string) => {
    try {
      execFileSync(
        "forge",
        ["script", "script/LocalClaim.s.sol", "--rpc-url", RPC_URL, "--broadcast", "--unlocked", "--sender", owner],
        { cwd: contracts, env: { ...FORGE_ENV, FACTORY, HOST: host, PHASE: phase }, stdio: ["ignore", "pipe", "pipe"] },
      );
      return true;
    } catch (e) {
      const out = String((e as { stdout?: Buffer }).stdout ?? "") + String((e as { stderr?: Buffer }).stderr ?? "");
      if (/AlreadyOwner/.test(out)) return false;
      throw new Error(`LocalClaim ${phase} failed:\n${out.split("\n").filter((l) => /Error|revert/i.test(l)).join("\n")}`);
    }
  };
  if (!script("claim")) return console.log(`  ${host} is already owned by ${owner}`);
  await test.increaseTime({ seconds: WINDOW + 1 });
  await test.mine({ blocks: 1 });
  script("finalize");
  console.log(`  ${host} owned by ${owner} · vault ${vaultOf(host)} deployed`);
}

function seller(env: Record<string, string | number>) {
  start(String(env.LABEL), "demo/seller.ts", { MAX_TIMEOUT, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)])) });
}

function start(name: string, file: string, env: Record<string, string>, args: string[] = [], bare = false) {
  const child = bare
    ? spawn(file, args, { stdio: "inherit" })
    : spawn("node", ["--conditions=source", file], { cwd: services, env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"] });
  child.on("exit", (code) => code && code !== 0 && !child.killed && console.error(`[${name}] exited ${code}`));
  children.push(child);
}

function run(cmd: string, args: string[], env: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: services, env: { ...process.env, ...env }, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function waitFor(url: string, init?: RequestInit) {
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(url, init);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error(`${url} did not come up`);
}
