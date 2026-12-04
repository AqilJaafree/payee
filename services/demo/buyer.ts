// SPDX-License-Identifier: MIT
import { PayeeRefusal, REASON_TEXT } from "../../packages/fetch/src/index.ts";
import { guardedFetch, plainFetch, settlementOf, usdcBalance } from "./buyer-kit.ts";
import { arg, usdc } from "./env.ts";

/**
 * DEMO-3. One request from a buyer with its own key.
 *
 *   node --conditions=source demo/buyer.ts --mode plain|payee --url https://api.weather.xyz/data
 *
 * `plain` is stock x402 (BUYER_PLAIN): it pays whatever address the server names.
 * `payee` is the same client with the Payee check underneath (BUYER_PAYEE): it pays only the host's vault.
 * Exit code: 0 paid, 2 refused by Payee, 1 anything else.
 */
const mode = arg("mode") ?? "payee";
const url = arg("url");
if (!url || (mode !== "plain" && mode !== "payee")) {
  console.error("usage: buyer.ts --mode plain|payee --url <url>");
  process.exit(1);
}

const tag = `[buyer:${mode}]`;
const { account, fetch: pay } =
  mode === "plain"
    ? plainFetch("BUYER_PLAIN")
    : guardedFetch("BUYER_PAYEE", {}, (r) => {
        console.log(`${tag} check ${r.result.toUpperCase()} ${r.reason}: ${REASON_TEXT[r.reason]}`);
        for (const w of r.warnings) console.log(`${tag}   warning ${w}: ${REASON_TEXT[w]}`);
      });

const before = await usdcBalance(account.address);
console.log(`${tag} ${account.address} has ${usdc(before)} · GET ${url}`);
try {
  const res = await pay(url);
  const body = await res.text();
  const after = await usdcBalance(account.address);
  const s = settlementOf(res);
  console.log(`${tag} ${res.status} from ${res.url || url}${s?.transaction ? ` · tx ${s.transaction}` : ""}`);
  console.log(`${tag} spent ${usdc(before - after)} · ${body.slice(0, 160)}`);
  process.exit(res.ok ? 0 : 1);
} catch (e) {
  if (e instanceof PayeeRefusal) {
    console.log(`${tag} REFUSED ${e.reason}: nothing was signed, nothing was paid`);
    console.log(`${tag} verdict ${e.verdict.id}`);
    process.exit(2);
  }
  console.error(`${tag} error: ${(e as Error).message}`);
  process.exit(1);
}
