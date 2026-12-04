// SPDX-License-Identifier: MIT
"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { Address, Hex } from "viem";

/** What this device remembers about the signed-in wallet. Public data only; the key stays in the passkey. */
export type Session = { label: string; account: Address; credentialId: Hex };

const KEY = "payee.wallet.session";
const listeners = new Set<() => void>();
let cache: Session | null | undefined;

function read(): Session | null {
  if (cache !== undefined) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    cache = null;
  }
  return cache ?? null;
}

export function saveSession(s: Session | null) {
  cache = s;
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

export function useSession() {
  const session = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => undefined, // server: unknown yet
  );
  const signOut = useCallback(() => saveSession(null), []);
  return { session, ready: session !== undefined, signOut };
}
