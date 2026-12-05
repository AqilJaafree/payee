// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { encodeFunctionData, formatUnits, parseEther, parseUnits, type Address, type Hex } from "viem";
import { erc20Abi } from "@/lib/wallet/abi";
import { accountFactory, addressUrl, publicClient, usdcAddress } from "@/lib/wallet/chain";
import { chainNow, createWallet, encode, execute, finishRecovery, selfCall, signIn, wallet, type Call } from "@/lib/wallet/actions";
import { resolveDestination } from "@/lib/vault/destination";
import { activity, guardedBy, type ActivityItem, type WalletRecord } from "@/lib/wallet/events";
import { createPasskey, keyFingerprint, passkeysSupported } from "@/lib/wallet/passkey";
import { saveSession, useSession, type Session } from "@/lib/wallet/session";
import { AddressLink, Copy, Panel, StatusLine, TxLink, errorText, eth, formatWait, short, type Status } from "./ui";
import { useListControls } from "./list-controls";
import { GuardianEditor, type GuardianSet } from "./guardian-editor";

const SUFFIX = ".wallet.payee.eth";

export function WalletDashboard() {
  const { session, ready } = useSession();
  if (!ready) return <div className="app-loading" aria-busy="true">Loading wallet…</div>;
  if (!accountFactory) return <NotDeployed />;
  return session ? <CheckedDashboard session={session} /> : <Onboard />;
}

