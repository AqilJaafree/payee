// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { isHex, zeroAddress, type Address, type Hex } from "viem";
import { chainNow, encode, execute, finishRecovery, wallet } from "@/lib/wallet/actions";
import { accountFactory } from "@/lib/wallet/chain";
import { createPasskey, keyFingerprint, type Passkey } from "@/lib/wallet/passkey";
import { saveSession, useSession } from "@/lib/wallet/session";
import { AddressLink, Copy, Panel, StatusLine, errorText, formatWait, type Status } from "./ui";

const SUFFIX = ".wallet.payee.eth";
const PENDING_KEY = "payee.wallet.recovery";

type Request = { label: string; key: Passkey };
type State = Awaited<ReturnType<typeof wallet.state>>;

/**
 * Two sides of one flow:
 * - On a new device, the owner makes a new passkey and sends the guardian a link.
 * - The guardian opens the link and approves with their own passkey (or their external wallet).
 * After the recovery wait, anyone finishes it and the new device signs in.
 */
export function RecoverFlow() {
  const params = useSearchParams();
  if (!accountFactory) return <Panel title="Wallets aren't live on this network yet" tag="SETUP"><p>Set <code>NEXT_PUBLIC_ACCOUNT_FACTORY</code>.</p></Panel>;
  const label = params.get("name");
  const x = params.get("x"), y = params.get("y"), cred = params.get("cred");
  if (label && isHex(x) && isHex(y) && isHex(cred)) return <GuardianApprove req={{ label, key: { x, y, credentialId: cred } }} />;
  return <NewDevice />;
}

// ------------------------------------------------------------------ owner, on a new device

