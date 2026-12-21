"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  describeDepDelta,
  describeDiskDelta,
  describeTimeDelta,
} from "@/lib/decision";
import { formatBytes, formatDuration } from "@/lib/format";
import {
  classifyOptimizeResult,
  evaluateOptimizeBaseline,
  getOptimizationPrescription,
  type OptimizeResultClassification,
} from "@/lib/optimization-eligibility";
import type {
  OptimizeEvidenceLabels,
  OptimizeOpportunitySummary,
  OptimizeResponse,
} from "@/lib/optimization-contract";
import {
  buildEvidenceLabels,
  buildOpportunitySummary,
} from "@/lib/optimization-opportunity";
import type { Receipt } from "@/lib/types";

interface OptimizePanelProps {
  onRefresh?: (pin: string) => void;
  receipt: Receipt;
  /** Server feature flag (ENABLE_NPM_OPTIMIZER). Disabled renders nothing. */
  enabled: boolean;
}

type RunPhase = "idle" | "running" | "result" | "failure";

type FailureKind =
  | "disabled"
  | "expired"
  | "partial"
  | "unsupported"
  | "busy"
  | "limited"
  | "failed";

interface PanelFailure {
  kind: FailureKind;
  message: string;
}

const COPY_RESET_MS = 2000;

function hookFlagLabel(hasScripts: boolean): string {
  return hasScripts ? "Install script flagged" : "None recorded";
}

function formatPctMagnitude(pct: number): string {
  const abs = Math.abs(pct);
  if (!Number.isFinite(abs)) return "—";
  if (abs > 0 && abs < 0.05) return "<0.1%";
  return `${abs.toFixed(1)}%`;
}

function statusFallbackMessage(status: number): string {
  if (status === 400) return "Invalid optimization request. Re-profile and retry.";
  if (status === 404) {
    return "Experimental optimizer is unavailable or the receipt was not found. Re-profile first.";
  }
  if (status === 409) {
    return "Receipt is not eligible or is stale — re-profile the package first.";
  }
  if (status === 429) {
    return "Experimental optimizer limit reached. Retry later.";
  }
  if (status === 503) {
    return "Experimental optimizer is temporarily unavailable.";
  }
  if (status === 504) {
    return "Experimental install timed out; no savings claim.";
  }
  return "Experimental optimizer failed; no savings claim.";
}

function failureFromResponse(
  status: number,
  parsed: OptimizeResponse | null
): PanelFailure {
  const message =
    typeof parsed?.message === "string" &&
    parsed.message.trim().length > 0 &&
    parsed.message.length <= 240
      ? parsed.message
      : statusFallbackMessage(status);
  if (parsed?.state === "disabled") return { kind: "disabled", message };
  if (parsed?.state === "ineligible") {
    if (parsed.reason === "expired") return { kind: "expired", message };
    if (parsed.reason === "partial") return { kind: "partial", message };
    if (parsed.reason === "unsupported" || parsed.reason === "invalid") {
      return { kind: "unsupported", message };
    }
  }
  if (status === 202 || parsed?.state === "busy") {
    return { kind: "busy", message };
  }
  if (status === 429 || parsed?.state === "limited") {
    return { kind: "limited", message };
  }
  return { kind: "failed", message };
}

function failureLabel(kind: FailureKind): string {
  switch (kind) {
    case "disabled":
      return "Optimizer disabled";
    case "expired":
      return "Expired baseline";
    case "partial":
      return "Partial measurement";
    case "unsupported":
      return "Unsupported package";
    case "busy":
      return "Measuring";
    case "limited":
      return "Measurement failed";
    case "failed":
      return "Measurement failed";
  }
}

async function writeClipboard(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to selection copy.
  }
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.readOnly = true;
    area.style.position = "fixed";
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

function importStatus(importMs: number | null): string {
  return importMs === null ? "unavailable" : `loaded (${formatDuration(importMs)})`;
}

