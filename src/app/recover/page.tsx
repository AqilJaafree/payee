// SPDX-License-Identifier: MIT
import type { Metadata } from "next";
import { Suspense } from "react";
import { AppHeader } from "@/components/app/app-header";
import { RecoverFlow } from "@/components/app/recover-flow";
import { PageField } from "@/components/app/visuals";

export const metadata: Metadata = { title: "Recover a wallet · Payee", description: "Move a Payee wallet to a new passkey with your guardian's approval." };

export default function Page() {
  return (
    <>
      <AppHeader />
      <main id="main" className="app-main">
        <PageField variant="radar" />
        <div className="wrap">
          <Suspense fallback={<div className="app-loading" aria-busy="true">Loading…</div>}>
            <RecoverFlow />
          </Suspense>
        </div>
      </main>
    </>
  );
}
