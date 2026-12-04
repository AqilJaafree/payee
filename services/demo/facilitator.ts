// SPDX-License-Identifier: MIT
import express from "express";
import { createWalletClient, http, publicActions } from "viem";
import { x402Facilitator } from "@x402/core/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { registerExactEvmScheme } from "@x402/evm/exact/facilitator";
import { accountFor, chain, NETWORK, RPC_URL } from "./env.ts";

/**
 * FCL-4. The x402 facilitator, in process: `/supported`, `/verify`, `/settle` for `exact` on NETWORK.
 * It submits the buyer's signed `transferWithAuthorization` and pays the gas from FACILITATOR; the money
 * goes from the buyer to the `payTo` in the signed message, so a vault needn't exist yet to be paid
 * (FCL-2). Nothing here knows about Payee: any standard facilitator does the same.
 *
 *   PORT (4020) · RPC_URL · CHAIN_ID · FACILITATOR_PRIVATE_KEY (or services/.env.keys)
 */
const account = accountFor("FACILITATOR");
const client = createWalletClient({ account, chain, transport: http(RPC_URL) }).extend(publicActions);

/* eslint-disable @typescript-eslint/no-explicit-any -- viem's generics are narrower than the signer's */
const signer = toFacilitatorEvmSigner({
  address: account.address,
  readContract: (a) => client.readContract(a as any),
  verifyTypedData: (a) => client.verifyTypedData(a as any),
  writeContract: (a) => client.writeContract(a as any),
  sendTransaction: (a) => client.sendTransaction(a),
  waitForTransactionReceipt: (a) => client.waitForTransactionReceipt(a),
  getCode: (a) => client.getCode(a),
});
/* eslint-enable @typescript-eslint/no-explicit-any */

const facilitator = new x402Facilitator();
registerExactEvmScheme(facilitator, { signer, networks: NETWORK as `${string}:${string}` });

const app = express();
app.use(express.json({ limit: "256kb" }));

app.get("/supported", (_req, res) => {
  res.json(facilitator.getSupported());
});

app.post("/verify", async (req, res) => {
  try {
    const { paymentPayload, paymentRequirements } = req.body ?? {};
    const result = await facilitator.verify(paymentPayload, paymentRequirements);
    log("verify", paymentRequirements, result.isValid ? "valid" : `invalid: ${result.invalidReason}`);
    res.json(result);
  } catch (e) {
    res.status(400).json({ isValid: false, invalidReason: String((e as Error).message ?? e) });
  }
});

app.post("/settle", async (req, res) => {
  try {
    const { paymentPayload, paymentRequirements } = req.body ?? {};
    const result = await facilitator.settle(paymentPayload, paymentRequirements);
    log("settle", paymentRequirements, result.success ? `tx ${result.transaction}` : `failed: ${result.errorReason}`);
    res.json(result);
  } catch (e) {
    res.status(400).json({ success: false, errorReason: String((e as Error).message ?? e), transaction: "", network: NETWORK });
  }
});

function log(what: string, r: { payTo?: string; amount?: string } | undefined, outcome: string) {
  console.log(`[facilitator] ${what} ${r?.amount ?? "?"} → ${r?.payTo ?? "?"}: ${outcome}`);
}

const port = Number(process.env.PORT ?? 4020);
app.listen(port, "127.0.0.1", () => {
  console.log(`[facilitator] ${NETWORK} exact on http://127.0.0.1:${port} · gas from ${account.address}`);
});
