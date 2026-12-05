// SPDX-License-Identifier: MIT
import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app/app-header";
import { WalletDashboard } from "@/components/app/wallet-dashboard";
import { PageField } from "@/components/app/visuals";

export const metadata: Metadata = { title: "Wallet · Payee", description: "Your passkey wallet: send, set a guardian, see activity." };

export default function Page() {
  return (
    <>
      <AppHeader />
      <main id="main" className="app-main">
        <PageField variant="dither" />
        <div className="wrap">
          <Suspense fallback={<div className="app-loading" aria-busy="true">Loading…</div>}>
            <WalletDashboard />
          </Suspense>
        </div>
      </main>
    </>
  );
}
