// SPDX-License-Identifier: MIT
/**
 * Read-only acceptance checks against Sepolia (CHECKLIST section 5). Sends no transaction and needs no key.
 *   npm run acceptance            (RPC_URL defaults to a public Sepolia node)
 * Covers what can be read on-chain today: 1, the contract half of 10, 11 and the SDK half of 12.
 * Exits non-zero if any check that can already pass fails. Checks waiting on a step only the
 * payee.eth owner can take (RES-5) are reported as PENDING, not failures.
 */
import { createPublicClient, getAddress, http, keccak256, parseAbi, toHex, zeroAddress, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { check, payeeAddress, type PayeeConfig } from "../../packages/verify/src/index.ts";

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
  report("10", r === "0x1626ba7e" ? "FAIL" : "PASS", `isValidSignature(<arbitrary>) on ${vault} = ${r} (not magic). getAgentWallet = vault needs a linked agent (app → ERC-8004 agent)`);
}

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

for (const step of [one, ten, eleven, twelve]) {
  try {
    await step();
  } catch (e) {
    report(step.name, "FAIL", (e as Error).message.split("\n")[0]);
  }
}
process.exitCode = results.some((r) => r.outcome === "FAIL") ? 1 : 0;
