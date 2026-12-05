// SPDX-License-Identifier: MIT
/**
 * Acceptance 8, 9 and 10 on Sepolia, with the demo keys: claim a host for SELLER_OWNER (guardian GUARDIAN),
 * withdraw the money it was paid before the claim, show a guardian cancel, link an ERC-8004 agent to the
 * vault, and open an attacker claim on the claimed host.
 *
 *   npm run vault-demo -- status   <host>
 *   npm run vault-demo -- claim    <host>   TXT _payee.<host> = payee=<SELLER_OWNER>; opens the 15-minute window
 *   npm run vault-demo -- finalize <host>   after the window, same TXT; deploys the vault
 *   npm run vault-demo -- withdraw <host>   #9: early execute refused, executes after the delay, guardian cancels a second one
 *   npm run vault-demo -- agent    <host>   #10: registers an agent for SELLER_OWNER, links it to the vault, ENSIP-25 record
 *   npm run vault-demo -- hijack   <host>   #8: TXT = payee=<ATTACKER>; ATTACKER claims the claimed host → changePending
 *
 * RPC_URL (default: public Sepolia node). Keys from the environment or services/.env.keys; only addresses are printed.
 */
import { DNSProver } from "@ensdomains/dnsprovejs";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  formatUnits,
  getAddress,
  http,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { sepolia } from "viem/chains";
import { STATUS, payeeFactoryAbi, payeeVaultAbi, identityRegistryAbi } from "../../src/lib/vault/abi.ts";
import { accountFor } from "../demo/env.ts";

const RPC_URL = process.env.RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const FACTORY = getAddress("0xec9E37B1Fc22C3472593d443141621B6343Fb4e7");
const USDC = getAddress("0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238");
const REGISTRY = getAddress("0x8004A818BFB912233c491871b3d84c89A494BD9e");
/** ENSIP-25 key for an ERC-8004 agent (same as src/lib/vault/config.ts). */
function ensip25Key(registry: Address, agentId: bigint, chainId: number): string {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  return `agent-registration[0x00010000${(ref.length / 2).toString(16).padStart(2, "0")}${ref}14${registry.slice(2).toLowerCase()}][${agentId}]`;
}
const tx = (h: Hex) => `https://sepolia.etherscan.io/tx/${h}`;

const [cmd, rawHost] = process.argv.slice(2);
const host = rawHost?.toLowerCase().replace(/\.$/, "");
if (!cmd || !host) {
  console.error("Usage: npm run vault-demo -- <status|claim|finalize|withdraw|agent|hijack> <host>");
  process.exit(1);
}
const h = keccak256(toBytes(host));
const client = createPublicClient({ chain: sepolia, transport: http(RPC_URL) });
const walletOf = (role: string) => createWalletClient({ account: accountFor(role), chain: sepolia, transport: http(RPC_URL) });
const owner = walletOf("SELLER_OWNER");
const guardian = walletOf("GUARDIAN");

const erc20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const agentAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const revertName = (e: unknown) => {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (r?.data?.errorName) return `${r.data.errorName}(${(r.data.args ?? []).join(", ")})`;
    return e.shortMessage;
  }
  return String(e);
};

/** Sends a call after simulating it, waits for it, and prints the Etherscan link. */
async function send(w: ReturnType<typeof walletOf>, label: string, args: Parameters<typeof client.simulateContract>[0]) {
  const { request } = await client.simulateContract({ ...args, account: w.account } as never);
  const hash = await w.writeContract(request as never);
  const r = await client.waitForTransactionReceipt({ hash });
  console.log(`${r.status === "success" ? "✓" : "✗"} ${label}: ${tx(hash)}`);
  if (r.status !== "success") throw new Error(`${label} reverted`);
  return r;
}

