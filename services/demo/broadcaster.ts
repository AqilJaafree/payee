// SPDX-License-Identifier: MIT
import express from "express";
import { getAddress, type Address } from "viem";
import { InnerTransactionFailedError, waitForTransactionAndAssertInner } from "@bloxchain/sdk";
import * as B from "../blox/account.ts";

/**
 * [Bloxchain] BLX-2. The buyer Account's broadcaster (ACC-3, the droplet relayer). It takes a meta-transaction
 * the agent signed, submits it with `requestAndApproveExecution`, waits for the receipt and reports the inner
 * outcome: a mined transaction is not a completed one. It holds the broadcaster key only; it can't sign a
 * payment, and the Account checks the agent's signature, the role and the guard whatever it sends.
 *
 *   POST /meta { account, signed }   signed: the SignedMetaTransaction as metaToJson writes it
 *     → 200 { hash, status: "COMPLETED", outcomes } · 422 { hash, status: "FAILED", error, outcomes } · 400
 *
 * Payloads arrive in the request body only, never in a URL, and are never logged: the log has the hash and
 * the outcome. Only the Accounts listed in BLOX_ACCOUNTS (default: the demo buyer Account) are served.
 *
 *   PORT (4040) · RPC_URL · BLOX_ACCOUNTS · BLOX_BROADCASTER_PRIVATE_KEY (or services/.env.keys)
 */
const allowed = new Set(
  (process.env.BLOX_ACCOUNTS ?? "0x9b81C99D1dFB84b5f6aA501008E41792884749A9").split(",").map((a) => getAddress(a.trim()).toLowerCase()),
);

const app = express();
app.use(express.json({ limit: "64kb" }));

app.get("/", (_req, res) => {
  res.json({ broadcaster: B.broadcaster().account.address, accounts: [...allowed], chainId: B.chain.id });
});

app.post("/meta", async (req, res) => {
  let account: Address;
  let signed: unknown;
  try {
    account = getAddress(String(req.body?.account));
    if (!allowed.has(account.toLowerCase())) return res.status(403).json({ error: "account not served here" });
    signed = B.metaFromJson(String(req.body?.signed));
  } catch {
    return res.status(400).json({ error: "body must be { account, signed }" });
  }
  let hash: `0x${string}` | undefined;
  try {
    hash = await B.submitMetaExecute(account, signed);
    const receipt = await waitForTransactionAndAssertInner(B.publicClient as never, hash, { address: account, abi: B.ERRORS });
    const outcomes = B.describeOutcomes(B.outcomes(account, receipt as never));
    console.log(`[broadcaster] ${hash} COMPLETED`);
    res.json({ hash, status: "COMPLETED", outcomes });
  } catch (e) {
    if (e instanceof InnerTransactionFailedError || hash) {
      const receipt = hash ? await B.publicClient.getTransactionReceipt({ hash }).catch(() => null) : null;
      const outcomes = receipt ? B.describeOutcomes(B.outcomes(account, receipt)) : "";
      console.log(`[broadcaster] ${hash} FAILED ${outcomes}`);
      return res.status(422).json({ hash, status: "FAILED", error: outcomes || (e as Error).message.split("\n")[0], outcomes });
    }
    // Refused before sending (bad signature, no permission): the simulation names the reason.
    const why = (e as Error).message.split("\n").find((l) => /Error: \w+\(/.test(l))?.trim() ?? (e as Error).message.split("\n")[0];
    console.log(`[broadcaster] refused before sending: ${why}`);
    res.status(422).json({ status: "REFUSED", error: why });
  }
});

const port = Number(process.env.PORT ?? 4040);
app.listen(port, "127.0.0.1", () => {
  console.log(`[broadcaster] ${B.broadcaster().account.address} on http://127.0.0.1:${port} · accounts ${[...allowed].join(", ")}`);
});
