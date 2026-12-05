// SPDX-License-Identifier: MIT
import express from "express";
import { createWalletClient, http, publicActions } from "viem";
import { x402Facilitator } from "@x402/core/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";
import { registerExactEvmScheme } from "@x402/evm/exact/facilitator";
import { accountFor, chain, NETWORK, RPC_URL } from "./env.ts";
import { SCHEME, verifyOnchain } from "./payee-onchain.ts";

/**
 * FCL-4. The x402 facilitator, in process: `/supported`, `/verify`, `/settle` for `exact` on NETWORK.
 * It submits the buyer's signed `transferWithAuthorization` and pays the gas from FACILITATOR; the money
 * goes from the buyer to the `payTo` in the signed message, so a vault needn't exist yet to be paid
 * (FCL-2). Nothing here knows about Payee: any standard facilitator does the same.
 *
 * [Bloxchain] BLX-4: also `payee-onchain` (demo/payee-onchain.ts). POST /payee-onchain/verify checks the
 * router's `Paid` event and the request id's single use; there is nothing to settle, the buyer already paid.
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
  const supported = facilitator.getSupported() as { kinds?: unknown[] };
  res.json({ ...supported, kinds: [...(supported.kinds ?? []), { x402Version: 2, scheme: SCHEME, network: NETWORK }] });
});

// Replay guard for payee-onchain (payer:requestId). In memory: a restart forgets it, but the router itself
// refuses a request id it has seen for that payer, so a replay can only re-present an old transaction.
const seenOnchain = new Set<string>();

app.post("/payee-onchain/verify", async (req, res) => {
  try {
    const { host, paymentRequirements, transaction } = req.body ?? {};
    if (paymentRequirements?.network !== NETWORK) return res.json({ isValid: false, invalidReason: "network_not_supported" });
    const result = await verifyOnchain(client as never, String(host), paymentRequirements, transaction, seenOnchain);
    log(`${SCHEME} verify`, paymentRequirements, result.isValid ? `valid, tx ${transaction}` : `invalid: ${result.invalidReason}`);
    res.json(result);
  } catch (e) {
    res.status(400).json({ isValid: false, invalidReason: String((e as Error).message ?? e) });
  }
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
