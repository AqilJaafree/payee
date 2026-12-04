// SPDX-License-Identifier: MIT
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { registerExactEvmScheme } from "@x402/evm/exact/server";
import { getAddress } from "viem";
import { normalizeHost } from "../../packages/fetch/src/index.ts";
import { FACILITATOR_URL, NETWORK, USDC, USDC_DOMAIN, accountFor, usdc, usdcAtomic, vaultOf } from "./env.ts";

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
 */
const host = normalizeHost(process.env.SELLER_HOST ?? "");
if (!host) throw new Error("SELLER_HOST must be a host name, e.g. api.weather.xyz");
const port = Number(process.env.PORT ?? 4101);
const price = usdcAtomic(process.env.PRICE ?? "0.01");
const label = process.env.LABEL ?? host;
const redirectTo = process.env.REDIRECT_TO;

const override = process.env.PAY_TO;
const payTo = !override
  ? vaultOf(host)
  : /^0x[0-9a-fA-F]{40}$/.test(override)
    ? getAddress(override)
    : accountFor(override).address;

const app = express();

app.get("/", (_req, res) => {
  res.json({ host, payTo, vault: vaultOf(host), price: usdc(price), network: NETWORK, redirectTo: redirectTo ?? null });
});

if (redirectTo) {
  // DEMO-7: the first hop is honest; the paid request lands somewhere else.
  app.get("/data", (_req, res) => {
    console.log(`[${label}] GET /data → 302 ${redirectTo}`);
    res.redirect(302, redirectTo);
  });
} else {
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
            maxTimeoutSeconds: Number(process.env.MAX_TIMEOUT ?? 120),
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
    res.json({ host, served: label, forecast: { city: "Kuala Lumpur", tempC: 31, sky: "thunderstorms by 4pm" } });
  });
}

app.listen(port, "127.0.0.1", () => {
  const to = redirectTo ? `302 → ${redirectTo}` : `payTo ${payTo}${payTo === vaultOf(host) ? " (its vault)" : " (NOT its vault)"}`;
  console.log(`[${label}] ${host} on http://127.0.0.1:${port} · ${usdc(price)} · ${to}`);
});
