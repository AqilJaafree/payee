// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { isHex, type Address, type Hex } from "viem";
import { chainNow, encode, execute, finishRecovery, wallet } from "@/lib/wallet/actions";
import { accountFactory, chain, publicClient } from "@/lib/wallet/chain";
import { useInjectedWallet } from "@/lib/vault/injected";
import { createPasskey, keyFingerprint, type Passkey } from "@/lib/wallet/passkey";
import { saveSession, useSession } from "@/lib/wallet/session";
import { AddressLink, Copy, Panel, StatusLine, errorText, formatWait, short, type Status } from "./ui";

const SUFFIX = ".wallet.payee.eth";
const PENDING_KEY = "payee.wallet.recovery";

type Request = { label: string; key: Passkey };
type State = Awaited<ReturnType<typeof wallet.state>>;

/**
 * Two sides of one flow:
 * - On a new device, the owner makes a new passkey and sends the guardian a link.
 * - Each guardian opens the link and approves with their own passkey or external wallet; the recovery
 *   starts once enough of them (the wallet's threshold) approve the same new passkey.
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

type Guardians = { list: readonly Address[]; names: (string | null)[]; approved: Address[] };

async function loadWallet(name: string, key?: Passkey) {
  const a = await wallet.accountOf(name);
  if (!a) throw new Error(`${name}${SUFFIX} isn't registered.`);
  const s = await wallet.state(a);
  const [names, approved] = await Promise.all([
    Promise.all(s.guardians.map((g) => wallet.nameOf(g))),
    key ? wallet.approvalsFor(a, s.guardians, key) : Promise.resolve([] as Address[]),
  ]);
  return { a, s, g: { list: s.guardians, names, approved } as Guardians };
}

/** The guardians, each marked once they approve the requested key. */
function GuardianList({ g, threshold }: { g: Guardians; threshold: number }) {
  const ok = new Set(g.approved.map((a) => a.toLowerCase()));
  return (
    <div className="app-gprogress">
      <p className="app-fine">
        <b>{g.approved.length} of {threshold}</b> approvals needed{g.list.length > threshold ? ` (from ${g.list.length} guardians)` : ""}
      </p>
      <div className="app-gbar" aria-hidden="true">
        {Array.from({ length: threshold }, (_, i) => <span key={i} className={i < g.approved.length ? "is-on" : ""} />)}
      </div>
      <ul className="app-glist">
        {g.list.map((a, i) => (
          <li key={a} className={ok.has(a.toLowerCase()) ? "is-approved" : ""}>
            <AddressLink address={a} name={g.names[i]} />
            <span className="app-fine">{ok.has(a.toLowerCase()) ? "approved ✓" : "waiting"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NewDevice() {
  const [label, setLabel] = useState("");
  const [account, setAccount] = useState<Address | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [guardians, setGuardians] = useState<Guardians | null>(null);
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

  const load = useCallback(async (name: string, key?: Passkey) => {
    const r = await loadWallet(name, key);
    setAccount(r.a);
    setState(r.s);
    setGuardians(r.g);
    return r;
  }, []);

  useEffect(() => {
    if (!req) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- poll the chain for the guardians' approvals
    load(req.label, req.key).catch(() => {});
    const t = setInterval(() => load(req.label, req.key).catch(() => {}), 8000);
    return () => clearInterval(t);
  }, [req, load]);

  const find = async (e: FormEvent) => {
    e.preventDefault();
    try {
      setStatus({ kind: "busy", text: "Looking up the wallet…" });
      const { s } = await load(label.trim().toLowerCase().replace(/\.wallet\.payee\.eth$/, ""));
      setStatus(s.guardians.length === 0 ? { kind: "error", text: "This wallet has no guardians, so it can't be recovered." } : { kind: "idle" });
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    }
  };

  const makeKey = async () => {
    try {
      setStatus({ kind: "busy", text: "Create a new passkey on this device…" });
      const name = label.trim().toLowerCase().replace(/\.wallet\.payee\.eth$/, "");
      const key = await createPasskey(name, { recovery: true });
      const r = { label: name, key };
      localStorage.setItem(PENDING_KEY, JSON.stringify(r));
      setReq(r);
      setStatus({ kind: "ok", text: "New passkey ready. Send the link to your guardians." });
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
  const threshold = state?.threshold ?? 0;

  return (
    <div className="app-onboard">
      <div className="app-intro">
        <p className="app-kicker">RECOVERY</p>
        <h1>Lost your device?<br /><span>Your guardians can help.</span></h1>
        <p>Make a new passkey here, then send your guardians a link. Once enough of them approve, there&rsquo;s a waiting period. Your old passkey can still cancel during it, which stops anyone from stealing a wallet through its guardians.</p>
        <ol className="app-how">
          <li className={req ? "is-done" : ""}><b>01</b><span>New passkey on this device</span></li>
          <li className={ours || done ? "is-done" : ""}><b>02</b><span>{threshold > 1 ? `${threshold} guardians approve` : "Your guardian approves"}</span></li>
          <li className={done ? "is-done" : ""}><b>03</b><span>Wait {state ? formatWait(Number(state.recoveryDelay)) : ""}, then finish</span></li>
        </ol>
      </div>

      <div className="app-onboard-forms">
        {!req ? (
          <Panel title="Which wallet?" tag="STEP 1" glyph={{ kind: "search" }}>
            <form className="app-form" onSubmit={find} noValidate>
              <label htmlFor="r-name">Wallet name</label>
              <div className="app-name">
                <input id="r-name" value={label} onChange={(e) => setLabel(e.target.value.toLowerCase())} placeholder="alice" autoComplete="off" autoCapitalize="none" spellCheck={false} />
                <span aria-hidden="true">{SUFFIX}</span>
              </div>
              <button className="button app-secondary" disabled={!label || status.kind === "busy"}>Find wallet</button>
            </form>
            {state && guardians && state.guardians.length > 0 && (
              <div className="app-form">
                <p className="app-fine">
                  {state.threshold} of {state.guardians.length} guardian{state.guardians.length === 1 ? "" : "s"} must approve:
                </p>
                <ul className="app-glist">
                  {guardians.list.map((a, i) => <li key={a}><AddressLink address={a} name={guardians.names[i]} /></li>)}
                </ul>
                <button type="button" className="button button-primary app-cta" onClick={makeKey} disabled={status.kind === "busy"}>
                  Create a new passkey <span aria-hidden="true">→</span>
                </button>
              </div>
            )}
            <StatusLine status={status} />
          </Panel>
        ) : (
          <Panel
            title={`Recovering ${req.label}${SUFFIX}`}
            tag={done ? "DONE" : ours ? "APPROVED" : guardians ? `${guardians.approved.length} OF ${threshold}` : "…"}
            glyph={{ kind: "handoff", step: done ? 2 : ours ? 1 : 0 }}
          >
            <dl className="app-kv">
              <div><dt>New passkey</dt><dd><code>{keyFingerprint(req.key.x)}</code></dd></div>
            </dl>
            {done ? (
              <p>This device controls the wallet now. <Link href="/dashboard">Open your wallet →</Link></p>
            ) : ours ? (
              left > 0 ? (
                <p>Enough guardians approved. The wallet moves to this passkey in <b>{formatWait(left)}</b>.</p>
              ) : (
                <button type="button" className="button button-primary app-cta" onClick={finish} disabled={status.kind === "busy"}>Finish recovery <span aria-hidden="true">→</span></button>
              )
            ) : (
              <>
                <p>Send this link to your guardians. It only contains your new public key.</p>
                <div className="app-link"><code>{link}</code><Copy value={link} label="Copy recovery link" /></div>
              </>
            )}
            {!done && guardians && threshold > 0 && <GuardianList g={guardians} threshold={threshold} />}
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
  const injected = useInjectedWallet();
  const [account, setAccount] = useState<Address | null>(null);
  const [state, setState] = useState<State | null>(null);
  const [guardians, setGuardians] = useState<Guardians | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const refresh = useCallback(async () => {
    const r = await loadWallet(req.label, req.key);
    setAccount(r.a);
    setState(r.s);
    setGuardians(r.g);
    return r;
  }, [req.label, req.key]);

  useEffect(() => {
    refresh().catch((e) => setStatus({ kind: "error", text: errorText(e) }));
    const t = setInterval(() => refresh().catch(() => {}), 10_000);
    return () => clearInterval(t);
  }, [refresh]);

  const isOne = (a?: Address | null) => !!(a && state?.guardians.some((g) => g.toLowerCase() === a.toLowerCase()));
  const sessionIsGuardian = isOne(session?.account);
  const injectedIsGuardian = isOne(injected.account);
  const approvedBy = (a?: Address | null) => !!(a && guardians?.approved.some((g) => g.toLowerCase() === a.toLowerCase()));
  // The guardian acting on this page: a signed-in Payee wallet first, else the connected browser wallet.
  const me = sessionIsGuardian ? session!.account : injectedIsGuardian ? injected.account : null;
  const iApproved = approvedBy(me);
  const started = !!(state && state.pending.executeAfter > 0n && state.pending.x.toLowerCase() === req.key.x.toLowerCase());
  const threshold = state?.threshold ?? 0;
  const anyPayeeGuardian = guardians?.names.some((n) => n !== null);

  const send = async (data: Hex, done: string) => {
    if (!account) return;
    try {
      if (sessionIsGuardian) {
        setStatus({ kind: "busy", text: "Confirm with your passkey…" });
        const hash = await execute(session!.account, session!.credentialId, [{ target: account, value: 0n, data }]);
        setStatus({ kind: "ok", text: done, hash });
      } else {
        setStatus({ kind: "busy", text: "Connecting your wallet…" });
        const { wallet: w, account: from } = await injected.connect();
        if (!isOne(from)) {
          setStatus({ kind: "error", text: `The connected wallet ${short(from)} isn't one of the guardians. Switch accounts in your wallet.` });
          return;
        }
        await publicClient.call({ account: from, to: account, data }); // surfaces a revert before the wallet pops up
        setStatus({ kind: "busy", text: "Confirm the transaction in your wallet…" });
        const hash = await w.sendTransaction({ account: from, chain, to: account, data });
        setStatus({ kind: "busy", text: "Waiting for the transaction…" });
        await publicClient.waitForTransactionReceipt({ hash });
        setStatus({ kind: "ok", text: done, hash });
      }
      await refresh();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  };

  const approve = () => send(encode.approveRecovery(req.key), `Approved. ${req.label} needs ${threshold} approvals in all.`);
  const revoke = () => send(encode.revokeApproval(), "Your approval is withdrawn.");
  const busy = status.kind === "busy";
  const data = encode.approveRecovery(req.key);

  return (
    <div className="app-onboard">
      <div className="app-intro">
        <p className="app-kicker">GUARDIAN REQUEST</p>
        <h1 className="app-request-title">
          <b>{req.label}</b>
          <small>{SUFFIX}</small>
          <span>asks for a new passkey.</span>
        </h1>
        <p>Only approve if you&rsquo;ve confirmed with {req.label} another way, such as a call. The recovery starts once enough guardians approve; then there&rsquo;s a waiting period their old passkey can cancel. You can&rsquo;t spend from their wallet, now or later.</p>
        <ol className="app-how">
          <li className="is-done"><b>01</b><span>{req.label} made a new passkey</span></li>
          <li className={iApproved || started ? "is-done" : ""}><b>02</b><span>{threshold > 1 ? `${threshold} guardians approve, after checking with them` : "You approve, after checking with them"}</span></li>
          <li className={started ? "is-done" : ""}><b>03</b><span>Wait {state ? formatWait(Number(state.recoveryDelay)) : ""}; their old passkey can still cancel</span></li>
        </ol>
      </div>
      <div className="app-onboard-forms">
        <Panel title="Approve recovery" tag={started ? "STARTED" : guardians ? `${guardians.approved.length} OF ${threshold}` : "…"} glyph={{ kind: "faceid" }}>
          <dl className="app-kv">
            <div><dt>Wallet</dt><dd>{account ? <AddressLink address={account} name={req.label} /> : "…"}</dd></div>
            <div><dt>New passkey</dt><dd><code>{keyFingerprint(req.key.x)}</code></dd></div>
            <div><dt>Wait</dt><dd>{state ? formatWait(Number(state.recoveryDelay)) : "…"}</dd></div>
          </dl>
          {state && state.guardians.length === 0 ? (
            <p className="app-warn-text">This wallet has no guardians.</p>
          ) : guardians && threshold > 0 ? (
            <GuardianList g={guardians} threshold={threshold} />
          ) : null}

          {!state || state.guardians.length === 0 ? null : me ? (
            <div className="app-external">
              <p className="app-fine">
                Acting as guardian <AddressLink address={me} name={sessionIsGuardian ? session!.label : null} />
                {sessionIsGuardian ? " with your passkey." : " with your browser wallet."}
              </p>
              {iApproved ? (
                <>
                  <p>{started ? "The recovery has started." : `You approved. It starts once ${threshold} guardians have.`}</p>
                  <button type="button" className="button app-secondary" onClick={revoke} disabled={busy}>Withdraw my approval</button>
                </>
              ) : (
                <button type="button" className="button button-primary app-cta" onClick={approve} disabled={busy}>
                  Approve {sessionIsGuardian ? "with my passkey" : "with my wallet"} <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          ) : (
            <div className="app-external">
              <p className="app-fine">
                Approve as one of the guardians above:{" "}
                {anyPayeeGuardian ? <>if you&rsquo;re a Payee wallet, <Link href="/dashboard">sign in</Link> and open this link again; </> : null}
                {injected.available
                  ? injected.account
                    ? <>the connected wallet <code>{short(injected.account)}</code> isn&rsquo;t one of them, so switch accounts.</>
                    : "for an external wallet, connect it."
                  : "for an external wallet, open this link in a browser that has it."}
              </p>
              {injected.available && (
                <button type="button" className="button button-primary app-cta" onClick={approve} disabled={busy}>
                  {injected.account ? "Switch wallet and approve" : "Connect wallet and approve"} <span aria-hidden="true">→</span>
                </button>
              )}
              <details className="app-manual">
                <summary>Send it manually instead</summary>
                <p className="app-fine">From your guardian address, send a transaction with no value to the wallet, with this data (it calls <code>approveRecovery</code>):</p>
                <div className="app-link"><span>To</span><code>{account}</code><Copy value={account ?? ""} label="Copy wallet address" /></div>
                <div className="app-link"><span>Data</span><code className="app-calldata">{data as Hex}</code><Copy value={data} label="Copy calldata" /></div>
              </details>
            </div>
          )}
          <StatusLine status={status} />
        </Panel>
      </div>
    </div>
  );
}
