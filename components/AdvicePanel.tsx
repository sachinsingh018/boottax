"use client";

import { PackageActions } from "@/components/PackageActions";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AdviceAlternative,
  AdviceAttribution,
  AdviceDelta,
  AdviceNativeSuggestion,
  AdviceResponse,
} from "@/lib/advice-contract";
import { buildReadyAdvice } from "@/lib/advice-local";
import {
  describeDepDelta,
  describeDiskDelta,
  describeTimeDelta,
  formatPkgWithVersion,
  toCompactEvidence,
  type CompactEvidence,
} from "@/lib/decision";
import { computeVerdict, formatBytes, formatDuration } from "@/lib/format";
import type { Ecosystem, Receipt } from "@/lib/types";

export interface AlternativeMeasureMeta {
  caveat?: string;
  attribution?: AdviceAttribution;
}

export interface ExactAdvicePair {
  base: Receipt;
  candidate: Receipt;
  caveat?: string;
  attribution?: AdviceAttribution;
}

interface AdvicePanelProps {
  enablePypi: boolean;
  reopen: boolean;
  onReturn: (base: Receipt) => void;
  receipt: Receipt;
  onMeasureAlternative: (
    ecosystem: Ecosystem,
    pkg: string,
    meta?: AlternativeMeasureMeta
  ) => void;
  /** Exact pair created by a deliberate "Measure alternative" follow-up. */
  exactPair?: ExactAdvicePair | null;
}

type RequestPhase = "idle" | "loading" | "done" | "error";

function formatPctMagnitude(pct: number): string {
  const abs = Math.abs(pct);
  if (!Number.isFinite(abs)) return "0%";
  if (abs > 0 && abs < 0.05) return "<0.1%";
  return `${abs.toFixed(1)}%`;
}

function hookFlagLabel(value: boolean | undefined): string {
  if (value === true) return "Install script flagged";
  if (value === false) return "None recorded";
  return "Unknown";
}

function safeExternalUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function AttributionLine({
  attribution,
  showSources = false,
}: {
  attribution?: AdviceAttribution;
  showSources?: boolean;
}) {
  if (!attribution) return null;
  const repository = safeExternalUrl(attribution.repositoryUrl);
  const source = safeExternalUrl(attribution.sourceUrl);
  const license = safeExternalUrl(attribution.licenseUrl);
  const sourceUrls = showSources
    ? Object.entries(attribution.sourceUrls ?? {}).filter(
        ([, value]) => safeExternalUrl(value) !== null
      )
    : [];
  const revision = attribution.upstreamRevision;
  return (
    <p className="text-[10px] leading-relaxed text-zinc-600">
      Source: {attribution.project} · {attribution.license}
      {revision ? (
        <>
          {" "}
          ·{" "}
          <span title={revision} className="font-mono">
            rev {revision.slice(0, 7)}
          </span>
        </>
      ) : null}
      {source ? (
        <>
          {" "}
          ·{" "}
          <a
            href={source}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
          >
            manifest
          </a>
        </>
      ) : null}
      {repository ? (
        <>
          {" "}
          ·{" "}
          <a
            href={repository}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
          >
            repository
          </a>
        </>
      ) : null}
      {license ? (
        <>
          {" "}
          ·{" "}
          <a
            href={license}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
          >
            license
          </a>
        </>
      ) : null}
      {sourceUrls.map(([label, href]) => (
        <span key={label}>
          {" "}
          ·{" "}
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
          >
            {label}
          </a>
        </span>
      ))}
    </p>
  );
}