/** Shows the dashboard only if the current wallet factory still lists this session's wallet under its name. */
function CheckedDashboard({ session }: { session: Session }) {
  const { signOut } = useSession();
  const [ok, setOk] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    wallet
      .accountOf(session.label)
      .then((a) => live && setOk(!!a && a.toLowerCase() === session.account.toLowerCase()))
      .catch(() => live && setOk(true)); // a read error isn't proof; let the dashboard show it
    return () => {
      live = false;
    };
  }, [session.label, session.account]);
  if (ok === null) return <div className="app-loading" aria-busy="true">Loading wallet…</div>;
  if (ok) return <Dashboard session={session} />;
  return (
    <Panel title="This sign-in is out of date" tag="SIGN IN AGAIN">
      <p>
        This device remembers <b>{session.label}{SUFFIX}</b> at <code>{short(session.account)}</code>, but that isn&rsquo;t the wallet
        registered under the name now. Either Payee&rsquo;s wallet contracts were redeployed (on a testnet), or the name belongs to another wallet.
      </p>
      <p className="app-fine">The old wallet still exists on-chain at that address; nothing in it moved.</p>
      <button type="button" className="button button-primary" onClick={signOut}>Sign out and start again</button>
    </Panel>
  );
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
  const [guardianSet, setGuardianSet] = useState<GuardianSet>({ guardians: [], threshold: 0 });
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

  const create = async (e: FormEvent) => {
    e.preventDefault();
    if (nameState !== "available") return;
    try {
      setStatus({ kind: "busy", text: "Create a passkey when your device asks (Face ID, Touch ID or your PIN)…" });
      const key = await createPasskey(label);
      const address = await wallet.addressOf(label, key);
      setPreview({ address, key: keyFingerprint(key.x) });
      setStatus({ kind: "busy", text: "Passkey created. Deploying your wallet (gas is on us)…" });
      const { hash, account } = await createWallet(label, key, guardianSet.guardians.map((g) => g.address), guardianSet.threshold);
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
        <p>Your wallet address is computed from your name and a passkey this device creates. No seed phrase, no extension, no gas. Add guardians so you can get back in if you lose this device.</p>
        <ol className="app-how">
          <li><b>01</b><span>Your device makes a passkey. Its private key never leaves the device.</span></li>
          <li><b>02</b><span>The address is <code>CREATE2(name, passkey)</code>: known before anything is deployed, and only this passkey controls it.</span></li>
          <li><b>03</b><span>If enough of your guardians agree, they can move the wallet to a new passkey, after a waiting period you can cancel.</span></li>
        </ol>
      </div>

      <div className="app-onboard-forms">
        <Panel title="Create a wallet" tag="NEW" glyph={{ kind: "ripple" }}>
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

            <label htmlFor="w-guardian">Guardians <span className="app-optional">recommended</span></label>
            <GuardianEditor id="w-guardian" value={guardianSet} onChange={setGuardianSet} self={{ label }} disabled={busy} />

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

        <Panel title="Already have one?" tag="SIGN IN" glyph={{ kind: "faceid" }}>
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
  const [guardianNames, setGuardianNames] = useState<(string | null)[]>([]);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [guarding, setGuarding] = useState<WalletRecord[]>([]);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [loadError, setLoadError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const s = await wallet.state(session.account);
      setState(s);
      setLoadError("");
      setGuardianNames(await Promise.all(s.guardians.map((g) => wallet.nameOf(g))));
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
        <Panel title="Balance" tag={state ? `NONCE ${state.nonce}` : "…"} className="app-balance" glyph={{ kind: "coins", empty: !state || (state.balance === 0n && !usdc?.balance) }}>
          <p className="app-big">{state ? eth(state.balance) : "—"} <span>ETH</span></p>
          {usdc && <p className="app-big app-big-2">{Number(formatUnits(usdc.balance, usdc.decimals)).toLocaleString()} <span>USDC</span></p>}
          <p className="app-fine">Receive at <b>{name}</b> or the address above. Payments that pass the Payee check go to a seller&rsquo;s vault; this wallet signs them.</p>
          <dl className="app-kv">
            <div><dt>Passkey</dt><dd><code>{state ? keyFingerprint(state.keyX) : "…"}</code></dd></div>
            <div><dt>Recovery wait</dt><dd>{state ? formatWait(Number(state.recoveryDelay)) : "…"}</dd></div>
          </dl>
        </Panel>

        <SendPanel session={session} usdc={usdc} onDone={refresh} />
        <GuardianPanel session={session} state={state} guardianNames={guardianNames} onDone={refresh} />

        <Panel title="Wallets you guard" tag={String(guarding.length)} glyph={{ kind: "pair", linked: guarding.length > 0 }}>
          {guarding.length === 0 ? (
            <p className="app-fine">No one has made you their guardian yet. When a friend loses their device, they&rsquo;ll send you a recovery link.</p>
          ) : (
            <GuardingList guarding={guarding} />
          )}
        </Panel>

        <Panel title="Activity" tag={`${items.length} EVENTS`} className="app-activity">
          {items.length === 0 ? (
            <p className="app-fine">Nothing yet.</p>
          ) : (
            <ActivityList items={items} />
          )}
        </Panel>
      </div>
    </div>
  );
}

function GuardingList({ guarding }: { guarding: { account: Address; label: string }[] }) {
  const { visible, controls, pager } = useListControls(guarding, {
    text: (w) => `${w.label} ${w.account}`,
    sorts: [
      { label: "Name A–Z", compare: (a, b) => a.label.localeCompare(b.label) },
      { label: "Name Z–A", compare: (a, b) => b.label.localeCompare(a.label) },
    ],
  });
  return (
    <>
      {controls}
      <ul className="app-list">
        {visible.map((w) => (
          <li key={w.account}><AddressLink address={w.account} name={w.label} /></li>
        ))}
      </ul>
      {pager}
    </>
  );
}

const ACTIVITY_GROUPS: { label: string; names: string[] }[] = [
  { label: "Signed", names: ["Executed"] },
  { label: "Keys", names: ["KeySet", "Recovered"] },
  { label: "Guardians", names: ["GuardiansSet"] },
  { label: "Recovery", names: ["RecoveryApproved", "ApprovalRevoked", "RecoveryStarted", "RecoveryCancelled", "Recovered"] },
];

function ActivityList({ items }: { items: ActivityItem[] }) {
  const order = (a: ActivityItem, b: ActivityItem) => (a.block === b.block ? 0 : a.block < b.block ? -1 : 1);
  const { visible, controls, pager } = useListControls(items, {
    text: (it) => `${EVENT_LABEL[it.name] ?? it.name} ${eventDetail(it)} ${it.tx}`,
    filters: ACTIVITY_GROUPS.map((g) => ({ label: g.label, test: (it: ActivityItem) => g.names.includes(it.name) })),
    sorts: [
      { label: "Newest", compare: (a, b) => order(b, a) },
      { label: "Oldest", compare: order },
      { label: "Type", compare: (a, b) => (EVENT_LABEL[a.name] ?? a.name).localeCompare(EVENT_LABEL[b.name] ?? b.name) || order(b, a) },
    ],
  });
  return (
    <>
      {controls}
      <ol className="app-events">
        {visible.map((it, i) => (
          <li key={`${it.tx}-${it.name}-${i}`}>
            <span className={`app-ev ev-${it.name}`}>{EVENT_LABEL[it.name] ?? it.name}</span>
            <span className="app-ev-detail">{eventDetail(it)}</span>
            <TxLink hash={it.tx} />
          </li>
        ))}
      </ol>
      {pager}
    </>
  );
}

const EVENT_LABEL: Record<string, string> = {
  Executed: "SIGNED",
  KeySet: "PASSKEY SET",
  GuardiansSet: "GUARDIANS",
  RecoveryApproved: "APPROVED",
  ApprovalRevoked: "APPROVAL WITHDRAWN",
  RecoveryStarted: "RECOVERY STARTED",
  RecoveryCancelled: "RECOVERY CANCELLED",
  Recovered: "RECOVERED",
};

function eventDetail(it: ActivityItem) {
  const a = it.args;
  switch (it.name) {
    case "Executed": return `#${a.nonce} · ${a.calls} call${a.calls === 1n ? "" : "s"}`;
    case "KeySet": return `key ${keyFingerprint(a.x as Hex)}`;
    case "GuardiansSet": {
      const g = (a.guardians as Address[]) ?? [];
      return g.length ? `${a.threshold} of ${g.length}: ${g.map((x) => short(x)).join(", ")}` : "removed";
    }
    case "RecoveryApproved": return `${short(a.guardian as string)} approves key ${keyFingerprint(a.x as Hex)} · ${a.approvals} so far`;
    case "ApprovalRevoked": return `by ${short(a.guardian as string)}`;
    case "RecoveryStarted": return `new key ${keyFingerprint(a.x as Hex)} · waiting period started`;
    case "RecoveryCancelled": return `by ${short(a.by as string)}`;
    case "Recovered": return `key ${keyFingerprint(a.x as Hex)}`;
    default: return "";
  }
}

function RecoveryBanner({ session, state, now, onDone }: { session: Session; state: State; now: number; onDone: () => void }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const left = Number(state.pending.executeAfter) - chainNow(state, now);
  // A recovery requested from this browser (the Recover page keeps its new key until it finishes).
  const [fromHere, setFromHere] = useState(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("payee.wallet.recovery") || "null") as { key?: { x?: string } } | null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read localStorage after mount
      setFromHere(!!saved?.key?.x && saved.key.x.toLowerCase() === state.pending.x.toLowerCase());
    } catch {}
  }, [state.pending.x]);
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
        <b>Your guardians approved a recovery.</b> It moves this wallet to passkey <code>{keyFingerprint(state.pending.x)}</code>{" "}
        {left > 0 ? <>in <b>{formatWait(left)}</b>.</> : <>and can be finished now.</>}{" "}
        {fromHere ? (
          <>You asked for it from this device. <Link href="/recover">Finish it on the Recover page →</Link></>
        ) : (
          <>If this wasn&rsquo;t you, cancel it.</>
        )}
        <StatusLine status={status} />
        {status.kind === "error" && (
          <p className="app-fine">
            Cancelling needs the passkey the wallet uses now, <code>{keyFingerprint(state.keyX)}</code>. If your password manager no longer has it, it can&rsquo;t be cancelled from here.
          </p>
        )}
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
      // Wallet names, host vaults (<host>.vault.payee.eth), other ENS names, or an address.
      const r = await resolveDestination(to);
      let call: Call;
      if (asset === "ETH") call = { target: r.address, value: parseEther(amount), data: "0x" };
      else
        call = {
          target: usdcAddress!,
          value: 0n,
          data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [r.address, parseUnits(amount, usdc!.decimals)] }),
        };
      setStatus({ kind: "busy", text: `Confirm with your passkey: ${amount} ${asset} to ${r.name ?? short(r.address)}${r.name ? ` (${short(r.address)})` : ""}` });
      const hash = await execute(session.account, session.credentialId, [call]);
      setStatus({ kind: "ok", text: `Sent ${amount} ${asset}.`, hash });
      setAmount("");
      onDone();
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  return (
    <Panel title="Send" tag="PASSKEY SIGNS" glyph={{ kind: "signal" }}>
      <form className="app-form" onSubmit={send} noValidate>
        <label htmlFor="s-to">To</label>
        <input id="s-to" className="app-input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="bob, example.com.vault.payee.eth, vitalik.eth or 0x…" autoComplete="off" autoCapitalize="none" spellCheck={false} />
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

function GuardianPanel({ session, state, guardianNames, onDone }: { session: Session; state: State | null; guardianNames: (string | null)[]; onDone: () => void }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [draft, setDraft] = useState<GuardianSet | null>(null);
  const current: GuardianSet = {
    guardians: (state?.guardians ?? []).map((address, i) => ({ address, name: guardianNames[i] ?? null })),
    threshold: state?.threshold ?? 0,
  };
  const value = draft ?? current;
  const has = current.guardians.length > 0;
  const changed =
    !!draft &&
    (draft.threshold !== current.threshold ||
      draft.guardians.length !== current.guardians.length ||
      draft.guardians.some((g, i) => g.address.toLowerCase() !== current.guardians[i]?.address.toLowerCase()));
  const pending = !!state && state.pending.executeAfter > 0n;

  const save = async () => {
    if (!draft) return;
    try {
      setStatus({ kind: "busy", text: "Confirm with your passkey…" });
      const hash = await execute(session.account, session.credentialId, [
        selfCall(session.account, encode.setGuardians(draft.guardians.map((g) => g.address), draft.threshold)),
      ]);
      setStatus({ kind: "ok", text: draft.guardians.length ? `Guardians saved: ${draft.threshold} of ${draft.guardians.length}.` : "Guardians removed.", hash });
      setDraft(null);
      onDone();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };

  return (
    <Panel title="Guardians" tag={has ? `${current.threshold} OF ${current.guardians.length}` : "OFF"} className={has ? "" : "app-needs"} glyph={{ kind: "handoff", step: has ? 1 : 0 }}>
      {state && !has && <p className="app-warn-text">No guardians. If you lose this passkey, the wallet and its funds are gone for good.</p>}
      <GuardianEditor id="g-edit" value={value} onChange={setDraft} self={{ address: session.account }} disabled={status.kind === "busy"} />
      {changed && (
        <div className="app-form">
          {pending && <p className="app-warn-text app-fine">Saving cancels the pending recovery and clears every approval given so far.</p>}
          <div className="app-row">
            <button type="button" className="button button-primary" onClick={save} disabled={status.kind === "busy"}>Save guardians</button>
            <button type="button" className="button app-secondary" onClick={() => setDraft(null)} disabled={status.kind === "busy"}>Undo</button>
          </div>
        </div>
      )}
      <StatusLine status={status} />
      <p className="app-fine">Guardians can move this wallet to a new passkey once enough of them approve. The move then waits {state ? formatWait(Number(state.recoveryDelay)) : "…"}, and your current passkey can cancel it before then. Guardians can never spend.</p>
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
