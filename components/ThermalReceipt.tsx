"use client";

import { InstallNetwork } from "@/components/InstallNetwork";
import { VersionCompare } from "@/components/VersionCompare";
import { PackageActions } from "@/components/PackageActions";
import { LighterSection } from "@/components/LighterSection";
import { RuntimeTaxPanel } from "@/components/RuntimeTaxPanel";
import { getRuntimeProfile } from "@/lib/runtime-allowlist";

import Link from "next/link";
import { useCallback, useId, useEffect, useRef, useState } from "react";
import {
  encodePkgForBadgePath,
  formatBytes,
  formatDepCount,
  formatDuration,
  getVerdictLabel,
  getVerdictReason,
} from "@/lib/format";
import { getCuratedAlternative } from "@/lib/alternatives";
import {
  buildReceiptDiskBreakdown,
  buildReceiptReport,
  buildReceiptReportFilename,
} from "@/lib/receipt-report";
import type { Receipt, VerdictTier } from "@/lib/types";
import { validatePackageSpec } from "@/lib/validate";

export type ReceiptProvenance =
  | "sample"
  | "saved"
  | "retrieved"
  | "shared"
  | "measured"
  | "partial"
  | "previous";

interface ThermalReceiptProps {
  receipt: Receipt;
  /** Denser paper for side-by-side layouts (compare view, narrow columns). */
  compact?: boolean;
  provenance?: ReceiptProvenance;
  /** Retrieval elapsed time for cache/shared results (event elapsedMs). */
  retrievalMs?: number | null;
  /** Trigger the one-time paper reveal and ink stamp for an actual new result. */
  animate?: boolean;
  /** Slot immediately below the summary for advice/optimization actions (Packet D/E). */
  feature?: "optimize" | "alternatives" | "hooks" | "runtime";
  reopenAdvice?: boolean;
  afterSummary?: React.ReactNode;
  /** Render the same-package optimizer section on standalone/permalink receipts. */
  enableOptimizer?: boolean;
  /** Whether PyPI candidate profiling is enabled for capability measurement. */
  enablePypi?: boolean;
  /** Server feature flag for experimental Runtime Tax / MCP Context Tax. */
  enableRuntime?: boolean;
  /** Hide the compare alternative footer link (e.g. when already on compare page). */
  hideCompareLink?: boolean;
  /** Callback fired after reopenAdvice programmatically opens the advice accordion. */
  onAdviceOpened?: () => void;
}

type CopyKind = "permalink" | "badge";

const VERDICT_STAMP_CLASSES: Record<VerdictTier, string> = {
  FEATHERWEIGHT: "border-emerald-700 text-emerald-800",
  MODERATE: "border-sky-700 text-sky-800",
  HEAVYWEIGHT: "border-amber-700 text-amber-800",
  CHONKY: "border-orange-700 text-orange-800",
  EXTREME: "border-red-700 text-red-800",
};

const STAMP_BASE =
  "inline-block -rotate-1 rounded-sm border-2 px-3 py-1 font-extrabold uppercase tracking-widest";

const COPY_RESET_MS = 2000;

/** Sawtooth tear geometry for the bottom paper edge (viewBox units). */
const TEETH = 30;
const TEAR_WIDTH = 240;
const TEAR_HEIGHT = 10;

function buildTearPath(): string {
  const step = TEAR_WIDTH / TEETH;
  let d = `M0 0H${TEAR_WIDTH}`;
  for (let i = 0; i <= TEETH; i += 1) {
    const x = Number((TEAR_WIDTH - i * step).toFixed(2));
    const y = i % 2 === 0 ? 2 : TEAR_HEIGHT;
    d += `L${x} ${y}`;
  }
  return `${d}Z`;
}

const TEAR_PATH = buildTearPath();

async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Clipboard API unavailable or denied (insecure origin, permissions) — use selection copy.
  }

  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.readOnly = true;
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(area);
    return copied;
  } catch {
    return false;
  }
}

function formatSharePct(sharePct: number): string {
  if (sharePct > 0 && sharePct < 0.01) return "<0.01";
  if (sharePct > 0 && sharePct < 0.1) return sharePct.toFixed(2);
  return sharePct.toFixed(1);
}

