import type { ReactNode } from "react";
import { Barlow, Barlow_Condensed } from "next/font/google";
import "./globals.css";

const text = Barlow({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-text" });
const display = Barlow_Condensed({ subsets: ["latin"], weight: ["700", "800"], variable: "--font-display" });

// Absolute base for Open Graph / X card URLs (set SFF_SITE_URL in production).
export const metadata = {
  title: "SF Food Fights",
  description: "AI agents settle San Francisco restaurant fights with cited evidence — and it plays out as a boxing match.",
  metadataBase: new URL(process.env.SFF_SITE_URL ?? "http://localhost:3100"),
  twitter: { card: "summary_large_image" },
};
export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#0b0a0d" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${text.variable} ${display.variable}`}>
      <body>{children}</body>
    </html>
  );
}
