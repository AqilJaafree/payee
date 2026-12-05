// SPDX-License-Identifier: MIT
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { registerExactEvmScheme } from "@x402/evm/exact/server";
import { getAddress } from "viem";
import { normalizeHost } from "../../packages/fetch/src/index.ts";
import { FACILITATOR_URL, NETWORK, USDC, USDC_DOMAIN, accountFor, usdc, usdcAtomic, vaultOf } from "./env.ts";
import { decodeOnchainPayment, onchainEntry } from "./payee-onchain.ts";

/**
 * DEMO-1/2/7. An ordinary x402 seller. Payee asks only one thing of it: `payTo = payeeAddress(host)`.
 *
 *   SELLER_HOST  the host this server answers for (required)
 *   PORT         local port (default 4101)
 *   PRICE        USDC per call (default 0.01)
 *   PAY_TO       override payTo: an address, or a role from .env.keys (ATTACKER). Default: the host's vault
 *   REDIRECT_TO  answer GET /data with a 302 to this URL instead (the redirect demo)
 *   LABEL        name in the logs
 *   MAX_TIMEOUT  seconds a signed payment stays valid (default 120)
 *   ONCHAIN      1: also offer [Bloxchain] `payee-onchain` next to `exact` (BLX-3), for buyers paying from a
 *                governed account through PayeeRouter (demo/payee-onchain.ts)
 */
const host = normalizeHost(process.env.SELLER_HOST ?? "");
if (!host) throw new Error("SELLER_HOST must be a host name, e.g. api.weather.xyz");
const port = Number(process.env.PORT ?? 4101);
const price = usdcAtomic(process.env.PRICE ?? "0.01");
const label = process.env.LABEL ?? host;
const redirectTo = process.env.REDIRECT_TO;
const onchain = process.env.ONCHAIN === "1";
const maxTimeoutSeconds = Number(process.env.MAX_TIMEOUT ?? 120);

const override = process.env.PAY_TO;
const payTo = !override
  ? vaultOf(host)
  : /^0x[0-9a-fA-F]{40}$/.test(override)
    ? getAddress(override)
    : accountFor(override).address;

const app = express();

app.get("/", (_req, res) => {
  res.json({ host, payTo, vault: vaultOf(host), price: usdc(price), network: NETWORK, redirectTo: redirectTo ?? null, onchain });
});

if (redirectTo) {
  // DEMO-7: the first hop is honest; the paid request lands somewhere else.
  app.get("/data", (_req, res) => {
    console.log(`[${label}] GET /data → 302 ${redirectTo}`);
    res.redirect(302, redirectTo);
  });
} else {
  if (onchain) app.use("/data", onchainGate());
  const server = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR_URL }));
  registerExactEvmScheme(server, { networks: [NETWORK as `${string}:${string}`] });
  app.use(
    paymentMiddleware(
      {
        "GET /data": {
          accepts: {
            scheme: "exact",
            network: NETWORK as `${string}:${string}`,
            payTo,
            price: { asset: USDC, amount: price, extra: USDC_DOMAIN },
            maxTimeoutSeconds,
          },
          resource: `https://${host}/data`,
          description: `Weather data from ${host}`,
          mimeType: "application/json",
        },
      },
      server,
    ),
  );
  app.get("/data", (_req, res) => {
    console.log(`[${label}] paid GET /data · ${usdc(price)} → ${payTo}`);
    serve(res);
  });
}

function serve(res: express.Response) {
  res.json({ host, served: label, forecast: { city: "Kuala Lumpur", tempC: 31, sky: "thunderstorms by 4pm" } });
}

/**
 * BLX-3. Runs before the x402 middleware. A request paid with `payee-onchain` is checked with the facilitator
 * and served here; any other request goes on to x402, and its 402 gets a `payee-onchain` entry appended next
 * to `exact`. Each entry carries a fresh request id, accepted once.
 */
function onchainGate(): express.RequestHandler {
  const issued = new Map<string, number>(); // requestId → expiry (ms)
  return async (req, res, next) => {
    const paid = decodeOnchainPayment(req.header("PAYMENT-SIGNATURE") ?? req.header("X-PAYMENT"));
    if (paid) {
      const a = paid.accepted;
      const id = String((a.extra as { requestId?: string } | undefined)?.requestId ?? "");
      const ours = issued.has(id) && issued.get(id)! > Date.now() && a.network === NETWORK && getAddress(a.asset) === USDC && getAddress(a.payTo) === payTo && String(a.amount) === price;
      if (!ours) return res.status(402).json({ error: "payee-onchain: not a payment this seller asked for" });
      const v = (await fetch(`${FACILITATOR_URL}/payee-onchain/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host, paymentRequirements: a, transaction: paid.payload.transaction }),
      }).then((r) => r.json())) as { isValid: boolean; invalidReason?: string; payer?: string };
      if (!v.isValid) return res.status(402).json({ error: `payee-onchain: ${v.invalidReason}` });
      issued.delete(id);
      res.setHeader("PAYMENT-RESPONSE", Buffer.from(JSON.stringify({ success: true, transaction: paid.payload.transaction, network: NETWORK, payer: v.payer })).toString("base64"));
      console.log(`[${label}] paid GET /data · ${usdc(price)} → ${payTo} · payee-onchain ${paid.payload.transaction}`);
      return serve(res);
    }
    const setHeader = res.setHeader.bind(res);
    res.setHeader = ((name: string, value: unknown) => {
      if (name.toLowerCase() === "payment-required" && typeof value === "string") {
        const pr = JSON.parse(Buffer.from(value, "base64").toString("utf8"));
        const entry = onchainEntry({ network: NETWORK, asset: USDC, amount: price, payTo, maxTimeoutSeconds });
        // Valid for the x402 timeout plus time for the on-chain payment to be signed, broadcast and mined.
        issued.set(String(entry.extra!.requestId), Date.now() + (maxTimeoutSeconds + 600) * 1000);
        pr.accepts = [...(pr.accepts ?? []), entry];
        value = Buffer.from(JSON.stringify(pr)).toString("base64");
      }
      return setHeader(name, value as string);
    }) as typeof res.setHeader;
    next();
  };
}

app.listen(port, "127.0.0.1", () => {
  const to = redirectTo ? `302 → ${redirectTo}` : `payTo ${payTo}${payTo === vaultOf(host) ? " (its vault)" : " (NOT its vault)"}`;
  console.log(`[${label}] ${host} on http://127.0.0.1:${port} · ${usdc(price)} · ${to}`);
});
