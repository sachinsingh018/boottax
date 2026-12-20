"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PackageActions } from "@/components/PackageActions";
import {
  type CandidateJobStatus,
  type CandidateQueueJob,
} from "@/lib/candidate-queue";
import {
  CAPABILITY_SUPPORT_LABELS,
  MIGRATION_COST_LABELS,
  capabilityPackageIdentity,
  type CapabilityEvaluation,
  type CapabilitySupport,
  type FitCandidate,
  type FitNativeOption,
  type FitResult,
} from "@/lib/capabilities";
import {
  describeDepDelta,
  describeDiskDelta,
  formatPkgWithVersion,
} from "@/lib/decision";
import { buildMeasurableJobs } from "@/lib/fit-client";
import {
  CapabilityFitSession,
  type FitSessionState,
} from "@/lib/fit-session";
import { computeVerdict, formatBytes } from "@/lib/format";
import type { Receipt } from "@/lib/types";

interface CapabilityFitPanelProps {
  receipt: Receipt;
  enablePypi: boolean;
  /** Reports whether this panel will render options (false for unsupported packages). */
  onAvailabilityChange?: (available: boolean) => void;
}

const CARD_CLASS =
  "rounded-md border border-zinc-400/70 bg-[#F5F0E6] p-3 font-mono text-[11px] text-zinc-800";
const PRIMARY_BUTTON_CLASS =
  "min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] bg-[#18181B] px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-[#FAF8F2] shadow-[0_3px_0_0_#b45309] transition-[transform,background-color,box-shadow] duration-150 hover:bg-zinc-700 active:translate-y-[2px] active:shadow-[0_1px_0_0_#b45309] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] disabled:cursor-not-allowed disabled:opacity-55 disabled:shadow-none sm:w-auto";
const SECONDARY_BUTTON_CLASS =
  "min-h-11 w-full cursor-pointer rounded-sm border border-zinc-600 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-zinc-800 transition hover:border-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto";

function registryLabel(ecosystem: string): string {
  return ecosystem === "pypi" ? "PyPI" : "npm";
}

function supportText(status: CapabilitySupport): string {
  if (status === "unknown") return "Unknown evidence";
  return CAPABILITY_SUPPORT_LABELS[status];
}

function supportBadgeClass(status: CapabilitySupport): string {
  if (status === "supported") {
    return "border-emerald-700/50 bg-emerald-50 text-emerald-900";
  }
  if (status === "conditional") {
    return "border-amber-600/60 bg-amber-50 text-amber-900";
  }
  if (status === "unsupported") {
    return "border-red-700/50 bg-red-50 text-red-900";
  }
  return "border-zinc-400 bg-white/70 text-zinc-700";
}

function formatPctMagnitude(pct: number): string {
  const abs = Math.abs(pct);
  if (!Number.isFinite(abs)) return "—";
  if (abs > 0 && abs < 0.05) return "<0.1%";
  return `${abs.toFixed(1)}%`;
}

function hookSummary(hasScripts: boolean | null, hookCount: number | null): string {
  if (hasScripts === true) {
    return hookCount !== null && hookCount > 0
      ? `Install script flagged · ${hookCount} recorded hook declaration${hookCount === 1 ? "" : "s"}`
      : "Install script flagged";
  }
  if (hasScripts === false) {
    return "No install script flagged";
  }
  return "Hook metadata unavailable for this measured row";
}

function receiptStatusText(candidate: FitCandidate): string {
  if (candidate.conditional) return "Conditional match";
  if (!candidate.qualified) return "Not eligible";
  switch (candidate.receiptStatus) {
    case "measured":
      return "Measured";
    case "missing":
      return "Not measured yet";
    case "stale":
      return "Expired receipt";
    case "partial":
      return "Partial estimate";
    case "invalid":
      return "Invalid receipt";
  }
}

function candidateStatusClass(candidate: FitCandidate): string {
  if (candidate.conditional) return "border-amber-600/60 bg-amber-50 text-amber-900";
  if (!candidate.qualified) return "border-red-700/50 bg-red-50 text-red-900";
  if (candidate.receiptStatus === "measured") {
    return "border-emerald-700/50 bg-emerald-50 text-emerald-900";
  }
  if (candidate.receiptStatus === "missing") {
    return "border-zinc-500 bg-white/70 text-zinc-700";
  }
  return "border-amber-600/60 bg-amber-50 text-amber-900";
}

function queueStatusLabel(status: CandidateJobStatus): string {
  switch (status) {
    case "pending":
      return "Queued";
    case "running":
      return "Running";
    case "success":
      return "Measured";
    case "partial":
      return "Partial estimate";
    case "failed":
      return "Failed";
    case "rate-limited":
      return "Rate limited";
    case "stopped":
      return "Stopped";
    case "skipped":
      return "Skipped";
  }
}

