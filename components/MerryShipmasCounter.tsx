"use client";

import Script from "next/script";

/**
 * Fix 3: Dedicated Real Users Counter mount point for Merry Shipmas 2026.
 *
 * Option A (env-driven): Set NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC (and optional
 * NEXT_PUBLIC_MERRYSHIPMAS_PROJECT_ID) in Vercel Environment Variables once you
 * copy your counter snippet from https://app.merryshipmas.com.
 *
 * Option B (direct drop-in): Replace the body of this component with the exact
 * <Script> tag provided by app.merryshipmas.com (zero business logic touched).
 */

/**
 * Only https script sources are mounted. Protocol-relative snippets
 * (`//app.merryshipmas.com/...`) are normalized to https, and anything else
 * (a pasted full <script> tag, a `javascript:` URL, plain text) is ignored so a
 * misconfigured env var can never inject an unexpected scheme.
 */
function normalizeCounterSrc(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  const candidate = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

// Resolved once per module load (not per render) so a misconfigured env var
// cannot inject an unexpected scheme and never logs from inside render.
const RAW_SRC = process.env.NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC?.trim();
const COUNTER_SRC = normalizeCounterSrc(RAW_SRC);
const PROJECT_ID = process.env.NEXT_PUBLIC_MERRYSHIPMAS_PROJECT_ID?.trim();

if (RAW_SRC && !COUNTER_SRC) {
  console.warn(
    "[boottax] NEXT_PUBLIC_MERRYSHIPMAS_COUNTER_SRC is not an https script URL; counter not mounted."
  );
}

export function MerryShipmasCounter() {
  if (!COUNTER_SRC) {
    return null;
  }

  return (
    <Script
      src={COUNTER_SRC}
      strategy="afterInteractive"
      {...(PROJECT_ID ? { "data-project-id": PROJECT_ID } : {})}
    />
  );
}
