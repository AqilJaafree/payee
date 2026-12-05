// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useListControls } from "./list-controls";
import { useRouter, useSearchParams } from "next/navigation";
import {
  BaseError,
  parseAbi,
  encodeFunctionData,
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
import { ERROR_TEXT, STATUS, identityRegistryAbi, payeeFactoryAbi, payeeNamesAbi, payeeVaultAbi, type HostStatusName } from "@/lib/vault/abi";
import { resolveDestination, type Destination } from "@/lib/vault/destination";
import { agentRegistry, ensip25Key, hostHash, normalizeHost, payeeNames, vaultFactory, vaultOf, vaultParent, vaultsLive } from "@/lib/vault/config";
import { useVaultSigner, type VaultSigner } from "@/lib/vault/signer";
import { vaultActivity, type VaultActivity } from "@/lib/vault/activity";
import { governedAccount, type Governed } from "@/lib/blox/governance";
import { buildProof, dsFreshness, type BuiltProof } from "@/lib/vault/proof";
import { ProofChain, VaultField } from "./visuals";
import { AddressLink, Copy, Empty, Panel, Stat, StatusLine, TxLink, errorText, eth, formatWait, short, type Status } from "./ui";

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
  /** BLX-8: set when the owner is a Bloxchain Account. */
  governed: Governed | null;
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
  const wallet = useVaultSigner([state?.owner, state?.guardian, state?.challenge.challenger]);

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
      const governed = owner === zeroAddress ? null : await governedAccount(owner);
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
        governed,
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
  const isOwner = !!(state && me && state.owner !== zeroAddress && me.toLowerCase() === state.owner.toLowerCase());
  const isGuardian = !!(state && me && state.guardian !== zeroAddress && me.toLowerCase() === state.guardian.toLowerCase());

  return (
    <div className="app-dash">
      <VaultField address={(host && vaultOf(host)) || undefined} />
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
              <SignerSwitch wallet={wallet} />
            </div>
            <button type="button" className="button app-secondary" onClick={load}>Refresh</button>
          </div>
          {loadError && <p className="app-status is-error">{loadError}</p>}

          {state && state.host === host && (
            <>
              <div className="app-stats">
                <Stat label="Status" value={STATUS_TEXT[state.status]} tone={state.status === "changePending" ? "warn" : undefined} glyph={{ kind: "status", status: state.status }} />
                <Stat label="Balance" value={`${eth(state.eth)} ETH${state.usdc !== null ? ` · ${fmtUsdc(state.usdc)} USDC` : ""}`} glyph={{ kind: "coins", empty: state.eth === 0n && !state.usdc }} />
                <Stat label={state.governed ? "Owner · governed" : "Owner"} value={state.owner === zeroAddress ? "none" : short(state.owner)} glyph={{ kind: "owner", owner: state.owner === zeroAddress ? undefined : state.owner }} />
                <Stat label="Contract" value={state.deployed ? "DEPLOYED" : "NOT YET (FUNDS SAFE)"} glyph={{ kind: "contract", deployed: state.deployed }} />
              </div>

              <div className="app-grid app-grid-2">
                <Panel title="Record" tag={`EPOCH ${state.epoch}`}>
                  <dl className="app-kv">
                    <div><dt>Owner</dt><dd>{state.owner === zeroAddress ? "—" : <AddressLink address={state.owner} />}</dd></div>
                    {state.governed && (
                      <div>
                        <dt>Governed by</dt>
                        <dd>
                          Bloxchain Account v{state.governed.version} · owner key <AddressLink address={state.governed.owner} /> · time-lock{" "}
                          {formatWait(Number(state.governed.timeLock))} · <Link href="/governance">held actions →</Link>
                        </dd>
                      </div>
                    )}
                    <div><dt>Guardian</dt><dd>{state.guardian === zeroAddress ? "—" : <AddressLink address={state.guardian} />}</dd></div>
                    <div><dt>Claim window</dt><dd>{formatWait(Number(state.window))}</dd></div>
                    <div><dt>Withdraw delay</dt><dd>{formatWait(Number(state.withdrawDelay))}</dd></div>
                  </dl>
                </Panel>
                <LinksPanel state={state} wallet={wallet} onDone={load} />
                <ChallengePanel state={state} now={now} wallet={wallet} onDone={load} />
                <ClaimPanel state={state} wallet={wallet} onDone={load} hidden={isOwner} />
                {(isOwner || isGuardian || state.withdrawals.length > 0) && (
                  <Withdrawals state={state} now={now} isOwner={isOwner} isGuardian={isGuardian} wallet={wallet} onDone={load} />
                )}
                {isOwner && <AgentLink state={state} wallet={wallet} onDone={load} now={now} />}
                {isOwner && <TextRecords state={state} wallet={wallet} onDone={load} />}
                {!state.deployed && <DeployPanel state={state} wallet={wallet} onDone={load} />}
                <ActivityPanel host={host} vault={vaultOf(host)!} refresh={state.readAt} />
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

type Wallet = VaultSigner;
type Props = { state: HostState; wallet: Wallet; onDone: () => void };

function useTx(onDone: () => void) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const run = async (label: string, fn: () => Promise<Hex>): Promise<boolean> => {
    try {
      setStatus({ kind: "busy", text: `Confirm: ${label}` });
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
async function write(wallet: Wallet, args: { address: Address; abi: typeof payeeFactoryAbi | typeof payeeVaultAbi | typeof identityRegistryAbi | typeof payeeNamesAbi; functionName: string; args: readonly unknown[] }) {
  const account = await wallet.connect();
  // Simulated as the signer itself (the passkey wallet's own address, too), so a revert shows the contract's reason first.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one helper for every ABI
  const { request } = await publicClient.simulateContract({ ...(args as any), account });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data = encodeFunctionData(args as any);
  return wallet.send(args.address, data, request as Record<string, unknown>);
}

/** Choose who signs: the Payee passkey wallet signed in here, or the browser wallet. */
function SignerSwitch({ wallet }: { wallet: Wallet }) {
  const s = wallet.session;
  return (
    <div className="app-signer" role="group" aria-label="Sign as">
      <span>Sign as</span>
      {s ? (
        <button type="button" aria-pressed={wallet.kind === "passkey"} onClick={() => wallet.setKind("passkey")}>
          <b>{s.label}</b>.wallet.payee.eth <small>PASSKEY</small>
        </button>
      ) : (
        <Link href="/dashboard" className="app-signer-link">Payee wallet: sign in →</Link>
      )}
      <button type="button" aria-pressed={wallet.kind === "injected"} onClick={() => wallet.setKind("injected")}>
        {wallet.injectedAccount ? short(wallet.injectedAccount) : "Browser wallet"} <small>{wallet.injectedAvailable ? "EXTERNAL" : "NOT FOUND"}</small>
      </button>
    </div>
  );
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
  const current = !me ? 0 : !proof || !named || named !== me.toLowerCase() ? 1 : 2;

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
      <div className="app-claim">
      <ol className="app-steps app-stepper">
        <li className={stepClass(0, current)}>
          <p className="app-step-head"><b>Publish a TXT record</b> <span>on a DNSSEC-signed domain</span></p>
          <div className="app-link">
            <code>_payee.{state.host}  TXT  &quot;payee={me ?? "0xYourAddress"}&quot;</code>
            <Copy value={`payee=${me ?? ""}`} label="Copy TXT value" />
          </div>
          {!me && (
            <p className="app-fine">
              <button type="button" className="app-textbtn" onClick={() => wallet.connect().catch((e) => tx.setStatus({ kind: "error", text: errText(e) }))}>
                Connect a browser wallet
              </button>{" "}
              or <Link href="/dashboard">sign in with a Payee wallet</Link> to own the vault.
            </p>
          )}
          {me && wallet.kind === "passkey" && (
            <p className="app-fine">Your Payee wallet will own the vault. It signs with your passkey; Payee&rsquo;s relayer pays the gas.</p>
          )}
        </li>
        <li className={stepClass(1, current)}>
          <p className="app-step-head"><b>Build the proof</b> <span>in this browser, over DNS-over-HTTPS</span></p>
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
        <li className={stepClass(2, current)}>
          <p className="app-step-head"><b>Open the claim</b> <span>defendable for {formatWait(Number(state.window))}, then anyone finalises it with a fresh proof</span></p>
          <label className="app-form">
            <span>Guardian <span className="app-optional">optional · can cancel withdrawals</span></span>
            <input className="app-input" placeholder="0x…" value={guardian} onChange={(e) => setGuardian(e.target.value)} />
          </label>
          <button type="button" className="button" onClick={claim} disabled={tx.busy || open || !proof || !named || !me || named !== me.toLowerCase()}>
            {open ? "A claim is already open" : "Claim with my wallet"}
          </button>
        </li>
      </ol>
      <ProofChain host={state.host} stage={open ? 3 : proof ? (named && me && named === me.toLowerCase() ? 2 : 1) : 0} />
      </div>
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

const DEST_KIND: Record<Destination["kind"], string> = { address: "address", wallet: "Payee wallet", vault: "domain vault", ens: "ENS name" };

function Withdrawals({ state, now, isOwner, isGuardian, wallet, onDone }: Props & { now: number; isOwner: boolean; isGuardian: boolean }) {
  const tx = useTx(onDone);
  const [token, setToken] = useState<"ETH" | "USDC">("ETH");
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const vault = { address: state.vault, abi: payeeVaultAbi } as const;

  // Resolve names as they're typed: an address, a Payee wallet, a vault name or any ENS name.
  const [dest, setDest] = useState<{ input: string; result: Destination | null; error: string } | null>(null);
  useEffect(() => {
    const input = to.trim();
    if (!input) return setDest(null);
    let live = true;
    const t = setTimeout(() => {
      resolveDestination(input)
        .then((result) => live && setDest({ input, result, error: "" }))
        .catch((e) => live && setDest({ input, result: null, error: errorText(e) }));
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [to]);
  const resolving = !!to.trim() && dest?.input !== to.trim();

  const request = () =>
    tx.run("request a withdrawal", async () => {
      const typed = to.trim();
      const target: Address | null = typed ? (await resolveDestination(typed)).address : wallet.account;
      if (!target) throw new Error("Enter a destination: an address, a Payee wallet or an ENS name.");
      const value = token === "ETH" ? parseEther(amount || "0") : parseUnits(amount || "0", 6);
      if (value <= 0n) throw new Error("Enter an amount.");
      return write(wallet, { ...vault, functionName: "requestWithdraw", args: [token === "ETH" ? zeroAddress : usdcAddress!, target, value] });
    });

  const delay = formatWait(Number(state.withdrawDelay));
  const balance = token === "ETH" ? state.eth : (state.usdc ?? 0n);
  const max = token === "ETH" ? formatUnits(state.eth, 18) : formatUnits(state.usdc ?? 0n, 6);

  return (
    <Panel title="Withdrawals" tag={`DELAY ${delay}`} className="app-wide">
      <ol className="app-flow" aria-label="How a withdrawal works">
        <li><b>Request</b><span>the owner</span></li>
        <li><b>Wait {delay}</b><span>owner or guardian can cancel</span></li>
        <li><b>Execute</b><span>anyone</span></li>
      </ol>
      {isOwner && state.deployed && (
        <form className="app-wform" onSubmit={(e) => { e.preventDefault(); request(); }} noValidate>
          <div className="app-wfield">
            <span className="app-wlabel">Asset</span>
            <div className="app-seg" role="radiogroup" aria-label="Asset">
              {(["ETH", ...(usdcAddress ? ["USDC"] : [])] as ("ETH" | "USDC")[]).map((t) => (
                <button key={t} type="button" role="radio" aria-checked={token === t} onClick={() => setToken(t)}>
                  {t}<small>{t === "ETH" ? eth(state.eth) : fmtUsdc(state.usdc ?? 0n)}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="app-wfield">
            <label className="app-wlabel" htmlFor="w-amount">Amount</label>
            <div className="app-input-group">
              <input id="w-amount" className="app-input" placeholder="0.0" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              <button type="button" className="app-textbtn" onClick={() => setAmount(max)} disabled={balance === 0n}>Max</button>
            </div>
          </div>
          <div className="app-wfield app-wfield-wide">
            <label className="app-wlabel" htmlFor="w-to">To</label>
            <input
              id="w-to"
              className="app-input"
              placeholder={wallet.account ? `${short(wallet.account)} (you), a name or 0x…` : "0x…, bob.wallet.payee.eth or name.eth"}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby="w-to-hint"
            />
            <p id="w-to-hint" className={`app-hint${dest?.error && !resolving ? " is-taken" : ""}`} aria-live="polite">
              {!to.trim()
                ? "An address, a Payee wallet name or any ENS name."
                : resolving
                  ? "Resolving…"
                  : dest?.result
                    ? <>→ <AddressLink address={dest.result.address} />{dest.result.kind !== "address" && <span className="app-fine"> · {DEST_KIND[dest.result.kind]}</span>}</>
                    : dest?.error}
            </p>
          </div>
          <button className="button button-primary app-wsubmit" disabled={tx.busy || !amount || resolving || (!!to.trim() && !dest?.result)}>Request withdrawal</button>
        </form>
      )}
      {isOwner && !state.deployed && <p className="app-fine">Deploy the vault first (below); the funds already in it stay where they are.</p>}
      {state.withdrawals.length === 0 ? (
        <Empty glyph={{ kind: "clock", active: false }}>No withdrawals yet. Each one waits {delay} before it can be executed, so a stolen key can&rsquo;t drain the vault at once.</Empty>
      ) : (
        <WithdrawalTable withdrawals={state.withdrawals} epoch={state.epoch} now={now}>
          {(visible) => (
            <div className="app-table-wrap">
              <table className="app-table">
                <thead><tr><th>#</th><th>Amount</th><th>To</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {visible.map((w) => {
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
        </WithdrawalTable>
      )}
      <p className="app-fine">A change of owner voids pending requests.</p>
      <StatusLine status={tx.status} />
    </Panel>
  );
}

function WithdrawalTable({ withdrawals, epoch, now, children }: { withdrawals: Withdrawal[]; epoch: Props["state"]["epoch"]; now: number; children: (visible: Withdrawal[]) => ReactNode }) {
  const live = (w: Withdrawal) => !w.done && w.epoch === epoch;
  const { visible, controls, pager } = useListControls(withdrawals, {
    text: (w) => `#${w.id} ${w.to} ${w.token === zeroAddress ? "eth" : "usdc"} ${w.done ? "done" : w.epoch !== epoch ? "void" : "pending"}`,
    filters: [
      { label: "Pending", test: (w) => live(w) && now < Number(w.executeAt) },
      { label: "Ready", test: (w) => live(w) && now >= Number(w.executeAt) },
      { label: "Done", test: (w) => w.done },
      { label: "Void", test: (w) => !w.done && w.epoch !== epoch },
      { label: "ETH", test: (w) => w.token === zeroAddress },
      { label: "USDC", test: (w) => w.token !== zeroAddress },
    ],
    sorts: [
      { label: "Newest", compare: (a, b) => Number(b.id) - Number(a.id) },
      { label: "Oldest", compare: (a, b) => Number(a.id) - Number(b.id) },
      { label: "Largest", compare: (a, b) => (a.amount === b.amount ? 0 : a.amount < b.amount ? 1 : -1) },
      { label: "Ready soonest", compare: (a, b) => Number(a.executeAt) - Number(b.executeAt) },
    ],
  });
  return (
    <>
      {controls}
      {children(visible)}
      {pager}
    </>
  );
}

const TEXT_KEYS = ["url", "avatar", "description", "com.twitter"];

function TextRecords({ state, wallet, onDone }: Props) {
  const tx = useTx(onDone);
  const [values, setValues] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");

  useEffect(() => {
    if (!state.deployed) return;
    const keys = Array.from(new Set([...TEXT_KEYS, ...Object.keys(values)]));
    Promise.all(keys.map(async (k) => [k, await publicClient.readContract({ address: state.vault, abi: payeeVaultAbi, functionName: "text", args: [k] })] as const))
      .then((e) => setValues(Object.fromEntries(e)))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read after each write
  }, [state.vault, state.deployed, state.epoch, tx.status.kind]);

  if (!state.deployed) return null;
  const save = async (k: string, v: string) => {
    const ok = await tx.run(v ? `set ${k}` : `clear ${k}`, () => write(wallet, { address: state.vault, abi: payeeVaultAbi, functionName: "setText", args: [k, v] }));
    if (ok) {
      setValues((x) => ({ ...x, [k]: v }));
      setEditing(null);
      setKey("");
      setValue("");
    }
  };
  const keys = Array.from(new Set([...TEXT_KEYS, ...Object.keys(values)]));

  return (
    <Panel title="Text records" tag="ENS" className="app-wide">
      <p className="app-fine">
        Served by <code>{state.host}.{vaultParent}</code> while you own the host (ENSIP-25 agent link, avatar, …). A new owner starts with none.
      </p>
      <ul className="app-records">
        {keys.map((k) => (
          <li key={k} className={editing === k ? "is-editing" : ""}>
            <span className="app-record-key">{k}</span>
            {editing === k ? (
              <form className="app-record-edit" onSubmit={(e) => { e.preventDefault(); save(k, draft); }}>
                <input className="app-input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={TEXT_HINT[k] ?? "value"} autoFocus aria-label={k} />
                <button className="button button-primary" disabled={tx.busy}>Save</button>
                <button type="button" className="button app-secondary" onClick={() => setEditing(null)} disabled={tx.busy}>Cancel</button>
              </form>
            ) : (
              <>
                <span className="app-record-value">{values[k] ? <RecordValue k={k} v={values[k]} /> : <span className="app-fine">not set</span>}</span>
                <button type="button" className="app-textbtn" onClick={() => { setEditing(k); setDraft(values[k] ?? ""); }} disabled={tx.busy}>
                  {values[k] ? "Edit" : "Add"}
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <form className="app-record-new" onSubmit={(e) => { e.preventDefault(); if (key.trim()) save(key.trim(), value); }}>
        <input className="app-input" placeholder="other key, e.g. org.telegram" value={key} onChange={(e) => setKey(e.target.value)} aria-label="Record key" />
        <input className="app-input" placeholder="value" value={value} onChange={(e) => setValue(e.target.value)} aria-label="Record value" />
        <button className="button app-secondary" disabled={tx.busy || !key.trim()}>Add record</button>
      </form>
      <StatusLine status={tx.status} />
    </Panel>
  );
}

const TEXT_HINT: Record<string, string> = {
  url: "https://…",
  avatar: "https://… or eip155:1/erc721:…",
  description: "One line about this service",
  "com.twitter": "handle, without @",
};

function RecordValue({ k, v }: { k: string; v: string }) {
  if (k === "url" && /^https?:\/\//.test(v)) return <a href={v} target="_blank" rel="noreferrer">{v} ↗</a>;
  if (k === "com.twitter") return <a href={`https://x.com/${v.replace(/^@/, "")}`} target="_blank" rel="noreferrer">@{v.replace(/^@/, "")} ↗</a>;
  if (k === "avatar" && /^https:\/\//.test(v))
    // eslint-disable-next-line @next/next/no-img-element -- arbitrary remote avatar
    return <span className="app-record-avatar"><img src={v} alt="" /><code>{v}</code></span>;
  return <code>{v}</code>;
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

  // ENSIP-25: the vault's own record naming the agent, served at <host>.vault.payee.eth.
  const recordKey = reg && id !== null ? ensip25Key(reg, id) : null;
  const [recorded, setRecorded] = useState<boolean | null>(null);
  useEffect(() => {
    setRecorded(null);
    if (!recordKey || !state.deployed) return;
    let live = true;
    publicClient
      .readContract({ address: state.vault, abi: payeeVaultAbi, functionName: "text", args: [recordKey] })
      .then((v) => live && setRecorded(v !== ""))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [recordKey, state.vault, state.deployed, tx.status.kind]);

  if (!state.deployed) return null;
  const linked = agent?.wallet.toLowerCase() === state.vault.toLowerCase();
  const me = wallet.account?.toLowerCase();
  const isVaultOwner = !!me && state.owner !== zeroAddress && me === state.owner.toLowerCase();
  const publishRecord = () =>
    recordKey && tx.run("publish the ENSIP-25 record", () => write(wallet, { address: state.vault, abi: payeeVaultAbi, functionName: "setText", args: [recordKey, "1"] }));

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
  const ownsAgent = !!agent && me === agent.owner.toLowerCase();
  const step = linked ? 2 : pending && left > 0 ? 1 : 0;
  return (
    <Panel title="ERC-8004 agent" tag={linked ? "LINKED" : "AGENT WALLET"} className="app-wide">
      <p className="app-fine">
        Make this vault your agent&rsquo;s registered wallet, so buyers checking the agent see the same address as the host. The vault
        signs only this one link, for at most 5 minutes; it never signs anything else.
      </p>
      <div className="app-agent">
        <div className="app-agent-form">
          <div className="app-wfield">
            <label className="app-wlabel" htmlFor="a-id">Agent ID</label>
            <input id="a-id" className="app-input" placeholder="e.g. 42" inputMode="numeric" value={agentId} onChange={(e) => setAgentId(e.target.value.trim())} />
          </div>
          <div className="app-wfield">
            <label className="app-wlabel" htmlFor="a-reg">Identity registry {registry === agentRegistry && <span className="app-optional">ERC-8004 default</span>}</label>
            <input id="a-reg" className="app-input" placeholder="0x…" value={registry} onChange={(e) => setRegistry(e.target.value.trim())} />
          </div>
          {agent ? (
            <dl className="app-kv app-agent-card">
              <div><dt>Agent owner</dt><dd><AddressLink address={agent.owner} />{ownsAgent && <span className="app-fine"> · you</span>}</dd></div>
              <div><dt>Agent wallet</dt><dd>{agent.wallet === zeroAddress ? "not set" : <AddressLink address={agent.wallet} />}{linked && <span className="app-pill is-ok app-inline-pill">THIS VAULT</span>}</dd></div>
            </dl>
          ) : reg && id !== null ? (
            <p className="app-fine app-warn-text">No such agent in that registry.</p>
          ) : (
            <p className="app-fine">Enter the agent&rsquo;s ID to look it up.</p>
          )}
          <button type="button" className="button button-primary" disabled={tx.busy || !agent || linked} onClick={link}>
            {linked ? "Linked ✓" : ownsAgent ? "Link agent (2 transactions)" : "Approve link"}
          </button>
          {linked && recordKey && (
            recorded ? (
              <p className="app-fine"><span className="app-pill is-ok">ENSIP-25</span> {state.host}.{vaultParent} names this agent.</p>
            ) : isVaultOwner ? (
              <button type="button" className="button app-secondary" disabled={tx.busy || recorded === null} onClick={publishRecord}>
                Name the agent in ENS (ENSIP-25)
              </button>
            ) : null
          )}
        </div>
        <ol className="app-how app-agent-steps">
          <li className={step > 0 ? "is-done" : ""}><b>01</b><span>The vault approves this one link <small>you, as vault owner</small></span></li>
          <li className={step > 1 ? "is-done" : ""}><b>02</b><span>The agent sets the vault as its wallet <small>the agent&rsquo;s owner, within 5 minutes</small></span></li>
          <li className={linked ? "is-done" : ""}><b>03</b><span>Buyers see one address for host and agent</span></li>
          <li className={recorded ? "is-done" : ""}><b>04</b><span>The ENS name confirms the agent <small>ENSIP-25 record, optional</small></span></li>
        </ol>
      </div>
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

const stepClass = (i: number, current: number) => (i < current ? "is-done" : i === current ? "is-active" : "");

function DeployPanel({ state, wallet, onDone }: Props) {
  const tx = useTx(onDone);
  return (
    <Panel title="Deploy" tag="OPTIONAL" glyph={{ kind: "contract", deployed: state.deployed }}>
      <p className="app-fine">The address already receives funds. Deploying only matters to withdraw or publish records; claiming deploys it too. Anyone can do it.</p>
      <button type="button" className="button app-secondary" disabled={tx.busy} onClick={() => tx.run("deploy the vault", () => write(wallet, { address: vaultFactory!, abi: payeeFactoryAbi, functionName: "deploy", args: [state.hash] }))}>
        Deploy vault
      </button>
      <StatusLine status={tx.status} />
    </Panel>
  );
}

const ensRegistryAbi = parseAbi(["function getSubregistry(string label) view returns (address)"]);
const payeeNamesRegistryAbi = parseAbi(["function vaultRegistry() view returns (address)"]);

/** True once `vault.payee.eth`'s subregistry is PayeeNames' vault registry, i.e. published hosts show in the ENS app. */
async function vaultBranchLinked(): Promise<boolean> {
  if (!payeeNames) return false;
  const [branch, parent] = vaultParent.split("."); // "vault", "payee" (under .eth)
  const ethRegistry = (process.env.NEXT_PUBLIC_ENS_ETH_REGISTRY || "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4") as Address;
  const parentRegistry = await publicClient.readContract({ address: ethRegistry, abi: ensRegistryAbi, functionName: "getSubregistry", args: [parent] });
  if (parentRegistry === zeroAddress) return false;
  const [current, want] = await Promise.all([
    publicClient.readContract({ address: parentRegistry, abi: ensRegistryAbi, functionName: "getSubregistry", args: [branch] }),
    publicClient.readContract({ address: payeeNames, abi: payeeNamesRegistryAbi, functionName: "vaultRegistry" }),
  ]);
  return current.toLowerCase() === want.toLowerCase();
}

/** APP-1: where to see this vault outside Payee. Every link is derived from public data. */
function LinksPanel({ state, wallet, onDone }: Props) {
  const name = `${state.host}.${vaultParent}`;
  const tx = useTx(() => {
    setPublished(true);
    onDone();
  });
  const [published, setPublished] = useState<boolean | null>(null);
  const [linked, setLinked] = useState<boolean | null>(null);
  useEffect(() => {
    if (!payeeNames) return;
    let live = true;
    publicClient
      .readContract({ address: payeeNames, abi: payeeNamesAbi, functionName: "isHostPublished", args: [state.host] })
      .then((v) => live && setPublished(v))
      .catch(() => live && setPublished(null));
    vaultBranchLinked()
      .then((v) => live && setLinked(v))
      .catch(() => live && setLinked(null));
    return () => {
      live = false;
    };
  }, [state.host]);
  const publish = () =>
    tx.run(`publish ${name} to ENS`, () => write(wallet, { address: payeeNames!, abi: payeeNamesAbi, functionName: "publishHost", args: [state.host] }));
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
      {payeeNames && published === false && (
        <div className="app-row">
          <button type="button" className="button app-secondary" onClick={publish} disabled={tx.busy}>Show in the ENS app</button>
          <span className="app-fine">Writes the name into ENS as a real subname. Anyone can do it; it never changes where the name points.</span>
        </div>
      )}
      {published && linked && <p className="app-fine"><span className="app-pill is-ok">IN ENS</span> Listed under {vaultParent} in the ENS app.</p>}
      {published && linked === false && (
        <p className="app-fine">
          <span className="app-pill is-warn">REGISTERED · NOT LINKED</span> The name is written to Payee&rsquo;s registry, but {vaultParent} doesn&rsquo;t
          point to that registry yet, so the ENS app can&rsquo;t show it. The owner of {vaultParent.split(".").slice(1).join(".")} links it once, from the admin page.
        </p>
      )}
      <StatusLine status={tx.status} />
    </Panel>
  );
}


const fmtUsdc = (v: bigint) => Number(formatUnits(v, 6)).toLocaleString(undefined, { maximumFractionDigits: 2 });

// ------------------------------------------------------------------ activity

const ACTIVITY_LABEL: Record<VaultActivity["name"], string> = {
  ClaimOpened: "CLAIM OPENED",
  ClaimDefended: "CLAIM DEFENDED",
  ClaimFinalized: "CLAIMED",
  ClaimLapsed: "CLAIM LAPSED",
  VaultDeployed: "DEPLOYED",
  WithdrawRequested: "WITHDRAW REQUESTED",
  WithdrawCancelled: "WITHDRAW CANCELLED",
  WithdrawExecuted: "WITHDRAWN",
  TextChanged: "TEXT RECORD",
  AgentWalletApproved: "AGENT LINKED",
  Received: "RECEIVED",
  Sent: "SENT",
  PaidViaRouter: "PAID VIA ROUTER",
};
const ACTIVITY_GROUPS: { label: string; names: VaultActivity["name"][] }[] = [
  { label: "Payments", names: ["Received", "PaidViaRouter", "Sent"] },
  { label: "Withdrawals", names: ["WithdrawRequested", "WithdrawCancelled", "WithdrawExecuted"] },
  { label: "Ownership", names: ["ClaimOpened", "ClaimDefended", "ClaimFinalized", "ClaimLapsed", "VaultDeployed"] },
  { label: "Records", names: ["TextChanged", "AgentWalletApproved"] },
];

const usdcText = (v: unknown) => `${formatUnits(v as bigint, 6)} USDC`;

function activityDetail(it: VaultActivity) {
  const a = it.args;
  switch (it.name) {
    case "ClaimOpened": {
      const by = short(a.challenger as string);
      return `by ${by}${(a.currentOwner as string) !== zeroAddress ? ` against owner ${short(a.currentOwner as string)}` : ""} · window ends ${new Date(Number(a.end) * 1000).toLocaleString()}`;
    }
    case "ClaimDefended": return `owner ${short(a.owner as string)} defended against ${short(a.challenger as string)}`;
    case "ClaimFinalized": return `owner ${short(a.owner as string)}${(a.previousOwner as string) !== zeroAddress ? ` (was ${short(a.previousOwner as string)})` : ""} · guardian ${short(a.guardian as string)} · epoch ${a.epoch}`;
    case "ClaimLapsed": return `claim by ${short(a.challenger as string)} wasn't finalised in time`;
    case "VaultDeployed": return `contract at ${short(a.vault as string)}`;
    case "WithdrawRequested": {
      // Withdrawals are ETH or USDC (the only tokens the page offers).
      const token = (a.token as string) === zeroAddress ? `${eth(a.amount as bigint)} ETH` : usdcText(a.amount);
      return `#${a.id} · ${token} to ${short(a.to as string)} · after ${new Date(Number(a.executeAt) * 1000).toLocaleString()}`;
    }
    case "WithdrawCancelled": return `#${a.id} by ${short(a.by as string)}`;
    case "WithdrawExecuted": return `#${a.id}`;
    case "TextChanged": return `${a.key} = ${String(a.value).slice(0, 80)}`;
    case "AgentWalletApproved": return `agent #${a.agentId} on ${short(a.registry as string)}`;
    case "Received": return `${usdcText(a.value)} from ${short(a.from as string)}`;
    case "Sent": return `${usdcText(a.value)} to ${short(a.to as string)}`;
    case "PaidViaRouter": return `${usdcText(a.amount)} from ${short(a.payer as string)}${a.held ? " · approved after a hold" : ""} · request ${short(a.requestId as string)}`;
  }
}

/** The vault's history: claims, payments in, withdrawals, records. Read from the chain, nothing stored. */
function ActivityPanel({ host, vault, refresh }: { host: string; vault: Address; refresh: number }) {
  const [items, setItems] = useState<VaultActivity[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    vaultActivity(host, vault)
      .then((x) => live && (setItems(x), setError(null)))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, [host, vault, refresh]);
  return (
    <Panel title="Activity" tag={items ? `${items.length} EVENTS` : "LOADING"} className="app-wide app-activity">
      {error && <p className="app-status is-error">{error}</p>}
      {items && items.length === 0 && <Empty glyph={{ kind: "ticker", seed: vault }}>Nothing yet. Payments, claims and withdrawals for {host} show up here.</Empty>}
      {items && items.length > 0 && <ActivityList items={items} />}
      <p className="app-fine">ETH sent straight to a vault emits no event, so it shows in the balance only.</p>
    </Panel>
  );
}

function ActivityList({ items }: { items: VaultActivity[] }) {
  const order = (a: VaultActivity, b: VaultActivity) => (a.block === b.block ? a.logIndex - b.logIndex : a.block < b.block ? -1 : 1);
  const { visible, controls, pager } = useListControls(items, {
    text: (it) => `${ACTIVITY_LABEL[it.name]} ${activityDetail(it)} ${it.tx}`,
    filters: ACTIVITY_GROUPS.map((g) => ({ label: g.label, test: (it: VaultActivity) => g.names.includes(it.name) })),
    sorts: [
      { label: "Newest", compare: (a, b) => order(b, a) },
      { label: "Oldest", compare: order },
      { label: "Type", compare: (a, b) => ACTIVITY_LABEL[a.name].localeCompare(ACTIVITY_LABEL[b.name]) || order(b, a) },
    ],
  });
  return (
    <>
      {controls}
      <ol className="app-events">
        {visible.map((it) => (
          <li key={`${it.tx}-${it.logIndex}-${it.name}`}>
            <span className={`app-ev ev-vault-${it.name}`}>{ACTIVITY_LABEL[it.name]}</span>
            <span className="app-ev-detail">{activityDetail(it)}</span>
            <TxLink hash={it.tx} />
          </li>
        ))}
      </ol>
      {pager}
    </>
  );
}

function ago(unix: number) {
  return formatWait(Math.max(0, Math.floor(Date.now() / 1000) - unix));
}
