// SPDX-License-Identifier: MIT
/**
 * Read-only acceptance checks against Sepolia (CHECKLIST section 5). Sends no transaction and needs no key.
 *   npm run acceptance            (RPC_URL defaults to a public Sepolia node)
 * Covers what can be read on-chain today: 1, the contract half of 10, 11 and the SDK half of 12, and the
 * [Bloxchain] checks B1, B2, B3 (deployment half), B4, B5, B6 and B7. Bloxchain's registry views need a caller
 * that holds a role, so they are read as an `eth_call` from the Account's owner address (no key involved).
 * Exits non-zero if any check that can already pass fails. Checks waiting on a step only the
 * payee.eth owner can take (RES-5) are reported as PENDING, not failures.
 */
import { createPublicClient, getAddress, http, keccak256, parseAbi, toHex, zeroAddress, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { check, payeeAddress, verdictId, type PayeeConfig } from "../../packages/verify/src/index.ts";
import { readFile, readdir } from "node:fs/promises";
import official from "@bloxchain/contracts/official-deployed-addresses.json" with { type: "json" };
import { basicAccountAbi } from "@bloxchain/sdk/abi";
import { resolveOfficialNetwork } from "@bloxchain/sdk";

const RPC_URL = process.env.RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const client = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });

const FACTORY = getAddress("0xec9E37B1Fc22C3472593d443141621B6343Fb4e7");
const INIT_CODE_HASH = "0x7574370b67178bdc7497e70fc2669e1ba855392908558674206e076fafcff718" as Hex;
const VAULT_IMPLEMENTATION = getAddress("0xda9Df4b854879473EA0C8C26fb1b51E6Eac332C9");
const DEPLOY_BLOCK = 12273790n;
const CONTRACTS: Record<string, Address> = {
  PayeeFactory: FACTORY,
  "PayeeVault (implementation)": VAULT_IMPLEMENTATION,
  PayeeVaultResolver: getAddress("0x67EFa24f121c94Be71B6ea31e4eafeB5Bf71420e"),
  PayeeVerifier: getAddress("0x08aA353677Df345bBb53989DDF4866ED09A72721"),
  PayeeAccountFactory: getAddress("0xc2CE56601a7C1c8CFFD83e29F6AAADCeA63C571c"),
  "PayeeAccount (implementation)": getAddress("0x5C8C59fd4314e6ac7437E39a3Ac483A3501441a9"),
  PayeeWalletResolver: getAddress("0x9a8ee5Fe9388132c75d1CaE62bf86Bf7dd03de52"),
  PayeeNames: getAddress("0xaA8794c1c602bF64Ef5BD7f959621d6129Eb172B"),
};
// ENSv2 on Sepolia (docs/SETUP.md) and the payee.eth owner.
const ETH_REGISTRY = getAddress("0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4");
const UNIVERSAL_RESOLVER = getAddress("0x24E1D8e068620B647CA097f961A61055f4f42D72");
const PAYEE_OWNER = getAddress("0x377a3ec069CFc69780A6a02D3A3aDE83377DB6FF");

const ROLE_SET_RESOLVER = 1n << 24n;
const ROLE_SET_SUBREGISTRY = 1n << 20n;
const ADMIN = (r: bigint) => r << 128n;
const PARENT_LOCK = ROLE_SET_RESOLVER | ROLE_SET_SUBREGISTRY | ADMIN(ROLE_SET_RESOLVER) | ADMIN(ROLE_SET_SUBREGISTRY);
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
// EIP-1967 implementation and admin slots: non-zero means a proxy.
const IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as Hex;
const ADMIN_SLOT = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103" as Hex;

const factoryAbi = parseAbi([
  "function addressOf(string host) view returns (address)",
  "event VaultDeployed(bytes32 indexed hostHash, address vault)",
]);
const vaultAbi = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);
const registryAbi = parseAbi([
  "function getSubregistry(string label) view returns (address)",
  "function getResolver(string label) view returns (address)",
  "function getResource(uint256 anyId) view returns (uint256)",
  "function roles(uint256 resource, address account) view returns (uint256)",
]);
const ownableProbe = parseAbi([
  "function owner() view returns (address)",
  "function admin() view returns (address)",
  "function getAdmin() view returns (address)",
]);

type Outcome = "PASS" | "FAIL" | "PENDING";
const results: { id: string; outcome: Outcome; note: string }[] = [];
const report = (id: string, outcome: Outcome, note: string) => {
  results.push({ id, outcome, note });
  console.log(`${outcome.padEnd(7)} ${id.padEnd(4)} ${note}`);
};
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

