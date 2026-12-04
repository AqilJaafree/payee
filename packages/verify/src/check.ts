// SPDX-License-Identifier: MIT
import { getAddress, isAddress, type Address } from "viem";
import { hostHash, payeeAddress } from "./address.ts";
import { viemReader, type ChainReader, type HostStatus } from "./chain.ts";
import { payeeChains, type PayeeChain, type PayeeConfig } from "./config.ts";
import { memoryEvidence, type EvidenceStore } from "./evidence.ts";
import { normalizeHost } from "./host.ts";
import { sharedSuffixOf } from "./shared-hosts.ts";
import { amountOf, networkId, type PaymentRequired, type PaymentRequirements } from "./x402.ts";
import { findingId, verdictId, type Reason, type Step, type Verdict, type VerdictResult, type Warning } from "./verdict.ts";

/** An asset the buyer is willing to pay with, and optional caps in its smallest unit. */
export type AssetRule = {
  network: string;
  asset: string;
  maxPerCall?: bigint | string;
  maxPerPeriod?: bigint | string;
};

/** The buyer's policy (PF-5: only the buyer sets it). */
export type Policy = {
  /** `status` (default) reads `PayeeFactory.status` to explain a mismatch; `offline` never touches a chain. */
  level?: "offline" | "status";
  /** `strict` (default) refuses anything unverified; `warn` returns soft failures for the caller to decide. */
  mode?: "strict" | "warn";
  /** CAIP-2 ids. Default: every chain in the config that has a factory. */
  networks?: string[];
  /** Default: any asset, no caps. */
  assets?: AssetRule[];
  /** Window for `maxPerPeriod`, seconds. Default 86400. */
  periodSeconds?: number;
};

export type AgentRef = {
  /** CAIP-10 address of the ERC-8004 identity registry: `eip155:<chainId>:<address>`. */
  agentRegistry: string;
  agentId: bigint | number | string;
};

/** Where the payment request came from (PF-7). */
export type Transport =
  | { kind: "http"; method?: string }
  /** A2A: `requestUrl` is the JSON-RPC endpoint; `cardUrl` is where its agent card was fetched. */
  | { kind: "a2a"; cardUrl?: string }
  /** MCP: `requestUrl` is the remote server URL; omit it for a stdio server. */
  | { kind: "mcp" };

export type CheckInput = {
  /** The URL the buyer asked for, before any redirect. The host comes only from here. */
  requestUrl: string | null | undefined;
  /** HTTP: the URL that actually answered, after redirects. */
  finalUrl?: string | null;
  paymentRequired: PaymentRequired;
  config: PayeeConfig;
  policy?: Policy;
  agentRef?: AgentRef;
  transport?: Transport;
  /** Default: `viemReader(config)`. */
  reader?: ChainReader;
  /** Default: in memory. */
  evidence?: EvidenceStore;
  /** Spent on this asset since `sinceSeconds` (unix), for `maxPerPeriod`. Default: nothing spent. */
  spentSince?: (network: string, asset: string, sinceSeconds: number) => bigint | Promise<bigint>;
  /** For agent registration files. Default: global fetch. */
  fetch?: typeof fetch;
  now?: () => Date;
};

export type CheckResult = {
  result: VerdictResult;
  reason: Reason;
  warnings: Warning[];
  /**
   * The entries that may be paid: on `pass`, the ones whose `payTo` is the host's vault; on `warn`, the
   * entries the policy allows, for the caller to decide. Empty on `fail`.
   */
  accepts: PaymentRequirements[];
  verdict: Verdict;
};

/** Reasons that `warn` mode hands to the caller instead of refusing. Everything else refuses in both modes. */
const SOFT: ReadonlySet<Reason> = new Set(["NO_HOST", "NOT_ADOPTED", "PAYTO_MISMATCH_UNVERIFIED", "CHAIN_UNREACHABLE"]);

/**
 * VFY-2. The Payee check, PRD section 6. Deterministic; holds no keys and makes no payments. A `fail`
 * means: don't sign anything.
 */
