// SPDX-License-Identifier: MIT
import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app/app-header";
import { VaultApp } from "@/components/app/vault-app";

export const metadata: Metadata = {
  title: "Vaults · Payee",
  description: "Look up any domain's Payee vault, claim it with DNSSEC, and manage withdrawals.",
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main id="main" className="app-main">
        <div className="wrap">
          <Suspense fallback={<div className="app-loading" aria-busy="true">Loading…</div>}>
            <VaultApp />
          </Suspense>
        </div>
      </main>
    </>
  );
}
