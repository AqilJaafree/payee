// SPDX-License-Identifier: MIT
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  BaseError,
  ContractFunctionRevertedError,
  erc20Abi,
  formatUnits,
  isAddress,
  parseEther,
  parseUnits,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { addressUrl, chain, publicClient, usdcAddress } from "@/lib/wallet/chain";
import { ERROR_TEXT, STATUS, identityRegistryAbi, payeeFactoryAbi, payeeVaultAbi, type HostStatusName } from "@/lib/vault/abi";
import { agentRegistry, hostHash, normalizeHost, vaultFactory, vaultOf, vaultParent, vaultsLive } from "@/lib/vault/config";
import { useInjectedWallet } from "@/lib/vault/injected";
import { buildProof, dsFreshness, type BuiltProof } from "@/lib/vault/proof";
import { AddressLink, Copy, Panel, StatusLine, eth, formatWait, short, type Status } from "./ui";

type Withdrawal = { id: number; token: Address; to: Address; amount: bigint; executeAt: bigint; epoch: bigint; done: boolean };
type HostState = {
  host: string;
  hash: Hex;
  vault: Address;
  deployed: boolean;
  eth: bigint;
  usdc: bigint | null;
  status: HostStatusName;
  owner: Address;
  guardian: Address;
  epoch: bigint;
  challenge: { challenger: Address; guardian: Address; end: bigint };
  window: bigint;
  withdrawDelay: bigint;
  withdrawals: Withdrawal[];
  chainTime: number;
  readAt: number;
};

const STATUS_TEXT: Record<HostStatusName, string> = {
  unclaimed: "UNCLAIMED",
  claimPending: "CLAIM PENDING",
  claimed: "CLAIMED",
  changePending: "OWNER CHANGE PENDING",
};

const errText = (e: unknown) => {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = r?.data?.errorName;
    if (name) return ERROR_TEXT[name] ?? name;
    return e.shortMessage;
  }
  return e instanceof Error ? e.message : String(e);
};

/**
 * APP-1 lookup, APP-2 claim, APP-3 owner tools for `<host>.vault.payee.eth`. Every address is derived in
 * this browser; every write is signed by the visitor's own wallet. There is no Payee backend here.
 */
