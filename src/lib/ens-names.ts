// SPDX-License-Identifier: MIT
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
 * Availability of `<name>.wallet.payee.eth`. Reads `PayeeAccountFactory.available` when wallets are
 * deployed (NEXT_PUBLIC_ACCOUNT_FACTORY); before that, only reserved names are refused. The factory
 * enforces uniqueness on creation itself, so this check is advisory: two people can pass it at once.
 */
export async function checkWalletName(name: string): Promise<Availability> {
  if (RESERVED_WALLET_NAMES.has(name)) return "reserved";
  const { accountFactory } = await import("./wallet/chain");
  if (!accountFactory) return "available";
  const { wallet } = await import("./wallet/actions");
  return (await wallet.available(name)) ? "available" : "taken";
}

/** Nearby free names to offer when the one asked for is taken. */
export function suggestWalletNames(name: string): string[] {
  const base = name.replace(/-?\d+$/, "").slice(0, 28) || "user";
  return [`${base}-agent`, `${base}${Math.floor(10 + Math.random() * 89)}`, `${base}-pay`].filter(
    (n) => !RESERVED_WALLET_NAMES.has(n),
  );
}
