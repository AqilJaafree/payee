/**
 * Payee naming rules.
 *
 * Every name is unique:
 * - Vaults: `<host>.vault.payee.eth`. A host is already globally unique (DNS), so
 *   each domain has exactly one vault name, derived, never chosen.
 * - Wallets: `<name>.wallet.payee.eth`. Names are first come, first served; a name
 *   that is taken or reserved cannot be registered again.
 */

export const ENS_ROOT = "payee.eth";
export const VAULT_PARENT = `vault.${ENS_ROOT}`;
export const WALLET_PARENT = `wallet.${ENS_ROOT}`;

/** Labels nobody can register, so they can't impersonate Payee or its namespaces. */
export const RESERVED_WALLET_NAMES = new Set([
  "admin", "api", "app", "docs", "help", "payee", "root", "security", "support", "system", "vault", "wallet", "www",
]);

export type Availability = "available" | "taken" | "reserved";

/**
 * Placeholder until the wallet registry is live: only reserved names are refused,
 * plus a few demo names so the "taken" state can be seen. Replace with an on-chain
 * owner lookup of `<name>.wallet.payee.eth`; the registrar must also enforce
 * uniqueness itself, since a UI check can race.
 */
const DEMO_TAKEN = new Set(["alice", "bob", "agent", "satoshi"]);

export async function checkWalletName(name: string): Promise<Availability> {
  await new Promise((r) => setTimeout(r, 350));
  if (RESERVED_WALLET_NAMES.has(name)) return "reserved";
  if (DEMO_TAKEN.has(name)) return "taken";
  return "available";
}

/** Nearby free names to offer when the one asked for is taken. */
export function suggestWalletNames(name: string): string[] {
  const base = name.replace(/-?\d+$/, "").slice(0, 28) || "user";
  return [`${base}-agent`, `${base}${Math.floor(10 + Math.random() * 89)}`, `${base}-pay`].filter(
    (n) => !RESERVED_WALLET_NAMES.has(n) && !DEMO_TAKEN.has(n),
  );
}