function EvidenceTable({
  base,
  candidate,
}: {
  base: CompactEvidence;
  candidate: CompactEvidence;
}) {
  const baseLabel = formatPkgWithVersion(
    base.ecosystem,
    base.pkg,
    base.resolvedVersion
  );
  const candidateLabel = formatPkgWithVersion(
    candidate.ecosystem,
    candidate.pkg,
    candidate.resolvedVersion
  );
  const baseRegistry = base.ecosystem === "pypi" ? "PyPI" : "npm";
  const candidateRegistry =
    candidate.ecosystem === "pypi" ? "PyPI" : "npm";
  return (
    <div className="overflow-hidden rounded border border-zinc-300 bg-white/70">
      <table className="w-full table-fixed border-collapse text-left font-mono text-[10px] text-zinc-800 sm:text-[11px]">
        <caption className="sr-only">
          Exact measured receipt evidence for {baseLabel} and {candidateLabel}
        </caption>
        <thead>
          <tr className="border-b border-zinc-300 bg-zinc-100/80 align-top">
            <th scope="col" className="w-[22%] px-2 py-1.5 font-bold uppercase tracking-wide">
              Metric
            </th>
            <th scope="col" className="w-[39%] px-2 py-1.5">
              <span className="block text-[10px] font-bold uppercase tracking-wide text-zinc-600">
                {baseRegistry} · Baseline
              </span>
              <Link
                href={`/r/${base.id}`}
                className="block break-words font-semibold underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
              >
                {baseLabel}
              </Link>
              <span className="block break-all text-[10px] text-zinc-600">
                #{base.id}
              </span>
            </th>
            <th scope="col" className="w-[39%] px-2 py-1.5">
              <span className="block text-[10px] font-bold uppercase tracking-wide text-zinc-600">
                {candidateRegistry} · Alternative
              </span>
              <Link
                href={`/r/${candidate.id}`}
                className="block break-words font-semibold underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
              >
                {candidateLabel}
              </Link>
              <span className="block break-all text-[10px] text-zinc-600">
                #{candidate.id}
              </span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200">
          <tr>
            <th scope="row" className="px-2 py-1.5 text-left font-semibold text-zinc-600">
              Disk
            </th>
            <td className="break-words px-2 py-1.5 tabular-nums">
              {formatBytes(base.diskBytes)}
            </td>
            <td className="break-words px-2 py-1.5 tabular-nums">
              {formatBytes(candidate.diskBytes)}
            </td>
          </tr>
          <tr>
            <th scope="row" className="px-2 py-1.5 text-left font-semibold text-zinc-600">
              Deps
            </th>
            <td className="break-words px-2 py-1.5 tabular-nums">
              {base.depCount}
            </td>
            <td className="break-words px-2 py-1.5 tabular-nums">
              {candidate.depCount}
            </td>
          </tr>
          <tr>
            <th scope="row" className="px-2 py-1.5 text-left font-semibold text-zinc-600">
              Cold install
            </th>
            <td className="break-words px-2 py-1.5 tabular-nums">
              {typeof base.installMs === "number"
                ? formatDuration(base.installMs)
                : "Unavailable"}
            </td>
            <td className="break-words px-2 py-1.5 tabular-nums">
              {typeof candidate.installMs === "number"
                ? formatDuration(candidate.installMs)
                : "Unavailable"}
            </td>
          </tr>
          <tr>
            <th scope="row" className="px-2 py-1.5 text-left font-semibold text-zinc-600">
              Hooks
            </th>
            <td className="break-words px-2 py-1.5">
              {hookFlagLabel(base.hasInstallScripts)}
            </td>
            <td className="break-words px-2 py-1.5">
              {hookFlagLabel(candidate.hasInstallScripts)}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function CaveatNote({ caveat }: { caveat: string }) {
  return (
    <div className="rounded-sm border border-amber-600/50 bg-amber-50/80 px-2.5 py-2">
      <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-amber-900">
        Migration caveat
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-zinc-800">{caveat}</p>
    </div>
  );
}

function DiskBeforeAfterBars({
  base,
  candidate,
  delta,
}: {
  base: CompactEvidence;
  candidate: CompactEvidence;
  delta: AdviceDelta;
}) {
  const max = Math.max(base.diskBytes, candidate.diskBytes, 1);
  const basePct = Math.max(4, Math.round((base.diskBytes / max) * 100));
  const candidatePct = Math.max(
    4,
    Math.round((candidate.diskBytes / max) * 100)
  );
  const outcome = describeDiskDelta(delta.savedBytes);
  const deltaLabel =
    outcome.direction === "smaller"
      ? `${formatBytes(Math.abs(delta.savedBytes))} smaller`
      : outcome.direction === "larger"
        ? `${formatBytes(Math.abs(delta.savedBytes))} larger`
        : "Equal disk size";
  const deltaTone =
    outcome.direction === "smaller"
      ? "border-emerald-700/40 bg-emerald-50 text-emerald-900"
      : outcome.direction === "larger"
        ? "border-orange-700/40 bg-orange-50 text-orange-900"
        : "border-zinc-400 bg-white text-zinc-700";
  const candidateBar =
    outcome.direction === "smaller"
      ? "bg-emerald-700"
      : outcome.direction === "larger"
        ? "bg-orange-700"
        : "bg-zinc-500";
  const baseLabel = formatPkgWithVersion(
    base.ecosystem,
    base.pkg,
    base.resolvedVersion
  );
  const candidateLabel = formatPkgWithVersion(
    candidate.ecosystem,
    candidate.pkg,
    candidate.resolvedVersion
  );
  return (
    <div className="rounded border border-zinc-300 bg-white/60 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-wider text-zinc-600">
        <span>Installed disk · measured</span>
        <span
          className={`rounded-sm border px-1.5 py-0.5 font-bold ${deltaTone}`}
        >
          {deltaLabel}
        </span>
      </div>
      <div className="mt-2 flex flex-col gap-2">
        <div>
          <div className="flex items-baseline justify-between gap-2 text-[10px] text-zinc-700">
            <span className="min-w-0 break-words font-semibold">
              Base · {baseLabel}
            </span>
            <span className="shrink-0 font-mono tabular-nums">
              {formatBytes(base.diskBytes)}
            </span>
          </div>
          <div
            aria-hidden="true"
            className="mt-1 h-2 w-full overflow-hidden rounded-full bg-zinc-200"
          >
            <div
              className="h-full rounded-full bg-zinc-600 transition-[width] duration-500 ease-out motion-reduce:transition-none"
              style={{ width: `${basePct}%` }}
            />
          </div>
        </div>
        <div>
          <div className="flex items-baseline justify-between gap-2 text-[10px] text-zinc-700">
            <span className="min-w-0 break-words font-semibold">
              Alternative · {candidateLabel}
            </span>
            <span className="shrink-0 font-mono tabular-nums">
              {formatBytes(candidate.diskBytes)}
            </span>
          </div>
          <div
            aria-hidden="true"
            className="mt-1 h-2 w-full overflow-hidden rounded-full bg-zinc-200"
          >
            <div
              className={`h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none ${candidateBar}`}
              style={{ width: `${candidatePct}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function ComparisonCard({
  base,
  candidate,
  delta,
  caveat,
  attribution,
}: {
  base: CompactEvidence;
  candidate: CompactEvidence;
  delta: AdviceDelta;
  caveat?: string;
  attribution?: AdviceAttribution;
}) {
  const disk = describeDiskDelta(delta.savedBytes);
  const deps = describeDepDelta(delta.depDelta);
  const time = describeTimeDelta(delta.installDeltaMs);
  const limitLabel =
    delta.budgetBytes !== null &&
    delta.baseFits !== null &&
    delta.candidateFits !== null
      ? formatBytes(delta.budgetBytes)
      : null;

  let headline: string;
  if (limitLabel) {
    if (!delta.baseFits && !delta.candidateFits) {
      headline = `Neither ${base.pkg} nor ${candidate.pkg} meets the ${limitLabel} limit.`;
    } else if (delta.baseFits && !delta.candidateFits) {
      headline = `${candidate.pkg} is ${formatBytes(Math.abs(delta.savedBytes))} larger and exceeds the ${limitLabel} limit; ${base.pkg} meets it.`;
    } else if (!delta.baseFits && delta.candidateFits) {
      headline = `${candidate.pkg} is ${formatBytes(delta.savedBytes)} smaller than baseline and meets the ${limitLabel} limit.`;
    } else if (delta.winner === "candidate") {
      headline = `${candidate.pkg} uses ${formatBytes(delta.savedBytes)} less disk space (${formatPctMagnitude(delta.savedPct)} less) and both meet the ${limitLabel} limit.`;
    } else if (delta.winner === "base") {
      headline = `${candidate.pkg} uses ${formatBytes(Math.abs(delta.savedBytes))} more disk space than ${base.pkg} (${formatPctMagnitude(delta.savedPct)} more).`;
    } else {
      headline = `Tied on installed disk size; both meet the ${limitLabel} limit.`;
    }
  } else if (delta.winner === "candidate") {
    headline = `${candidate.pkg} uses ${formatBytes(delta.savedBytes)} less disk space (${formatPctMagnitude(delta.savedPct)} less).`;
  } else if (delta.winner === "base") {
    headline = `${candidate.pkg} uses ${formatBytes(Math.abs(delta.savedBytes))} more disk space than ${base.pkg} (${formatPctMagnitude(delta.savedPct)} more).`;
  } else {
    headline = "Tied on installed disk size.";
  }

  return (
    <div className="flex flex-col gap-2.5">
      <p className="text-xs font-bold leading-snug text-[#18181B]">
        {headline}
      </p>
      <p className="text-[11px] leading-relaxed text-zinc-700">
        Disk: {disk.text}. Dependencies: {deps.text}. Cold install: {time.text}.{" "}
        These are separate clean-room runs; time is one VM observation, not a
        runtime guarantee.
      </p>
      <DiskBeforeAfterBars base={base} candidate={candidate} delta={delta} />
      <EvidenceTable base={base} candidate={candidate} />
      {caveat && <CaveatNote caveat={caveat} />}
      <PackageActions item={{ ...candidate, verdict: computeVerdict(candidate.diskBytes, candidate.depCount, candidate.status) }} />
      <AttributionLine attribution={attribution} showSources />
      <p className="text-[10px] leading-relaxed text-zinc-600">
        Permanent evidence links are the two receipt headers above. Hook flags
        are recorded declarations, not a safety verdict.
      </p>
    </div>
  );
}

function NativeSuggestionList({
  suggestions,
  fallbackAttribution,
}: {
  suggestions: AdviceNativeSuggestion[];
  fallbackAttribution?: AdviceAttribution;
}) {
  if (suggestions.length === 0) return null;
  const attribution = suggestions[0]?.attribution ?? fallbackAttribution;
  const kindLabel: Record<AdviceNativeSuggestion["kind"], string> = {
    native: "Native API",
    removal: "Remove dependency",
    "documented-non-package": "Non-package suggestion",
    "unverified-registry": "Not verified in npm",
    "feature-of-package": "Package feature",
  };
  return (
    <div className="flex flex-col gap-2 rounded border border-zinc-300 bg-white/50 p-2.5">
      <div>
        <h4 className="text-[10px] font-bold uppercase tracking-widest text-zinc-700">
          Native APIs &amp; non-package suggestions
        </h4>
        <p className="mt-0.5 text-[10px] leading-relaxed text-zinc-600">
          Not installable package candidates here. No disk savings are
          calculated or claimed.
        </p>
      </div>
      <ul className="flex flex-col gap-2">
        {suggestions.slice(0, 3).map((suggestion) => (
          <li key={`${suggestion.kind}:${suggestion.name}`} className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <code className="break-all text-[11px] font-semibold text-zinc-900">
                {suggestion.name}
              </code>
              <span className="rounded-sm border border-zinc-400 bg-white px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-700">
                {kindLabel[suggestion.kind]}
              </span>
            </div>
            {suggestion.description && (
              <p className="mt-0.5 text-[10px] leading-relaxed text-zinc-700">
                {suggestion.description}
              </p>
            )}
            <p className="mt-0.5 text-[10px] leading-relaxed text-zinc-600">
              {suggestion.caveat}
            </p>
          </li>
        ))}
      </ul>
      <AttributionLine attribution={attribution} showSources />
    </div>
  );
}

function AlternativeCard({
  base,
  alternative,
  enablePypi,
  onMeasureAlternative,
  isLowestMeasured = false,
  lowestTied = false,
}: {
  base: CompactEvidence;
  alternative: AdviceAlternative;
  enablePypi: boolean;
  onMeasureAlternative: (
    ecosystem: Ecosystem,
    pkg: string,
    meta?: AlternativeMeasureMeta
  ) => void;
  isLowestMeasured?: boolean;
  lowestTied?: boolean;
}) {
  const registry = alternative.ecosystem === "pypi" ? "PyPI" : "npm";
  if (
    alternative.status === "measured" &&
    alternative.candidate &&
    alternative.delta
  ) {
    return (
      <div className="flex flex-col gap-2.5 rounded border border-zinc-300 bg-white/50 p-2.5">
        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wide">
          <span className="rounded-sm border border-emerald-700/40 bg-emerald-50 px-1.5 py-0.5 text-emerald-900">
            Measured comparison · {registry}
          </span>
          {isLowestMeasured && (
            <span className="rounded-sm border border-amber-700/50 bg-amber-50 px-1.5 py-0.5 text-amber-900">
              {lowestTied
                ? "Lightest alternative (tied)"
                : "Lightest alternative"}
            </span>
          )}
        </div>
        <ComparisonCard
          base={base}
          candidate={alternative.candidate}
          delta={alternative.delta}
          caveat={alternative.caveat}
          attribution={alternative.attribution}
        />
      </div>
    );
  }
  const partial = alternative.status === "partial";
  return (
    <div className="flex flex-col gap-2 rounded border border-zinc-300 bg-white/50 p-2.5 text-[11px] leading-relaxed text-zinc-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="break-all text-xs font-bold text-[#18181B]">
          {registry} · {alternative.pkg}
        </code>
        <span className="rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-900">
          {partial ? "Partial estimate · not compared" : "Unmeasured alternative"}
        </span>
      </div>
      <p>
        {partial
          ? "The cached receipt for this alternative is a partial estimate (timeout), so no savings are calculated."
          : "No cached measured receipt was found for this alternative. Nothing starts automatically."}
      </p>
      <p className="text-[10px] text-zinc-600">
        Baseline receipt #{base.id} is preserved when you measure it.
      </p>
      {alternative.caveat && <CaveatNote caveat={alternative.caveat} />}
      <AttributionLine attribution={alternative.attribution} showSources />
      <button
        type="button"
        onClick={() =>
          onMeasureAlternative(alternative.ecosystem, alternative.pkg, {
            caveat: alternative.caveat,
            attribution: alternative.attribution,
          })
        }
        disabled={!enablePypi && alternative.ecosystem === "pypi"}
        aria-label={`Measure alternative ${alternative.pkg}`}
        className="min-h-11 w-full cursor-pointer rounded-sm bg-[#18181B] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider text-[#FAF8F2] transition hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-[#18181B] sm:w-auto"
      >
        {!enablePypi && alternative.ecosystem === "pypi" ? "PyPI profiling unavailable" : "Measure alternative"}
      </button>
    </div>
  );
}

export function AdvicePanel({
  receipt,
  onMeasureAlternative,
  enablePypi,
  reopen,
  onReturn,
  exactPair = null,
}: AdvicePanelProps) {
  const [phase, setPhase] = useState<RequestPhase>("idle");
  const [advice, setAdvice] = useState<AdviceResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const currentIdRef = useRef(receipt.id);
  currentIdRef.current = receipt.id;

  const abortPending = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  useEffect(() => {
    abortPending();
    setAdvice(null);
    setErrorMsg(null);
    setPhase("idle");
    return abortPending;
  }, [receipt.id, abortPending]);

  const exactAdvice = useMemo<AdviceResponse | null>(() => {
    if (!exactPair) return null;
    const baseOutcome = toCompactEvidence(exactPair.base);
    const candidateOutcome = toCompactEvidence(exactPair.candidate);
    if (!baseOutcome.ok || !candidateOutcome.ok) return null;
    return buildReadyAdvice(
      baseOutcome.value,
      candidateOutcome.value,
      exactPair.caveat ??
        "Review compatibility and migration effort before switching."
    );
  }, [exactPair]);

  const fetchAdvice = useCallback(async () => {
    abortPending();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestedId = receipt.id;
    setPhase("loading");
    setErrorMsg(null);

    try {
      const response = await fetch(
        `/api/advice?receiptId=${encodeURIComponent(requestedId)}`,
        {
          signal: controller.signal,
          cache: "no-store",
          headers: { Accept: "application/json" },
        }
      );
      let parsed: AdviceResponse | null = null;
      try {
        parsed = (await response.json()) as AdviceResponse;
      } catch {
        parsed = null;
      }
      if (
        controller.signal.aborted ||
        currentIdRef.current !== requestedId
      ) {
        return;
      }
      if (
        (!response.ok && !parsed?.state) ||
        !parsed ||
        typeof parsed.state !== "string" ||
        (parsed.base && parsed.base.id !== requestedId)
      ) {
        setAdvice(null);
        setErrorMsg(
          !response.ok
            ? "Could not load advice right now. Retry in a moment."
            : "Advice returned an unexpected response. Retry in a moment."
        );
        setPhase("error");
        return;
      }
      setAdvice(parsed);
      setPhase("done");
    } catch {
      if (controller.signal.aborted || currentIdRef.current !== requestedId) {
        return;
      }
      setAdvice(null);
      setErrorMsg(
        "Could not reach the advice service. Check your connection and retry."
      );
      setPhase("error");
    }
  }, [abortPending, receipt.id]);

  useEffect(() => {
    if (reopen) {
      void fetchAdvice();
    }
  }, [reopen, fetchAdvice]);


  const displayAdvice = exactAdvice ?? advice;

  if (exactAdvice?.base && exactAdvice.candidate && exactAdvice.delta) {
    return (
      <section
        aria-label="Exact receipt comparison"
        className="rounded-md border border-zinc-400/70 bg-[#F5F0E6] p-3 text-zinc-800"
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-mono text-[10px] font-bold uppercase tracking-widest text-[#18181B]">
            Exact receipts compared
          </h3>
          <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-600">
            two measured runs
          </span>
        </div>
        <ComparisonCard
          base={exactAdvice.base}
          candidate={exactAdvice.candidate}
          delta={exactAdvice.delta}
          caveat={exactPair?.caveat ?? exactAdvice.caveat}
          attribution={exactPair?.attribution}
        />
        {exactPair && (
          <button
            type="button"
            onClick={() => onReturn(exactPair.base)}
            className="mt-3 min-h-11 w-full cursor-pointer rounded-sm border border-zinc-600 px-3 py-2 font-mono text-xs font-bold [overflow-wrap:anywhere] hover:bg-white"
          >
            ← All alternatives for {exactPair.base.pkg}
          </button>
        )}
      </section>
    );
  }

  const renderAlternatives = (response: AdviceResponse) => {
    const base = response.base;
    if (!base) return null;
    const alternatives =
      response.alternatives && response.alternatives.length > 0
        ? response.alternatives.slice(0, 3)
        : response.candidate && response.delta
          ? [
              {
                pkg: response.candidate.pkg,
                ecosystem: response.candidate.ecosystem,
                status: "measured" as const,
                candidate: response.candidate,
                delta: response.delta,
                caveat:
                  response.caveat ??
                  "Review compatibility and migration effort before switching.",
                attribution:
                  response.attribution ?? {
                    project: "BootTax reviewed mapping",
                    license: "Project review",
                  },
              },
            ]
          : [];
    if (alternatives.length === 0) return null;
    const measured = alternatives.filter(
      (alternative): alternative is AdviceAlternative & {
        candidate: CompactEvidence;
        delta: AdviceDelta;
      } =>
        alternative.status === "measured" &&
        alternative.candidate !== undefined &&
        alternative.delta !== undefined
    );
    const lowestBytes =
      measured.length > 0
        ? Math.min(...measured.map((alternative) => alternative.candidate.diskBytes))
        : null;
    const lowestNames =
      lowestBytes === null
        ? []
        : measured
            .filter(
              (alternative) => alternative.candidate.diskBytes === lowestBytes
            )
            .map((alternative) => alternative.pkg);
    const lowestTied = lowestNames.length > 1;
    let footprintNote: string | null = null;
    if (lowestBytes !== null) {
      if (base.diskBytes < lowestBytes) {
        footprintNote = `Current package ${base.pkg} is already smaller than every measured candidate shown (${formatBytes(base.diskBytes)}).`;
      } else if (base.diskBytes === lowestBytes) {
        footprintNote = `Current package ${base.pkg} ties the lowest measured candidate at ${formatBytes(base.diskBytes)}.`;
      } else {
        footprintNote = `Smallest measured alternative here · ${lowestNames.join(" or ")} (${formatBytes(lowestBytes)})`;
      }
    }
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[10px] font-bold uppercase tracking-widest text-zinc-700">
          Alternatives checked for this receipt ({alternatives.length} shown)
        </p>
        {footprintNote && (
          <p className="rounded-sm border border-zinc-300 bg-white/60 px-2.5 py-2 text-[10px] leading-relaxed text-zinc-700">
            {footprintNote}
          </p>
        )}
        {alternatives.map((alternative) => (
          <AlternativeCard
            key={`${alternative.pkg}:${alternative.status}`}
            base={base}
            alternative={alternative}
            enablePypi={enablePypi}
            onMeasureAlternative={onMeasureAlternative}
            isLowestMeasured={
              lowestBytes !== null &&
              alternative.candidate?.diskBytes === lowestBytes
            }
            lowestTied={lowestTied}
          />
        ))}
      </div>
    );
  };

  const renderNative = (response: AdviceResponse) => (
    <NativeSuggestionList
      suggestions={(response.nativeApis ?? []).slice(0, 3)}
      fallbackAttribution={response.attribution}
    />
  );

  const renderMissingFallback = (response: AdviceResponse) => {
    if (
      response.state === "missing" &&
      !response.missingPkg &&
      !response.base
    ) {
      return (
        <div className="flex flex-col gap-2 text-[11px] leading-relaxed text-zinc-800">
          <p className="font-bold text-[#18181B]">
            This receipt could not be found in storage.
          </p>
          <p>
            It may have been mistyped or expired. Re-profile the package from
            the Profiler — nothing runs automatically.
          </p>
          <a
            href="/#profiler"
            className="inline-flex min-h-11 w-fit items-center rounded-sm border border-zinc-500 px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider text-zinc-800 transition hover:border-[#18181B]"
          >
            Open Profiler
          </a>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-2 text-[11px] leading-relaxed text-zinc-800">
        <p className="font-bold text-[#18181B]">
          No cached measurement for{" "}
          {response.missingPkg
            ? `\`${response.missingPkg}\``
            : "the paired package"}{" "}
          yet.
        </p>
        {response.base && (
          <p>
            Baseline{" "}
            <Link
              href={`/r/${response.base.id}`}
              className="underline decoration-zinc-400 underline-offset-2"
            >
              #{response.base.id}
            </Link>{" "}
            is preserved. Measuring the alternative is explicit — nothing starts
            automatically.
          </p>
        )}
        {response.caveat && <CaveatNote caveat={response.caveat} />}
        <div className="flex flex-wrap gap-2">
          {response.missingPkg && (
            <button
              type="button"
              onClick={() =>
                onMeasureAlternative(
                  receipt.ecosystem,
                  response.missingPkg as string,
                  { caveat: response.caveat, attribution: response.attribution }
                )
              }
              aria-label={`Measure alternative ${response.missingPkg}`}
              className="min-h-11 cursor-pointer rounded-sm bg-[#18181B] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider text-[#FAF8F2] transition hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
            >
              Measure alternative
            </button>
          )}
          <a
            href="/#profiler"
            className="inline-flex min-h-11 items-center rounded-sm border border-zinc-500 px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider text-zinc-800 transition hover:border-[#18181B]"
          >
            Open Profiler
          </a>
        </div>
      </div>
    );
  };

  return (
    <section
      aria-label="Lighter alternative advice"
      className="rounded-md border border-zinc-400/70 bg-[#F5F0E6] p-3 text-zinc-800"
    >
      {phase === "idle" && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={fetchAdvice}
            aria-label="Find lighter alternatives"
            className="min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] bg-[#18181B] px-3 py-2.5 font-mono text-[11px] font-bold uppercase tracking-wider text-[#FAF8F2] shadow-[0_3px_0_0_#b45309] transition-[transform,background-color,box-shadow] duration-150 hover:bg-zinc-700 active:translate-y-[2px] active:shadow-[0_1px_0_0_#b45309] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
          >
            Find lighter alternatives
            <span aria-hidden="true"> →</span>
          </button>
          <p className="text-[11px] leading-relaxed text-zinc-600">
            Checks saved receipts for up to three alternatives. No new installs.
          </p>
        </div>
      )}

      {phase === "loading" && (
        <p aria-busy="true" className="font-mono text-[11px] text-zinc-700">
          Checking cached alternatives…
        </p>
      )}

      {phase === "done" && displayAdvice && displayAdvice.state === "ready" && (
        <div className="flex flex-col gap-3">
          {renderAlternatives(displayAdvice)}
          {renderNative(displayAdvice)}
        </div>
      )}

      {phase === "done" &&
        displayAdvice &&
        displayAdvice.state === "missing" &&
        displayAdvice.alternatives &&
        displayAdvice.alternatives.length > 0 && (
          <div className="flex flex-col gap-3">
            {renderAlternatives(displayAdvice)}
            {renderNative(displayAdvice)}
          </div>
        )}

      {phase === "done" &&
        displayAdvice &&
        displayAdvice.state === "missing" &&
        (!displayAdvice.alternatives ||
          displayAdvice.alternatives.length === 0) &&
        renderMissingFallback(displayAdvice)}

      {phase === "done" && displayAdvice && displayAdvice.state === "partial" && (
        <div className="flex flex-col gap-3">
          {displayAdvice.alternatives &&
          displayAdvice.alternatives.length > 0 ? (
            <>
              {renderAlternatives(displayAdvice)}
              {renderNative(displayAdvice)}
            </>
          ) : (
            <p className="text-[11px] leading-relaxed text-zinc-800">
              A complete measured comparison is not available because one side
              is a partial estimate (timeout). No winner is claimed. Retry
              profiling later so both sides have measured receipts.
            </p>
          )}
        </div>
      )}

      {phase === "done" && displayAdvice && displayAdvice.state === "native" && (
        <div className="flex flex-col gap-2.5">
          <p className="text-[11px] leading-relaxed text-zinc-800">
            No verified npm package alternative was found in the offline
            manifest, but these native or non-package suggestions are
            available. No npm package is installed and no disk savings are
            calculated.
          </p>
          {renderNative(displayAdvice)}
        </div>
      )}

      {phase === "done" &&
        displayAdvice &&
        displayAdvice.state === "unsupported" && (
          <div className="flex flex-col gap-1.5 text-[11px] leading-relaxed text-zinc-800">
            <p className="break-words">
              No reviewed alternative for <strong>{receipt.pkg}</strong> yet.
            </p>
            <p className="text-zinc-600">Explore other comparisons from saved receipts. No install needed.</p>
            {([["zod", "valibot"], ["moment", "date-fns"]] as const).map(([base, target]) => {
              return (
                <Link
                  key={base}
                  prefetch={false}
                  href={`/compare/${base}/vs/${target}`}
                  className="flex min-h-11 items-center justify-between rounded border border-zinc-400 px-3 text-xs font-bold hover:bg-white focus-visible:outline-2"
                >
                  {base} vs {target} <span aria-hidden="true">→</span>
                </Link>
              );
            })}
          </div>
        )}

      {phase === "done" &&
        displayAdvice &&
        (displayAdvice.state === "unavailable" ||
          displayAdvice.state === "invalid") && (
          <div className="flex flex-col gap-2 text-[11px] leading-relaxed text-zinc-800">
            <p>
              {displayAdvice.state === "unavailable"
                ? "The advice service is temporarily unavailable. Retry in a moment."
                : "This receipt is not eligible for advice."}
            </p>
            <button
              type="button"
              onClick={fetchAdvice}
              className="min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
            >
              Retry advice
            </button>
          </div>
        )}

      {phase === "done" &&
        (!displayAdvice ||
          ![
            "ready",
            "missing",
            "partial",
            "native",
            "unsupported",
            "unavailable",
            "invalid",
          ].includes(displayAdvice.state)) && (
          <div className="flex flex-col gap-2 text-[11px] leading-relaxed text-zinc-800">
            <p role="alert">
              Advice returned an unexpected state. Retry in a moment.
            </p>
            <button
              type="button"
              onClick={fetchAdvice}
              className="min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
            >
              Retry advice
            </button>
          </div>
        )}

      {phase === "error" && (
        <div className="flex flex-col gap-2 text-[11px] leading-relaxed text-zinc-800">
          <p role="alert">{errorMsg}</p>
          <button
            type="button"
            onClick={fetchAdvice}
            className="min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] px-3 py-2 font-mono text-[11px] font-bold uppercase tracking-wider focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] sm:w-auto"
          >
            Retry advice
          </button>
        </div>
      )}
    </section>
  );
}