export function VaultApp() {
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get("host") ?? "";
  const host = useMemo(() => normalizeHost(raw), [raw]);
  const [input, setInput] = useState(raw);
  const [state, setState] = useState<HostState | null>(null);
  const [loadError, setLoadError] = useState("");
  const [, tick] = useState(0);
  const wallet = useInjectedWallet();

  const load = useCallback(async () => {
    if (!host || !vaultsLive || !vaultFactory) return;
    try {
      const hash = hostHash(host);
      const vault = vaultOf(host)!;
      const f = { address: vaultFactory, abi: payeeFactoryAbi } as const;
      const [block, code, ethBal, usdc, st, owner, guardian, epoch, challenge, window, impl] = await Promise.all([
        publicClient.getBlock(),
        publicClient.getCode({ address: vault }),
        publicClient.getBalance({ address: vault }),
        usdcAddress ? publicClient.readContract({ address: usdcAddress, abi: erc20Abi, functionName: "balanceOf", args: [vault] }) : null,
        publicClient.readContract({ ...f, functionName: "status", args: [hash] }),
        publicClient.readContract({ ...f, functionName: "ownerOf", args: [hash] }),
        publicClient.readContract({ ...f, functionName: "guardianOf", args: [hash] }),
        publicClient.readContract({ ...f, functionName: "ownerEpoch", args: [hash] }),
        publicClient.readContract({ ...f, functionName: "challengeOf", args: [hash] }),
        publicClient.readContract({ ...f, functionName: "WINDOW" }),
        publicClient.readContract({ ...f, functionName: "vaultImplementation" }),
      ]);
      const deployed = !!code && code !== "0x";
      const withdrawDelay = await publicClient.readContract({ address: impl, abi: payeeVaultAbi, functionName: "withdrawDelay" });
      let withdrawals: Withdrawal[] = [];
      if (deployed) {
        const n = Number(await publicClient.readContract({ address: vault, abi: payeeVaultAbi, functionName: "withdrawalCount" }));
        const ids = Array.from({ length: Math.min(n, 20) }, (_, i) => n - 1 - i);
        withdrawals = await Promise.all(
          ids.map(async (id) => {
            const [token, to, amount, executeAt, ep, done] = await publicClient.readContract({ address: vault, abi: payeeVaultAbi, functionName: "withdrawals", args: [BigInt(id)] });
            return { id, token, to, amount, executeAt, epoch: ep, done };
          }),
        );
      }
      setState({
        host,
        hash,
        vault,
        deployed,
        eth: ethBal,
        usdc,
        status: STATUS[st[0]] ?? "unclaimed",
        owner,
        guardian,
        epoch,
        challenge: { challenger: challenge.challenger, guardian: challenge.guardian, end: challenge.end },
        window,
        withdrawDelay,
        withdrawals,
        chainTime: Number(block.timestamp),
        readAt: Date.now(),
      });
      setLoadError("");
    } catch (e) {
      setLoadError(errText(e));
    }
  }, [host]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the chain for the host in the URL
    load();
    const poll = setInterval(load, 15_000);
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(t);
    };
  }, [load]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const h = normalizeHost(input);
    router.replace(h ? `/vault?host=${encodeURIComponent(h)}` : "/vault");
  };

  if (!vaultsLive) {
    return (
      <Panel title="Vaults aren't live on this network yet" tag="SETUP">
        <p>
          Set <code>NEXT_PUBLIC_VAULT_FACTORY</code> and <code>NEXT_PUBLIC_VAULT_INIT_CODE_HASH</code> (printed by{" "}
          <code>DeployFactory</code>).
        </p>
      </Panel>
    );
  }

  const now = state ? state.chainTime + Math.floor((Date.now() - state.readAt) / 1000) : 0;
  const me = wallet.account;
  const isOwner = !!(state && me && state.owner !== zeroAddress && me === state.owner);
  const isGuardian = !!(state && me && state.guardian !== zeroAddress && me === state.guardian);

  return (
    <div className="app-dash">
      <form className="app-lookup" onSubmit={submit}>
        <label htmlFor="vault-host" className="app-kicker">
          <span className="status-light" /> VAULT LOOKUP · {chain.name.toUpperCase()}
        </label>
        <div className="app-row app-lookup-row">
          <input
            id="vault-host"
            className="app-input"
            placeholder="api.weather.xyz"
            value={input}
            onChange={(e) => setInput(e.target.value.replace(/^https?:\/\//i, ""))}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <button className="button" type="submit">Look up</button>
        </div>
        {!raw && (
          <p className="app-fine">
            Every host already has a vault address, computed here from its name. Look one up to see its balance and
            owner, claim it with a DNSSEC proof, or manage it as its owner.
          </p>
        )}
        {raw && !host && <p className="app-warn-text app-fine">That isn&rsquo;t a host Payee accepts: lowercase letters, digits and hyphens, at least two labels, no IP addresses.</p>}
      </form>

      {host && (
        <>
          <div className="app-dash-head">
            <div>
              <h1 className="app-name-title">{host}</h1>
              <p className="app-address">
                <AddressLink address={vaultOf(host)!} />
                <Copy value={vaultOf(host)!} label="Copy vault address" />
                <span className="app-fine">· {host}.{vaultParent}</span>
                <Copy value={`${host}.${vaultParent}`} label="Copy ENS name" />
              </p>
              <p className="app-fine">Derived in your browser: CREATE2(factory, keccak256(&ldquo;{host}&rdquo;)). It exists before anyone deploys or claims it.</p>
            </div>
            <button type="button" className="button app-secondary" onClick={load}>Refresh</button>
          </div>
          {loadError && <p className="app-status is-error">{loadError}</p>}

          {state && state.host === host && (
            <>
              <div className="app-stats">
                <Stat label="Status" value={STATUS_TEXT[state.status]} tone={state.status === "changePending" ? "warn" : undefined} />
                <Stat label="Balance" value={`${eth(state.eth)} ETH${state.usdc !== null ? ` · ${fmtUsdc(state.usdc)} USDC` : ""}`} />
                <Stat label="Owner" value={state.owner === zeroAddress ? "none" : short(state.owner)} />
                <Stat label="Contract" value={state.deployed ? "DEPLOYED" : "NOT YET (FUNDS SAFE)"} />
              </div>

              <div className="app-grid app-grid-2">
                <Panel title="Record" tag={`EPOCH ${state.epoch}`}>
                  <dl className="app-kv">
                    <div><dt>Owner</dt><dd>{state.owner === zeroAddress ? "—" : <AddressLink address={state.owner} />}</dd></div>
                    <div><dt>Guardian</dt><dd>{state.guardian === zeroAddress ? "—" : <AddressLink address={state.guardian} />}</dd></div>
                    <div><dt>Claim window</dt><dd>{formatWait(Number(state.window))}</dd></div>
                    <div><dt>Withdraw delay</dt><dd>{formatWait(Number(state.withdrawDelay))}</dd></div>
                  </dl>
                </Panel>
                <LinksPanel state={state} />
                <ChallengePanel state={state} now={now} wallet={wallet} onDone={load} />
                <ClaimPanel state={state} wallet={wallet} onDone={load} hidden={isOwner} />
                {(isOwner || isGuardian || state.withdrawals.length > 0) && (
                  <Withdrawals state={state} now={now} isOwner={isOwner} isGuardian={isGuardian} wallet={wallet} onDone={load} />
                )}
                {isOwner && <AgentLink state={state} wallet={wallet} onDone={load} now={now} />}
                {isOwner && <TextRecords state={state} wallet={wallet} onDone={load} />}
                {!state.deployed && <DeployPanel state={state} wallet={wallet} onDone={load} />}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

type Wallet = ReturnType<typeof useInjectedWallet>;
type Props = { state: HostState; wallet: Wallet; onDone: () => void };

function useTx(onDone: () => void) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const run = async (label: string, fn: () => Promise<Hex>): Promise<boolean> => {
    try {
      setStatus({ kind: "busy", text: `Confirm in your wallet: ${label}` });
      const hash = await fn();
      setStatus({ kind: "busy", text: "Waiting for confirmation…" });
      const r = await publicClient.waitForTransactionReceipt({ hash });
      if (r.status !== "success") throw new Error("Transaction reverted");
      setStatus({ kind: "ok", text: `${label}: done.`, hash });
      onDone();
      return true;
    } catch (e) {
      setStatus({ kind: "error", text: errText(e) });
      return false;
    }
  };
  return { status, setStatus, run, busy: status.kind === "busy" };
}

/** Simulates first so a revert shows the contract's reason before the wallet opens. */
async function write(wallet: Wallet, args: { address: Address; abi: typeof payeeFactoryAbi | typeof payeeVaultAbi | typeof identityRegistryAbi; functionName: string; args: readonly unknown[] }) {
  const { wallet: w, account } = await wallet.connect();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one helper for both ABIs
  const { request } = await publicClient.simulateContract({ ...(args as any), account });
  return w.writeContract({ ...request, account, chain });
}

function ClaimPanel({ state, wallet, onDone, hidden }: Props & { hidden: boolean }) {
  const tx = useTx(onDone);
  const [guardian, setGuardian] = useState("");
  const [proof, setProof] = useState<BuiltProof | null>(null);
  const me = wallet.account;
  if (hidden) return null;
  const open = state.status === "claimPending" || state.status === "changePending";
  const fresh = proof ? dsFreshness(proof.steps) : null;
  const named = proof?.payee ? proof.payee.toLowerCase() : null;

  const check = async () => {
    try {
      tx.setStatus({ kind: "busy", text: `Reading _payee.${state.host} over DNS-over-HTTPS and building the DNSSEC proof…` });
      setProof(await buildProof(state.host));
      tx.setStatus({ kind: "idle" });
    } catch (e) {
      setProof(null);
      tx.setStatus({ kind: "error", text: errText(e) });
    }
  };

  const claim = () =>
    tx.run("open a claim", async () => {
      const g = guardian.trim();
      if (g && !isAddress(g)) throw new Error("The guardian must be an address.");
      return write(wallet, { address: vaultFactory!, abi: payeeFactoryAbi, functionName: "claim", args: [state.host, proof!.proof, (g || zeroAddress) as Address] });
    });

  return (
    <Panel title={state.status === "unclaimed" ? "Claim this vault" : "Claim a change of owner"} tag="DNSSEC" className="app-wide">
      <ol className="app-steps">
        <li>
          <b>Publish a TXT record</b> on a DNSSEC-signed domain:
          <div className="app-link">
            <code>_payee.{state.host}  TXT  &quot;payee={me ?? "0xYourAddress"}&quot;</code>
            <Copy value={`payee=${me ?? ""}`} label="Copy TXT value" />
          </div>
          {!me && (
            <button type="button" className="app-textbtn" onClick={() => wallet.connect().catch((e) => tx.setStatus({ kind: "error", text: errText(e) }))}>
              Connect the wallet that will own the vault
            </button>
          )}
        </li>
        <li>
          <b>Build the proof</b> in this browser.{" "}
          <button type="button" className="button app-secondary" onClick={check} disabled={tx.busy}>Check DNS</button>
          {proof && (
            <div className="app-proof">
              <p className="app-fine">
                {proof.steps.length} signed steps · TXT: {proof.txt.map((t) => <code key={t}>{t}</code>)}
              </p>
              {fresh && (
                <p className="app-fine">
                  Freshness: the TLD signed this domain&rsquo;s DS record {ago(fresh.inception)} ago (valid {Math.round(fresh.validity / 3600)} h).
                </p>
              )}
              {named && me && named !== me.toLowerCase() && <p className="app-warn-text app-fine">The record names {short(proof.payee!)}, not the connected wallet {short(me)}.</p>}
              {!named && <p className="app-warn-text app-fine">No payee=0x… value in the record yet. DNS changes can take a few minutes.</p>}
            </div>
          )}
        </li>
        <li>
          <b>Open the claim.</b> It can be defended for {formatWait(Number(state.window))}, then anyone finalises it with a fresh proof.
          <label className="app-form">
            <span>Guardian <span className="app-optional">optional · can cancel withdrawals</span></span>
            <input className="app-input" placeholder="0x…" value={guardian} onChange={(e) => setGuardian(e.target.value)} />
          </label>
          <button type="button" className="button" onClick={claim} disabled={tx.busy || open || !proof || !named || !me || named !== me.toLowerCase()}>
            {open ? "A claim is already open" : "Claim with my wallet"}
          </button>
        </li>
      </ol>
      <StatusLine status={tx.status} />
    </Panel>
  );
}

function ChallengePanel({ state, now, wallet, onDone }: Props & { now: number }) {
  const tx = useTx(onDone);
  const c = state.challenge;
  if (c.challenger === zeroAddress) return null;
  const end = Number(c.end);
  const lapse = end + Number(state.window);
  if (now >= lapse) return null;
  const inWindow = now < end;
  const owned = state.owner !== zeroAddress;

  const withProof = (label: string, fn: "defend" | "finalizeClaim") =>
    tx.run(label, async () => {
      tx.setStatus({ kind: "busy", text: "Building a fresh DNSSEC proof in this browser…" });
      const p = await buildProof(state.host);
      return write(wallet, { address: vaultFactory!, abi: payeeFactoryAbi, functionName: fn, args: [state.host, p.proof] });
    });

  return (
    <Panel title="Open claim" tag={inWindow ? `ENDS IN ${formatWait(end - now)}` : `FINALISE · LAPSES IN ${formatWait(lapse - now)}`} className={state.status === "changePending" ? "app-needs" : undefined}>
      <dl className="app-kv">
        <div><dt>Claimant</dt><dd><AddressLink address={c.challenger} /></dd></div>
        <div><dt>Their guardian</dt><dd>{c.guardian === zeroAddress ? "—" : <AddressLink address={c.guardian} />}</dd></div>
      </dl>
      {inWindow && owned && (
        <>
          <p className="app-fine">If this isn&rsquo;t a real change of owner, anyone can cancel it with a fresher proof that still names the current owner.</p>
          <button type="button" className="button app-secondary" onClick={() => withProof("defend the current owner", "defend")} disabled={tx.busy}>Defend with a fresh proof</button>
        </>
      )}
      {inWindow && !owned && <p className="app-fine">Funds sent now are safe in the vault: nobody can withdraw until a claim is final.</p>}
      {!inWindow && (
        <>
          <p className="app-fine">The window is over. Anyone can finalise with a proof that still names the claimant.</p>
          <button type="button" className="button" onClick={() => withProof("finalise the claim", "finalizeClaim")} disabled={tx.busy}>Finalise claim</button>
        </>
      )}
      <StatusLine status={tx.status} />
    </Panel>
  );
}

function Withdrawals({ state, now, isOwner, isGuardian, wallet, onDone }: Props & { now: number; isOwner: boolean; isGuardian: boolean }) {
  const tx = useTx(onDone);
  const [token, setToken] = useState<"ETH" | "USDC">("ETH");
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const vault = { address: state.vault, abi: payeeVaultAbi } as const;

  const request = () =>
    tx.run("request a withdrawal", async () => {
      const dest = (to.trim() || wallet.account) as Address;
      if (!isAddress(dest)) throw new Error("Enter a destination address.");
      const value = token === "ETH" ? parseEther(amount || "0") : parseUnits(amount || "0", 6);
      if (value <= 0n) throw new Error("Enter an amount.");
      return write(wallet, { ...vault, functionName: "requestWithdraw", args: [token === "ETH" ? zeroAddress : usdcAddress!, dest, value] });
    });

  return (
    <Panel title="Withdrawals" tag={`DELAY ${formatWait(Number(state.withdrawDelay))}`} className="app-wide">
      {isOwner && state.deployed && (
        <div className="app-amount-row">
          <select className="app-input" value={token} onChange={(e) => setToken(e.target.value as "ETH" | "USDC")} aria-label="Token">
            <option>ETH</option>
            {usdcAddress && <option>USDC</option>}
          </select>
          <input className="app-input" placeholder="Amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <input className="app-input" placeholder={`To (default: ${wallet.account ? short(wallet.account) : "you"})`} value={to} onChange={(e) => setTo(e.target.value)} />
          <button type="button" className="button" onClick={request} disabled={tx.busy}>Request</button>
        </div>
      )}
      {isOwner && !state.deployed && <p className="app-fine">Deploy the vault first (below); the funds already in it stay where they are.</p>}
      {state.withdrawals.length === 0 ? (
        <p className="app-fine">No withdrawals yet.</p>
      ) : (
        <div className="app-table-wrap">
          <table className="app-table">
            <thead><tr><th>#</th><th>Amount</th><th>To</th><th>Status</th><th /></tr></thead>
            <tbody>
              {state.withdrawals.map((w) => {
                const stale = w.epoch !== state.epoch;
                const ready = !w.done && !stale && now >= Number(w.executeAt);
                return (
                  <tr key={w.id}>
                    <td>{w.id}</td>
                    <td>{w.token === zeroAddress ? `${eth(w.amount)} ETH` : `${fmtUsdc(w.amount)} USDC`}</td>
                    <td><AddressLink address={w.to} /></td>
                    <td>
                      {w.done ? <span className="app-pill">DONE</span> : stale ? <span className="app-pill is-warn">VOID · OWNER CHANGED</span> : ready ? <span className="app-pill is-ok">READY</span> : <span className="app-pill is-warn">IN {formatWait(Number(w.executeAt) - now)}</span>}
                    </td>
                    <td className="app-row">
                      {!w.done && !stale && (isOwner || isGuardian) && (
                        <button type="button" className="button app-secondary" disabled={tx.busy} onClick={() => tx.run(`cancel withdrawal ${w.id}`, () => write(wallet, { ...vault, functionName: "cancelWithdraw", args: [BigInt(w.id)] }))}>Cancel</button>
                      )}
                      {ready && (
                        <button type="button" className="button" disabled={tx.busy} onClick={() => tx.run(`execute withdrawal ${w.id}`, () => write(wallet, { ...vault, functionName: "executeWithdraw", args: [BigInt(w.id)] }))}>Execute</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="app-fine">The owner requests; the owner or guardian can cancel during the delay; anyone can execute after it. A change of owner voids pending requests.</p>
      <StatusLine status={tx.status} />
    </Panel>
  );
}

const TEXT_KEYS = ["url", "avatar", "description", "com.twitter"];

function TextRecords({ state, wallet, onDone }: Props) {
  const tx = useTx(onDone);
  const [values, setValues] = useState<Record<string, string>>({});
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");

  useEffect(() => {
    if (!state.deployed) return;
    Promise.all(TEXT_KEYS.map(async (k) => [k, await publicClient.readContract({ address: state.vault, abi: payeeVaultAbi, functionName: "text", args: [k] })] as const))
      .then((e) => setValues(Object.fromEntries(e)))
      .catch(() => {});
  }, [state.vault, state.deployed, state.epoch, tx.status.kind]);

  if (!state.deployed) return null;
  return (
    <Panel title="Text records" tag="ENS" className="app-wide">
      <p className="app-fine">
        Served by <code>{state.host}.{vaultParent}</code> while you own the host (ENSIP-25 agent link, avatar, …). A new owner starts with none.
      </p>
      <dl className="app-kv">
        {TEXT_KEYS.map((k) => (
          <div key={k}><dt>{k}</dt><dd>{values[k] ? <code>{values[k]}</code> : <span className="app-fine">—</span>}</dd></div>
        ))}
      </dl>
      <div className="app-amount-row">
        <input className="app-input" placeholder="key" value={key} onChange={(e) => setKey(e.target.value)} />
        <input className="app-input" placeholder="value" value={value} onChange={(e) => setValue(e.target.value)} />
        <button type="button" className="button" disabled={tx.busy || !key} onClick={() => tx.run(`set ${key}`, () => write(wallet, { address: state.vault, abi: payeeVaultAbi, functionName: "setText", args: [key, value] }))}>Set</button>
      </div>
      <StatusLine status={tx.status} />
    </Panel>
  );
}

/**
 * APP-3, VLT-4: make the vault an ERC-8004 agent's `agentWallet`. The vault owner approves the exact
 * `AgentWalletSet` digest (valid for at most 5 minutes); the agent NFT's owner then calls
 * `setAgentWallet(agentId, vault, deadline, 0x)`. If the connected wallet owns both, it sends both.
 */
function AgentLink({ state, wallet, onDone, now }: Props & { now: number }) {
  const tx = useTx(onDone);
  const [registry, setRegistry] = useState<string>(agentRegistry ?? "");
  const [agentId, setAgentId] = useState("");
  const [agent, setAgent] = useState<{ owner: Address; wallet: Address } | null>(null);
  const [pending, setPending] = useState<{ deadline: number; agentOwner: Address } | null>(null);
  const id = /^\d+$/.test(agentId) ? BigInt(agentId) : null;
  const reg = isAddress(registry) ? (registry as Address) : null;

  useEffect(() => {
    setAgent(null);
    if (!reg || id === null) return;
    let cancelled = false;
    Promise.all([
      publicClient.readContract({ address: reg, abi: identityRegistryAbi, functionName: "ownerOf", args: [id] }),
      publicClient.readContract({ address: reg, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [id] }),
    ])
      .then(([owner, w]) => !cancelled && setAgent({ owner, wallet: w }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reg, id, tx.status.kind]);

  if (!state.deployed) return null;
  const linked = agent?.wallet.toLowerCase() === state.vault.toLowerCase();
  const me = wallet.account?.toLowerCase();

  const link = async () => {
    if (!reg || id === null || !agent) return;
    const deadline = now + 240; // the registry accepts at most 5 minutes ahead
    const approved = await tx.run("approve the agent link", () =>
      write(wallet, { address: state.vault, abi: payeeVaultAbi, functionName: "approveAgentWallet", args: [reg, id, BigInt(deadline)] }),
    );
    if (!approved) return;
    setPending({ deadline, agentOwner: agent.owner });
    if (me === agent.owner.toLowerCase()) {
      await tx.run("set the agent wallet", () =>
        write(wallet, { address: reg, abi: identityRegistryAbi, functionName: "setAgentWallet", args: [id, state.vault, BigInt(deadline), "0x"] }),
      );
    }
  };

  const left = pending ? pending.deadline - now : 0;
  return (
    <Panel title="ERC-8004 agent" tag="AGENT WALLET" className="app-wide">
      <p className="app-fine">
        Make this vault your agent&rsquo;s registered wallet, so buyers checking the agent see the same address as the host. The vault
        signs only this one link, for at most 5 minutes; it never signs anything else.
      </p>
      <div className="app-amount-row">
        <input className="app-input" placeholder="Agent ID" inputMode="numeric" value={agentId} onChange={(e) => setAgentId(e.target.value.trim())} aria-label="Agent ID" />
        <input className="app-input" placeholder="Identity registry 0x…" value={registry} onChange={(e) => setRegistry(e.target.value.trim())} aria-label="Identity registry" />
        <span />
        <button type="button" className="button" disabled={tx.busy || !agent || linked} onClick={link}>
          {linked ? "Linked" : "Link agent"}
        </button>
      </div>
      {agent && (
        <dl className="app-kv">
          <div><dt>Agent owner</dt><dd><AddressLink address={agent.owner} /></dd></div>
          <div><dt>Agent wallet</dt><dd>{agent.wallet === zeroAddress ? "—" : <AddressLink address={agent.wallet} />}{linked && <span className="app-pill is-ok" style={{ marginLeft: 8 }}>THIS VAULT</span>}</dd></div>
        </dl>
      )}
      {reg && id !== null && !agent && <p className="app-fine">No such agent in that registry.</p>}
      {pending && !linked && me !== pending.agentOwner.toLowerCase() && left > 0 && (
        <div className="app-proof">
          <p className="app-fine">
            Approved. The agent&rsquo;s owner, {short(pending.agentOwner)}, must now send this within {formatWait(left)}:
          </p>
          <code>{`setAgentWallet(${agentId}, ${state.vault}, ${pending.deadline}, 0x)`}</code>
          <Copy value={`cast send ${reg} "setAgentWallet(uint256,address,uint256,bytes)" ${agentId} ${state.vault} ${pending.deadline} 0x`} label="Copy cast command" />
        </div>
      )}
      <StatusLine status={tx.status} />
    </Panel>
  );
}

function DeployPanel({ state, wallet, onDone }: Props) {
  const tx = useTx(onDone);
  return (
    <Panel title="Deploy" tag="OPTIONAL">
      <p className="app-fine">The address already receives funds. Deploying only matters to withdraw or publish records; claiming deploys it too. Anyone can do it.</p>
      <button type="button" className="button app-secondary" disabled={tx.busy} onClick={() => tx.run("deploy the vault", () => write(wallet, { address: vaultFactory!, abi: payeeFactoryAbi, functionName: "deploy", args: [state.hash] }))}>
        Deploy vault
      </button>
      <StatusLine status={tx.status} />
    </Panel>
  );
}

/** APP-1: where to see this vault outside Payee. Every link is derived from public data. */
function LinksPanel({ state }: { state: HostState }) {
  const name = `${state.host}.${vaultParent}`;
  const ensApp = `https://${chain.testnet ? `${chain.name.toLowerCase()}.` : ""}app.ens.domains/${name}`;
  const links: [string, string | undefined, string][] = [
    ["Vault", addressUrl(state.vault), short(state.vault)],
    ["ENS name", ensApp, name],
    ["Factory", vaultFactory ? addressUrl(vaultFactory) : undefined, vaultFactory ? short(vaultFactory) : "—"],
  ];
  return (
    <Panel title="Links" tag={chain.name.toUpperCase()}>
      <dl className="app-kv">
        {links.map(([k, href, text]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{href ? <a className="app-addr" href={href} target="_blank" rel="noreferrer">{text} ↗</a> : text}</dd>
          </div>
        ))}
      </dl>
      <p className="app-fine">Any ENS-aware wallet can pay <b>{name}</b> directly; it resolves to the vault above.</p>
    </Panel>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "warn" | "bad" }) {
  return (
    <div className={`app-stat${tone ? ` is-${tone}` : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
}

const fmtUsdc = (v: bigint) => Number(formatUnits(v, 6)).toLocaleString(undefined, { maximumFractionDigits: 2 });

function ago(unix: number) {
  return formatWait(Math.max(0, Math.floor(Date.now() / 1000) - unix));
}
