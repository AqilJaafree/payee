// SPDX-License-Identifier: MIT
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeToggle } from "../theme-toggle";

const LINKS = [
  { href: "/vault", label: "Vaults" },
  { href: "/live", label: "Live" },
  { href: "/governance", label: "Governance" },
  { href: "/dashboard", label: "Wallet" },
  { href: "/recover", label: "Recover" },
];

export function AppHeader() {
  const path = usePathname();
  return (
    <header className="site-header">
      <div className="wrap header-inner">
        <Link className="wordmark" href="/" aria-label="Payee home">
          <span className="pixel-mark" aria-hidden="true">✳</span> PAYEE<span className="wordmark-dot">.</span>
        </Link>
        <nav className="site-nav app-nav" aria-label="App">
          {LINKS.map((l) => (
            <Link key={l.href} href={l.href} aria-current={path === l.href ? "page" : undefined}>
              {l.label}
            </Link>
          ))}
          <ThemeToggle />
        </nav>
      </div>
    </header>
  );
}
