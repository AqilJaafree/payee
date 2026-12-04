// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { encodeFunctionData, formatUnits, parseEther, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { erc20Abi } from "@/lib/wallet/abi";
import { accountFactory, addressUrl, publicClient, usdcAddress } from "@/lib/wallet/chain";
import { chainNow, createWallet, encode, execute, finishRecovery, resolveRecipient, selfCall, signIn, wallet, type Call } from "@/lib/wallet/actions";
import { activity, guardedBy, type ActivityItem, type WalletRecord } from "@/lib/wallet/events";
import { createPasskey, keyFingerprint, passkeysSupported } from "@/lib/wallet/passkey";
import { saveSession, useSession, type Session } from "@/lib/wallet/session";
import { AddressLink, Copy, Panel, StatusLine, TxLink, errorText, eth, formatWait, short, type Status } from "./ui";

const SUFFIX = ".wallet.payee.eth";

export function WalletDashboard() {
  const { session, ready } = useSession();
  if (!ready) return <div className="app-loading" aria-busy="true">Loading wallet…</div>;
  if (!accountFactory) return <NotDeployed />;
  return session ? <Dashboard session={session} /> : <Onboard />;
}

function NotDeployed() {
  return (
    <Panel title="Wallets aren't live on this network yet" tag="SETUP">
      <p>Deploy <code>PayeeAccountFactory</code> and set <code>NEXT_PUBLIC_ACCOUNT_FACTORY</code>, <code>NEXT_PUBLIC_CHAIN_ID</code> and <code>RELAYER_PRIVATE_KEY</code> in <code>.env.local</code>. See <code>contracts/README.md</code>.</p>
    </Panel>
  );
}

// ================================================================== onboarding

type NameState = "idle" | "checking" | "available" | "taken" | "reserved" | "invalid";

