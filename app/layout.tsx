import type { Metadata, Viewport } from "next";
import { MerryShipmasCounter } from "@/components/MerryShipmasCounter";
import "./globals.css";

const FALLBACK_SITE_URL = "http://localhost:3000";

/** A malformed NEXT_PUBLIC_SITE_URL must never crash metadata generation. */
function resolveSiteUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : process.env.VERCEL_URL
        ? `https://${process.env.VERCEL_URL}`
        : "");
  if (!raw) return FALLBACK_SITE_URL;
  try {
    return new URL(raw).toString();
  } catch {
    console.warn(
      `[boottax] NEXT_PUBLIC_SITE_URL "${raw}" is not an absolute URL; falling back to ${FALLBACK_SITE_URL}.`
    );
    return FALLBACK_SITE_URL;
  }
}

const siteUrl = resolveSiteUrl();

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "BootTax: Clean-Room Cold-Install Receipts for npm, PyPI & MCP",
  description:
    "Paste any npm or PyPI package or MCP server. We install it in an isolated Linux microVM and print an audited thermal receipt of its real disk weight, transitive deps, and install hooks.",
  icons: {
    icon: "/boottax-logo.jpg",
    apple: "/boottax-logo.jpg",
  },
  openGraph: {
    title: "BootTax: Clean-Room Cold-Install Receipts for npm, PyPI & MCP",
    description:
      "Measure the real disk weight, dependency explosion, and install hooks of any npm, PyPI, or MCP package in seconds.",
    type: "website",
  },
};

export const viewport: Viewport = {
  themeColor: "#09090b",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#09090B] text-zinc-100 antialiased selection:bg-amber-300 selection:text-zinc-950">
        {children}
        {/* Fix 3: Merry Shipmas Real Users Counter mount point */}
        <MerryShipmasCounter />
      </body>
    </html>
  );
}