export function ThermalReceipt({
  receipt,
  compact = false,
  provenance = "saved",
  retrievalMs = null,
  animate = false,
  feature: guidedFeature,
  reopenAdvice,
  afterSummary,
  enableOptimizer = false,
  enablePypi = false,
  enableRuntime = false,
  hideCompareLink = false,
  onAdviceOpened,
}: ThermalReceiptProps) {
  const group = useId();
  const canOptimize = enableOptimizer && receipt.ecosystem === "npm" && receipt.status === "MEASURED";
  const [linkedFeature, setLinkedFeature] = useState<ThermalReceiptProps["feature"]>();
  useEffect(() => {
    if (!window.location.pathname.startsWith("/r/")) return;
    const hash = window.location.hash;
    if (hash === "#hooks") setLinkedFeature("hooks");
    if (hash === "#runtime" && enableRuntime) setLinkedFeature("runtime");
    if (hash === "#optimize" && canOptimize) setLinkedFeature("optimize");
  }, [receipt.id, enableRuntime, canOptimize]);
  const feature = guidedFeature ?? linkedFeature;
  const paper = useRef<HTMLElement>(null);
  const adviceDetailsRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!feature) return;
    const row = feature === "runtime" || feature === "hooks"
      ? paper.current?.querySelector<HTMLDetailsElement>('[data-feature="' + feature + '"]')
      : adviceDetailsRef.current;
    if (!row) return;
    row.open = true;
    const frame = requestAnimationFrame(() => {
      row.querySelector("summary")?.focus({ preventScroll: true });
      row.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [feature, receipt.id]);
  const [runtime, setRuntime] = useState<{ id: string; label: string } | null>(null);

  useEffect(() => {
    if (reopenAdvice && adviceDetailsRef.current) {
      adviceDetailsRef.current.open = true;
      onAdviceOpened?.();
    }
  }, [reopenAdvice, onAdviceOpened]);
  useEffect(() => {
    let restore: (() => void)[] = [];
    function expand() {
      if (restore.length) return;
      paper.current?.querySelectorAll("details").forEach(row => {
        const { open, name } = row;
        row.removeAttribute("name");
        row.open = true;
        restore.push(() => {
          row.open = open;
          if (name) row.name = name;
        });
      });
    }
    function reset() { restore.splice(0).forEach(fn => fn()); }
    window.addEventListener("beforeprint", expand);
    window.addEventListener("afterprint", reset);
    return () => {
      window.removeEventListener("beforeprint", expand);
      window.removeEventListener("afterprint", reset);
    };
  }, []);
  const [copied, setCopied] = useState<CopyKind | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [exportStatus, setExportStatus] = useState<"idle" | "done" | "failed">(
    "idle"
  );
  const [origin, setOrigin] = useState(() =>
    (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "")
  );
  const resetTimer = useRef<number | undefined>(undefined);
  const exportTimer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(resetTimer.current);
      window.clearTimeout(exportTimer.current);
    },
    []
  );

  // Keep the first client render identical to SSR, then use the live origin
  // for copy/permalink actions (avoids hydration text mismatches).
  useEffect(() => {
    if (window.location?.origin) setOrigin(window.location.origin);
  }, []);

  const copy = useCallback(async (kind: CopyKind, value: string) => {
    window.clearTimeout(resetTimer.current);
    const ok = await copyText(value);
    setCopied(ok ? kind : null);
    setCopyFailed(!ok);
    resetTimer.current = window.setTimeout(() => {
      setCopied(null);
      setCopyFailed(false);
    }, COPY_RESET_MS);
  }, []);

  const downloadReceiptJson = useCallback(() => {
    window.clearTimeout(exportTimer.current);
    try {
      const report = buildReceiptReport(receipt, { origin, provenance });
      const blob = new Blob([`${JSON.stringify(report, null, 2)}\n`], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = buildReceiptReportFilename(
        receipt.pkg,
        receipt.resolvedVersion
      );
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportStatus("done");
    } catch {
      setExportStatus("failed");
    }
    exportTimer.current = window.setTimeout(
      () => setExportStatus("idle"),
      COPY_RESET_MS
    );
  }, [origin, provenance, receipt]);

  const permalink = `${origin}/r/${receipt.id}`;
  const badgeMarkdown = `[![BootTax](${origin}/api/badge/${receipt.ecosystem}/${encodePkgForBadgePath(receipt.pkg)})](${permalink})`;
  const alternative = getCuratedAlternative(receipt.ecosystem, receipt.pkg);
  const validatedRequest = validatePackageSpec(
    receipt.requestedSpec,
    receipt.ecosystem
  );
  const requestedLatest =
    validatedRequest.ok &&
    validatedRequest.version === "latest" &&
    validatedRequest.pkg === receipt.pkg;
  // The existing /compare route is a latest-only npm cache view; never present
  // it as proof for a pinned, historical or PyPI receipt.
  const compareHref =
    alternative && receipt.ecosystem === "npm" && requestedLatest
      ? `/compare/${encodeURIComponent(receipt.pkg)}/vs/${encodeURIComponent(alternative.partnerPkg)}`
      : null;

  const isPartial = receipt.status !== "MEASURED" || provenance === "partial";
  const diskBreakdown = buildReceiptDiskBreakdown(receipt);
  const installHooks = Array.isArray(receipt.installHooks)
    ? receipt.installHooks
    : [];
  const hookCount = installHooks.length;
  const hooksAtCap = hookCount >= 25;
  const metadataOnlyScript = receipt.hasInstallScripts && hookCount === 0;
  const caBundles = Array.isArray(receipt.caBundles) ? receipt.caBundles : [];
  const caBundleCount = caBundles.length;
  const hookEndpoints = (receipt.hookNetwork?.hooks ?? []).flatMap((h) => h.endpoints ?? []);
  const egressHosts = Array.isArray(receipt.egressHosts) ? receipt.egressHosts : [];
  const observedNetworkTargets = Array.from(new Set([...hookEndpoints, ...egressHosts]));
  const heaviestDeps = Array.isArray(receipt.topHeavyDeps)
    ? receipt.topHeavyDeps.slice(0, 5)
    : [];
  const measurementDate = receipt.createdAt.slice(0, 10);
  const versionJoin = receipt.ecosystem === "pypi" ? "==" : "@";
  const pkgSegments = receipt.pkg.split("/");

  const provenanceLabel = isPartial
    ? "Partial estimate"
    : provenance === "sample"
      ? "Sample measurement"
      : provenance === "previous"
        ? "Previous measurement"
        : provenance === "measured"
          ? "Just measured"
          : provenance === "shared"
            ? "Retrieved from shared run"
            : provenance === "retrieved"
              ? "Retrieved from cache"
              : "Saved measurement";
  const provenanceClass = isPartial
    ? "border-red-700/50 bg-red-50 text-red-900"
    : provenance === "measured"
      ? "border-emerald-700/50 bg-emerald-50 text-emerald-900"
      : provenance === "sample"
        ? "border-zinc-500/60 bg-white text-zinc-700"
        : "border-zinc-500/60 bg-zinc-100 text-zinc-700";
  const retrievalNote =
    !isPartial &&
    (provenance === "retrieved" || provenance === "shared") &&
    typeof retrievalMs === "number" &&
    Number.isFinite(retrievalMs) &&
    retrievalMs >= 0
      ? ` · ${formatDuration(retrievalMs)} retrieval`
      : "";

  const validHeavyDeps = heaviestDeps.filter(
    (dep) =>
      dep &&
      typeof dep.name === "string" &&
      dep.name.length > 0 &&
      Number.isFinite(dep.bytes) &&
      dep.bytes > 0 &&
      Number.isFinite(dep.sharePct) &&
      dep.sharePct >= 0 &&
      dep.sharePct <= 100
  );
  const insightDep =
    !isPartial && validHeavyDeps.length > 0
      ? validHeavyDeps.reduce((largest, dep) =>
          dep.bytes > largest.bytes ? dep : largest
        )
      : null;
  const insightIsSelf =
    insightDep !== null &&
    (insightDep.name === receipt.pkg ||
      insightDep.name.toLowerCase() === receipt.pkg.toLowerCase());
  const insightPct =
    insightDep !== null
      ? formatSharePct(
          Math.min(100, Math.max(0, insightDep.sharePct))
        )
      : "";

  const hookSummary = isPartial
    ? hookCount > 0
      ? `${hooksAtCap ? "25 shown" : hookCount} recorded hook declaration${hookCount === 1 ? "" : "s"}; partial estimate.`
      : metadataOnlyScript
        ? "Metadata flags an install script; partial estimate."
        : "Install hooks were not measured on this partial estimate."
    : hookCount > 0
      ? `${hooksAtCap ? "25 shown" : hookCount} recorded install hook${hookCount === 1 ? "" : "s"} detected as declarations in the installed tree.`
      : metadataOnlyScript
        ? "Metadata flags an install script; no hook commands were captured."
        : "No install hooks recorded for this measured tree.";

  return (
    <article ref={paper}
      aria-label={`BootTax receipt for ${receipt.pkg}${versionJoin}${receipt.resolvedVersion}`}
      className={`paper-texture mx-auto w-full bg-[#FAF8F2] font-mono text-[#18181B] shadow-[0_18px_40px_-18px_rgba(0,0,0,0.65)] ${
        compact ? "max-w-sm text-[11px]" : "max-w-[480px] text-xs sm:text-sm"
      } ${animate ? "paper-reveal" : ""}`}
    >
      <div className={compact ? "px-4 py-4" : "px-3 py-3 min-[370px]:px-4 min-[370px]:py-3.5 sm:px-7 sm:py-6"}>
        {/* 1. Header: provenance, package + version */}
        <header className="flex flex-col gap-1.5 sm:gap-2">
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-600">
            BOOTTAX // <span className="hidden min-[370px]:inline">CLEAN-ROOM </span>INSTALL RECEIPT
          </p>
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-[10px] uppercase min-[370px]:gap-x-2 min-[370px]:text-[11px] min-[370px]:tracking-wider text-zinc-700">
            <span
              className={`rounded-sm border px-1.5 py-0.5 font-bold ${provenanceClass}`}
            >
              {provenanceLabel}
              {retrievalNote}
            </span>
            <span className="rounded-sm border border-zinc-500 px-1.5 py-0.5 font-bold text-[#18181B]">
              {receipt.ecosystem.toUpperCase()}
            </span>
            <span>
              <span className="hidden sm:inline">Measured </span>
              <time
                dateTime={receipt.createdAt}
                aria-label={`Measured ${measurementDate} UTC`}
              >
                {measurementDate} UTC
              </time>
            </span>
          </div>
          {receipt.sandboxEnv && (
            <p className="text-[10px] text-zinc-600">
              {receipt.sandboxEnv.os} {receipt.sandboxEnv.arch} · {receipt.sandboxEnv.runtime} · {receipt.sandboxEnv.installer}
            </p>
          )}
          <h2
            className={`break-words font-extrabold leading-tight ${
              compact ? "text-base" : "text-base min-[370px]:text-lg sm:text-xl"
            }`}
          >
            {pkgSegments.map((segment, index) => (
              <span key={`${segment}-${index}`}>
                {segment}
                {index < pkgSegments.length - 1 ? (
                  <>
                    /<wbr />
                  </>
                ) : null}
              </span>
            ))}
            <span className="whitespace-nowrap">
              {versionJoin}
              {receipt.resolvedVersion}
            </span>
          </h2>
        </header>

        <div className="my-3 border-t border-dashed border-zinc-400 sm:my-4" />

        {/* 2. Installed size: primary metric, visible early on small screens */}
        <section
          aria-label="Installed size"
          className="mb-4 border-b border-zinc-300 pb-3.5"
        >
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">
              Installed size
            </div>
            <div
              className={`mt-1 font-extrabold leading-none tracking-tight tabular-nums text-[#18181B] ${
                compact
                  ? "text-[1.9rem]"
                  : "text-[2.25rem] sm:text-[2.6rem]"
              }`}
            >
              {formatBytes(receipt.diskBytes)}
            </div>
            <div className="mt-1.5 text-[10px] uppercase tracking-wide text-zinc-600">
              {typeof receipt.fileCount === "number" &&
              Number.isFinite(receipt.fileCount)
                ? `${receipt.fileCount.toLocaleString("en-US")} files · unpacked on disk`
                : "unpacked on disk"}
              {isPartial ? " · partial estimate" : ""}
            </div>
            {!compact && (
              <details className="mt-1 text-[11px] leading-relaxed text-zinc-700">
                <summary className="cursor-pointer py-2 font-bold underline underline-offset-4">What counts toward this size?</summary>
                <p>{isPartial ? "Registry estimate only. The full installed tree was not measured."
                  : receipt.ecosystem === "npm"
                    ? "The entire node_modules tree, including nested dependencies and files left by scripts. Excludes the npm cache and files written elsewhere."
                    : "Files in the virtual environment’s site-packages, including dependencies and any tooling there. Excludes symlinks, the interpreter and download cache."}</p>
                <Link href="/methodology" className="inline-flex min-h-11 items-center font-bold underline">Read the measurement guide ↗</Link>
              </details>
            )}
            {!compact && (
              <details className="mt-1 text-[11px] leading-relaxed text-zinc-700">
                <summary className="cursor-pointer py-2 font-bold underline underline-offset-4">Disk breakdown</summary>
                <div className="border-t border-dotted border-zinc-300 pt-2">
                  <dl className="grid gap-1">
                    <div>
                      <dt className="inline font-bold text-zinc-800">Installed size (apparent bytes): </dt>
                      <dd className="inline tabular-nums">
                        {diskBreakdown.primaryApparentBytes !== null
                          ? `${formatBytes(diskBreakdown.primaryApparentBytes)} (${diskBreakdown.primaryApparentBytes.toLocaleString("en-US")} bytes)`
                          : "Unavailable"}
                      </dd>
                    </div>
                    <div>
                      <dt className="inline font-bold text-zinc-800">Allocated bytes: </dt>
                      <dd className="inline tabular-nums">
                        {diskBreakdown.allocatedBytes !== null
                          ? `${formatBytes(diskBreakdown.allocatedBytes)} (${diskBreakdown.allocatedBytes.toLocaleString("en-US")} bytes · ${diskBreakdown.allocationMethod ?? "method unknown"} · ${diskBreakdown.allocationUnitBytes === 1 ? "1-byte units" : diskBreakdown.allocationUnitBytes === 512 ? "512-byte block units" : "units unknown"})`
                          : "Unavailable on this receipt — no estimate fabricated"}
                      </dd>
                    </div>
                    {diskBreakdown.npmCache && (
                      <div>
                        <dt className="inline font-bold text-zinc-800">Fresh npm cache (this VM only): </dt>
                        <dd className="inline tabular-nums">
                          apparent{" "}
                          {diskBreakdown.npmCache.apparentBytes !== null
                            ? formatBytes(diskBreakdown.npmCache.apparentBytes)
                            : "unavailable"}
                          {" · "}allocated{" "}
                          {diskBreakdown.npmCache.allocatedBytes !== null
                            ? formatBytes(diskBreakdown.npmCache.allocatedBytes)
                            : "unavailable"}
                          . Separate from installed size; not permanent local consumption.
                        </dd>
                      </div>
                    )}
                    {diskBreakdown.python && (
                      <div>
                        <dt className="inline font-bold text-zinc-800">Python install: </dt>
                        <dd className="inline">
                          {diskBreakdown.python.cacheDisabled
                            ? "Cache-disabled run (no measured persistent cache saving)."
                            : "Cache setting not recorded."}{" "}
                          {diskBreakdown.python.hardlinksCountedOnce
                            ? "Allocated bytes count hardlinked files once."
                            : ""}
                        </dd>
                      </div>
                    )}
                    {receipt.fileTypeBreakdown && (
                      <div>
                        <dt className="inline font-bold text-zinc-800">File types: </dt>
                        <dd className="inline tabular-nums">
                          Runtime {formatBytes(receipt.fileTypeBreakdown.runtimeBytes)} · Source &amp; tests {formatBytes(receipt.fileTypeBreakdown.sourceAndTestsBytes)} · Types {formatBytes(receipt.fileTypeBreakdown.typesBytes)} · Other {formatBytes(receipt.fileTypeBreakdown.otherBytes)}
                        </dd>
                      </div>
                    )}
                  </dl>
                  {diskBreakdown.notes.length > 0 && (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[10px] text-zinc-600">
                      {diskBreakdown.notes.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-600">
                    Apparent bytes sum file sizes; allocated bytes reflect filesystem block allocation. Measurements are single clean-room runs and exclude the VM image, tooling outside the measured tree and temporary peak disk usage. Timing varies between runs.
                  </p>
                  <Link href="/methodology#disk" className="inline-flex min-h-11 items-center font-bold underline">Disk accounting guide ↗</Link>
                </div>
              </details>
            )}
          </div>
        </section>

        {/* 3. Stamps and plain reason */}
        <section className="flex flex-col gap-2 sm:gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {isPartial ? (
              <span
                className={`${STAMP_BASE} ${animate ? "ink-stamp" : ""} border-red-700 bg-red-50 text-sm text-red-800`}
              >
                PARTIAL ESTIMATE
              </span>
            ) : (
              <span
                className={`${STAMP_BASE} ${animate ? "ink-stamp" : ""} ${
                  VERDICT_STAMP_CLASSES[receipt.verdict]
                } ${compact ? "text-xs" : "text-sm"}`}
              >
                {getVerdictLabel(receipt.verdict)}
              </span>
            )}

            {hookCount > 0 ? (
              <span
                className={`${STAMP_BASE} ${animate ? "ink-stamp" : ""} border-rose-700 text-rose-700 ${
                  compact ? "text-[10px]" : "text-xs"
                }`}
              >
                ⚠ {hooksAtCap ? "25 shown" : `${hookCount} hook${hookCount === 1 ? "" : "s"}`}
              </span>
            ) : metadataOnlyScript ? (
              <span
                className={`${STAMP_BASE} ${animate ? "ink-stamp" : ""} border-amber-700 text-amber-800 ${
                  compact ? "text-[10px]" : "text-xs"
                }`}
              >
                Metadata flags an install script
              </span>
            ) : !isPartial ? (
              <span className="hidden sm:inline-block">
                <span
                  className={`${STAMP_BASE} ${animate ? "ink-stamp" : ""} border-emerald-700/70 text-emerald-800 ${
                    compact ? "text-[10px]" : "text-xs"
                  }`}
                >
                  No install hooks recorded
                </span>
              </span>
            ) : null}
          </div>

          {isPartial ? (
            <div className="border border-red-600/70 bg-red-50 px-3 py-2 text-[11px] leading-relaxed text-red-900">
              <p className="font-bold uppercase tracking-wider">
                Partial estimate — not a full measured receipt
              </p>
              <p className="mt-1">
                {receipt.fallbackReason ||
                  "The clean-room install exceeded the sandbox ceiling before a full tree measurement completed."}
              </p>
              <p className="mt-1 text-red-800/90">
                No winner, clean bill of health or optimization claim is made
                from this receipt.
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-start gap-x-2 gap-y-1 text-[11px] leading-relaxed text-zinc-700">
              <p className="min-w-0 flex-1 basis-64">
                <span className="font-bold uppercase tracking-wider text-[#18181B]">
                  Rating driver:
                </span>{" "}
                {getVerdictReason(
                  receipt.diskBytes,
                  receipt.depCount,
                  receipt.status
                )}
              </p>
              <details className="group w-full max-w-full sm:w-auto">
                <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded border border-zinc-400 bg-white/70 px-2.5 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-zinc-800 transition hover:border-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
                  How ratings work
                </summary>
                <ul className="mt-2 w-full max-w-full space-y-1 rounded border border-zinc-400 bg-white p-2.5 text-[10px] leading-snug text-zinc-800 shadow-sm">
                  <li>
                    <strong>Featherweight:</strong> under 2 MB and fewer than 5
                    deps
                  </li>
                  <li>
                    <strong>Moderate:</strong> 2 MB+ disk or 5+ deps
                  </li>
                  <li>
                    <strong>Heavyweight:</strong> 10 MB+ disk or 25+ deps
                  </li>
                  <li>
                    <strong>Chonky:</strong> 35 MB+ disk or 80+ deps
                  </li>
                  <li>
                    <strong>Extreme:</strong> 100 MB+ disk or 250+ deps
                  </li>
                  <li className="pt-1 text-zinc-600">
                    Timed-out runs are partial estimates, never measured
                    winners.
                  </li>
                </ul>
              </details>
            </div>
          )}
        </section>

        {/* 4. Secondary metrics: dependencies, cold install, hooks */}
        <section
          aria-label="Key metrics"
          className="mt-4 border-y border-zinc-300 py-3.5 sm:mt-5 sm:py-4"
        >
          <div className="grid min-w-0 grid-cols-2 gap-3">
            <div className="min-w-0 border-l border-zinc-300 pl-3">
              <div className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">
                Dependencies
              </div>
              <div
                className={`mt-1 break-words font-extrabold leading-tight ${
                  compact ? "text-sm" : "text-base"
                }`}
              >
                {formatDepCount(receipt.depCount, receipt.status)}
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-wide text-zinc-600">
                {isPartial ? "registry baseline" : "transitive tree"}
              </div>
            </div>
            <div className="min-w-0 border-l border-zinc-300 pl-3">
              <div className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">
                Cold install
              </div>
              <div
                className={`mt-1 break-words font-extrabold leading-tight ${
                  compact ? "text-sm" : "text-base"
                }`}
              >
                {formatDuration(receipt.installMs)}
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-wide text-zinc-600">
                {isPartial
                  ? "ceiling reached"
                  : receipt.importMs !== null
                    ? `1 run · import ${formatDuration(receipt.importMs)}`
                    : "one clean-room run"}
              </div>
            </div>
          </div>
          {(isPartial || hookCount > 0 || metadataOnlyScript) && (
            <p className="mt-3 border-t border-dotted border-zinc-300 pt-2 text-[11px] leading-relaxed text-zinc-700">
              {hookSummary}
            </p>
          )}
          {!isPartial && (observedNetworkTargets.length > 0 || receipt.hookNetwork) && (
            <p className="mt-2 border-t border-dotted border-zinc-300 pt-2 text-[11px] leading-relaxed text-zinc-700">
              <span className="font-bold uppercase tracking-wider text-[#18181B]">
                Install network:
              </span>{" "}
              {observedNetworkTargets.length > 0 ? (
                <>
                  {observedNetworkTargets.length} target
                  {observedNetworkTargets.length === 1 ? "" : "s"} observed (
                  <code className="break-all">{observedNetworkTargets[0]}</code>
                  {observedNetworkTargets.length > 1 ? "…" : ""}).
                </>
              ) : (
                "No hook TCP connections observed."
              )}
            </p>
          )}
          {!isPartial && caBundleCount > 0 && (
            <p className="mt-2 border-t border-dotted border-zinc-300 pt-2 text-[11px] leading-relaxed text-amber-950">
              <span className="font-bold uppercase tracking-wider">
                Bundled CA trust store{caBundleCount === 1 ? "" : "s"}:
              </span>{" "}
              {caBundleCount === 1 ? (
                <code className="break-all">{caBundles[0]}</code>
              ) : (
                <>
                  {caBundleCount} on disk (<code className="break-all">{caBundles[0]}</code>…)
                </>
              )}
            </p>
          )}
        </section>

        {insightDep && (
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-700">
            <span className="font-bold text-[#18181B]">Largest package ·</span>{" "}
            {insightIsSelf
              ? `The package itself accounts for ${insightPct}% of this installation (${formatBytes(insightDep.bytes)}).`
              : `${insightDep.name} accounts for ${insightPct}% of this installation (${formatBytes(insightDep.bytes)}).`}
          </p>
        )}

        <div className="receipt-folds mt-3" key={receipt.id}>
          <details ref={adviceDetailsRef} name={group}>
            <summary className="receipt-action">
              <span>
                {canOptimize ? "Optimize this install" : "Find lighter alternatives"}
                {canOptimize && <span className="mt-0.5 block font-sans text-xs font-normal text-zinc-700">
                  Compare alternatives or test without optional dependencies.
                </span>}
              </span>
            </summary>
            <div className="fold-body">
        {afterSummary ? (
          <>{afterSummary}</>
        ) : provenance !== "previous" &&
          (!isPartial ||
            (enableOptimizer && receipt.ecosystem === "npm")) ? (
          <>
            <LighterSection
              preferOptimizer={feature === "optimize"}
              receipt={receipt}
              enableOptimizer={enableOptimizer}
              enablePypi={enablePypi}
            />
          </>
        ) : null}
            </div>
          </details>
        {enableRuntime &&
          !compact &&
          !isPartial &&
          provenance !== "previous" &&
          receipt.ecosystem === "npm" &&
          getRuntimeProfile(receipt.pkg) !== null && (
            <details name={group} data-feature="runtime">
              <summary>Runtime &amp; MCP tokens
                {runtime?.id === receipt.id && <small>{runtime.label}</small>}
              </summary>
              <div className="fold-body">
                <RuntimeTaxPanel receipt={receipt} enabled={enableRuntime} onSummary={setRuntime} />
              </div>
            </details>
          )}
          <details name={group}>
            <summary>Dependencies {heaviestDeps.length > 0 && <small>{heaviestDeps.length} largest</small>}</summary>
        {/* 4. Top-5 heaviest dependencies */}
        <section>
          <h3 className="text-[11px] font-bold uppercase tracking-widest">
            Top heaviest packages on disk
          </h3>
          {heaviestDeps.length === 0 ? (
            <p className="mt-2 text-[11px] text-zinc-600">
              No per-package disk breakdown was recorded for this receipt.
            </p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2.5">
              {heaviestDeps.map((dep, index) => (
                <li key={`${dep.name}-${index}`} className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 break-words text-[11px] font-semibold">
                      {dep.name}
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums text-zinc-700">
                      {formatBytes(dep.bytes)} ·{" "}
                      {Number.isFinite(dep.sharePct)
                        ? `${Math.max(0, Math.min(100, dep.sharePct)).toFixed(1)}%`
                        : "—"}
                    </span>
                  </div>
                  <div className="h-2 w-full bg-zinc-200">
                    <div
                      className="h-full bg-[#18181B]"
                      style={{
                        width: `${
                          Number.isFinite(dep.sharePct)
                            ? Math.max(4, Math.min(100, dep.sharePct))
                            : 4
                        }%`,
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
          </details>
          {(!isPartial && !compact || hookCount > 0 || caBundleCount > 0) && (
            <details name={group} data-feature="hooks">
              <summary>
                Install scripts &amp; network{" "}
                <small>
                  {receipt.hookNetwork?.hooks.some(h => h.endpoints.length)
                    ? "TCP observed"
                    : hookCount
                      ? hookCount + " detected"
                      : caBundleCount > 0
                        ? `${caBundleCount} CA store${caBundleCount === 1 ? "" : "s"}`
                        : "Network audit"}
                </small>
              </summary>
        {/* 5. Install hooks audit */}
        {hookCount > 0 && (
          <section className="mt-5">
            <h3 className="text-[11px] font-bold uppercase tracking-widest text-rose-800">
              Install hooks audit
            </h3>
            {hooksAtCap && (
              <p className="mt-1 text-[10px] uppercase tracking-wide text-zinc-600">
                25 shown — parser cap reached
              </p>
            )}
            <ul className="mt-2 flex flex-col gap-2">
              {installHooks.map((hook, index) => (
                <li
                  key={`${hook.pkg}-${hook.hook}-${index}`}
                  className="border border-rose-300 bg-rose-50/70 p-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="break-all text-[11px] font-semibold">
                      {hook.pkg}
                    </span>
                    <span className="rounded-sm bg-rose-700 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                      {hook.hook}
                    </span>
                  </div>
                  <code className="mt-1 block break-all text-[11px] text-zinc-700">
                    {hook.command}
                  </code>
                </li>
              ))}
            </ul>
          </section>
        )}

        {!isPartial && !compact && <InstallNetwork receipt={receipt} />}
        {caBundleCount > 0 && (
          <section className="mt-4">
            <h3 className="text-[11px] font-bold uppercase tracking-widest text-amber-950">
              Bundled CA trust stores
            </h3>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-700">
              Shipped its own certificate store on disk, separate from the OS trust store.
            </p>
            <ul className="mt-2 flex flex-col gap-1">
              {(receipt.caBundleEntries && receipt.caBundleEntries.length > 0
                ? receipt.caBundleEntries
                : caBundles.map((p) => ({ path: p, sha256: "" }))
              ).map((entry) => (
                <li key={entry.path} className="flex flex-wrap items-baseline justify-between gap-2 border border-amber-300 bg-amber-50/70 px-2 py-1">
                  <code className="break-all text-[11px] text-zinc-900">{entry.path}</code>
                  {entry.sha256 && (
                    <code title={entry.sha256} className="shrink-0 text-[10px] text-zinc-600">
                      sha256:{entry.sha256.slice(0, 12)}
                    </code>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
            </details>
          )}
          {!isPartial && provenance !== "previous" && <PackageActions item={receipt} group={group} />}
          {!isPartial && !compact && <VersionCompare key={receipt.id} receipt={receipt} group={group} />}
        </div>
        <div className="my-4 border-t border-dashed border-zinc-400" />

        {/* 7. Receipt ID, date and permalink lower in the paper */}
        <div className="flex flex-col gap-1 text-[11px] text-zinc-600">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              Receipt{" "}
              <strong className="font-semibold text-[#18181B]">
                #{receipt.id}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <span className="hidden sm:inline">Measured </span>
              <time
                dateTime={receipt.createdAt}
                aria-label={`Measured ${measurementDate} UTC`}
              >
                {measurementDate} UTC
              </time>
            </span>
          </div>
          {receipt.sandboxEnv && (
            <p className="text-[10px] text-zinc-600">
              {receipt.sandboxEnv.os} {receipt.sandboxEnv.arch} · {receipt.sandboxEnv.runtime} · {receipt.sandboxEnv.installer}
            </p>
          )}
          <Link
            href={`/r/${receipt.id}`}
            className="inline-flex min-h-11 items-center py-2 break-all text-zinc-700 underline decoration-zinc-400 underline-offset-2 hover:text-[#18181B]"
          >
            {permalink}
          </Link>
        </div>

        {/* 8. Interactive action bar */}
        <footer className="mt-4 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copy("permalink", permalink)}
              className="min-h-11 cursor-pointer rounded-sm border border-[#18181B] px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider transition hover:bg-[#18181B] hover:text-[#FAF8F2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
            >
              {copied === "permalink" ? "COPIED ✓" : "COPY PERMALINK"}
            </button>
            <button
              type="button"
              onClick={() => copy("badge", badgeMarkdown)}
              className="min-h-11 cursor-pointer rounded-sm border border-[#18181B] px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider transition hover:bg-[#18181B] hover:text-[#FAF8F2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
            >
              {copied === "badge" ? "BADGE COPIED ✓" : "COPY README BADGE"}
            </button>
            <a
              href={`/api/og/${receipt.id}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center rounded-sm border border-zinc-500 px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-700 transition hover:border-[#18181B] hover:text-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
            >
              PREVIEW SHARE IMAGE ↗
            </a>
            <button
              type="button"
              onClick={downloadReceiptJson}
              aria-label={`Download ${receipt.pkg} receipt as JSON`}
              className="inline-flex min-h-11 items-center rounded-sm border border-zinc-500 px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-700 transition hover:border-[#18181B] hover:text-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
            >
              {exportStatus === "done" ? "JSON DOWNLOADED ✓" : "EXPORT JSON"}
            </button>
            {!hideCompareLink && compareHref && !isPartial && (
              <Link
                href={compareHref}
                className="inline-flex min-h-11 items-center rounded-sm border border-[#18181B] px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider transition hover:bg-[#18181B] hover:text-[#FAF8F2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
              >
                {alternative?.partnerPkg
                  ? `Compare vs ${alternative.partnerPkg}`
                  : "Compare alternative"}
              </Link>
            )}
          </div>
          <p role="status" aria-live="polite" className="sr-only">
            {exportStatus === "done"
              ? "Receipt JSON downloaded."
              : exportStatus === "failed"
                ? "Receipt JSON download failed."
                : copyFailed
                  ? "Copy failed. Select the permalink or badge markdown manually."
                  : copied === "permalink"
                    ? "Permalink copied to clipboard."
                    : copied === "badge"
                      ? "README badge markdown copied to clipboard."
                      : ""}
          </p>
        </footer>
      </div>

      {/* 9. Jagged sawtooth paper tear edge */}
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox={`0 0 ${TEAR_WIDTH} ${TEAR_HEIGHT}`}
        preserveAspectRatio="none"
        className="block h-3 w-full"
      >
        <path d={TEAR_PATH} fill="#FAF8F2" />
      </svg>
    </article>
  );
}