export async function check(input: CheckInput): Promise<CheckResult> {
  const policy = input.policy ?? {};
  const level = policy.level ?? "status";
  const mode = policy.mode ?? "strict";
  const transport = input.transport ?? { kind: "http" };
  const reader = input.reader ?? viemReader(input.config);
  const store = input.evidence ?? memoryEvidence();
  const now = (input.now ?? (() => new Date()))();
  const steps: Step[] = [];
  const evidence: string[] = [];
  const warnings: Warning[] = [];
  const entries = input.paymentRequired.accepts;

  // Evidence first: whatever happens next, the request we were shown is on record.
  const prName = transport.kind === "http" ? "402-response" : `${transport.kind}-payment-required`;
  const prPath = await store.save(prName, JSON.stringify(input.paymentRequired, null, 2));
  evidence.push(prPath);

  const chains = payeeChains(input.config).filter((c) => !policy.networks || policy.networks.includes(c.network));
  if (chains.length === 0) throw new Error("PayeeConfig has no chain with a factory that the policy allows");

  let host: string | null = null;
  let primary: PayeeChain = chains[0];
  let expected: Address | null = null;
  let observedPayTo = "";

  const finish = async (result: VerdictResult, reason: Reason, accepts: PaymentRequirements[] = []): Promise<CheckResult> => {
    const body: Omit<Verdict, "id"> = {
      version: "payee-verdict/2",
      checkedAt: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      host,
      network: host ? primary.network : null,
      expected,
      result,
      reason,
      warnings,
      steps,
      evidence,
      ...(result === "pass" ? {} : { findingId: findingId(host ?? "", reason, observedPayTo) }),
    };
    const verdict: Verdict = { id: verdictId(body), ...body };
    return { result, reason, warnings, accepts: result === "fail" ? [] : accepts, verdict };
  };
  const soft = (reason: Reason, accepts: PaymentRequirements[]) =>
    mode === "warn" && SOFT.has(reason) ? finish("warn", reason, accepts) : finish("fail", reason);

  // What the policy lets us pay at all, before any address question (used for `warn` results).
  const allowedByPolicy = async () => {
    const out: PaymentRequirements[] = [];
    for (const e of entries) {
      const net = networkId(e.network);
      if (policy.networks && !policy.networks.includes(net)) continue;
      if (assetRule(policy, net, e.asset) === false) continue;
      if ((await capProblem(input, policy, net, e, now)) === null) out.push(e);
    }
    return out;
  };

  // ---- 1. Host -----------------------------------------------------------------------------------
  const asked = input.requestUrl ?? null;
  if (transport.kind === "a2a" && transport.cardUrl && asked) {
    const cardHost = normalizeHost(transport.cardUrl);
    const endpointHost = normalizeHost(asked);
    const holds = !!cardHost && cardHost === endpointHost;
    steps.push({ kind: "host", path: "agentCard.url host", read: endpointHost, expect: { equals: cardHost }, holds });
    if (!holds) {
      host = cardHost;
      return finish("fail", "REDIRECT_HOST_CHANGED");
    }
  }
  host = normalizeHost(asked);
  steps.push({ kind: "host", path: transport.kind === "mcp" && !asked ? "stdio server" : `host(${asked})`, read: host, holds: !!host });
  if (!host) return soft("NO_HOST", await allowedByPolicy());

  if (input.finalUrl) {
    const answered = normalizeHost(input.finalUrl);
    const holds = answered === host;
    steps.push({ kind: "host", path: `host(${input.finalUrl})`, read: answered, expect: { equals: host }, holds, note: "host that answered" });
    if (!holds) return finish("fail", "REDIRECT_HOST_CHANGED");
  }

  const shared = sharedSuffixOf(host, input.config.sharedSuffixes);
  steps.push({ kind: "host", path: "sharedHostingSuffix(host)", read: shared, expect: { equals: null }, holds: !shared });
  if (shared) return finish("fail", "SHARED_HOST");

  // ---- 2. Derive -----------------------------------------------------------------------------------
  const offered = new Set(entries.map((e) => networkId(e.network)));
  primary = chains.find((c) => offered.has(c.network)) ?? chains[0];
  const expectedOn = new Map<string, Address>();
  for (const c of chains) {
    const a = payeeAddress(host, c);
    expectedOn.set(c.network, a);
    steps.push({ kind: "compute", path: `payeeAddress(${host})`, chain: c.network, read: a, holds: true });
  }
  expected = expectedOn.get(primary.network)!;
  const hh = hostHash(host);

  // ---- 3. Agent --------------------------------------------------------------------------------------
  if (input.agentRef) {
    const r = await checkAgent(input, host, expectedOn, expected, reader, store, steps, evidence);
    if (r) return r === "CHAIN_UNREACHABLE" ? soft(r, []) : finish("fail", r);
  }

  // ---- 4. Match ------------------------------------------------------------------------------------
  const shown = entries.find((e) => networkId(e.network) === primary.network) ?? entries[0];
  observedPayTo = shown ? String(shown.payTo) : "";
  const matched: PaymentRequirements[] = [];
  let onPayeeNetwork = false;
  let assetIssue = false;
  entries.forEach((e, i) => {
    const net = networkId(e.network);
    const want = expectedOn.get(net);
    const payTo = typeof e.payTo === "string" ? e.payTo : String(e.payTo);
    const field = `accepts[${i}].payTo`;
    const path = `${(transport.kind === "http" && transport.method) || "GET"} ${asked}`;
    if (!want) {
      steps.push({ kind: "http", path, field, expect: { network: "a Payee network" }, read: { network: net, payTo }, holds: false, evidence: [prPath], note: "network not checked" });
      return;
    }
    onPayeeNetwork = true;
    const isAddr = isAddress(payTo, { strict: false });
    const holds = isAddr && getAddress(payTo) === want;
    steps.push({ kind: "http", path, field, expect: { equals: want }, read: isAddr ? getAddress(payTo) : payTo, holds, evidence: [prPath] });
    if (!holds) return;
    if (assetRule(policy, net, e.asset) === false) {
      assetIssue = true;
      steps.push({ kind: "policy", path: `accepts[${i}].asset`, read: e.asset, expect: { oneOf: (policy.assets ?? []).map((a) => `${a.network}/${a.asset}`) }, holds: false });
      return;
    }
    matched.push(e);
  });
  if (matched.length) observedPayTo = matched[0].payTo;

  // ---- 5/6. Status (explains a mismatch; flags a pending change) -------------------------------------
  let status: HostStatus | null = null;
  const readStatus = async (): Promise<boolean> => {
    let block: bigint | null = null;
    try {
      block = await reader.blockNumber(primary.network);
      const s = await reader.status(primary.network, primary.factory, hh, block);
      status = s.status;
      steps.push({ kind: "chain", chain: primary.network, block: Number(block), path: "PayeeFactory.status(hostHash)", read: s.status, holds: true });
      return true;
    } catch (e) {
      steps.push({
        kind: "chain",
        chain: primary.network,
        block: block === null ? null : Number(block),
        path: "PayeeFactory.status(hostHash)",
        read: null,
        holds: false,
        error: short(e),
      });
      return false;
    }
  };

  if (!matched.length) {
    if (assetIssue) return finish("fail", "ASSET_NOT_ALLOWED");
    if (!onPayeeNetwork) return finish("fail", "NETWORK_NOT_SUPPORTED");
    if (level === "offline") return soft("PAYTO_MISMATCH_UNVERIFIED", await allowedByPolicy());
    // The address is already known not to be the vault; only the explanation needs the chain. Without it,
    // this is the offline answer (acceptance 5), still a refusal in strict.
    if (!(await readStatus())) return soft("PAYTO_MISMATCH_UNVERIFIED", await allowedByPolicy());
    if (status === "claimed" || status === "changePending") return finish("fail", "PAYTO_MISMATCH");
    return soft("NOT_ADOPTED", await allowedByPolicy());
  }

  if (level === "status") {
    if (!(await readStatus())) return soft("CHAIN_UNREACHABLE", await withinCaps(matched));
    if (status === "changePending") warnings.push("OWNER_CHANGE_PENDING");
  }

  // ---- 7. Policy limits ------------------------------------------------------------------------------
  async function withinCaps(list: PaymentRequirements[]) {
    const ok: PaymentRequirements[] = [];
    for (const e of list) {
      const problem = await capProblem(input, policy, networkId(e.network), e, now);
      if (problem) steps.push(problem);
      else ok.push(e);
    }
    return ok;
  }
  const payable = await withinCaps(matched);
  if (!payable.length) return finish("fail", "AMOUNT_OVER_LIMIT");

  // ---- 8. Pass -----------------------------------------------------------------------------------------
  return finish("pass", "OK", payable);
}

