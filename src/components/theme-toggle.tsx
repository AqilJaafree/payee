// SPDX-License-Identifier: MIT
"use client";

import { useTheme } from "next-themes";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={() => setTheme(resolvedTheme === "light" ? "dark" : "light")}
      aria-label="Toggle light and dark theme"
      title="Toggle light and dark theme"
    >
      {/* Both states are rendered and switched by the html class next-themes sets before paint, so there is no flash or hydration mismatch. */}
      <span className="toggle-state only-dark" aria-hidden="true"><span className="theme-toggle-icon">◐</span>DARK</span>
      <span className="toggle-state only-light" aria-hidden="true"><span className="theme-toggle-icon">☼</span>LIGHT</span>
    </button>
  );
}
