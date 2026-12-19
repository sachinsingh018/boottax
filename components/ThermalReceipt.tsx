"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  encodePkgForBadgePath,
  formatBytes,
  formatDepCount,
  formatDuration,
  getVerdictLabel,
  getVerdictReason,
} from "@/lib/format";
import type { Receipt, VerdictTier } from "@/lib/types";

interface ThermalReceiptProps {
  receipt: Receipt;
  /** Denser paper for side-by-side layouts (compare view, narrow columns). */
  compact?: boolean;
}

type CopyKind = "permalink" | "badge";

const VERDICT_STAMP_CLASSES: Record<VerdictTier, string> = {
  FEATHERWEIGHT: "border-emerald-600 text-emerald-700",
  MODERATE: "border-sky-600 text-sky-700",
  HEAVYWEIGHT: "border-amber-600 text-amber-700",
  CHONKY: "border-orange-600 text-orange-700",
  EXTREME: "border-red-600 text-red-700",
};

const STAMP_BASE =
  "inline-block -rotate-2 rounded-sm border-2 px-3 py-1 font-extrabold uppercase tracking-widest";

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

function siteOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "");
}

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

export function ThermalReceipt({ receipt, compact = false }: ThermalReceiptProps) {
  const [copied, setCopied] = useState<CopyKind | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const resetTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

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

  const origin = siteOrigin();
  const permalink = `${origin}/r/${receipt.id}`;
  const badgeMarkdown = `[![BootTax](${origin}/api/badge/${receipt.ecosystem}/${encodePkgForBadgePath(receipt.pkg)})](${permalink})`;
  const compareTarget = receipt.pkg === "valibot" ? "zod" : "valibot";

  const timedOut = receipt.status === "TIMED_OUT_HEAVY";
  const hookCount = Math.max(1, receipt.installHooks.length);
  const heaviestDeps = receipt.topHeavyDeps.slice(0, 5);

  return (
    <article
      aria-label={`BootTax receipt for ${receipt.pkg}@${receipt.resolvedVersion}`}
      className={`mx-auto w-full bg-[#FAF8F2] font-mono text-[#18181B] shadow-2xl ${
        compact ? "max-w-sm text-[11px]" : "max-w-xl text-xs sm:text-sm"
      }`}
    >
      <div className={compact ? "px-4 py-4" : "px-5 py-6 sm:px-7"}>
        {/* 1. Header block */}
        <header className="flex flex-col gap-2">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-zinc-600">
            BOOTTAX // CLEAN-ROOM INSTALL RECEIPT
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] uppercase tracking-wider text-zinc-600">
            <span>#{receipt.id.toUpperCase()}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={receipt.createdAt}>
              {receipt.createdAt.slice(0, 10)} UTC
            </time>
            <span className="rounded-sm border border-zinc-500 px-1.5 py-0.5 font-bold text-[#18181B]">
              {receipt.ecosystem.toUpperCase()}
            </span>
            {receipt.cached ? (
              <span
                title="Served from 24h cache of a real Luxor microVM run"
                className="rounded-sm bg-[#18181B] px-1.5 py-0.5 font-bold text-[#FAF8F2]"
              >
                24H CACHE · LUXOR VM
              </span>
            ) : (
              <span className="rounded-sm border border-emerald-700/60 px-1.5 py-0.5 font-bold text-emerald-800">
                LIVE LUXOR VM
              </span>
            )}
          </div>
          <h2
            className={`break-all font-extrabold leading-tight ${
              compact ? "text-sm" : "text-base sm:text-lg"
            }`}
          >
            {receipt.pkg}@{receipt.resolvedVersion}
          </h2>
        </header>

        <div className="my-4 border-t border-dashed border-zinc-400" />

        {/* 2. Rubber stamps */}
        <section className="flex flex-wrap items-center gap-3">
          <span
            className={`${STAMP_BASE} ${
              VERDICT_STAMP_CLASSES[receipt.verdict]
            } ${compact ? "text-xs" : "text-sm"}`}
          >
            {getVerdictLabel(receipt.verdict)}
          </span>

          {timedOut && (
            <span
              className={`${STAMP_BASE} border-red-600 bg-red-50 text-red-700 ${
                compact ? "text-xs" : "text-sm"
              }`}
            >
              TIMED OUT — HEAVY (&gt;10s)
            </span>
          )}

          {receipt.hasInstallScripts ? (
            <span
              className={`${STAMP_BASE} border-rose-700 text-rose-700 ${
                compact ? "text-xs" : "text-sm"
              }`}
            >
              ⚠ {hookCount} INSTALL HOOKS
            </span>
          ) : (
            <span
              className={`${STAMP_BASE} border-emerald-700/50 text-emerald-800/70 ${
                compact ? "text-xs" : "text-sm"
              }`}
            >
              0 INSTALL HOOKS
            </span>
          )}
        </section>

        <p className="mt-2.5 text-[11px] text-zinc-600">
          <span className="font-bold uppercase tracking-wider text-[#18181B]">
            Rating driver:
          </span>{" "}
          {getVerdictReason(receipt.diskBytes, receipt.depCount, receipt.status)}
        </p>

        {timedOut && receipt.fallbackReason && (
          <p className="mt-3 border border-red-600/70 bg-red-50 px-3 py-2 text-[11px] leading-relaxed text-red-900">
            {receipt.fallbackReason}
          </p>
        )}

        {/* 3. Three shock metrics */}
        <section className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="border border-zinc-300 px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-widest text-zinc-500">
              DISK WEIGHT
            </div>
            <div
              className={`mt-1 font-extrabold leading-none ${
                compact ? "text-lg" : "text-xl sm:text-2xl"
              }`}
            >
              {formatBytes(receipt.diskBytes)}
            </div>
            <div className="mt-1 text-[10px] uppercase tracking-wide text-zinc-500">
              {receipt.fileCount !== null
                ? `${receipt.fileCount.toLocaleString("en-US")} files`
                : "unpacked on disk"}
            </div>
          </div>

          <div className="border border-zinc-300 px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-widest text-zinc-500">
              DEPENDENCY TREE
            </div>
            <div
              className={`mt-1 font-extrabold leading-none ${
                compact ? "text-lg" : "text-xl sm:text-2xl"
              }`}
            >
              {formatDepCount(receipt.depCount, receipt.status)}
            </div>
            <div className="mt-1 text-[10px] uppercase tracking-wide text-zinc-500">
              {timedOut ? "registry baseline" : "transitive tree"}
            </div>
          </div>

          <div className="border border-zinc-300 px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-widest text-zinc-500">
              COLD INSTALL
            </div>
            <div
              className={`mt-1 font-extrabold leading-none ${
                compact ? "text-lg" : "text-xl sm:text-2xl"
              }`}
            >
              {formatDuration(receipt.installMs)}
            </div>
            <div className="mt-1 text-[10px] uppercase tracking-wide text-zinc-500">
              {receipt.importMs !== null
                ? `import ${formatDuration(receipt.importMs)}`
                : "clean-room install"}
            </div>
          </div>
        </section>

        <div className="my-4 border-t border-dashed border-zinc-400" />

        {/* 4. Top-5 heaviest dependencies */}
        <section>
          <h3 className="text-[11px] font-bold uppercase tracking-widest">
            TOP HEAVIEST PACKAGES ON DISK
          </h3>
          {heaviestDeps.length === 0 ? (
            <p className="mt-2 text-[11px] text-zinc-600">
              No per-package disk breakdown was recorded for this receipt.
            </p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2.5">
              {heaviestDeps.map((dep, index) => (
                <li
                  key={`${dep.name}-${index}`}
                  className="flex flex-col gap-1"
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="break-all text-[11px] font-semibold">
                      {dep.name}
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums text-zinc-700">
                      {formatBytes(dep.bytes)} · {dep.sharePct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-2 w-full bg-zinc-200">
                    <div
                      className="h-full bg-[#18181B]"
                      style={{
                        width: `${Math.max(4, Math.min(100, dep.sharePct))}%`,
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* 5. Install hooks audit */}
        {receipt.installHooks.length > 0 && (
          <section className="mt-5">
            <h3 className="text-[11px] font-bold uppercase tracking-widest text-rose-800">
              INSTALL HOOKS AUDIT
            </h3>
            <ul className="mt-2 flex flex-col gap-2">
              {receipt.installHooks.map((hook, index) => (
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

        {/* 6. v2 egress hosts */}
        {receipt.egressHosts.length > 0 && (
          <section className="mt-5">
            <h3 className="text-[11px] font-bold uppercase tracking-widest text-amber-700">
              OUTBOUND EGRESS OBSERVED
            </h3>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {receipt.egressHosts.map((host, index) => (
                <li
                  key={`${host}-${index}`}
                  className="break-all border border-amber-500/70 bg-amber-50 px-2 py-0.5 text-[11px] text-amber-900"
                >
                  {host}
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="my-4 border-t border-dashed border-zinc-400" />

        {/* 7. Interactive action bar */}
        <footer className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copy("permalink", permalink)}
              className="cursor-pointer rounded-sm border border-[#18181B] px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider transition hover:bg-[#18181B] hover:text-[#FAF8F2]"
            >
              {copied === "permalink" ? "COPIED ✓" : "COPY PERMALINK"}
            </button>
            <button
              type="button"
              onClick={() => copy("badge", badgeMarkdown)}
              className="cursor-pointer rounded-sm border border-[#18181B] px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider transition hover:bg-[#18181B] hover:text-[#FAF8F2]"
            >
              {copied === "badge" ? "BADGE COPIED ✓" : "COPY README BADGE"}
            </button>
            <Link
              href={`/compare/${encodeURIComponent(receipt.pkg)}/vs/${compareTarget}`}
              className="rounded-sm border border-[#18181B] px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider transition hover:bg-[#18181B] hover:text-[#FAF8F2]"
            >
              COMPARE
            </Link>
            <a
              href={`/api/og/${receipt.id}`}
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-sm border border-zinc-500 px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-zinc-700 transition hover:border-[#18181B] hover:text-[#18181B]"
            >
              OG CARD ↗
            </a>
          </div>
          <p role="status" aria-live="polite" className="sr-only">
            {copyFailed
              ? "Copy failed. Select the permalink or badge markdown manually."
              : copied === "permalink"
                ? "Permalink copied to clipboard."
                : copied === "badge"
                  ? "README badge markdown copied to clipboard."
                  : ""}
          </p>
        </footer>
      </div>

      {/* 8. Jagged sawtooth paper tear edge */}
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