/** The rule for this asset; `undefined` = no asset list (anything goes); `false` = not allowed. */
function assetRule(policy: Policy, network: string, asset: string): AssetRule | undefined | false {
  if (!policy.assets) return undefined;
  const r = policy.assets.find((a) => a.network === network && a.asset.toLowerCase() === asset.toLowerCase());
  return r ?? false;
}

async function capProblem(input: CheckInput, policy: Policy, network: string, e: PaymentRequirements, now: Date): Promise<Step | null> {
  const rule = assetRule(policy, network, e.asset);
  const amount = amountOf(e);
  if (amount === null) return { kind: "policy", path: "amount", read: e.amount ?? e.maxAmountRequired ?? null, expect: "an integer amount", holds: false };
  if (!rule) return null;
  if (rule.maxPerCall !== undefined && amount > BigInt(rule.maxPerCall)) {
    return { kind: "policy", path: "amount ≤ maxPerCall", read: amount.toString(), expect: { max: BigInt(rule.maxPerCall).toString() }, holds: false };
  }
  if (rule.maxPerPeriod !== undefined) {
    const period = policy.periodSeconds ?? 86400;
    const spent = input.spentSince ? await input.spentSince(network, e.asset, Math.floor(now.getTime() / 1000) - period) : 0n;
    if (spent + amount > BigInt(rule.maxPerPeriod)) {
      return {
        kind: "policy",
        path: `spent in ${period}s + amount ≤ maxPerPeriod`,
        read: (spent + amount).toString(),
        expect: { max: BigInt(rule.maxPerPeriod).toString() },
        holds: false,
      };
    }
  }
  return null;
}

