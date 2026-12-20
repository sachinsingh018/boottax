import Link from "next/link";
import { notFound } from "next/navigation";
import { ThermalReceipt } from "@/components/ThermalReceipt";
import {
  compareMeasured,
  describeDepDelta,
  describeTimeDelta,
  toCompactEvidence,
} from "@/lib/decision";
import { formatBytes, formatDuration } from "@/lib/format";
import { getLatestCachedReceipt } from "@/lib/redis";
import type { Receipt } from "@/lib/types";
import { validatePackageSpec } from "@/lib/validate";

export const dynamic = "force-dynamic";

interface CompareProps {
  params: Promise<{ slug: string[] }>;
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

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export default async function ComparePage({ params }: CompareProps) {
  // Vercel may leave %40/%2F percent-encoded in dynamic path segments.
  const { slug: rawSlug } = await params;
  const segments = rawSlug.map(decodeSegment);
  const vsIndex = segments.findIndex((s) => s.toLowerCase() === "vs");
  if (vsIndex <= 0 || vsIndex >= segments.length - 1) {
    notFound();
  }
  const pkgA = segments.slice(0, vsIndex).join("/");
  const pkgB = segments.slice(vsIndex + 1).join("/");
  if (!pkgA || !pkgB) {
    notFound();
  }

  const [a, b] = await Promise.all([lookup(pkgA), lookup(pkgB)]);

  const recA = a.state === "found" ? a.receipt : null;
  const recB = b.state === "found" ? b.receipt : null;
  const unavailable = a.state === "unavailable" || b.state === "unavailable";

  const aEvidence = recA ? toCompactEvidence(recA) : null;
  const bEvidence = recB ? toCompactEvidence(recB) : null;
  const comparison =
    aEvidence?.ok && bEvidence?.ok
      ? compareMeasured(aEvidence.value, bEvidence.value)
      : null;
  const onePartial = Boolean(
    (recA && recA.status !== "MEASURED") ||
      (recB && recB.status !== "MEASURED")
  );
  const uncomparableStored = Boolean(
    recA && recB && !onePartial && !comparison?.ok
  );

  let summary: string | null = null;
  let detail: string | null = null;
  if (comparison?.ok) {
    const recAE = comparison.base;
    const recBE = comparison.candidate;
    if (comparison.savedBytes === 0) {
      summary = `${recAE.pkg} and ${recBE.pkg} are tied on installed disk size (${formatBytes(recAE.diskBytes)} each).`;
    } else if (comparison.savedBytes > 0) {
      const pct = comparison.savedPct;
      summary = `${recBE.pkg}@${recBE.resolvedVersion} is ${formatBytes(comparison.savedBytes)} smaller on disk than ${recAE.pkg}@${recAE.resolvedVersion} (${pct > 0 && pct < 0.05 ? "<0.1" : pct.toFixed(1)}%).`;
    } else {
      const pct = Math.abs(comparison.savedPct);
      summary = `${recBE.pkg}@${recBE.resolvedVersion} is ${formatBytes(Math.abs(comparison.savedBytes))} larger on disk than ${recAE.pkg}@${recAE.resolvedVersion} (${pct > 0 && pct < 0.05 ? "<0.1" : pct.toFixed(1)}% larger than baseline); ${recAE.pkg} is already smaller, so there is no savings to claim.`;
    }
    const dep = describeDepDelta(comparison.depDelta);
    const depDetail =
      dep.direction === "fewer"
        ? `${recBE.pkg} has ${dep.text} than ${recAE.pkg}`
        : dep.direction === "more"
          ? `${recBE.pkg} has ${dep.text} than ${recAE.pkg}`
          : dep.text;
    const time = describeTimeDelta(comparison.installDeltaMs);
    const timeDetail =
      time.direction === "faster"
        ? `${recBE.pkg} installed ${formatDuration(Math.abs(comparison.installDeltaMs ?? 0))} faster than ${recAE.pkg}`
        : time.direction === "slower"
          ? `${recBE.pkg} installed ${formatDuration(comparison.installDeltaMs ?? 0)} slower than ${recAE.pkg}`
          : time.direction === "same"
            ? "Same cold install time"
            : "Cold install time unavailable on one side";
    detail = `${depDetail} · ${timeDetail}. Separate clean-room runs; time is one observation.`;
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-4 py-10">
      <div className="flex items-center justify-between font-mono text-xs">
        <Link href="/" className="text-amber-400 hover:underline">
          ← Back to BootTax
        </Link>
        <span className="text-zinc-400">
          COMPARE LATEST · NPM 24H CACHE
        </span>
      </div>

      <h1 className="break-words font-mono text-xl font-bold tracking-tight text-zinc-50 sm:text-2xl">
        Compare {pkgA} vs {pkgB}
      </h1>

      {comparison?.ok ? (
        <div className="rounded-md border border-amber-400/50 bg-zinc-900 p-4 text-center font-mono">
          <div className="text-xs uppercase tracking-widest text-amber-400">
            Named absolute differences
          </div>
          <div className="mt-1 text-base font-bold leading-snug text-zinc-50">
            {summary}
          </div>
          <div className="mt-1 text-xs leading-relaxed text-zinc-300">
            {detail}
          </div>
          <div className="mt-2 text-[11px] text-zinc-400">
            This route reads the latest cached npm receipts; it never boots a VM
            and is not proof for pinned or historical receipts.
          </div>
        </div>
      ) : onePartial ? (
        <div
          role="alert"
          className="rounded-md border border-amber-500/40 bg-zinc-900 p-4 font-mono text-xs leading-relaxed text-amber-100"
        >
          One side is a partial estimate (timeout), so no winner, savings claim
          or disk delta is shown. Re-profile that package after the timeout for
          a measured comparison.
        </div>
      ) : uncomparableStored ? (
        <div
          role="alert"
          className="rounded-md border border-amber-500/40 bg-zinc-900 p-4 font-mono text-xs leading-relaxed text-amber-100"
        >
          Both receipts are present, but their stored evidence cannot be compared
          exactly (invalid or conflicting fields). Re-profile one side for a
          clean comparison; no winner or savings claim is shown.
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
        <div className="rounded-md border border-zinc-800 bg-zinc-900 p-4 font-mono text-xs leading-relaxed text-zinc-300">
          One or both packages have not been profiled yet. Open the{" "}
          <Link href="/#profiler" className="text-amber-400 underline">
            Profiler
          </Link>{" "}
          to measure a missing package — nothing runs from this page read.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          {recA ? (
            <ThermalReceipt receipt={recA} compact hideCompareLink />
          ) : (
            <div className="rounded border border-zinc-800 p-6 font-mono text-sm text-zinc-300">
              <code className="break-all">{pkgA}</code>
              <p className="mt-2 text-xs">{absentLabel(a.state)}</p>
              {a.state !== "invalid" && (
                <Link
                  href="/#profiler"
                  className="mt-3 inline-flex min-h-9 items-center text-xs text-amber-300 underline decoration-amber-400/60 underline-offset-2 hover:text-amber-200"
                >
                  Profile {pkgA} on the Profiler
                </Link>
              )}
            </div>
          )}
        </div>
        <div>
          {recB ? (
            <ThermalReceipt receipt={recB} compact hideCompareLink />
          ) : (
            <div className="rounded border border-zinc-800 p-6 font-mono text-sm text-zinc-300">
              <code className="break-all">{pkgB}</code>
              <p className="mt-2 text-xs">{absentLabel(b.state)}</p>
              {b.state !== "invalid" && (
                <Link
                  href="/#profiler"
                  className="mt-3 inline-flex min-h-9 items-center text-xs text-amber-300 underline decoration-amber-400/60 underline-offset-2 hover:text-amber-200"
                >
                  Profile {pkgB} on the Profiler
                </Link>
              )}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
