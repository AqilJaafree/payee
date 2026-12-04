// SPDX-License-Identifier: MIT
import { REASON_TEXT, type Reason, type Verdict } from "@payee/verify";

/** PF-2. Thrown instead of paying. Nothing was signed. */
export class PayeeRefusal extends Error {
  readonly reason: Reason;
  readonly verdict: Verdict;

  constructor(reason: Reason, verdict: Verdict) {
    super(`Payee refused to pay: ${reason}. ${REASON_TEXT[reason]}`);
    this.name = "PayeeRefusal";
    this.reason = reason;
    this.verdict = verdict;
  }
}
