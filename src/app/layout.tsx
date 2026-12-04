import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Payee — The domain is the payee",
  description:
    "A safer payment address for the agent economy. Payee derives the payment vault from the domain an agent chose to call.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