function NewDevice() {
  const [label, setLabel] = useState("");
  const [account, setAccount] = useState<Address | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [guardianName, setGuardianName] = useState<string | null>(null);
  const [req, setReq] = useState<Request | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  // Resume a request made earlier on this device.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PENDING_KEY) || "null") as Request | null;
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restore from localStorage after mount
      if (saved) { setReq(saved); setLabel(saved.label); }
    } catch {}
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(async (name: string) => {
    const a = await wallet.accountOf(name);
    if (!a) throw new Error(`${name}${SUFFIX} isn't registered.`);
    const s = await wallet.state(a);
    setAccount(a);
    setState(s);
    setGuardianName(s.guardian === zeroAddress ? null : await wallet.nameOf(s.guardian));
    return { a, s };
  }, []);

  useEffect(() => {
    if (!req) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- poll the chain for the guardian's approval
    load(req.label).catch(() => {});
    const t = setInterval(() => load(req.label).catch(() => {}), 8000);
    return () => clearInterval(t);
  }, [req, load]);

  const find = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setStatus({ kind: "busy", text: "Looking up the wallet…" });
      const { s } = await load(label.trim().toLowerCase().replace(/\.wallet\.payee\.eth$/, ""));
      setStatus(s.guardian === zeroAddress ? { kind: "error", text: "This wallet has no guardian, so it can't be recovered." } : { kind: "idle" });
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  const makeKey = async () => {
    try {
      setStatus({ kind: "busy", text: "Create a new passkey on this device…" });
      const name = label.trim().toLowerCase().replace(/\.wallet\.payee\.eth$/, "");
      const key = await createPasskey(name);
      const r = { label: name, key };
      localStorage.setItem(PENDING_KEY, JSON.stringify(r));
      setReq(r);
      setStatus({ kind: "ok", text: "New passkey ready. Send the link to your guardian." });
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  const finish = async () => {
    if (!req || !account) return;
    try {
      setStatus({ kind: "busy", text: "Finishing recovery…" });
      const hash = await finishRecovery(account);
      localStorage.removeItem(PENDING_KEY);
      saveSession({ label: req.label, account, credentialId: req.key.credentialId });
      setStatus({ kind: "ok", text: "Recovered. This device now controls the wallet.", hash });
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  const reset = () => {
    localStorage.removeItem(PENDING_KEY);
    setReq(null);
    setStatus({ kind: "idle" });
  };

  const link = req && typeof window !== "undefined"
    ? `${location.origin}/recover?name=${req.label}&x=${req.key.x}&y=${req.key.y}&cred=${req.key.credentialId}`
    : "";
  const pending = state?.pending;
  const ours = !!(req && pending && pending.executeAfter > 0n && pending.x.toLowerCase() === req.key.x.toLowerCase());
  const done = !!(req && state && state.credentialId.toLowerCase() === req.key.credentialId.toLowerCase());
  const left = ours && state ? Number(pending!.executeAfter) - chainNow(state, now) : 0;

  return (
    <div className="app-onboard">
      <div className="app-intro">
        <p className="app-kicker">RECOVERY</p>
        <h1>Lost your device?<br /><span>Your guardian can help.</span></h1>
        <p>Make a new passkey here, then send your guardian a link. Once they approve, there&rsquo;s a waiting period. Your old passkey can still cancel during it, which stops anyone from stealing a wallet through a guardian.</p>
        <ol className="app-how">
          <li className={req ? "is-done" : ""}><b>01</b><span>New passkey on this device</span></li>
          <li className={ours || done ? "is-done" : ""}><b>02</b><span>Guardian approves</span></li>
          <li className={done ? "is-done" : ""}><b>03</b><span>Wait {state ? formatWait(Number(state.recoveryDelay)) : ""}, then finish</span></li>
        </ol>
      </div>

      <div className="app-onboard-forms">
        {!req ? (
          <Panel title="Which wallet?" tag="STEP 1">
            <form className="app-form" onSubmit={find} noValidate>
              <label htmlFor="r-name">Wallet name</label>
              <div className="app-name">
                <input id="r-name" value={label} onChange={(e) => setLabel(e.target.value.toLowerCase())} placeholder="alice" autoComplete="off" autoCapitalize="none" spellCheck={false} />
                <span aria-hidden="true">{SUFFIX}</span>
              </div>
              <button className="button app-secondary" disabled={!label || status.kind === "busy"}>Find wallet</button>
            </form>
            {state && state.guardian !== zeroAddress && (
              <div className="app-form">
                <p>Guardian: <AddressLink address={state.guardian} name={guardianName} /></p>
                <button type="button" className="button button-primary app-cta" onClick={makeKey} disabled={status.kind === "busy"}>
                  Create a new passkey <span aria-hidden="true">→</span>
                </button>
              </div>
            )}
            <StatusLine status={status} />
          </Panel>
        ) : (
          <Panel title={`Recovering ${req.label}${SUFFIX}`} tag={done ? "DONE" : ours ? "APPROVED" : "WAITING FOR GUARDIAN"}>
            <dl className="app-kv">
              <div><dt>New passkey</dt><dd><code>{keyFingerprint(req.key.x)}</code></dd></div>
              {state && <div><dt>Guardian</dt><dd><AddressLink address={state.guardian} name={guardianName} /></dd></div>}
            </dl>
            {done ? (
              <p>This device controls the wallet now. <Link href="/dashboard">Open your wallet →</Link></p>
            ) : ours ? (
              left > 0 ? (
                <p>Your guardian approved. The wallet moves to this passkey in <b>{formatWait(left)}</b>.</p>
              ) : (
                <button type="button" className="button button-primary app-cta" onClick={finish} disabled={status.kind === "busy"}>Finish recovery <span aria-hidden="true">→</span></button>
              )
            ) : (
              <>
                <p>Send this link to {guardianName ? <b>{guardianName}{SUFFIX}</b> : "your guardian"}. It only contains your new public key.</p>
                <div className="app-link"><code>{link}</code><Copy value={link} label="Copy recovery link" /></div>
              </>
            )}
            <StatusLine status={status} />
            {!done && <button type="button" className="app-textbtn" onClick={reset}>Start over</button>}
          </Panel>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ guardian

function GuardianApprove({ req }: { req: Request }) {
  const { session } = useSession();
  const [account, setAccount] = useState<Address | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [guardianName, setGuardianName] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  useEffect(() => {
    (async () => {
      try {
        const a = await wallet.accountOf(req.label);
        if (!a) throw new Error(`${req.label}${SUFFIX} isn't registered.`);
        const s = await wallet.state(a);
        setAccount(a);
        setState(s);
        setGuardianName(s.guardian === zeroAddress ? null : await wallet.nameOf(s.guardian));
      } catch (e) {
        setStatus({ kind: "error", text: errorText(e) });
      }
    })();
  }, [req.label]);

  const isGuardian = !!(session && state && session.account.toLowerCase() === state.guardian.toLowerCase());
  const approved = !!(state && state.pending.executeAfter > 0n && state.pending.x.toLowerCase() === req.key.x.toLowerCase());

  const approve = async () => {
    if (!session || !account) return;
    try {
      setStatus({ kind: "busy", text: "Confirm with your passkey…" });
      const hash = await execute(session.account, session.credentialId, [{ target: account, value: 0n, data: encode.startRecovery(req.key) }]);
      setStatus({ kind: "ok", text: `Approved. ${req.label} can finish after the wait.`, hash });
      setState(await wallet.state(account));
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };

  return (
    <div className="app-onboard">
      <div className="app-intro">
        <p className="app-kicker">GUARDIAN REQUEST</p>
        <h1>{req.label}<span>{SUFFIX}</span><br />asks for a new passkey.</h1>
        <p>Only approve if you&rsquo;ve confirmed with {req.label} another way, such as a call. Approving starts a waiting period; their old passkey can cancel it. You can&rsquo;t spend from their wallet, now or later.</p>
      </div>
      <div className="app-onboard-forms">
        <Panel title="Approve recovery" tag={approved ? "APPROVED" : "PENDING"}>
          <dl className="app-kv">
            <div><dt>Wallet</dt><dd>{account ? <AddressLink address={account} name={req.label} /> : "…"}</dd></div>
            <div><dt>New passkey</dt><dd><code>{keyFingerprint(req.key.x)}</code></dd></div>
            <div><dt>Guardian</dt><dd>{state ? <AddressLink address={state.guardian} name={guardianName} /> : "…"}</dd></div>
            <div><dt>Wait</dt><dd>{state ? formatWait(Number(state.recoveryDelay)) : "…"}</dd></div>
          </dl>
          {approved ? (
            <p>Approved. {req.label} can finish on their new device once the wait is over.</p>
          ) : !state ? null : state.guardian === zeroAddress ? (
            <p className="app-warn-text">This wallet has no guardian.</p>
          ) : isGuardian ? (
            <button type="button" className="button button-primary app-cta" onClick={approve} disabled={status.kind === "busy"}>Approve with my passkey <span aria-hidden="true">→</span></button>
          ) : guardianName ? (
            <p>Sign in as <b>{guardianName}{SUFFIX}</b> to approve. <Link href="/dashboard">Sign in →</Link> then open this link again.</p>
          ) : (
            <>
              <p>The guardian is an external wallet. From <code>{state.guardian}</code>, call <code>startRecovery</code> on the wallet with:</p>
              <div className="app-link"><code>{account}</code><Copy value={account ?? ""} label="Copy wallet address" /></div>
              <div className="app-link"><code>{encode.startRecovery(req.key) as Hex}</code><Copy value={encode.startRecovery(req.key)} label="Copy calldata" /></div>
            </>
          )}
          <StatusLine status={status} />
        </Panel>
      </div>
    </div>
  );
}