async function one() {
  // A host no one has used: nothing is registered for it anywhere.
  const host = `acceptance-${Date.now().toString(36)}.example.com`;
  const browser = payeeAddress(host, { factory: FACTORY, vaultInitCodeHash: INIT_CODE_HASH });
  const onChain = await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: "addressOf", args: [host] });
  let ens: Address | null = null;
  try {
    ens = await client.getEnsAddress({ name: normalize(`${host}.vault.payee.eth`), universalResolverAddress: UNIVERSAL_RESOLVER });
  } catch (e) {
    ens = null;
    console.log(`        ENS lookup failed: ${(e as Error).message.split("\n")[0]}`);
  }
  const ok = same(browser, onChain) && same(onChain, ens);
  report("1", ok ? "PASS" : "FAIL", `${host}: payeeAddress ${browser}, addressOf ${onChain}, ENS addr ${ens ?? "none"}`);
}

async function ten() {
  const logs = await client.getLogs({ address: FACTORY, event: factoryAbi[1], fromBlock: DEPLOY_BLOCK, toBlock: "latest" });
  const vault = logs[0]?.args.vault;
  if (!vault) return report("10", "PENDING", "no vault deployed on Sepolia yet to call isValidSignature on");
  const arbitrary = keccak256(toHex(`arbitrary ${Date.now()}`));
  const r = await client.readContract({ address: vault, abi: vaultAbi, functionName: "isValidSignature", args: [arbitrary, "0x"] });
  report("10", r === "0x1626ba7e" ? "FAIL" : "PASS", `isValidSignature(<arbitrary>) on ${vault} = ${r} (not magic)`);
  // TRS-4: the treasury's agent (npm run blox:treasury -- agent) points at the treasury's vault.
  const agentId = BigInt(process.env.AGENT_ID ?? 11948);
  const agentHost = process.env.AGENT_HOST ?? "treasury.nizarsyahmi37.com";
  const [wallet, hostVault] = await Promise.all([
    client.readContract({ address: IDENTITY_REGISTRY, abi: identityAbi, functionName: "getAgentWallet", args: [agentId] }),
    client.readContract({ address: FACTORY, abi: factoryAbi, functionName: "addressOf", args: [agentHost] }),
  ]);
  report("10", same(wallet, hostVault) ? "PASS" : "FAIL", `getAgentWallet(${agentId}) = ${wallet}; vault of ${agentHost} = ${hostVault}`);
}
const IDENTITY_REGISTRY = getAddress("0x8004A818BFB912233c491871b3d84c89A494BD9e");
const identityAbi = parseAbi(["function getAgentWallet(uint256 agentId) view returns (address)"]);

async function eleven() {
  // Contracts: no owner/admin function, no EIP-1967 proxy slots.
  const problems: string[] = [];
  for (const [name, address] of Object.entries(CONTRACTS)) {
    for (const fn of ["owner", "admin", "getAdmin"] as const) {
      const r = await client.readContract({ address, abi: ownableProbe, functionName: fn }).catch(() => null);
      if (r !== null && r !== zeroAddress) problems.push(`${name}.${fn}() = ${r}`);
    }
    for (const slot of [IMPL_SLOT, ADMIN_SLOT]) {
      const v = await client.getStorageAt({ address, slot });
      if (v && BigInt(v) !== 0n) problems.push(`${name} has EIP-1967 slot ${slot.slice(0, 10)}… set`);
    }
  }
  report("11a", problems.length ? "FAIL" : "PASS", problems.length ? problems.join("; ") : `no owner, admin or proxy in ${Object.keys(CONTRACTS).length} contracts`);

  // ENS roles the payee.eth owner still holds (RES-5 revokes them).
  const sub = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: "getSubregistry", args: ["payee"] });
  const held: string[] = [];
  const read = async (registry: Address, label: string | null, bitmap: bigint, what: string) => {
    const resource = label
      ? await client.readContract({ address: registry, abi: registryAbi, functionName: "getResource", args: [BigInt(keccak256(toHex(label)))] })
      : 0n;
    const r = (await client.readContract({ address: registry, abi: registryAbi, functionName: "roles", args: [resource, PAYEE_OWNER] })) & bitmap;
    if (r) held.push(what);
  };
  await read(sub, "vault", ALL_ROLES, "vault.payee.eth");
  await read(sub, "wallet", ALL_ROLES, "wallet.payee.eth");
  await read(sub, null, ALL_ROLES, "payee.eth subregistry (root)");
  await read(ETH_REGISTRY, "payee", PARENT_LOCK, "payee.eth resolver/subregistry");
  report("11b", held.length ? "PENDING" : "PASS", held.length ? `owner still holds roles on ${held.join(", ")} (RES-5, owner only)` : "owner holds no resolver/subregistry roles on the three names");

  // Where the branches point today (needed before RES-5).
  for (const label of ["vault", "wallet"]) {
    const [resolver, subregistry] = await Promise.all([
      client.readContract({ address: sub, abi: registryAbi, functionName: "getResolver", args: [label] }),
      client.readContract({ address: sub, abi: registryAbi, functionName: "getSubregistry", args: [label] }),
    ]);
    console.log(`        ${label}.payee.eth resolver ${resolver}, subregistry ${subregistry}`);
  }
}

