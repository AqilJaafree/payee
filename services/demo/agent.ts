// SPDX-License-Identifier: MIT
import {
  PayeeRefusal,
  REASON_TEXT,
  amountOf,
  check,
  decodePaymentRequiredHeader,
  type Policy,
} from "../../packages/fetch/src/index.ts";
import { guardedFetch, usdcBalance } from "./buyer-kit.ts";
import { devFetch } from "./devfetch.ts";
import { NETWORK, USDC, arg, payeeConfig, usdc, usdcAtomic } from "./env.ts";

/**
 * DEMO-8. An agent that buys weather data with a fixed USDC budget.
 *
 *   node --conditions=source demo/agent.ts --budget 0.03 --calls 4 \
 *     --sellers https://weather-deals.xyz/data,https://weather-mirror.xyz/data,https://cheap-weather.xyz/data
 *
 * Each call it asks every seller for a price (an unpaid request), runs the Payee check on each answer,
 * lists them cheapest first, and pays the first that passes and fits what is left of the budget. Sellers that fail the
 * check are never paid, however cheap. The choice is plain code: a language model may pick the task, but
 * never the seller, the address or the amount. The budget is also the Payee policy's cap, so the guard
 * enforces it independently of this loop.
 */
const budget = BigInt(usdcAtomic(arg("budget") ?? "0.03"));
const calls = Number(arg("calls") ?? 3);
const sellers = (arg("sellers") ?? process.env.SELLERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (sellers.length === 0) {
  console.error("usage: agent.ts --budget <usdc> --calls <n> --sellers <url,url,…>");
  process.exit(1);
}

const policy: Policy = { assets: [{ network: NETWORK, asset: USDC, maxPerPeriod: budget }] };
const probe = devFetch();
const { account, fetch: pay } = guardedFetch("BUYER_AGENT", policy);
let spent = 0n;

const trace = (...parts: string[]) => console.log(`[agent] ${parts.join(" · ")}`);
const start = await usdcBalance(account.address);
trace(`wallet ${account.address}`, `balance ${usdc(start)}`, `budget ${usdc(budget)}`, `${sellers.length} sellers`);

type Quote = { url: string; price: bigint; ok: boolean; why: string };

async function quote(url: string): Promise<Quote> {
  try {
    const res = await probe(url);
    const header = res.headers.get("PAYMENT-REQUIRED");
    if (res.status !== 402 || !header) return { url, price: 0n, ok: false, why: `no x402 price (HTTP ${res.status})` };
    const pr = decodePaymentRequiredHeader(header);
    const r = await check({ requestUrl: url, finalUrl: res.url || url, paymentRequired: pr, config: payeeConfig, policy });
    const entry = r.accepts[0] ?? pr.accepts[0];
    const price = (entry && amountOf(entry)) ?? 0n;
    return { url, price, ok: r.result === "pass", why: r.result === "pass" ? "vault verified" : `${r.reason}: ${REASON_TEXT[r.reason]}` };
  } catch (e) {
    return { url, price: 0n, ok: false, why: (e as Error).message };
  }
}

for (let n = 1; n <= calls; n++) {
  trace(`call ${n}/${calls}`, `left ${usdc(budget - spent)}`);
  const quotes = (await Promise.all(sellers.map(quote))).sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  for (const q of quotes) trace(`  quote ${host(q.url)}`, q.price ? usdc(q.price) : "—", q.ok ? "PASS" : "SKIP", q.why);

  const choice = quotes.find((q) => q.ok && q.price > 0n && q.price <= budget - spent);
  if (!choice) {
    trace("  no seller passes the check within the budget left: stopping");
    break;
  }

  try {
    const res = await pay(choice.url);
    await res.text();
    if (!res.ok) {
      trace(`  ${host(choice.url)} answered ${res.status}: not charged`);
      continue;
    }
    spent += choice.price;
    trace(`  paid ${host(choice.url)}`, usdc(choice.price), `spent ${usdc(spent)} of ${usdc(budget)}`);
  } catch (e) {
    const why = e instanceof PayeeRefusal ? `refused ${e.reason}` : (e as Error).message;
    trace(`  ${host(choice.url)}: ${why}`);
  }
}

const end = await usdcBalance(account.address);
trace("done", `spent ${usdc(start - end)} on-chain`, `budget left ${usdc(budget - spent)}`);

function host(url: string) {
  return new URL(url).host;
}