/** A fresh DNSSEC proof of TXT _payee.<host>, in the shape the factory takes, and the address it names. */
async function proof() {
  const result = await DNSProver.create("https://cloudflare-dns.com/dns-query").queryWithProof("TXT", `_payee.${host}`);
  if (!result) throw new Error(`No signed TXT record at _payee.${host}. Publish it and wait a minute.`);
  const sets = [...result.proofs, result.answer];
  const txt = result.answer.records.flatMap((r) => (Array.isArray(r.data) ? r.data : [r.data]).map((d) => Buffer.from(d as Uint8Array | string).toString()));
  const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString("hex")}` as Hex;
  return { txt, proof: sets.map((s) => ({ rrset: hex(s.toWire(true)), sig: hex(s.signature.data.signature) })) };
}

async function readStatus() {
  const [[s, challenger, end], o, g, vault] = await Promise.all([
    client.readContract({ address: FACTORY, abi: payeeFactoryAbi, functionName: "status", args: [h] }),
    client.readContract({ address: FACTORY, abi: payeeFactoryAbi, functionName: "ownerOf", args: [h] }),
    client.readContract({ address: FACTORY, abi: payeeFactoryAbi, functionName: "guardianOf", args: [h] }),
    client.readContract({ address: FACTORY, abi: payeeFactoryAbi, functionName: "addressOfHash", args: [h] }),
  ]);
  return { status: STATUS[s], challenger, end: Number(end), owner: o, guardian: g, vault };
}

async function status() {
  const s = await readStatus();
  const [code, bal] = await Promise.all([
    client.getCode({ address: s.vault }),
    client.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [s.vault] }),
  ]);
  console.log(`${host}: ${s.status}`);
  console.log(`  vault     ${s.vault} (${code && code !== "0x" ? "deployed" : "no code"}), ${formatUnits(bal, 6)} USDC`);
  console.log(`  owner     ${s.owner}\n  guardian  ${s.guardian}`);
  if (s.end) console.log(`  claim by  ${s.challenger}, window ends ${new Date(s.end * 1000).toISOString()}`);
  return s;
}

async function claimAs(role: string) {
  const w = walletOf(role);
  const { txt, proof: p } = await proof();
  console.log(`TXT _payee.${host}: ${txt.join(" ")}`);
  await send(w, `claim by ${role} ${w.account.address}`, {
    address: FACTORY,
    abi: payeeFactoryAbi,
    functionName: "claim",
    args: [host, p, role === "SELLER_OWNER" ? guardian.account.address : w.account.address],
  });
  await status();
}

async function withdraw() {
  const s = await readStatus();
  if (s.owner.toLowerCase() !== owner.account.address.toLowerCase()) throw new Error(`${host} isn't owned by SELLER_OWNER yet`);
  const vault = s.vault;
  const bal = await client.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [vault] });
  if (bal === 0n) throw new Error("The vault holds no USDC");
  const amount = bal / 2n;
  const delay = Number(await client.readContract({ address: vault, abi: payeeVaultAbi, functionName: "withdrawDelay" }));
  const nextId = () => client.readContract({ address: vault, abi: payeeVaultAbi, functionName: "withdrawalCount" });

  // 1. Request, refuse an early execution, execute after the delay.
  const id = await nextId();
  await send(owner, `requestWithdraw #${id} of ${formatUnits(amount, 6)} USDC to the owner (delay ${delay}s)`, {
    address: vault, abi: payeeVaultAbi, functionName: "requestWithdraw", args: [USDC, owner.account.address, amount],
  });
  try {
    await client.simulateContract({ address: vault, abi: payeeVaultAbi, functionName: "executeWithdraw", args: [id], account: owner.account });
    throw new Error("early execute was NOT refused");
  } catch (e) {
    console.log(`✓ executeWithdraw #${id} right away is refused: ${revertName(e)}`);
  }
  const w = await client.readContract({ address: vault, abi: payeeVaultAbi, functionName: "withdrawals", args: [id] });
  for (;;) {
    const now = Number((await client.getBlock()).timestamp);
    if (now >= Number(w[3])) break;
    await sleep(Math.min(15, Number(w[3]) - now + 2) * 1000);
  }
  await send(owner, `executeWithdraw #${id} after the delay`, { address: vault, abi: payeeVaultAbi, functionName: "executeWithdraw", args: [id] });

  // 2. Request again; the guardian cancels it; executing it is refused.
  const id2 = await nextId();
  await send(owner, `requestWithdraw #${id2} of ${formatUnits(amount, 6)} USDC`, {
    address: vault, abi: payeeVaultAbi, functionName: "requestWithdraw", args: [USDC, owner.account.address, amount],
  });
  await send(guardian, `cancelWithdraw #${id2} by the guardian ${guardian.account.address}`, {
    address: vault, abi: payeeVaultAbi, functionName: "cancelWithdraw", args: [id2],
  });
  try {
    await client.simulateContract({ address: vault, abi: payeeVaultAbi, functionName: "executeWithdraw", args: [id2], account: owner.account });
    throw new Error("cancelled withdrawal was NOT refused");
  } catch (e) {
    console.log(`✓ executeWithdraw #${id2} after the cancel is refused: ${revertName(e)}`);
  }
  await status();
}

async function agent() {
  const s = await readStatus();
  if (s.owner.toLowerCase() !== owner.account.address.toLowerCase()) throw new Error(`${host} isn't owned by SELLER_OWNER yet`);
  const r = await send(owner, "register an ERC-8004 agent for SELLER_OWNER", {
    address: REGISTRY, abi: agentAbi, functionName: "register", args: [`https://${host}/.well-known/agent-card.json`],
  });
  const mint = r.logs
    .filter((l) => l.address.toLowerCase() === REGISTRY.toLowerCase())
    .map((l) => { try { return decodeEventLog({ abi: agentAbi, ...l }); } catch { return null; } })
    .find((e) => e?.eventName === "Transfer");
  if (!mint || mint.eventName !== "Transfer") throw new Error("No Transfer event: can't read the agent id");
  const agentId = mint.args.tokenId;
  console.log(`  agentId ${agentId}`);
  const deadline = BigInt(Number((await client.getBlock()).timestamp) + 240);
  await send(owner, "vault.approveAgentWallet", { address: s.vault, abi: payeeVaultAbi, functionName: "approveAgentWallet", args: [REGISTRY, agentId, deadline] });
  await send(owner, "registry.setAgentWallet(agentId, vault)", { address: REGISTRY, abi: identityRegistryAbi, functionName: "setAgentWallet", args: [agentId, s.vault, deadline, "0x"] });
  const wallet = await client.readContract({ address: REGISTRY, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [agentId] });
  console.log(`${wallet.toLowerCase() === s.vault.toLowerCase() ? "✓" : "✗"} getAgentWallet(${agentId}) = ${wallet} (vault ${s.vault})`);
  const key = ensip25Key(REGISTRY, agentId, sepolia.id);
  await send(owner, `vault.setText("${key}", "1") (ENSIP-25)`, { address: s.vault, abi: payeeVaultAbi, functionName: "setText", args: [key, "1"] });
}

switch (cmd) {
  case "status":
    await status();
    break;
  case "claim":
    await claimAs("SELLER_OWNER");
    break;
  case "finalize": {
    const { proof: p } = await proof();
    await send(owner, "finalizeClaim", { address: FACTORY, abi: payeeFactoryAbi, functionName: "finalizeClaim", args: [host, p] });
    await status();
    break;
  }
  case "withdraw":
    await withdraw();
    break;
  case "agent":
    await agent();
    break;
  case "hijack":
    await claimAs("ATTACKER");
    break;
  default:
    console.error(`Unknown command ${cmd}`);
    process.exit(1);
}