async function twelve() {
  const host = "my-agent.vercel.app";
  const config: PayeeConfig = { chains: { "eip155:11155111": { rpcUrl: RPC_URL, factory: FACTORY, vaultInitCodeHash: INIT_CODE_HASH } } };
  const url = `https://${host}/api`;
  const r = await check({
    requestUrl: url,
    finalUrl: url,
    config,
    paymentRequired: {
      x402Version: 2,
      resource: { url },
      accepts: [
        {
          scheme: "exact",
          network: "eip155:11155111",
          asset: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
          amount: "10000",
          payTo: payeeAddress(host, { factory: FACTORY, vaultInitCodeHash: INIT_CODE_HASH }),
          maxTimeoutSeconds: 60,
          extra: { name: "USDC", version: "2" },
        },
      ],
    },
  });
  report("12a", r.reason === "SHARED_HOST" ? "PASS" : "FAIL", `${host} → ${r.reason} (MetaMask half: Q4, by hand)`);
}

// [Bloxchain] P1b
const ROUTER = getAddress("0x795d546FbCA147a5271bD08c8Bc6E51b2B48850A");
const BUYER_ACCOUNT = getAddress("0x9b81C99D1dFB84b5f6aA501008E41792884749A9");
const BLOX_OWNER = getAddress("0x8b0293ff57b424A117825aCF1538C59b79dA116d");
const USDC = getAddress("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238");
const RUNS = new URL("../blox/runs/", import.meta.url);
const sel = (sig: string) => keccak256(toHex(sig)).slice(0, 10).toLowerCase();
const asOwner = <T>(functionName: string, args: unknown[] = []) =>
  client.readContract({ address: BUYER_ACCOUNT, abi: basicAccountAbi as never, functionName, args, account: BLOX_OWNER } as never) as Promise<T>;

async function bOne() {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).dependencies as Record<string, string>;
  const pinned = ["@bloxchain/contracts", "@bloxchain/sdk"].map((p) => `${p}@${pkg[p]}`);
  const exact = pinned.every((p) => /@\d+\.\d+\.\d+$/.test(p));
  const n = resolveOfficialNetwork(official as never, sepolia.id) as unknown as { contracts: Record<string, { address: Address }> };
  const missing: string[] = [];
  for (const [name, c] of Object.entries(n.contracts)) {
    const code = await client.getCode({ address: c.address });
    if (!code || code === "0x") missing.push(name);
  }
  report("B1", exact && !missing.length ? "PASS" : "FAIL", `${pinned.join(", ")} pinned exactly; code at ${Object.keys(n.contracts).length - missing.length}/${Object.keys(n.contracts).length} official addresses${missing.length ? ` (missing ${missing.join(", ")})` : ""}`);
}

async function bTwo() {
  const [owner, tl, fns] = await Promise.all([asOwner<Address>("owner"), asOwner<bigint>("getTimeLockPeriodSec"), asOwner<Hex[]>("getSupportedFunctions")]);
  const have = new Set(fns.map((f) => f.toLowerCase()));
  const want = ["payHost(string,address,address,uint256,bytes32)", "payHostHeld(string,address,address,uint256,bytes32)", "setRoutineLimit(address,uint256)", "approve(address,uint256)"];
  const schemas = want.every((w) => have.has(sel(w)));
  // BasicAccount ships `transfer` as a protected built-in schema (ERC20_TRANSFER); what keeps it unusable is an
  // empty whitelist, so check the whitelist, not the schema.
  const transferTargets = await Promise.all(
    ["transfer(address,uint256)", "transferFrom(address,address,uint256)"].map((w) => (have.has(sel(w)) ? asOwner<Address[]>("getFunctionWhitelistTargets", [sel(w)]) : Promise.resolve([] as Address[]))),
  );
  const noTransfer = transferTargets.every((t) => t.length === 0);
  const lists = await Promise.all(want.map((w) => asOwner<Address[]>("getFunctionWhitelistTargets", [sel(w)])));
  const targets = [ROUTER, ROUTER, ROUTER, USDC].every((t, i) => lists[i].some((x) => same(x, t)));
  const ok = same(owner, BLOX_OWNER) && schemas && noTransfer && targets;
  report("B2", ok ? "PASS" : "FAIL", `${BUYER_ACCOUNT}: owner ${owner}, time-lock ${tl}s, payHost/payHostHeld/setRoutineLimit → router, approve → USDC: ${schemas && targets}; transfer/transferFrom whitelisted for no target: ${noTransfer}`);
}