function resultTone(kind: OptimizeResultClassification["kind"]): string {
  if (kind === "verified-reduction") {
    return "border-emerald-700/60 bg-emerald-50 text-emerald-900";
  }
  if (kind === "regression" || kind === "import-failure") {
    return "border-red-700/60 bg-red-50 text-red-900";
  }
  return "border-amber-600/60 bg-amber-50 text-amber-900";
}

function OpportunitySummary({ opportunity }: { opportunity: OptimizeOpportunitySummary }) {
  const listOrUnknown = (values: string[] | null): string => {
    if (values === null) return "Unknown (not recorded)";
    if (values.length === 0) return "None detected";
    return values.slice(0, 8).join(", ");
  };
  const duplicatesText =
    opportunity.duplicateVersions === null
      ? "Unknown (not recorded)"
      : opportunity.duplicateVersions.length === 0
        ? "None detected"
        : opportunity.duplicateVersions
            .map((group) => `${group.name} (${group.versions.join(", ")})`)
            .join("; ");
  const risksText =
    opportunity.nativeRisks === null
      ? "Unknown (not recorded)"
      : opportunity.nativeRisks.length === 0
        ? "None detected"
        : opportunity.nativeRisks
            .map((risk) => `${risk.name}: ${risk.reason}`)
            .join("; ");
  const opportunityLabel =
    opportunity.optionalOpportunity === "possible"
      ? "Optional dependencies declared and observed — possible target"
      : opportunity.optionalOpportunity === "not-declared"
        ? "No optional dependencies declared for this package"
        : "Unknown — metadata missing or incomplete";
  const opportunityBadge =
    opportunity.optionalOpportunity === "possible"
      ? "Possible target"
      : opportunity.optionalOpportunity === "not-declared"
        ? "Not declared"
        : "Unknown";
  return (
    <div className="mt-2.5 flex flex-col gap-1 rounded border border-zinc-300 bg-white/50 p-2.5 text-[10px] leading-relaxed text-zinc-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold uppercase tracking-wider text-zinc-700">
          Opportunity summary
        </span>
        <span className="rounded-sm border border-zinc-400 bg-white/70 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-zinc-700">
          {opportunityBadge}
        </span>
      </div>
      <p>{opportunityLabel}.</p>
      <dl className="grid gap-x-2 gap-y-0.5">
        <div>
          <dt className="inline font-semibold text-zinc-800">Declared optional deps: </dt>
          <dd className="inline break-words">{listOrUnknown(opportunity.declaredOptionalDependencies)}</dd>
        </div>
        <div>
          <dt className="inline font-semibold text-zinc-800">Observed installed optionals: </dt>
          <dd className="inline break-words">{listOrUnknown(opportunity.observedInstalledOptionalDependencies)}</dd>
        </div>
        <div>
          <dt className="inline font-semibold text-zinc-800">Potential duplicate versions: </dt>
          <dd className="inline break-words">{duplicatesText}</dd>
        </div>
        <div>
          <dt className="inline font-semibold text-zinc-800">Native/platform risks: </dt>
          <dd className="inline break-words">{risksText}</dd>
        </div>
      </dl>
      {opportunity.nativeRiskDetected === true && (
        <p className="rounded-sm border border-amber-600/60 bg-amber-50/80 px-2 py-1 text-amber-950">
          Platform/native-sensitive packages detected: optimized command and starter ZIP are suppressed.
        </p>
      )}
      <ul className="list-disc space-y-0.5 pl-4 text-[10px] text-zinc-600">
        {opportunity.notes.slice(0, 5).map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </div>
  );
}

function EvidenceLadder({ evidence }: { evidence: OptimizeEvidenceLabels }) {
  const rows: Array<{ label: string; value: string; tone: string }> = [
    {
      label: "Proposed",
      value: evidence.proposed ? "Yes" : "No",
      tone: evidence.proposed
        ? "border-zinc-500 bg-white/70 text-zinc-800"
        : "border-zinc-400 bg-white/60 text-zinc-600",
    },
    {
      label: "Measured",
      value: evidence.measured ? "Yes" : "Not yet",
      tone: evidence.measured
        ? "border-emerald-700/50 bg-emerald-50 text-emerald-900"
        : "border-zinc-400 bg-white/60 text-zinc-600",
    },
    {
      label: "Both imports passed",
      value:
        evidence.bothImportsPassed === true
          ? "Yes"
          : evidence.bothImportsPassed === false
            ? "No — failed"
            : "Not recorded",
      tone:
        evidence.bothImportsPassed === true
          ? "border-emerald-700/50 bg-emerald-50 text-emerald-900"
          : evidence.bothImportsPassed === false
            ? "border-red-700/50 bg-red-50 text-red-900"
            : "border-amber-600/60 bg-amber-50 text-amber-900",
    },
    {
      label: "Selected behavior tested",
      value:
        evidence.selectedBehaviorTested === true
          ? "Yes"
          : evidence.selectedBehaviorTested === false
            ? "No — failed"
            : "Not recorded",
      tone:
        evidence.selectedBehaviorTested === true
          ? "border-emerald-700/50 bg-emerald-50 text-emerald-900"
          : evidence.selectedBehaviorTested === false
            ? "border-red-700/50 bg-red-50 text-red-900"
            : "border-zinc-400 bg-white/60 text-zinc-600",
    },
    {
      label: "Application tested",
      value:
        evidence.applicationTested === true
          ? "Yes"
          : evidence.applicationTested === false
            ? "No — failed"
            : "Not recorded",
      tone:
        evidence.applicationTested === true
          ? "border-emerald-700/50 bg-emerald-50 text-emerald-900"
          : evidence.applicationTested === false
            ? "border-red-700/50 bg-red-50 text-red-900"
            : "border-zinc-400 bg-white/60 text-zinc-600",
    },
  ];
  return (
    <div className="rounded border border-zinc-300 bg-white/50 p-2.5">
      <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-700">
        Evidence recorded
      </p>
      <ul className="mt-1.5 flex flex-col gap-1">
        {rows.map((row) => (
          <li
            key={row.label}
            className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]"
          >
            <span className="font-semibold text-zinc-800">{row.label}</span>
            <span className={`rounded-sm border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${row.tone}`}>
              {row.value}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-600">
        Module import is not a CLI, MCP, runtime or security guarantee. Behavior
        and application checks are not recorded by this probe.
      </p>
    </div>
  );
}

function RefreshBaseline({ receipt, onRefresh }: Pick<OptimizePanelProps, "receipt" | "onRefresh">) {
  const pin = receipt.pkg + "@" + receipt.resolvedVersion;
  if (onRefresh) return (
    <button type="button" onClick={() => onRefresh(pin)}
      className="mt-2 min-h-11 rounded bg-zinc-900 px-3 py-2 font-bold text-white [overflow-wrap:anywhere]">
      Refresh {pin} &amp; reopen optimizer →
    </button>
  );
  return (
    <div className="mt-2">
      <a className="inline-flex min-h-11 items-center font-bold underline [overflow-wrap:anywhere]"
        href={"/?optimize=" + encodeURIComponent(pin) + "#profiler"}>
        Refresh {pin} to optimize →
      </a>
      <p>Opens the profiler for this exact version. Nothing runs until you confirm.</p>
    </div>
  );
}

export function OptimizePanel({ receipt, enabled, onRefresh }: OptimizePanelProps) {
  const [phase, setPhase] = useState<RunPhase>("idle");
  const [result, setResult] = useState<OptimizeResponse | null>(null);
  const [failure, setFailure] = useState<PanelFailure | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const currentIdRef = useRef(receipt.id);
  const copyTimerRef = useRef<number | undefined>(undefined);
  currentIdRef.current = receipt.id;

  const abortPending = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  useEffect(() => {
    abortPending();
    setPhase("idle");
    setResult(null);
    setFailure(null);
    setCopied(false);
    return () => {
      abortPending();
      window.clearTimeout(copyTimerRef.current);
    };
  }, [receipt.id, abortPending]);

  useEffect(
    () => () => window.clearTimeout(copyTimerRef.current),
    []
  );

  const eligibility = evaluateOptimizeBaseline(receipt);

  const runExperiment = useCallback(async () => {
    if (!enabled) return;
    if (evaluateOptimizeBaseline(receipt).status !== "eligible") return;
    abortPending();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestedId = receipt.id;
    setPhase("running");
    setResult(null);
    setFailure(null);
    setCopied(false);

    try {
      const response = await fetch("/api/optimize", {
        method: "POST",
        signal: controller.signal,
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ receiptId: requestedId }),
      });
      let parsed: OptimizeResponse | null = null;
      try {
        parsed = (await response.json()) as OptimizeResponse;
      } catch {
        parsed = null;
      }
      if (controller.signal.aborted || currentIdRef.current !== requestedId) {
        return;
      }
      if (
        response.status !== 200 ||
        !parsed ||
        parsed.state !== "measured" ||
        !parsed.variant ||
        !parsed.delta ||
        !parsed.importCheck
      ) {
        setPhase("failure");
        setFailure(failureFromResponse(response.status, parsed));
        setResult(parsed);
        return;
      }
      setResult(parsed);
      setFailure(null);
      setPhase("result");
    } catch {
      if (controller.signal.aborted || currentIdRef.current !== requestedId) {
        return;
      }
      setPhase("failure");
      setFailure({
        kind: "failed",
        message:
          "Could not reach the experimental optimizer. Check your connection and retry.",
      });
    }
  }, [abortPending, enabled, receipt]);

  const copyCommand = useCallback(async (command: string) => {
    window.clearTimeout(copyTimerRef.current);
    const ok = await writeClipboard(command);
    setCopied(ok);
    copyTimerRef.current = window.setTimeout(
      () => setCopied(false),
      COPY_RESET_MS
    );
  }, []);

  if (!enabled || result?.state === "disabled" || failure?.kind === "disabled") {
    return null;
  }

  const cardClass =
    "rounded-md border border-zinc-400/70 bg-[#F5F0E6] p-3 font-mono text-[11px] text-zinc-800";

  if (eligibility.status !== "eligible") {
    return (
      <section aria-label="Same-package optimization" className={cardClass}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#18181B]">
            Optional dependencies
          </h3>
          <span className="rounded-sm border border-zinc-400 bg-white/70 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-zinc-700">
            {eligibility.status === "expired"
              ? "Expired baseline"
              : eligibility.status === "partial"
                ? "Partial measurement"
                : "Unsupported package"}
          </span>
        </div>
        <p className="mt-2 leading-relaxed text-zinc-700">
          {eligibility.message}
        </p>
        {eligibility.status === "expired" && (
          <RefreshBaseline receipt={receipt} onRefresh={onRefresh} />
        )}
      </section>
    );
  }

  const variant = result?.state === "measured" ? result.variant : undefined;
  const delta = result?.state === "measured" ? result.delta : undefined;
  const importCheck = result?.state === "measured" ? result.importCheck : undefined;
  const measuredResult = Boolean(variant && delta && importCheck);
  const classification: OptimizeResultClassification | null =
    measuredResult && delta && importCheck
      ? classifyOptimizeResult({ delta, importCheck })
      : null;
  const prescription =
    result?.reviewedOptimization
      ? {
          ...result.reviewedOptimization,
          caveats: result.reviewedOptimization.caveats,
        }
      : getOptimizationPrescription({
          ecosystem: receipt.ecosystem,
          pkg: receipt.pkg,
          resolvedVersion: receipt.resolvedVersion,
        });
  const canExportZip =
    measuredResult &&
    classification?.kind === "verified-reduction" &&
    prescription.eligible &&
    result?.policy === "omit-optional" &&
    result?.opportunity?.safeToPrescribe !== false;
  const opportunity = result?.opportunity ?? buildOpportunitySummary(receipt.opportunityMetadata);
  const evidenceLabels: OptimizeEvidenceLabels | null =
    result?.evidence ??
    (measuredResult && importCheck
      ? buildEvidenceLabels({ measured: true, importCheck })
      : null);
  const command =
    canExportZip && typeof result?.command === "string"
      ? result.command
      : undefined;
  const savedPctText = delta ? formatPctMagnitude(delta.savedPct) : "—";

  const diskObservation = delta
    ? delta.savedBytes > 0
      ? `${formatBytes(delta.savedBytes)} smaller (${savedPctText} smaller than baseline)`
      : delta.savedBytes < 0
        ? `${describeDiskDelta(delta.savedBytes).text} (${savedPctText} larger than baseline)`
        : "Disk size unchanged"
    : "";

  const barPercent =
    variant && receipt.diskBytes > 0
      ? Math.max(
          4,
          Math.min(100, (variant.diskBytes / receipt.diskBytes) * 100)
        )
      : 100;

  return (
    <section
      aria-label="Same-package optimization"
      aria-busy={phase === "running"}
      className={cardClass}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[10px] font-bold uppercase tracking-widest text-[#18181B]">
          Optional dependencies
        </h3>
        <span className="rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-900">
          Experimental
        </span>
      </div>

      <p className="mt-2 leading-relaxed text-zinc-700">
        Baseline stays unchanged: {formatBytes(receipt.diskBytes)} ·{" "}
        {receipt.depCount} dep{receipt.depCount === 1 ? "" : "s"} ·{" "}
        {formatDuration(receipt.installMs)} ·{" "}
        {hookFlagLabel(receipt.hasInstallScripts)}
      </p>

      <OpportunitySummary opportunity={opportunity} />
      <p className="mt-1.5 text-[10px] leading-relaxed text-zinc-600">
        Compare another release of this same package in the receipt’s “Compare
        another version” panel below (saved receipts only; no automatic
        downgrade is recommended).
      </p>

      {phase === "idle" && (
        <div className="mt-2.5 flex flex-col gap-2">
          <div>
            <span className="inline-block rounded-sm border border-zinc-400 bg-white/70 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-zinc-700">
              {prescription.eligible ? "Eligible for measurement" : "Measurement only · No starter ZIP"}
            </span>
          </div>
          <button
            type="button"
            onClick={runExperiment}
            aria-label="Optimize this install without optional dependencies"
            className="min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] bg-[#18181B] px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-[#FAF8F2] shadow-[0_3px_0_0_#b45309] transition-[transform,background-color,box-shadow] duration-150 hover:bg-zinc-700 active:translate-y-[2px] active:shadow-[0_1px_0_0_#b45309] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
          >
            Optimize this install
          </button>
          <p className="leading-relaxed text-zinc-700">
            Runs one more isolated install with optional dependencies omitted.
            Some features or nonstandard runtimes may stop working. Nothing runs
            until you press this button.
          </p>
          <p className="text-[10px] leading-relaxed text-zinc-600">
            {prescription.eligible
              ? "A starter ZIP is available only if disk usage drops and both imports pass."
              : "This version hasn’t been reviewed for an optimized install. You can still measure the difference and download a JSON report."}
          </p>
        </div>
      )}

      {phase === "running" && (
        <div
          aria-busy="true"
          className="mt-2.5 flex items-start gap-2 rounded border border-amber-600/50 bg-amber-50/70 p-2.5 text-zinc-800"
        >
          <span
            aria-hidden="true"
            className="mt-1 inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-amber-600"
          />
          <div className="leading-relaxed">
            <p className="font-semibold text-[#18181B]">
              Measuring clean-room install without optional dependencies…
            </p>
            <p className="text-[10px] text-zinc-600">
              Booting a fresh Luxor microVM and checking imports (~2–8s).
            </p>
          </div>
        </div>
      )}

      {phase === "failure" && failure && (
        <div className="mt-2.5 flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-sm border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${
                failure.kind === "expired" ||
                failure.kind === "partial" ||
                failure.kind === "unsupported"
                  ? "border-zinc-400 bg-white/70 text-zinc-700"
                  : "border-red-600/60 bg-red-50 text-red-900"
              }`}
            >
              {failureLabel(failure.kind)}
            </span>
          </div>
          <p
            role={failure.kind === "failed" ? "alert" : "status"}
            className="leading-relaxed text-zinc-800"
          >
            {failure.message}
          </p>
          {failure.kind === "expired" && <RefreshBaseline receipt={receipt} onRefresh={onRefresh} />}
          {failure.kind !== "expired" &&
            failure.kind !== "partial" &&
            failure.kind !== "unsupported" && (
              <button
                type="button"
                onClick={runExperiment}
                className="min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] px-3 py-2 text-[11px] font-bold uppercase tracking-wider focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
              >
                {failure.kind === "busy" || failure.kind === "limited"
                  ? "Check again"
                  : "Retry experiment"}
              </button>
            )}
        </div>
      )}

      {phase === "result" &&
        result &&
        variant &&
        delta &&
        importCheck &&
        classification && (
          <div className="mt-2.5 flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-sm border px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${resultTone(classification.kind)}`}
              >
                {classification.label}
              </span>
              <span className="text-[9px] uppercase tracking-wider text-zinc-600">
                separate cold run
              </span>
            </div>

            {classification.kind === "verified-reduction" && (
              <div className="grid gap-2 rounded border border-emerald-700/40 bg-white/60 p-2.5 sm:grid-cols-3">
                <div>
                  <div className="text-[9px] font-bold uppercase tracking-widest text-zinc-600">
                    Original
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold tabular-nums text-[#18181B]">
                    {formatBytes(receipt.diskBytes)}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] font-bold uppercase tracking-widest text-zinc-600">
                    Optimized
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold tabular-nums text-[#18181B]">
                    {formatBytes(variant.diskBytes)}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] font-bold uppercase tracking-widest text-emerald-800">
                    You save
                  </div>
                  <div className="mt-0.5 text-sm font-extrabold tabular-nums text-emerald-800">
                    {formatBytes(delta.savedBytes)} · {savedPctText}
                  </div>
                </div>
              </div>
            )}

            {measuredResult && (
              <div
                className="flex flex-col gap-1.5"
                aria-label="Installed size comparison"
              >
                <div>
                  <div className="mb-1 flex items-baseline justify-between gap-2 text-[9px] uppercase tracking-wider text-zinc-600">
                    <span>Original install</span>
                    <span className="tabular-nums">
                      {formatBytes(receipt.diskBytes)}
                    </span>
                  </div>
                  <div className="h-2.5 w-full bg-zinc-200">
                    <div className="game-bar-fill h-full w-full bg-[#18181B]" />
                  </div>
                </div>
                <div>
                  <div className="mb-1 flex items-baseline justify-between gap-2 text-[9px] uppercase tracking-wider text-zinc-600">
                    <span>Optimized install</span>
                    <span className="tabular-nums">
                      {formatBytes(variant.diskBytes)}
                    </span>
                  </div>
                  <div className="h-2.5 w-full bg-zinc-200">
                    <div
                      className={`game-bar-fill h-full ${
                        delta.savedBytes > 0
                          ? "bg-emerald-700"
                          : delta.savedBytes < 0
                            ? "bg-red-700"
                            : "bg-zinc-500"
                      }`}
                      style={{ width: `${barPercent}%` }}
                    />
                  </div>
                </div>
              </div>
            )}

            {classification.kind !== "verified-reduction" && (
              <p className="text-xs font-bold leading-snug text-[#18181B]">
                {classification.kind === "no-benefit" &&
                  "No measurable disk reduction in this separate run."}
                {classification.kind === "regression" &&
                  "The optimized run measured larger on disk — no savings claim."}
                {classification.kind === "import-failure" &&
                  "The baseline module loaded, but the optimized module failed to load. No optimized setup is offered."}
                {classification.kind === "unverified" &&
                  "Compatibility unverified — observations only; no optimized setup is offered."}
              </p>
            )}

            <p className="leading-relaxed text-zinc-700">
              Observed disk difference: {diskObservation}. Dependencies:{" "}
              {describeDepDelta(delta.depDelta).text}. Cold install:{" "}
              {describeTimeDelta(delta.installDeltaMs).text}.
            </p>

            <p className="text-[10px] leading-relaxed text-zinc-700">
              {importCheck.regression
                ? "Import check failure: the baseline module loaded in its probe, but the optimized variant did not. No download or copyable command is offered."
                : importCheck.verified
                  ? "Both imports passed. Runtime, CLI and MCP compatibility remain untested."
                  : "Compatibility unverified: module import could not be verified on both sides in this probe. This does not prove an npm CLI or MCP server works."}
            </p>

            {evidenceLabels && <EvidenceLadder evidence={evidenceLabels} />}

            {canExportZip ? (
              <div className="flex flex-col gap-2 rounded border border-emerald-700/40 bg-emerald-50/60 p-2.5">
                {prescription.caveats[0] && (
                  <p className="border-l-2 border-amber-600 pl-2 text-[11px] leading-relaxed text-amber-950">
                    {prescription.caveats[0]}
                  </p>
                )}
                <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <a
                    href={`/api/optimize/export?receiptId=${encodeURIComponent(receipt.id)}`}
                    download
                    className="inline-flex min-h-11 w-full items-center justify-center rounded-sm border border-emerald-900 bg-emerald-800 px-3 py-2 text-center text-[11px] font-bold uppercase tracking-wider text-white transition hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-900 sm:w-auto"
                  >
                    Download optimized setup (.zip)
                  </a>
                  {command && (
                    <button
                      type="button"
                      onClick={() => copyCommand(command)}
                      className="min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] px-3 py-2 text-[11px] font-bold uppercase tracking-wider focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
                    >
                      {copied ? "Install command copied ✓" : "Copy install command"}
                    </button>
                  )}
                </div>
                {command && (
                  <code className="block break-all rounded bg-white/70 px-2 py-1.5 text-[10px] text-zinc-800">
                    {command}
                  </code>
                )}
                <p className="text-[10px] leading-relaxed text-zinc-700">
                  Extract into a new folder and run <code>npm install</code> online. The ZIP excludes packages and a lockfile. Skipping optional dependencies can break features.
                </p>
              </div>
            ) : (
              <div className="rounded border border-amber-600/50 bg-amber-50/70 p-2.5 text-[10px] leading-relaxed text-amber-950">
                {opportunity.nativeRiskDetected === true
                  ? "Report only. Platform/native-sensitive packages were detected; the optimized command and starter ZIP are suppressed."
                  : classification.kind === "verified-reduction" &&
                      !prescription.eligible
                    ? "Report only. This version hasn’t been reviewed for a starter ZIP or install command."
                    : "Report only. This result doesn’t qualify for an optimized setup."}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <a
                href={`/api/optimize/report?receiptId=${encodeURIComponent(receipt.id)}`}
                download
                className="inline-flex min-h-11 w-full items-center justify-center rounded-sm border border-zinc-600 px-3 py-2 text-center text-[10px] font-bold uppercase tracking-wider text-zinc-800 transition hover:border-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
              >
                Download measurement report (JSON)
              </a>
            </div>

            <details className="rounded border border-zinc-300 bg-white/50">
              <summary className="flex min-h-11 cursor-pointer items-center px-2.5 py-2 text-[10px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
                View evidence and limitations
              </summary>
              <div className="border-t border-zinc-300 p-2.5">
                <ul className="mb-3 list-disc space-y-1 pl-4 text-[11px] leading-relaxed text-zinc-700">
                  {prescription.caveats.map((caveat) => (
                    <li key={caveat}>{caveat}</li>
                  ))}
                </ul>
                <table className="w-full table-fixed border-collapse text-left font-mono text-[10px]">
                  <caption className="sr-only">
                    Baseline versus optimized install measurements
                  </caption>
                  <thead>
                    <tr className="border-b border-zinc-300">
                      <th scope="col" className="w-[24%] py-1 pr-2 font-bold uppercase tracking-wide text-zinc-600">
                        Metric
                      </th>
                      <th scope="col" className="w-[38%] py-1 pr-2 font-bold uppercase tracking-wide text-zinc-600">
                        Baseline
                      </th>
                      <th scope="col" className="w-[38%] py-1 font-bold uppercase tracking-wide text-zinc-600">
                        Optimized
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200">
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-semibold text-zinc-600">
                        Disk
                      </th>
                      <td className="break-words py-1 pr-2 tabular-nums">
                        {formatBytes(receipt.diskBytes)}
                      </td>
                      <td className="break-words py-1 tabular-nums">
                        {formatBytes(variant.diskBytes)}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-semibold text-zinc-600">
                        Dependencies
                      </th>
                      <td className="break-words py-1 pr-2 tabular-nums">
                        {receipt.depCount} dep{receipt.depCount === 1 ? "" : "s"}
                      </td>
                      <td className="break-words py-1 tabular-nums">
                        {variant.depCount} dep{variant.depCount === 1 ? "" : "s"}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-semibold text-zinc-600">
                        Hooks
                      </th>
                      <td className="break-words py-1 pr-2">
                        {hookFlagLabel(receipt.hasInstallScripts)}
                      </td>
                      <td className="break-words py-1">
                        {hookFlagLabel(variant.hasInstallScripts)}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-semibold text-zinc-600">
                        Cold install
                      </th>
                      <td className="break-words py-1 pr-2 tabular-nums">
                        {formatDuration(receipt.installMs)}
                      </td>
                      <td className="break-words py-1 tabular-nums">
                        {formatDuration(variant.installMs)}
                      </td>
                    </tr>
                    <tr>
                      <th scope="row" className="py-1 pr-2 text-left font-semibold text-zinc-600">
                        Import
                      </th>
                      <td className="break-words py-1 pr-2">
                        {importStatus(receipt.importMs)}
                      </td>
                      <td className="break-words py-1">
                        {importStatus(variant.importMs)}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <div className="mt-2 flex flex-col gap-1 text-[10px] leading-relaxed text-zinc-600">
                  <p>
                    Baseline receipt{" "}
                    <a
                      href={`/r/${receipt.id}`}
                      className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
                    >
                      #{receipt.id}
                    </a>{" "}
                    measured {receipt.createdAt} UTC. Optimized measured{" "}
                    {result.measuredAt ?? "unknown"} UTC. Separate cold runs;
                    omitting optional dependencies is not proven to be the only
                    cause of any difference, and the same top-level version does
                    not lock transitive dependencies.
                  </p>
                  <p>
                    Policy: <code>{result.policy ?? "omit-optional"}</code>. A
                    truthful JSON report is available via the download button
                    above.
                  </p>
                </div>
              </div>
            </details>
          </div>
        )}

      <p role="status" aria-live="polite" className="sr-only">
        {copied ? "Install command copied." : ""}
      </p>
    </section>
  );
}