function Onboard() {
  const params = useSearchParams();
  const [label, setLabel] = useState(params.get("name")?.toLowerCase() ?? "");
  const [nameState, setNameState] = useState<NameState>("idle");
  const [guardianInput, setGuardianInput] = useState("");
  const [guardian, setGuardian] = useState<{ address: Address; name: string | null } | null>(null);
  const [guardianError, setGuardianError] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [preview, setPreview] = useState<{ address: Address; key: string } | null>(null);
  const supported = typeof window === "undefined" ? true : passkeysSupported();

  useEffect(() => {
    if (!label) return setNameState("idle");
    if (!/^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$/.test(label)) return setNameState("invalid");
    setNameState("checking");
    let live = true;
    const t = setTimeout(async () => {
      try {
        const [ok, reserved] = await Promise.all([
          wallet.available(label),
          wallet.isReserved(label),
        ]);
        if (live) setNameState(ok ? "available" : reserved ? "reserved" : "taken");
      } catch {
        if (live) setNameState("idle");
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [label]);

  const checkGuardian = async () => {
    setGuardianError("");
    setGuardian(null);
    if (!guardianInput.trim()) return;
    try {
      const g = await resolveRecipient(guardianInput);
      if (g.name === label) throw new Error("A wallet can't guard itself.");
      setGuardian(g);
    } catch (e) {
      setGuardianError(errorText(e));
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (nameState !== "available") return;
    try {
      setStatus({ kind: "busy", text: "Create a passkey when your device asks (Face ID, Touch ID or your PIN)…" });
      const key = await createPasskey(label);
      const address = await wallet.addressOf(label, key);
      setPreview({ address, key: keyFingerprint(key.x) });
      setStatus({ kind: "busy", text: "Passkey created. Deploying your wallet (gas is on us)…" });
      const { hash, account } = await createWallet(label, key, guardian?.address ?? null);
      saveSession({ label, account, credentialId: key.credentialId });
      setStatus({ kind: "ok", text: `${label}${SUFFIX} is yours.`, hash });
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  const login = async () => {
    try {
      setStatus({ kind: "busy", text: "Choose your Payee passkey…" });
      saveSession(await signIn());
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  const nameMsg: Record<NameState, string> = {
    idle: "3–32 characters: a–z, 0–9 and hyphens.",
    checking: "Checking on-chain…",
    available: "Available. First come, first served.",
    taken: "Taken. Names are unique; try another.",
    reserved: "Reserved so no one can pose as Payee.",
    invalid: "Use 3–32 characters: a–z, 0–9 and hyphens, not at the start or end.",
  };
  const busy = status.kind === "busy";

  return (
    <div className="app-onboard">
      <div className="app-intro">
        <p className="app-kicker">PASSKEY WALLET</p>
        <h1>Pick a name.<br /><span>Your face is the key.</span></h1>
        <p>Your wallet address is computed from your name and a passkey this device creates. No seed phrase, no extension, no gas. Add a guardian so you can get back in if you lose this device.</p>
        <ol className="app-how">
          <li><b>01</b><span>Your device makes a passkey. Its private key never leaves the device.</span></li>
          <li><b>02</b><span>The address is <code>CREATE2(name, passkey)</code>: known before anything is deployed, and only this passkey controls it.</span></li>
          <li><b>03</b><span>A guardian can move the wallet to a new passkey, after a waiting period you can cancel.</span></li>
        </ol>
      </div>

      <div className="app-onboard-forms">
        <Panel title="Create a wallet" tag="NEW">
          {!supported && <p className="app-status is-error">This browser doesn't support passkeys.</p>}
          <form onSubmit={create} className="app-form" noValidate>
            <label htmlFor="w-name">Name</label>
            <div className={`app-name is-${nameState}`}>
              <input
                id="w-name"
                value={label}
                onChange={(e) => setLabel(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32))}
                placeholder="alice"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby="w-name-msg"
              />
              <span aria-hidden="true">{SUFFIX}</span>
            </div>
            <p id="w-name-msg" className={`app-hint is-${nameState}`} aria-live="polite">{nameMsg[nameState]}</p>

            <label htmlFor="w-guardian">Guardian <span className="app-optional">recommended</span></label>
            <input
              id="w-guardian"
              className="app-input"
              value={guardianInput}
              onChange={(e) => {
                setGuardianInput(e.target.value);
                setGuardian(null);
              }}
              onBlur={checkGuardian}
              placeholder="a friend's name, e.g. bob, or 0x…"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <p className={`app-hint${guardianError ? " is-taken" : guardian ? " is-available" : ""}`} aria-live="polite">
              {guardianError || (guardian ? <>Guardian: <AddressLink address={guardian.address} name={guardian.name} /></> : "Someone you trust, or another wallet of yours. You can add or change it later.")}
            </p>

            <button className="button button-primary app-cta" disabled={nameState !== "available" || busy || !supported}>
              Create with passkey <span aria-hidden="true">→</span>
            </button>
            {preview && (
              <dl className="app-kv">
                <div><dt>Address</dt><dd><code>{preview.address}</code></dd></div>
                <div><dt>Passkey</dt><dd><code>{preview.key}</code></dd></div>
              </dl>
            )}
            <StatusLine status={status} />
          </form>
        </Panel>

        <Panel title="Already have one?" tag="SIGN IN">
          <p>Use the passkey you created. If it syncs (iCloud Keychain, Google Password Manager), it works on your other devices too.</p>
          <button type="button" className="button app-secondary" onClick={login} disabled={busy || !supported}>
            Sign in with passkey
          </button>
          <p className="app-fine">Lost the device and the passkey didn&rsquo;t sync? <Link href="/recover">Recover with your guardian →</Link></p>
        </Panel>
      </div>
    </div>
  );
}

// ================================================================== dashboard

type State = Awaited<ReturnType<typeof wallet.state>>;

function Dashboard({ session }: { session: Session }) {
  const { signOut } = useSession();
  const [state, setState] = useState<State | null>(null);
  const [usdc, setUsdc] = useState<{ balance: bigint; decimals: number } | null>(null);
  const [guardianName, setGuardianName] = useState<string | null>(null);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [guarding, setGuarding] = useState<WalletRecord[]>([]);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [loadError, setLoadError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const s = await wallet.state(session.account);
      setState(s);
      setLoadError("");
      setGuardianName(s.guardian === zeroAddress ? null : await wallet.nameOf(s.guardian));
      if (usdcAddress) {
        const [balance, decimals] = await Promise.all([
          publicClient.readContract({ address: usdcAddress, abi: erc20Abi, functionName: "balanceOf", args: [session.account] }),
          publicClient.readContract({ address: usdcAddress, abi: erc20Abi, functionName: "decimals" }),
        ]);
        setUsdc({ balance, decimals });
      }
      setItems(await activity([session.account]));
      setGuarding(await guardedBy(session.account));
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [session.account]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load and polling from the chain
    refresh();
    const poll = setInterval(refresh, 10_000);
    const tick = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [refresh]);

  const name = `${session.label}${SUFFIX}`;
  const replaced = state && state.credentialId.toLowerCase() !== session.credentialId.toLowerCase();

  return (
    <div className="app-dash">
      <div className="app-dash-head">
        <div>
          <p className="app-kicker"><span className="status-light" /> SIGNED IN WITH PASSKEY</p>
          <h1 className="app-name-title">{session.label}<span>{SUFFIX}</span></h1>
          <p className="app-address">
            <code>{session.account}</code> <Copy value={session.account} label="Copy address" />{addressUrl(session.account) && <a href={addressUrl(session.account)} target="_blank" rel="noreferrer">Explorer ↗</a>}
          </p>
        </div>
        <button type="button" className="button app-secondary" onClick={signOut}>Sign out</button>
      </div>

      {loadError && <p className="app-status is-error">{loadError}</p>}
      {replaced && (
        <p className="app-banner is-bad" role="alert">
          A recovery replaced the passkey on this device. It can no longer sign for {name}. <button type="button" onClick={signOut}>Sign out</button>
        </p>
      )}
      {state && state.pending.executeAfter > 0n && (
        <RecoveryBanner session={session} state={state} now={now} onDone={refresh} />
      )}

      <div className="app-grid">
        <Panel title="Balance" tag={state ? `NONCE ${state.nonce}` : "…"} className="app-balance">
          <p className="app-big">{state ? eth(state.balance) : "—"} <span>ETH</span></p>
          {usdc && <p className="app-big app-big-2">{Number(formatUnits(usdc.balance, usdc.decimals)).toLocaleString()} <span>USDC</span></p>}
          <p className="app-fine">Receive at <b>{name}</b> or the address above. Payments that pass the Payee check go to a seller&rsquo;s vault; this wallet signs them.</p>
          <dl className="app-kv">
            <div><dt>Passkey</dt><dd><code>{state ? keyFingerprint(state.keyX) : "…"}</code></dd></div>
            <div><dt>Recovery wait</dt><dd>{state ? formatWait(Number(state.recoveryDelay)) : "…"}</dd></div>
          </dl>
        </Panel>

        <SendPanel session={session} usdc={usdc} onDone={refresh} />
        <GuardianPanel session={session} state={state} guardianName={guardianName} onDone={refresh} />

        <Panel title="Wallets you guard" tag={String(guarding.length)}>
          {guarding.length === 0 ? (
            <p className="app-fine">No one has made you their guardian yet. When a friend loses their device, they&rsquo;ll send you a recovery link.</p>
          ) : (
            <ul className="app-list">
              {guarding.map((w) => (
                <li key={w.account}><AddressLink address={w.account} name={w.label} /></li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="Activity" tag={`${items.length} EVENTS`} className="app-activity">
          {items.length === 0 ? (
            <p className="app-fine">Nothing yet.</p>
          ) : (
            <ol className="app-events">
              {items.slice(0, 12).map((it) => (
                <li key={`${it.tx}-${it.name}`}>
                  <span className={`app-ev ev-${it.name}`}>{EVENT_LABEL[it.name] ?? it.name}</span>
                  <span className="app-ev-detail">{eventDetail(it)}</span>
                  <TxLink hash={it.tx} />
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>
    </div>
  );
}

const EVENT_LABEL: Record<string, string> = {
  Executed: "SIGNED",
  KeySet: "PASSKEY SET",
  GuardianSet: "GUARDIAN",
  RecoveryStarted: "RECOVERY STARTED",
  RecoveryCancelled: "RECOVERY CANCELLED",
  Recovered: "RECOVERED",
};

function eventDetail(it: ActivityItem) {
  const a = it.args;
  switch (it.name) {
    case "Executed": return `#${a.nonce} · ${a.calls} call${a.calls === 1n ? "" : "s"}`;
    case "KeySet": return `key ${keyFingerprint(a.x as Hex)}`;
    case "GuardianSet": return a.guardian === zeroAddress ? "removed" : `→ ${short(a.guardian as string)}`;
    case "RecoveryStarted": return `new key ${keyFingerprint(a.x as Hex)} by ${short(a.guardian as string)}`;
    case "RecoveryCancelled": return `by ${short(a.by as string)}`;
    case "Recovered": return `key ${keyFingerprint(a.x as Hex)}`;
    default: return "";
  }
}

function RecoveryBanner({ session, state, now, onDone }: { session: Session; state: State; now: number; onDone: () => void }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const left = Number(state.pending.executeAfter) - chainNow(state, now);
  const cancel = async () => {
    try {
      setStatus({ kind: "busy", text: "Confirm with your passkey to cancel…" });
      const hash = await execute(session.account, session.credentialId, [selfCall(session.account, encode.cancelRecovery())]);
      setStatus({ kind: "ok", text: "Recovery cancelled.", hash });
      onDone();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };
  return (
    <div className="app-banner is-warn" role="alert">
      <div>
        <b>Your guardian started a recovery.</b> It moves this wallet to passkey <code>{keyFingerprint(state.pending.x)}</code>{" "}
        {left > 0 ? <>in <b>{formatWait(left)}</b>.</> : <>and can be finished now.</>} If this wasn&rsquo;t you, cancel it.
        <StatusLine status={status} />
      </div>
      <button type="button" className="button button-primary" onClick={cancel} disabled={status.kind === "busy"}>Cancel recovery</button>
    </div>
  );
}

function SendPanel({ session, usdc, onDone }: { session: Session; usdc: { decimals: number } | null; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [asset, setAsset] = useState<"ETH" | "USDC">("ETH");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const send = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setStatus({ kind: "busy", text: "Resolving recipient…" });
      const r = await resolveRecipient(to);
      let call: Call;
      if (asset === "ETH") call = { target: r.address, value: parseEther(amount), data: "0x" };
      else
        call = {
          target: usdcAddress!,
          value: 0n,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [r.address, parseUnits(amount, usdc!.decimals)] }),
        };
      setStatus({ kind: "busy", text: `Confirm with your passkey: ${amount} ${asset} to ${r.name ? r.name + SUFFIX : short(r.address)}` });
      const hash = await execute(session.account, session.credentialId, [call]);
      setStatus({ kind: "ok", text: `Sent ${amount} ${asset}.`, hash });
      setAmount("");
      onDone();
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  return (
    <Panel title="Send" tag="PASSKEY SIGNS">
      <form className="app-form" onSubmit={send} noValidate>
        <label htmlFor="s-to">To</label>
        <input id="s-to" className="app-input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="bob, bob.wallet.payee.eth or 0x…" autoComplete="off" autoCapitalize="none" spellCheck={false} />
        <label htmlFor="s-amount">Amount</label>
        <div className="app-amount">
          <input id="s-amount" className="app-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.01" />
          <select aria-label="Asset" value={asset} onChange={(e) => setAsset(e.target.value as "ETH" | "USDC")}>
            <option>ETH</option>
            {usdc && <option>USDC</option>}
          </select>
        </div>
        <button className="button button-primary app-cta" disabled={!to || !amount || status.kind === "busy"}>
          Send <span aria-hidden="true">→</span>
        </button>
        <StatusLine status={status} />
      </form>
    </Panel>
  );
}

function GuardianPanel({ session, state, guardianName, onDone }: { session: Session; state: State | null; guardianName: string | null; onDone: () => void }) {
  const [input, setInput] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const has = state && state.guardian !== zeroAddress;

  const set = async (target: Address | null) => {
    try {
      let g: Address = zeroAddress;
      if (target === null) {
        setStatus({ kind: "busy", text: "Resolving guardian…" });
        const r = await resolveRecipient(input);
        if (r.address.toLowerCase() === session.account.toLowerCase()) throw new Error("A wallet can't guard itself.");
        g = r.address;
      }
      setStatus({ kind: "busy", text: "Confirm with your passkey…" });
      const hash = await execute(session.account, session.credentialId, [selfCall(session.account, encode.setGuardian(g))]);
      setStatus({ kind: "ok", text: g === zeroAddress ? "Guardian removed." : "Guardian set.", hash });
      setInput("");
      onDone();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };

  return (
    <Panel title="Guardian" tag={has ? "ON" : "OFF"} className={has ? "" : "app-needs"}>
      {state && (has ? (
        <p>Current guardian: <AddressLink address={state.guardian} name={guardianName} /></p>
      ) : (
        <p className="app-warn-text">No guardian. If you lose this passkey, the wallet and its funds are gone for good.</p>
      ))}
      <p className="app-fine">A guardian can move this wallet to a new passkey. The move waits {state ? formatWait(Number(state.recoveryDelay)) : "…"}, and your current passkey can cancel it at any time before then. A guardian can never spend.</p>
      <form className="app-form" onSubmit={(e) => { e.preventDefault(); set(null); }} noValidate>
        <label htmlFor="g-new">{has ? "Change guardian" : "Add a guardian"}</label>
        <input id="g-new" className="app-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="bob or 0x…" autoComplete="off" autoCapitalize="none" spellCheck={false} />
        <div className="app-row">
          <button className="button button-primary" disabled={!input || status.kind === "busy"}>{has ? "Change" : "Add guardian"}</button>
          {has && <button type="button" className="button app-secondary" onClick={() => set(zeroAddress)} disabled={status.kind === "busy"}>Remove</button>}
        </div>
        <StatusLine status={status} />
      </form>
      <FinishHint state={state} account={session.account} onDone={onDone} />
    </Panel>
  );
}

/** If a recovery's delay has passed, anyone may finish it; offer the button here too. */
function FinishHint({ state, account, onDone }: { state: State | null; account: Address; onDone: () => void }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  if (!state || state.pending.executeAfter === 0n || Number(state.pending.executeAfter) > chainNow(state, Math.floor(Date.now() / 1000))) return null;
  return (
    <div className="app-form">
      <button
        type="button"
        className="button app-secondary"
        onClick={async () => {
          try {
            setStatus({ kind: "busy", text: "Finishing recovery…" });
            setStatus({ kind: "ok", text: "Recovery finished.", hash: await finishRecovery(account) });
            onDone();
          } catch (e) {
            setStatus({ kind: "error", text: errorText(e) });
          }
        }}
      >
        Finish pending recovery
      </button>
      <StatusLine status={status} />
    </div>
  );
}