async function checkAgent(
  input: CheckInput,
  host: string,
  expectedOn: Map<string, Address>,
  expected: Address,
  reader: ChainReader,
  store: EvidenceStore,
  steps: Step[],
  evidence: string[],
): Promise<Reason | null> {
  const ref = input.agentRef!;
  const m = /^(eip155:\d+):(0x[0-9a-fA-F]{40})$/.exec(ref.agentRegistry);
  if (!m) {
    steps.push({ kind: "agent", path: "agentRegistry", read: ref.agentRegistry, expect: "eip155:<chainId>:<address>", holds: false });
    return "AGENT_HOST_MISMATCH";
  }
  const [, network, registry] = m;
  const agentId = BigInt(ref.agentId);
  let block: bigint;
  let uri: string;
  let wallet: Address;
  try {
    block = await reader.blockNumber(network);
    ({ uri, wallet } = await reader.agent(network, getAddress(registry), agentId, block));
  } catch (e) {
    steps.push({ kind: "chain", chain: network, block: null, path: `IdentityRegistry(${registry}).agent(${agentId})`, read: null, holds: false, error: short(e) });
    return "CHAIN_UNREACHABLE";
  }

  // The registration file must name an endpoint on this host.
  let endpoints: string[] = [];
  let regPath: string | undefined;
  try {
    const text = await readUri(uri, input);
    regPath = await store.save("agent-registration", text);
    evidence.push(regPath);
    const reg = JSON.parse(text);
    const list = [...(Array.isArray(reg.services) ? reg.services : []), ...(Array.isArray(reg.endpoints) ? reg.endpoints : [])];
    endpoints = list.map((s: { endpoint?: unknown }) => (typeof s?.endpoint === "string" ? s.endpoint : "")).filter(Boolean);
  } catch (e) {
    steps.push({ kind: "agent", path: `registration(${uri})`, read: null, holds: false, error: short(e) });
    return "AGENT_HOST_MISMATCH";
  }
  const onHost = endpoints.some((u) => /^https?:\/\//i.test(u) && normalizeHost(u) === host);
  steps.push({ kind: "agent", path: "registration.services[].endpoint", read: endpoints, expect: { someOnHost: host }, holds: onHost, evidence: regPath ? [regPath] : undefined });
  if (!onHost) return "AGENT_HOST_MISMATCH";

  const want = expectedOn.get(network) ?? expected;
  const holds = getAddress(wallet) === want;
  steps.push({ kind: "chain", chain: network, block: Number(block), path: `IdentityRegistry.getAgentWallet(${agentId})`, read: getAddress(wallet), expect: { equals: want }, holds });
  return holds ? null : "AGENT_WALLET_MISMATCH";
}

async function readUri(uri: string, input: CheckInput): Promise<string> {
  if (uri.startsWith("data:")) {
    const comma = uri.indexOf(",");
    const meta = uri.slice(5, comma);
    const data = uri.slice(comma + 1);
    if (meta.endsWith(";base64")) {
      const bin = atob(data);
      return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    }
    return decodeURIComponent(data);
  }
  let url = uri;
  if (uri.startsWith("ipfs://")) {
    if (!input.config.ipfsGateway) throw new Error("ipfs:// registration and no ipfsGateway configured");
    url = input.config.ipfsGateway.replace(/\/$/, "") + "/ipfs/" + uri.slice(7);
  }
  if (!/^https:\/\//.test(url)) throw new Error(`Unsupported registration URI: ${uri}`);
  const res = await (input.fetch ?? fetch)(url, { redirect: "error" });
  if (!res.ok) throw new Error(`registration: HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > 256 * 1024) throw new Error("registration too large");
  return text;
}

const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 200);