function queueStatusClass(status: CandidateJobStatus): string {
  if (status === "success") return "border-emerald-700/50 bg-emerald-50 text-emerald-900";
  if (status === "failed") return "border-red-700/50 bg-red-50 text-red-900";
  if (status === "running" || status === "pending") {
    return "border-zinc-500 bg-white/70 text-zinc-800";
  }
  return "border-amber-600/60 bg-amber-50 text-amber-900";
}

function CapabilityEvidenceList({
  results,
  selected,
  showSources = false,
}: {
  results: readonly CapabilityEvaluation[];
  selected?: readonly string[];
  showSources?: boolean;
}) {
  const shown =
    selected && selected.length > 0
      ? results.filter((result) => selected.includes(result.capabilityId))
      : results;
  if (shown.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5">
      {shown.map((result) => (
        <li key={result.capabilityId} className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="break-words font-semibold text-zinc-900">
              {result.label}
            </span>
            <span
              className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${supportBadgeClass(result.status)}`}
            >
              {supportText(result.status)}
            </span>
          </div>
          {result.status !== "supported" && (
            <p className="mt-0.5 text-[10px] leading-relaxed text-zinc-700">
              {result.reason}
            </p>
          )}
          {showSources && result.source && (
            <p className="mt-0.5 break-all text-[10px] text-zinc-600">
              Evidence:{" "}
              <a
                href={result.source}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
              >
                {result.source.slice(0, 120)}
              </a>{" "}
              · versions {result.applicableVersions}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

function DiskScaleBars({
  originalBytes,
  originalLabel,
  candidates,
}: {
  originalBytes: number;
  originalLabel: string;
  candidates: readonly FitCandidate[];
}) {
  const measured = candidates.filter(
    (
      candidate
    ): candidate is FitCandidate & {
      evidence: NonNullable<FitCandidate["evidence"]>;
    } =>
      candidate.receiptStatus === "measured" &&
      candidate.evidence !== null &&
      candidate.byteComparisonComparable
  );
  if (measured.length === 0) return null;
  const maxBytes = Math.max(
    1,
    originalBytes,
    ...measured.map((candidate) => candidate.evidence.diskBytes)
  );
  const widthFor = (bytes: number) =>
    Math.min(100, (bytes / maxBytes) * 100);
  return (
    <div
      className="rounded border border-zinc-300 bg-white/60 p-2.5"
      aria-label="Installed size comparison with a common zero baseline"
    >
      <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-600">
        Measured disk usage
      </p>
      <div className="mt-2 flex flex-col gap-2">
        <div>
          <div className="flex items-baseline justify-between gap-2 text-[10px] text-zinc-700">
            <span className="min-w-0 break-words font-semibold">
              Original · {originalLabel}
            </span>
            <span className="shrink-0 font-mono tabular-nums">
              {formatBytes(originalBytes)}
            </span>
          </div>
          <div
            aria-hidden="true"
            className="mt-1 h-2 w-full overflow-hidden rounded-full bg-zinc-200"
          >
            <div
              className="h-full rounded-full bg-zinc-600"
              style={{ width: `${widthFor(originalBytes)}%` }}
            />
          </div>
        </div>
        {measured.map((candidate) => {
          const direction = describeDiskDelta(candidate.savedBytes ?? 0).direction;
          const barClass =
            direction === "smaller"
              ? "bg-emerald-700"
              : direction === "larger"
                ? "bg-orange-700"
                : "bg-zinc-500";
          return (
            <div key={candidate.id}>
              <div className="flex items-baseline justify-between gap-2 text-[10px] text-zinc-700">
                <span className="min-w-0 break-words font-semibold">
                  {registryLabel(candidate.ecosystem)} ·{" "}
                  {formatPkgWithVersion(
                    candidate.ecosystem,
                    candidate.pkg,
                    candidate.evidence.resolvedVersion
                  )}
                </span>
                <span className="shrink-0 font-mono tabular-nums">
                  {formatBytes(candidate.evidence.diskBytes)}
                </span>
              </div>
              <div
                aria-hidden="true"
                className="mt-1 h-2 w-full overflow-hidden rounded-full bg-zinc-200"
              >
                <div
                  className={`h-full rounded-full ${barClass}`}
                  style={{ width: `${widthFor(candidate.evidence.diskBytes)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CandidateCard({
  candidate,
  originalDeps,
  conditional = false,
}: {
  candidate: FitCandidate;
  originalDeps: number;
  conditional?: boolean;
}) {
  const measured =
    candidate.receiptStatus === "measured" && candidate.evidence
      ? candidate.evidence
      : null;
  const version =
    measured?.resolvedVersion ??
    candidate.reviewedVersion ??
    "version unknown";
  const label = formatPkgWithVersion(candidate.ecosystem, candidate.pkg, version);
  const migrationWarning = candidate.pkg === "@danielsuguimoto/readonly-server-filesystem"
    ? "Read-only. Uses an older MCP SDK and a different access model. No writes, Roots or Streamable HTTP."
    : null;
  return (
    <article className="flex min-w-0 flex-col gap-2 rounded border border-zinc-300 bg-white/50 p-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-sm border border-zinc-400 bg-white/70 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700">
              {registryLabel(candidate.ecosystem)}
            </span>
            <code className="break-all text-xs font-bold text-[#18181B]">
              {label}
            </code>
            {candidate.rank === 1 && !conditional && (
              <span className="rounded-sm border border-emerald-700/50 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-900">
                Smallest measured alternative
              </span>
            )}
          </div>
          <p className="mt-1 font-sans text-xs leading-relaxed text-zinc-700">
            {candidate.summary}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${candidateStatusClass(candidate)}`}
        >
          {receiptStatusText(candidate)}
        </span>
      </div>

      <p className="text-[10px] leading-relaxed text-zinc-700">
        {MIGRATION_COST_LABELS[candidate.migrationCost]}
        {candidate.pinnedSpec && candidate.pinnedSpec !== label && (
          <code className="block break-all">Target · {candidate.pinnedSpec}</code>
        )}
      </p>
      {candidate.caveat && (
        <div className="rounded-sm border border-amber-600/50 bg-amber-50/80 px-2.5 py-2">
          <p className="font-sans text-xs leading-relaxed text-amber-950 [overflow-wrap:anywhere]">
            {migrationWarning ?? candidate.caveat}
          </p>
          {migrationWarning && (
            <details className="mt-1 font-sans text-xs leading-relaxed text-zinc-800">
              <summary className="cursor-pointer py-2 font-semibold underline">Migration details</summary>
              <p className="[overflow-wrap:anywhere]">{candidate.caveat}</p>
            </details>
          )}
        </div>
      )}
      {candidate.conditions.length > 0 && (
        <div className="rounded-sm border border-amber-600/60 bg-amber-50/70 px-2.5 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-amber-900">
            Condition to check
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-zinc-800">
            {candidate.conditions.map((condition) => (
              <li key={condition}>{condition}</li>
            ))}
          </ul>
        </div>
      )}
      {measured ? (
        <div className="flex flex-col gap-1.5">
          {candidate.byteComparisonComparable && candidate.savedBytes !== null ? (
            <>
              <p className="text-[11px] leading-relaxed text-zinc-800">
                Dependencies ·{" "}
                {describeDepDelta(measured.depCount - originalDeps).text}{" "}
                ({measured.depCount} total).{" "}
                {hookSummary(candidate.hasInstallScripts, candidate.hookCount)}.
              </p>
              <p className="text-[10px] leading-relaxed text-zinc-600">
                Measured {formatBytes(measured.diskBytes)} · receipt{" "}
                {candidate.receiptId ? (
                  <Link
                    href={`/r/${candidate.receiptId}`}
                    className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
                  >
                    #{candidate.receiptId}
                  </Link>
                ) : (
                  "#unknown"
                )}
              </p>
            </>
          ) : (
            <p className="text-[11px] leading-relaxed text-zinc-800">
              Measured {formatBytes(measured.diskBytes)} on a different
              ecosystem basis; this receipt is not ranked or compared as a saving
              against the original.{" "}
              {candidate.receiptId && (
                <Link
                  href={`/r/${candidate.receiptId}`}
                  className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
                >
                  Receipt #{candidate.receiptId}
                </Link>
              )}
            </p>
          )}
          {candidate.receiptStatus === "measured" && (
            <PackageActions
              item={{
                ...measured,
                verdict: computeVerdict(
                  measured.diskBytes,
                  measured.depCount,
                  measured.status
                ),
              }}
            />
          )}
        </div>
      ) : (
        <p className="text-[11px] leading-relaxed text-zinc-800">
          {candidate.receiptStatusReason ??
            "No complete measured receipt is cached for this candidate. Nothing starts until you confirm a measurement below."}
        </p>
      )}
      {!candidate.qualified && candidate.reasons.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-red-900">
          {candidate.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {conditional && candidate.reasons.length > 0 && candidate.qualified && (
        <p className="text-[10px] leading-relaxed text-zinc-600">
          Not counted as a full match while the condition above is unconfirmed.
        </p>
      )}
      <details className="rounded border border-zinc-300 bg-white/50">
        <summary className="flex min-h-11 cursor-pointer items-center px-2.5 py-2 text-[10px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
          Feature evidence ({candidate.capabilityResults.length})
        </summary>
        <div className="border-t border-zinc-300 p-2.5">
          <CapabilityEvidenceList
            results={candidate.capabilityResults}
            showSources
          />
          {candidate.docsUrl && (
            <p className="mt-2 break-all text-[10px] text-zinc-600">
              Docs:{" "}
              <a
                href={candidate.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
              >
                {candidate.docsUrl.slice(0, 140)}
              </a>
            </p>
          )}
        </div>
      </details>
    </article>
  );
}

function NativeOptionCard({ option }: { option: FitNativeOption }) {
  return (
    <article className="flex min-w-0 flex-col gap-1.5 rounded border border-zinc-300 bg-white/50 p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <code className="break-all text-xs font-bold text-[#18181B]">
          {option.name}
        </code>
        <span className="rounded-sm border border-zinc-400 bg-white/70 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700">
          No package required
        </span>
        {option.conditional && (
          <span className="rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
            Conditional
          </span>
        )}
      </div>
      <p className="text-[11px] leading-relaxed text-zinc-800">{option.summary}</p>
      <p className="text-[10px] leading-relaxed text-zinc-700">
        Minimum runtime: {option.minRuntime}. Setup: {option.setup}
      </p>
      {option.conditions.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-amber-950">
          {option.conditions.map((condition) => (
            <li key={condition}>{condition}</li>
          ))}
        </ul>
      )}
      <details className="rounded border border-zinc-300 bg-white/50">
        <summary className="flex min-h-11 cursor-pointer items-center px-2.5 py-2 text-[10px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
          Feature evidence ({option.capabilityResults.length})
        </summary>
        <div className="border-t border-zinc-300 p-2.5">
          <CapabilityEvidenceList results={option.capabilityResults} showSources />
        </div>
      </details>
    </article>
  );
}

export function CapabilityFitPanel({
  receipt,
  enablePypi,
  onAvailabilityChange,
}: CapabilityFitPanelProps) {
  const [state, setState] = useState<FitSessionState | null>(null);
  const sessionRef = useRef<CapabilityFitSession | null>(null);

  useEffect(() => {
    let active = true;
    const session = new CapabilityFitSession({
      receipt,
      enablePypi,
      fetchFit: async (query, signal) => {
        const params = new URLSearchParams({ receiptId: query.receiptId });
        if (query.caps) params.set("caps", query.caps);
        if (query.measured) params.set("measured", query.measured);
        const response = await fetch(`/api/fit?${params.toString()}`, {
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal,
        });
        let body: unknown = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }
        return { ok: response.ok, status: response.status, body };
      },
      profile: async (job, signal) => {
        const response = await fetch("/api/profile", {
          method: "POST",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({
            ecosystem: job.ecosystem,
            pkg: job.pinnedSpec,
          }),
          signal,
        });
        let body: unknown = null;
        try {
          body = await response.json();
        } catch {
          body = null;
        }
        const retryHeader = response.headers.get("retry-after");
        const retryValue = retryHeader === null ? null : Number(retryHeader);
        return {
          status: response.status,
          body,
          retryAfterSeconds:
            retryValue !== null && Number.isFinite(retryValue)
              ? retryValue
              : null,
        };
      },
      onChange: (next) => {
        if (active) setState(next);
      },
    });
    sessionRef.current = session;
    setState(session.getState());
    void session.start();
    return () => {
      active = false;
      session.dispose();
      if (sessionRef.current === session) sessionRef.current = null;
    };
  }, [enablePypi, receipt.id]);

  const optionsPhase = state?.optionsPhase ?? "loading";
  const optionsError = state?.optionsError ?? null;
  const fitOptions = state?.fitOptions ?? null;
  const selected = state?.selected ?? [];
  const matchPhase = state?.matchPhase ?? "idle";
  const matchResult = state?.matchResult ?? null;
  const matchError = state?.matchError ?? null;
  const jobSelection = state?.jobSelection ?? [];
  const queuePhase = state?.queuePhase ?? "idle";
  const queueProgress = state?.queueProgress ?? {};
  const queueResults = state?.queueResults ?? [];
  const queueMessage = state?.queueMessage ?? null;
  const queueRetryUntil = state?.retryAfterUntilMs ?? null;
  const [retryNow, setRetryNow] = useState(() => Date.now());
  useEffect(() => {
    if (queueRetryUntil === null || queueRetryUntil <= Date.now()) return;
    setRetryNow(Date.now());
    const timer = window.setInterval(() => {
      const current = Date.now();
      setRetryNow(current);
      if (current >= queueRetryUntil) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [queueRetryUntil]);
  const retryRemainingSeconds =
    queueRetryUntil !== null && queueRetryUntil > retryNow
      ? Math.max(1, Math.ceil((queueRetryUntil - retryNow) / 1000))
      : 0;
  const runJobs = state?.runJobs ?? [];
  const panelAvailable =
    optionsPhase !== "unsupported" &&
    !(optionsPhase === "ready" && !fitOptions?.capabilities);
  useEffect(() => {
    onAvailabilityChange?.(panelAvailable);
  }, [onAvailabilityChange, panelAvailable]);
  const measurableJobs = useMemo(
    () => (matchResult ? buildMeasurableJobs(matchResult, enablePypi) : []),
    [enablePypi, matchResult]
  );
  const selectedJobs = useMemo(
    () => measurableJobs.filter((job) => jobSelection.includes(job.identity)),
    [jobSelection, measurableJobs]
  );

  const fetchOptions = useCallback(() => {
    void sessionRef.current?.retryOptions();
  }, []);
  const selectCapability = (capabilityId: string) => {
    sessionRef.current?.toggle(capabilityId);
  };
  const clearSelection = () => {
    sessionRef.current?.clear();
  };
  const findMatches = useCallback(async () => {
    await sessionRef.current?.findMatches();
  }, []);
  const toggleJob = (job: CandidateQueueJob) => {
    sessionRef.current?.toggleJob(job.identity);
  };
  const stopQueue = () => {
    sessionRef.current?.stop();
  };
  const startQueue = useCallback(async () => {
    await sessionRef.current?.startQueue();
  }, []);

  if (optionsPhase === "loading") {
    return (
      <section aria-label="Capability matching" className={CARD_CLASS}>
        <p aria-busy="true" className="text-[11px] text-zinc-700">
          Checking reviewed capability options…
        </p>
      </section>
    );
  }
  if (optionsPhase === "error") {
    return (
      <section aria-label="Capability matching" className={CARD_CLASS}>
        <p role="alert" className="text-[11px] leading-relaxed text-zinc-800">
          {optionsError}
        </p>
        <button
          type="button"
          onClick={() => void fetchOptions()}
          className={`${SECONDARY_BUTTON_CLASS} mt-2`}
        >
          Retry capability options
        </button>
      </section>
    );
  }
  if (optionsPhase === "unsupported" || !fitOptions?.capabilities) {
    return null;
  }

  const capabilities = fitOptions.capabilities;
  const result = matchResult && matchResult.state === "ok" ? matchResult : null;
  const original = result?.original;
  const comparison = result?.comparison;

  let outcomeMessage = "";
  let outcomeTone = "border-zinc-400 bg-white/70 text-zinc-800";
  if (result && comparison && original) {
    if (comparison.outcome === "candidate-smaller") {
      const winnerNames = comparison.winnerIds
        .map((id) => {
          if (
            id === capabilityPackageIdentity(original.ecosystem, original.pkg)
          ) {
            return original.pkg;
          }
          return (
            result.ranked.find((candidate) => candidate.id === id)?.pkg ?? id
          );
        })
        .join(" / ");
      outcomeMessage =
        comparison.winner === "tie"
          ? `Tied smallest measured matches: ${winnerNames} · ${formatBytes(comparison.savingsBytes ?? 0)} smaller (${formatPctMagnitude(comparison.savingsPct ?? 0)}) than the original.`
          : `${winnerNames} uses ${formatBytes(comparison.savingsBytes ?? 0)} less disk space (${formatPctMagnitude(comparison.savingsPct ?? 0)} savings).`;
      outcomeTone = "border-emerald-700/50 bg-emerald-50 text-emerald-900";
    } else if (comparison.outcome === "original-smallest") {
      outcomeMessage =
        "No measured match uses less disk space than this install.";
      outcomeTone = "border-zinc-500 bg-white/70 text-zinc-800";
    } else if (comparison.outcome === "tie") {
      outcomeMessage =
        "The smallest measured match uses the same disk space.";
      outcomeTone = "border-amber-600/60 bg-amber-50 text-amber-900";
    } else if (measurableJobs.length > 0) {
      outcomeMessage =
        "Matching packages need measurements. Choose which to measure below.";
      outcomeTone = "border-zinc-400 bg-white/70 text-zinc-700";
    } else if (result.conditional.length > 0 || result.nativeOptions.length > 0) {
      outcomeMessage =
        "No measured package matches all your choices. Check the other options below.";
      outcomeTone = "border-zinc-400 bg-white/70 text-zinc-700";
    } else {
      outcomeMessage =
        "No reviewed alternative covers every selection. Clear a feature to broaden the search.";
      outcomeTone = "border-zinc-400 bg-white/70 text-zinc-700";
    }
  }

  const showQueueSection =
    measurableJobs.length > 0 || queueResults.length > 0 || queuePhase === "running";

  return (
    <section
      aria-label="What do you need?"
      aria-busy={matchPhase === "loading" || queuePhase === "running"}
      className={CARD_CLASS}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#18181B]">
          What do you need?
        </h3>
        <span className="rounded-sm border border-zinc-400 bg-white/70 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-700">
          {fitOptions.family?.label ?? "Capabilities"}
        </span>
      </div>
      <p className="mt-1 font-sans text-xs leading-relaxed text-zinc-700">
        Pick your must-haves. Checking matches uses saved receipts only.
      </p>

      <fieldset className="mt-2.5 min-w-0">
        <legend className="sr-only">Required capabilities</legend>
        <div className="grid grid-cols-2 gap-1.5">
          {capabilities.map((capability) => {
            const checked = selected.includes(capability.id);
            return (
              <label
                key={capability.id}
                title={capability.description}
                className={`flex min-h-11 min-w-0 cursor-pointer items-center gap-1.5 rounded-md border px-1.5 py-1.5 font-sans text-xs leading-snug transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#18181B] ${
                  checked
                    ? "border-amber-600 bg-amber-100 text-amber-950"
                    : "border-zinc-400 bg-white/50 text-zinc-800 hover:border-zinc-600"
                }`}
              >
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0 accent-zinc-900"
                  checked={checked}
                  onChange={() => selectCapability(capability.id)}
                  disabled={queuePhase === "running"}
                />
                <span className="min-w-0">
                  <span className="block font-semibold [overflow-wrap:anywhere]">{capability.label}</span>
                  <span className="sr-only">
                    {capability.description}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <details className="mt-1">
        <summary className="cursor-pointer py-2 font-sans text-xs text-zinc-700 underline underline-offset-2">What these features mean</summary>
        <dl className="space-y-2 pb-2 font-sans text-xs">
          {capabilities.map(feature => (
            <div key={feature.id}>
              <dt className="font-semibold">{feature.label}</dt>
              <dd>{feature.description}</dd>
            </div>
          ))}
        </dl>
      </details>

      <div className="mt-1 flex gap-2">
        <button
          type="button"
          onClick={() => void findMatches()}
          disabled={selected.length === 0 || matchPhase === "loading" || queuePhase === "running"}
          aria-label="Find matches for selected capabilities"
          className={`${PRIMARY_BUTTON_CLASS} min-w-0 flex-1`}
        >
          {matchPhase === "loading" ? "Finding matches…" : "Find matches"}
        </button>
        <button
          type="button"
          onClick={clearSelection}
          disabled={selected.length === 0 || queuePhase === "running"}
          className="min-h-11 shrink-0 cursor-pointer px-2 text-xs font-bold underline disabled:cursor-default disabled:opacity-50"
          aria-label="Clear selection"
        >
          Clear
        </button>
      </div>

      {matchPhase === "loading" && (
        <p aria-busy="true" role="status" className="mt-2.5 text-[11px] text-zinc-700">
          Checking saved receipts for reviewed candidates… No new installs.
        </p>
      )}

      {matchPhase === "error" && (
        <div className="mt-2.5 flex flex-col gap-2">
          <p role="alert" className="text-[11px] leading-relaxed text-red-900">
            {matchError}
          </p>
          <button
            type="button"
            onClick={() => void findMatches()}
            className={SECONDARY_BUTTON_CLASS}
          >
            Retry match search
          </button>
        </div>
      )}

      {matchPhase === "done" && matchResult && result && original && comparison && (
        <div className="mt-3 flex flex-col gap-3">
          <p
            role="status"
            aria-live="polite"
            className={`rounded-md border p-3 font-sans text-sm font-semibold leading-snug [overflow-wrap:anywhere] ${outcomeTone}`}
          >
            {outcomeMessage}
          </p>
          {result.warnings.map((warning) => (
            <p
              key={warning}
              className="rounded-sm border border-amber-600/60 bg-amber-50/80 px-2.5 py-2 text-[10px] leading-relaxed text-amber-950"
            >
              {warning}
            </p>
          ))}

          <div className="min-w-0">
            {!original.allSelectedSupported && (
              <p className="text-[10px] leading-relaxed text-zinc-700">
                The original is shown for size comparison. Support for all selected features is unconfirmed.
              </p>
            )}
            {original.conditions.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-[10px] leading-relaxed text-amber-950">
                {original.conditions.map((condition) => (
                  <li key={condition}>{condition}</li>
                ))}
              </ul>
            )}
            <details className="rounded border border-zinc-300 bg-white/50">
              <summary className="flex min-h-11 cursor-pointer items-center px-2.5 py-2 text-[10px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
                Original · feature evidence ({original.capabilityResults.length})
              </summary>
              <div className="border-t border-zinc-300 p-2.5">
                <CapabilityEvidenceList results={original.capabilityResults} showSources />
              </div>
            </details>
          </div>

          <DiskScaleBars
            originalBytes={original.bytes}
            originalLabel={formatPkgWithVersion(
              original.ecosystem,
              original.pkg,
              original.resolvedVersion
            )}
            candidates={result.shortlist}
          />

          {result.shortlist.length > 0 && (
            <div className="flex flex-col gap-2">
              <h4 className="text-[10px] font-bold uppercase tracking-widest text-zinc-700">
                Matches ({result.shortlist.length})
              </h4>
              {result.shortlist.map((candidate) => (
                <CandidateCard
                  key={candidate.id}
                  candidate={candidate}
                  originalDeps={original.depCount}
                />
              ))}
            </div>
          )}

          {result.conditional.length > 0 && (
            <div className="flex flex-col gap-2">
              <h4 className="text-[10px] font-bold uppercase tracking-widest text-amber-900">
                Conditional matches · confirm the condition ({Math.min(3, result.conditional.length)} shown)
              </h4>
              {result.conditional.slice(0, 3).map((candidate) => (
                <CandidateCard
                  key={candidate.id}
                  candidate={candidate}
                  originalDeps={original.depCount}
                  conditional
                />
              ))}
            </div>
          )}

          {result.incomparable.length > 0 && (
            <details className="rounded border border-zinc-300 bg-white/50">
              <summary className="flex min-h-11 cursor-pointer items-center px-2.5 py-2 text-[10px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
                Measured on a different ecosystem basis ({result.incomparable.length})
              </summary>
              <div className="flex flex-col gap-2 border-t border-zinc-300 p-2.5">
                {result.incomparable.slice(0, 3).map((candidate) => (
                  <CandidateCard
                    key={candidate.id}
                    candidate={candidate}
                    originalDeps={original.depCount}
                  />
                ))}
              </div>
            </details>
          )}

          {result.nativeOptions.length > 0 && (
            <div className="flex flex-col gap-2">
              <h4 className="text-[10px] font-bold uppercase tracking-widest text-zinc-700">
                Native options · no additional package required
              </h4>
              <p className="text-[10px] leading-relaxed text-zinc-600">
                These use built-in runtime or standard-library APIs. No package
                is installed and no disk savings are calculated or claimed.
              </p>
              {result.nativeOptions.map((option) => (
                <NativeOptionCard key={option.id} option={option} />
              ))}
            </div>
          )}

          {result.excluded.length > 0 && (
            <details className="rounded border border-zinc-300 bg-white/50">
              <summary className="flex min-h-11 cursor-pointer items-center px-2.5 py-2 text-[10px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
                Not eligible for every selected feature ({result.excluded.length})
              </summary>
              <div className="flex flex-col gap-2 border-t border-zinc-300 p-2.5">
                {result.excluded.slice(0, 6).map((candidate) => (
                  <div
                    key={candidate.id}
                    className="min-w-0 rounded border border-zinc-300 bg-white/60 p-2"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <code className="break-all text-[11px] font-bold text-zinc-900">
                        {formatPkgWithVersion(
                          candidate.ecosystem,
                          candidate.pkg,
                          candidate.evidence?.resolvedVersion ??
                            candidate.reviewedVersion ??
                            "version unknown"
                        )}
                      </code>
                      <span
                        className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${candidateStatusClass(candidate)}`}
                      >
                        {receiptStatusText(candidate)}
                      </span>
                    </div>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10px] leading-relaxed text-zinc-700">
                      {candidate.reasons.slice(0, 4).map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                ))}
                {result.unreviewedRelationshipCount > 0 && (
                  <p className="text-[10px] leading-relaxed text-zinc-600">
                    {result.unreviewedRelationshipCount} related package
                    {result.unreviewedRelationshipCount === 1 ? " has" : "s have"} no
                    reviewed capability catalog entry and are not recommended by
                    category or similarity.
                  </p>
                )}
              </div>
            </details>
          )}

          {showQueueSection && (
            <section
              aria-label="Measure missing candidates"
              className="flex flex-col gap-2 rounded border border-zinc-300 bg-white/50 p-2.5"
            >
              <h4 className="text-[10px] font-bold uppercase tracking-widest text-zinc-700">
                Measure candidates explicitly
              </h4>
              {measurableJobs.length > 0 && (
                <>
                  <p className="text-[10px] leading-relaxed text-zinc-700">
                    Choose up to three missing, expired or partial candidates to
                    profile in fresh clean-room VMs. Runs happen one at a time
                    only after you confirm.
                  </p>
                  <fieldset className="min-w-0">
                    <legend className="sr-only">
                      Candidates to measure
                    </legend>
                    <div className="flex flex-col gap-1.5">
                      {measurableJobs.map((job) => {
                        const candidate = result.unmeasured.find(
                          (item) => item.id === job.identity
                        );
                        const checked = jobSelection.includes(job.identity);
                        const disabled = queuePhase === "running";
                        return (
                          <label
                            key={job.identity}
                            className={`flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded border px-2.5 py-2 text-[11px] ${
                              checked
                                ? "border-[#18181B] bg-white text-zinc-950"
                                : "border-zinc-400 bg-white/50 text-zinc-800"
                            } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
                          >
                            <input
                              type="checkbox"
                              className="h-4 w-4 shrink-0 accent-[#18181B]"
                              checked={checked}
                              disabled={
                                disabled ||
                                (!checked && jobSelection.length >= 3)
                              }
                              onChange={() => toggleJob(job)}
                            />
                            <span className="min-w-0">
                              <code className="break-all font-bold text-zinc-950">
                                {job.pinnedSpec}
                              </code>
                              <span className="ml-2 rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
                                {candidate?.receiptStatus === "partial"
                                  ? "Partial estimate"
                                  : candidate?.receiptStatus === "stale"
                                    ? "Expired receipt"
                                    : "Not measured"}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                  <div className="rounded-sm border border-zinc-300 bg-white/70 px-2.5 py-2 text-[11px] leading-relaxed text-zinc-800">
                    {selectedJobs.length === 0 ? (
                      "Select at least one candidate to measure."
                    ) : (
                      <>
                        Will run:{" "}
                        <strong className="break-all">
                          {selectedJobs.map((job) => job.pinnedSpec).join(", ")}
                        </strong>{" "}
                        · up to {selectedJobs.length} new VM run
                        {selectedJobs.length === 1 ? "" : "s"}.
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void startQueue()}
                      disabled={
                        queuePhase === "running" ||
                        selectedJobs.length === 0 ||
                        retryRemainingSeconds > 0
                      }
                      aria-label={`Run ${selectedJobs.length} new VM run${
                        selectedJobs.length === 1 ? "" : "s"
                      }`}
                      className={PRIMARY_BUTTON_CLASS}
                    >
                      {queuePhase === "running"
                        ? "Measuring…"
                        : `Run ${selectedJobs.length} new VM run${
                            selectedJobs.length === 1 ? "" : "s"
                          }`}
                    </button>
                    {queuePhase === "running" && (
                      <button
                        type="button"
                        onClick={stopQueue}
                        className={SECONDARY_BUTTON_CLASS}
                      >
                        Stop queue
                      </button>
                    )}
                  </div>
                  {queuePhase === "running" && (
                    <p className="text-[10px] leading-relaxed text-zinc-600">
                      Stop halts queued work only. An already-started remote VM
                      may still complete and cache its receipt.
                    </p>
                  )}
                  {retryRemainingSeconds > 0 && (
                    <p
                      role="status"
                      className="text-[10px] font-semibold leading-relaxed text-amber-950"
                    >
                      Profiler rate-limit cooldown: try again in{" "}
                      {retryRemainingSeconds}s. No automatic retry will start.
                    </p>
                  )}
                </>
              )}
              {queueMessage && (
                <p
                  role="status"
                  aria-live="polite"
                  className="rounded-sm border border-amber-600/60 bg-amber-50/80 px-2.5 py-2 text-[10px] leading-relaxed text-amber-950"
                >
                  {queueMessage}
                </p>
              )}
              {(Object.keys(queueProgress).length > 0 ||
                queueResults.length > 0) && (
                <ul
                  className="flex flex-col gap-1.5"
                  aria-label="Candidate measurement progress"
                >
                  {(runJobs.length > 0
                    ? runJobs
                    : queueResults.map((result) => result.job)
                  ).map((job) => {
                      const progress = queueProgress[job.identity];
                      const status = progress?.status ?? "pending";
                      const resultEntry =
                        progress?.result ??
                        queueResults.find(
                          (result) => result.job.identity === job.identity
                        );
                      const linkReceipt = resultEntry?.receipt;
                      return (
                        <li
                          key={job.identity}
                          className="flex min-w-0 flex-col gap-0.5 rounded border border-zinc-300 bg-white/60 px-2.5 py-1.5 text-[10px] leading-relaxed"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <code className="break-all font-bold text-zinc-900">
                              {job.label}
                            </code>
                            <span
                              className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${queueStatusClass(status)}`}
                            >
                              {queueStatusLabel(status)}
                            </span>
                          </div>
                          {progress?.message && (
                            <p className="break-words text-zinc-700">
                              {progress.message}
                            </p>
                          )}
                          {linkReceipt && (
                            <p className="text-zinc-700">
                              {formatBytes(linkReceipt.diskBytes)} ·{" "}
                              <Link
                                href={`/r/${linkReceipt.id}`}
                                className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
                              >
                                Receipt #{linkReceipt.id}
                              </Link>
                              {linkReceipt.status !== "MEASURED"
                                ? " · partial estimate, not a measured saving"
                                : ""}
                            </p>
                          )}
                        </li>
                      );
                    })}
                </ul>
              )}
            </section>
          )}
        </div>
      )}

      {matchPhase === "done" &&
        matchResult &&
        matchResult.state !== "ok" && (
          <p className="mt-2.5 text-[11px] leading-relaxed text-zinc-700">
            {matchResult.state === "unsupported"
              ? "This package has no reviewed capability catalog entry. Standard advice remains available below."
              : matchResult.state === "partial"
                ? "Partial measurement: capability matching requires a complete measured receipt."
                : matchResult.reason ??
                  "Capability matching is unavailable for this receipt."}
          </p>
        )}
    </section>
  );
}