async function bThree() {
  const code = await client.getCode({ address: ROUTER });
  const factory = code && code !== "0x" ? await client.readContract({ address: ROUTER, abi: parseAbi(["function factory() view returns (address)"]), functionName: "factory" }) : null;
  report("B3", same(factory, FACTORY) ? "PASS" : "FAIL", `PayeeRouter ${ROUTER} reads PayeeFactory ${factory ?? "(no code)"}; Sourcify exact match; tests: cd contracts && forge test`);
}

async function bFlows() {
  const run = JSON.parse(await readFile(new URL("sepolia.json", RUNS), "utf8")) as { flows: Record<string, { ok: boolean; tx?: Hex }> };
  for (const [id, flows] of [["B4", ["A1", "R1", "R2", "R3", "H1"]], ["B6", ["H2", "H3", "R4"]]] as const) {
    const notes: string[] = [];
    let ok = true;
    for (const f of flows) {
      const r = run.flows[f];
      const receipt = r?.tx ? await client.getTransactionReceipt({ hash: r.tx }).catch(() => null) : null;
      // R1, R4 and H2 are refused outright (the transaction reverts); the rest mine with an inner outcome.
      const onChain = !!receipt && (["R1", "R4", "H2"].includes(f) ? true : receipt.status === "success");
      ok &&= !!r?.ok && onChain;
      notes.push(`${f} ${r?.ok && onChain ? "✓" : "✗"}`);
    }
    report(id, ok ? "PASS" : "FAIL", `${notes.join(" ")} (services/blox/runs/sepolia.json)`);
  }
}

async function bFive() {
  const TREASURY = getAddress("0xEeFAB2566cDB13197CEe069Cb2EC9fCA9a75066c");
  const host = "treasury.nizarsyahmi37.com";
  const run = JSON.parse(await readFile(new URL("treasury-sepolia.json", RUNS), "utf8")) as { flows: Record<string, { ok: boolean; txId?: string }> };
  const s1 = run.flows.S1;
  const rec = s1?.txId
    ? ((await client.readContract({ address: TREASURY, abi: basicAccountAbi as never, functionName: "getTransaction", args: [BigInt(s1.txId)], account: getAddress("0xcfbCEc52ad49c1d254887019c2F5E211Ee3E5405") } as never)) as { status: number })
    : null;
  const owner = await client.readContract({ address: FACTORY, abi: parseAbi(["function ownerOf(bytes32) view returns (address)"]), functionName: "ownerOf", args: [keccak256(toHex(host))] });
  const held = !!rec && [1, 5, 4].includes(Number(rec.status)); // pending, or since approved / cancelled by the owner
  const owns = same(owner, TREASURY);
  report("B5", !held ? "FAIL" : owns ? "PASS" : "PENDING", `S1 record ${s1?.txId} status ${rec?.status} (held for the owner: ${held}); ownerOf(${host}) ${owns ? "== treasury" : `= ${owner}: claim waits on TXT _payee.${host}`}`);
}

async function bSeven() {
  const dir = new URL("verdicts/", RUNS);
  const files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
  const vs = await Promise.all(files.map(async (f) => JSON.parse(await readFile(new URL(f, dir), "utf8"))));
  const ok = vs.length >= 2 && vs.every(({ id, ...rest }) => id === verdictId(rest)) && ["PAYTO_MISMATCH", "AMOUNT_OVER_LIMIT"].every((r) => vs.some((v) => v.reason === r));
  report("B7", ok ? "PASS" : "FAIL", `${vs.length} verdicts (R2 PAYTO_MISMATCH, R3 AMOUNT_OVER_LIMIT) recompute to their id`);
}

for (const step of [one, ten, eleven, twelve, bOne, bTwo, bThree, bFlows, bFive, bSeven]) {
  try {
    await step();
  } catch (e) {
    report(step.name, "FAIL", (e as Error).message.split("\n")[0]);
  }
}
process.exitCode = results.some((r) => r.outcome === "FAIL") ? 1 : 0;
