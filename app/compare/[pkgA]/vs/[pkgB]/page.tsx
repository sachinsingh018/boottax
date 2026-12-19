import Link from "next/link";
import { ThermalReceipt } from "@/components/ThermalReceipt";
import { formatBytes, formatDuration } from "@/lib/format";
import { getLatestCachedReceipt } from "@/lib/redis";
import type { Receipt } from "@/lib/types";
import { validatePackageSpec } from "@/lib/validate";

export const dynamic = "force-dynamic";

interface CompareProps {
  params: Promise<{ pkgA: string; pkgB: string }>;
}

/** Per-side lookup outcome: a store outage must never read as "not profiled". */
type Lookup =
  | { state: "found"; receipt: Receipt }
  | { state: "missing" }
  | { state: "unavailable" }
  | { state: "invalid" };

/**
 * Zero-compute read surface: cached receipts only, never a Luxor VM. The
 * upstream error object is never logged — SDK exceptions can embed credentials.
 */
async function lookup(raw: string): Promise<Lookup> {
  const validated = validatePackageSpec(raw, "npm");
  if (!validated.ok) return { state: "invalid" };
  try {
    const receipt = await getLatestCachedReceipt(
      validated.ecosystem,
      validated.pkg
    );
    return receipt ? { state: "found", receipt } : { state: "missing" };
  } catch {
    console.error("[boottax/compare] receipt store unavailable");
    return { state: "unavailable" };
  }
}

function absentLabel(state: Lookup["state"]): string {
  if (state === "unavailable") {
    return "Receipt store temporarily unavailable — retry in a moment.";
  }
  if (state === "invalid") {
    return "Not a valid npm package name.";
  }
  return "No cached receipt yet — profile it on the home page.";
}

export default async function ComparePage({ params }: CompareProps) {
  // Next.js already percent-decodes dynamic params exactly once.
  const { pkgA, pkgB } = await params;
  const [a, b] = await Promise.all([lookup(pkgA), lookup(pkgB)]);

  const recA = a.state === "found" ? a.receipt : null;
  const recB = b.state === "found" ? b.receipt : null;
  const unavailable = a.state === "unavailable" || b.state === "unavailable";

  // Disk weight decides only the disk comparison: dependency and install gaps
  // are stated per metric, never attributed to the disk-lighter package.
  const delta =
    recA && recB
      ? {
          lighter: recA.diskBytes <= recB.diskBytes ? recA.pkg : recB.pkg,
          ratio:
            Math.min(recA.diskBytes, recB.diskBytes) > 0
              ? (
                  Math.max(recA.diskBytes, recB.diskBytes) /
                  Math.min(recA.diskBytes, recB.diskBytes)
                ).toFixed(1)
              : null,
          diskBytes: Math.abs(recA.diskBytes - recB.diskBytes),
          deps: Math.abs(recA.depCount - recB.depCount),
          installMs: Math.abs(recA.installMs - recB.installMs),
        }
      : null;

  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-4 py-10">
      <div className="flex items-center justify-between font-mono text-xs">
        <Link href="/" className="text-amber-400 hover:underline">
          ← Back to BootTax
        </Link>
        <span className="text-zinc-500">HEAD-TO-HEAD RECEIPT COMPARISON</span>
      </div>

      {delta ? (
        <div className="rounded-md border border-amber-400/50 bg-zinc-900 p-4 text-center font-mono">
          <div className="text-xs uppercase tracking-widest text-amber-400">
            Clean-Room Delta
          </div>
          {delta.ratio ? (
            <div className="mt-1 text-lg font-bold text-zinc-50">
              {delta.lighter} is {delta.ratio}x lighter on disk (
              {formatBytes(delta.diskBytes)} saved)
            </div>
          ) : (
            <div className="mt-1 text-lg font-bold text-zinc-50">
              {delta.lighter} is lighter on disk (
              {formatBytes(delta.diskBytes)} saved)
            </div>
          )}
          <div className="mt-1 text-xs text-zinc-400">
            {delta.deps} dependency gap · {formatDuration(delta.installMs)}{" "}
            install gap between the two receipts
          </div>
        </div>
      ) : unavailable ? (
        <div
          role="alert"
          className="rounded-md border border-amber-500/40 bg-zinc-900 p-4 font-mono text-xs text-amber-200"
        >
          The receipt store is temporarily unavailable, so this comparison is
          incomplete. Reload in a moment — no profiling was run.
        </div>
      ) : (
        <div className="rounded-md border border-zinc-800 bg-zinc-900 p-4 font-mono text-xs text-zinc-400">
          One or both packages have not been profiled yet. Profile both on the{" "}
          <Link href="/" className="text-amber-400 underline">
            home page
          </Link>{" "}
          to unlock instant head-to-head comparison.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          {recA ? (
            <ThermalReceipt receipt={recA} compact />
          ) : (
            <div className="rounded border border-zinc-800 p-6 font-mono text-sm text-zinc-400">
              <code className="break-all">{pkgA}</code>
              <p className="mt-2 text-xs">{absentLabel(a.state)}</p>
            </div>
          )}
        </div>
        <div>
          {recB ? (
            <ThermalReceipt receipt={recB} compact />
          ) : (
            <div className="rounded border border-zinc-800 p-6 font-mono text-sm text-zinc-400">
              <code className="break-all">{pkgB}</code>
              <p className="mt-2 text-xs">{absentLabel(b.state)}</p>
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
