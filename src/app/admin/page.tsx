// SPDX-License-Identifier: MIT
import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app/app-header";
import { AdminPanel } from "@/components/app/admin-panel";
import { PageField } from "@/components/app/visuals";

export const metadata: Metadata = { title: "Admin · Payee", description: "Read-only operations view of Payee wallets and the gas relayer.", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <>
      <AppHeader />
      <main id="main" className="app-main">
        <PageField variant="blocks" />
        <div className="wrap">
          <Suspense fallback={<div className="app-loading" aria-busy="true">Loading…</div>}>
            <AdminPanel />
          </Suspense>
        </div>
      </main>
    </>
  );
}
