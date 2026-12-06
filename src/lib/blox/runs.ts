// SPDX-License-Identifier: MIT
import type { Hex } from "viem";
import { verifyVerdictId, type Verdict } from "@payee/verify";
import buyerRuns from "../../../services/blox/runs/sepolia.json";
import treasuryRuns from "../../../services/blox/runs/treasury-sepolia.json";
import verdictR2 from "../../../services/blox/runs/verdicts/0x17534d2d8bc5e74c1a4e2c964cd2e3c8fdac04b0bc41a07fab4388837b465621.json";
import verdictR3 from "../../../services/blox/runs/verdicts/0x90818c112bb1d820ab2349bd511f38662e91edac02daaf688e59d73430d47cd4.json";

/**
 * [Bloxchain] The recorded Sepolia runs (services/blox/runs), as the proof-runs panel shows them. The files are
 * written by `npm run blox:flows` and `npm run blox:treasury`; the page re-reads each transaction on chain and
 * recomputes each verdict's id, so an edited file shows up.
 */
export type ProofRun = {
  id: string;
  account: "buyer" | "treasury";
  title: string;
  /** What should happen, in plain words. */
  expected: string;
  /** What the run recorded. */
  got: string;
  ok: boolean;
  tx: Hex;
  /** Other transactions in the same run. */
  more?: { label: string; tx: Hex }[];
  moved?: string;
  verdict?: Verdict;
};

const DESCRIBE: Record<string, { title: string; expected: string }> = {
  A1: { title: "The agent pays the host's vault", expected: "Runs at once; USDC lands in the vault" },
  R1: { title: "The agent tries USDC.transfer to the attacker", expected: "The Account refuses: transfer is allowed on no contract" },
  R2: { title: "Hijacked seller, Payee's check skipped", expected: "The router refuses: payTo isn't the host's vault" },
  R3: { title: "A payment above the routine limit", expected: "The router refuses: over the limit" },
  R4: { title: "The agent tries to raise its own limit", expected: "The Account refuses: the agent holds no such permission" },
  R5: { title: "A routine payment to a domain nobody has claimed", expected: "The router refuses: no owner has proven the domain, so it must go on the held path" },
  H1: { title: "A large payment on the held path", expected: "Held for the owner for 1 day" },
  H2: { title: "The owner approves before the lock ends", expected: "Refused: BeforeReleaseTime" },
  H3: { title: "A held payment to an unclaimed host", expected: "The owner reads its Payee status and cancels" },
};
const ORDER = ["A1", "R1", "R2", "R3", "R4", "R5", "H1", "H2", "H3"];
const VERDICTS: Record<string, Verdict> = {
  [verdictR2.id]: verdictR2 as unknown as Verdict,
  [verdictR3.id]: verdictR3 as unknown as Verdict,
};

type BuyerFlow = { ok: boolean; got: string; tx: Hex; moved?: string; verdict?: string };
type TreasuryFlows = {
  S1?: { ok: boolean; tx: Hex; direct?: string };
  claim?: { ok: boolean; tx: Hex };
  finalizeClaim?: { ok: boolean; tx: Hex };
  TRS4?: { ok: boolean; agentId?: string; register?: Hex; approve?: Hex; setAgentWallet?: Hex };
};

export function proofRuns(): ProofRun[] {
  const flows = buyerRuns.flows as Record<string, BuyerFlow>;
  const out: ProofRun[] = ORDER.filter((k) => flows[k]).map((k) => ({
    id: k,
    account: "buyer",
    ...DESCRIBE[k],
    got: flows[k].got,
    ok: flows[k].ok,
    tx: flows[k].tx,
    moved: flows[k].moved,
    verdict: flows[k].verdict ? VERDICTS[flows[k].verdict!] : undefined,
  }));
  const t = treasuryRuns.flows as TreasuryFlows;
  const host = treasuryRuns.host;
  if (t.S1) {
    const direct = t.S1.direct?.match(/0x[0-9a-f]{64}/i)?.[0] as Hex | undefined;
    out.push({
      id: "S1",
      account: "treasury",
      title: "The operator pays out USDC to an outside address",
      expected: "Held for the owner; paying it at once is refused",
      got: `held${direct ? "; the direct attempt reverted" : ""}`,
      ok: t.S1.ok,
      tx: t.S1.tx,
      more: direct ? [{ label: "direct attempt", tx: direct }] : undefined,
    });
  }
  if (t.claim && t.finalizeClaim)
    out.push({
      id: "TRS-3",
      account: "treasury",
      title: `The treasury claims ${host}`,
      expected: "The operator signs claim and finalise; the Account owns the vault",
      got: "claimed and finalised",
      ok: t.claim.ok && t.finalizeClaim.ok,
      tx: t.finalizeClaim.tx,
      more: [{ label: "claim", tx: t.claim.tx }],
    });
  if (t.TRS4?.setAgentWallet)
    out.push({
      id: "TRS-4",
      account: "treasury",
      title: `ERC-8004 agent ${t.TRS4.agentId} gets the vault as its wallet`,
      expected: "The treasury approves the link; the registry sets it",
      got: "getAgentWallet = vault",
      ok: t.TRS4.ok,
      tx: t.TRS4.setAgentWallet,
      more: [
        ...(t.TRS4.register ? [{ label: "register", tx: t.TRS4.register }] : []),
        ...(t.TRS4.approve ? [{ label: "approve", tx: t.TRS4.approve }] : []),
      ],
    });
  return out;
}

/** A verdict file is intact when its id is the hash of its contents. */
export const verdictIntact = (v: Verdict) => verifyVerdictId(v);
