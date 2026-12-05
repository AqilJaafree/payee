// SPDX-License-Identifier: MIT
import type { Metadata } from "next";
import { AppHeader } from "@/components/app/app-header";
import { GovernanceApp } from "@/components/app/governance-app";

export const metadata: Metadata = {
  title: "Governance · Payee",
  description: "Held actions on Payee's Bloxchain Accounts: what waits for the owner, how long, and what already ran.",
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main id="main" className="app-main">
        <div className="wrap">
          <GovernanceApp />
        </div>
      </main>
    </>
  );
}
