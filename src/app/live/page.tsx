// SPDX-License-Identifier: MIT
import type { Metadata } from "next";
import { AppHeader } from "@/components/app/app-header";
import { LiveFeed } from "@/components/app/live-feed";

export const metadata: Metadata = {
  title: "Live · Payee",
  description: "Open challenges, defences, withdrawals and refusals, as they happen.",
};

export default function Page() {
  return (
    <>
      <AppHeader />
      <main id="main" className="app-main">
        <div className="wrap">
          <LiveFeed />
        </div>
      </main>
    </>
  );
}
