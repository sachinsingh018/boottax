"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  computeRuntimeSelection,
  estimateTokensFromBytes,
  type RuntimeResponse,
  type RuntimeReport,
  type RuntimeToolMetric,
} from "@/lib/runtime-contract";
import { getRuntimeProfile } from "@/lib/runtime-allowlist";
import {
  buildRuntimeAnalysisFilename,
  buildRuntimeAnalysisReport,
} from "@/lib/runtime-report";
import { formatBytes, formatDuration } from "@/lib/format";
import type { Receipt } from "@/lib/types";

interface RuntimeTaxPanelProps {
  receipt: Receipt;
  enabled: boolean;
  onSummary?: (summary: { id: string; label: string } | null) => void;
}

type PanelPhase = "checking" | "idle" | "measuring" | "result" | "notice";

interface PanelNotice {
  state:
    | "unsupported"
    | "invalid"
    | "unavailable"
    | "error"
    | "timeout"
    | "limited"
    | "measuring";
  message: string;
  retryAfterSeconds?: number;
  retryKind: "none" | "status" | "measure";
}

const CARD_CLASS =
  "rounded-md border border-zinc-400/70 bg-[#F5F0E6] p-3 font-mono text-[11px] text-zinc-800";
const PRIMARY_BUTTON_CLASS =
  "min-h-11 w-full cursor-pointer rounded-sm border border-[#18181B] bg-[#18181B] px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-[#FAF8F2] shadow-[0_3px_0_0_#b45309] transition-[transform,background-color,box-shadow] duration-150 motion-reduce:transition-none hover:bg-zinc-700 active:translate-y-[2px] active:shadow-[0_1px_0_0_#b45309] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] disabled:cursor-not-allowed disabled:opacity-55 disabled:shadow-none sm:w-auto";
const SECONDARY_BUTTON_CLASS =
  "min-h-11 w-full cursor-pointer rounded-sm border border-zinc-600 px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-zinc-800 transition motion-reduce:transition-none hover:border-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B] disabled:cursor-not-allowed disabled:opacity-55 sm:w-auto";

const EXPORT_RESET_MS = 2000;

function formatSignedBytes(delta: number | null): string {
  if (delta === null) return "Unavailable";
  if (delta === 0) return "0 B (unchanged)";
  const sign = delta > 0 ? "+" : "−";
  return `${sign}${formatBytes(Math.abs(delta))}`;
}

function formatPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "—";
  if (pct > 0 && pct < 0.05) return "<0.1%";
  return `${pct.toFixed(1)}%`;
}

function formatInt(value: number | null): string {
  if (value === null) return "Unavailable";
  return value.toLocaleString("en-US");
}

function describeMcpError(code: string | null): string {
  switch (code) {
    case "startupTimeout":
    case "requestTimeout":
    case "totalTimeout":
      return "The MCP server did not complete the handshake or discovery within the bounded timeout.";
    case "entrypointUnavailable":
    case "packageUnreadable":
      return "The documented MCP entrypoint could not be resolved inside the installed package.";
    case "entrypointOutsidePackage":
      return "The package bin entrypoint resolved outside the installed package directory and was refused.";
    case "processExited":
      return "The MCP server exited before initialization completed.";
    case "unsupportedProtocolVersion":
      return "The server negotiated a missing or unsupported MCP protocol version.";
    case "protocolEraUnsupported":
      return "The server rejected initialize and listed only MCP protocol revisions this handshake-based probe does not support (for example the 2026-07-28 per-request-metadata revision).";
    case "initializeFailed":
      return "The server rejected the MCP initialize request.";
    case "invalidInitializeResult":
      return "The server returned a malformed initialize response.";
    case "invalidToolsList":
    case "toolsListError":
      return "The server initialized but tools/list did not return a valid inventory.";
    case "messageTooLarge":
    case "outputLimitExceeded":
      return "Server output exceeded the probe's bounded size limit.";
    case "spawnFailed":
    case "spawnUnavailable":
      return "The MCP server process could not be started in the disposable VM.";
    default:
      return code
        ? "MCP introspection failed inside the disposable VM; no tool inventory is claimed."
        : "The runtime measurement is partial.";
  }
}

function noticeFromResponse(parsed: RuntimeResponse | null): PanelNotice {
  const state = parsed?.state ?? "unavailable";
  const message =
    typeof parsed?.message === "string" && parsed.message.trim().length > 0
      ? parsed.message
      : "Runtime measurement is unavailable right now.";
  if (state === "unsupported" || state === "invalid") {
    return { state, message, retryKind: "none" };
  }
  if (state === "timeout") {
    return { state: "timeout", message, retryKind: "measure" };
  }
  if (state === "measuring") {
    return {
      state: "measuring",
      message,
      retryAfterSeconds: parsed?.retryAfterSeconds,
      retryKind: "status",
    };
  }
  if (parsed?.reason === "rate-limited") {
    return {
      state: "limited",
      message,
      retryAfterSeconds: parsed?.retryAfterSeconds,
      retryKind: "measure",
    };
  }
  if (state === "error") {
    return { state: "error", message, retryKind: "measure" };
  }
  return { state: "unavailable", message, retryKind: "measure" };
}

function statusBadgeClass(kind: string): string {
  if (kind === "complete") {
    return "border-emerald-700/50 bg-emerald-50 text-emerald-900";
  }
  if (kind === "partial" || kind === "measuring" || kind === "limited") {
    return "border-amber-600/60 bg-amber-50 text-amber-900";
  }
  if (kind === "error" || kind === "timeout") {
    return "border-red-700/50 bg-red-50 text-red-900";
  }
  return "border-zinc-400 bg-white/70 text-zinc-700";
}

function EvidenceRow({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="flex flex-wrap gap-x-1.5 gap-y-0.5">
      <dt className="font-semibold text-zinc-700">{label}:</dt>
      <dd className="min-w-0 break-words text-zinc-800">{value}</dd>
    </div>
  );
}

function ToolRow({
  tool,
  totalBytes,
  checked,
  onToggle,
}: {
  tool: RuntimeToolMetric;
  totalBytes: number;
  checked: boolean;
  onToggle: () => void;
}) {
  const share = totalBytes > 0 ? (100 * tool.serializedBytes) / totalBytes : 0;
  return (
    <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded border border-zinc-300 bg-white has-checked:border-amber-600 has-checked:bg-amber-50 px-2 py-2 text-[11px] leading-snug">
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[#18181B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
      />
      <span className="min-w-0 flex-1 break-all font-semibold text-zinc-900">
        {tool.name}
      </span>
      <span className="shrink-0 text-right tabular-nums text-zinc-700">
        {formatBytes(tool.serializedBytes)}
        <span className="block text-[10px] text-zinc-600">
          ~{estimateTokensFromBytes(tool.serializedBytes).toLocaleString("en-US")} est · {share.toFixed(1)}%
        </span>
      </span>
    </label>
  );
}

export function RuntimeTaxPanel({ receipt, enabled, onSummary }: RuntimeTaxPanelProps) {
  const profile = useMemo(() => getRuntimeProfile(receipt.pkg), [receipt.pkg]);
  const canRender =
    enabled &&
    receipt.ecosystem === "npm" &&
    receipt.status === "MEASURED" &&
    profile !== null;

  const [hidden, setHidden] = useState(false);
  const [phase, setPhase] = useState<PanelPhase>("checking");
  const [status, setStatus] = useState<RuntimeResponse | null>(null);
  const [report, setReport] = useState<RuntimeReport | null>(null);
  useEffect(() => {
    const ctx = report?.context;
    onSummary?.(ctx ? {
      id: receipt.id,
      label: ctx.toolCount + (ctx.complete ? " tools" : " captured") + " · ~" + ctx.estimatedTokens.toLocaleString("en-US") + " tokens",
    } : null);
  }, [onSummary, receipt.id, report]);
  const [reportCached, setReportCached] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const [exportStatus, setExportStatus] = useState<"idle" | "done" | "failed">(
    "idle"
  );
  const abortRef = useRef<AbortController | null>(null);
  const currentIdRef = useRef(receipt.id);
  const exportTimerRef = useRef<number | undefined>(undefined);
  currentIdRef.current = receipt.id;

  useEffect(
    () => () => {
      window.clearTimeout(exportTimerRef.current);
    },
    []
  );

  const applyReport = useCallback(
    (nextReport: RuntimeReport, cached: boolean) => {
      setReport(nextReport);
      setReportCached(cached);
      setSelected(
        nextReport.context
          ? nextReport.context.tools.map((_, index) => index)
          : []
      );
      setNotice(null);
      setPhase("result");
    },
    []
  );

  const loadStatus = useCallback(async () => {
    if (!canRender) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestedId = receipt.id;
    setPhase("checking");
    setNotice(null);
    try {
      const response = await fetch(
        `/api/runtime?receiptId=${encodeURIComponent(requestedId)}`,
        { cache: "no-store", signal: controller.signal }
      );
      let parsed: RuntimeResponse | null = null;
      try {
        parsed = (await response.json()) as RuntimeResponse;
      } catch {
        parsed = null;
      }
      if (controller.signal.aborted || currentIdRef.current !== requestedId) {
        return;
      }
      if (response.status === 404 && parsed?.state === "disabled") {
        setHidden(true);
        return;
      }
      if (!parsed) {
        setPhase("notice");
        setStatus(null);
        setNotice({
          state: "error",
          message: "Could not load runtime tax status. Retry the status check.",
          retryKind: "status",
        });
        return;
      }
      if (parsed.state === "disabled") {
        setHidden(true);
        return;
      }
      if (parsed.state === "complete" || parsed.state === "partial") {
        if (parsed.report) {
          setStatus(parsed);
          applyReport(parsed.report, parsed.cached === true);
          return;
        }
      }
      if (parsed.state === "eligible") {
        setStatus(parsed);
        setPhase("idle");
        return;
      }
      setStatus(parsed);
      setPhase("notice");
      const nextNotice = noticeFromResponse(parsed);
      setNotice({
        ...nextNotice,
        retryKind: nextNotice.retryKind === "none" ? "none" : "status",
      });
    } catch {
      if (controller.signal.aborted || currentIdRef.current !== requestedId) {
        return;
      }
      setPhase("notice");
      setStatus(null);
      setNotice({
        state: "unavailable",
        message:
          "Could not reach the runtime tax status endpoint. Check your connection and retry.",
        retryKind: "status",
      });
    }
  }, [applyReport, canRender, receipt.id]);

  useEffect(() => {
    setHidden(false);
    setPhase("checking");
    setStatus(null);
    setReport(null);
    setReportCached(false);
    setSelected([]);
    setNotice(null);
    if (!canRender) return;
    void loadStatus();
    return () => {
      abortRef.current?.abort();
    };
  }, [canRender, loadStatus, receipt.id]);

  const runMeasure = useCallback(async () => {
    if (!canRender) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const requestedId = receipt.id;
    setPhase("measuring");
    setNotice(null);
    setExportStatus("idle");
    try {
      const response = await fetch("/api/runtime", {
        method: "POST",
        cache: "no-store",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ receiptId: requestedId }),
      });
      let parsed: RuntimeResponse | null = null;
      try {
        parsed = (await response.json()) as RuntimeResponse;
      } catch {
        parsed = null;
      }
      if (controller.signal.aborted || currentIdRef.current !== requestedId) {
        return;
      }
      if (!parsed) {
        setPhase("notice");
        setNotice({
          state: "error",
          message:
            "Runtime measurement returned an unreadable response. No measurement claim is made.",
          retryKind: "measure",
        });
        return;
      }
      if (parsed.state === "disabled") {
        setHidden(true);
        return;
      }
      if (
        response.ok &&
        (parsed.state === "complete" || parsed.state === "partial") &&
        parsed.report
      ) {
        setStatus(parsed);
        applyReport(parsed.report, parsed.cached === true);
        return;
      }
      setStatus(parsed);
      setPhase("notice");
      setNotice(noticeFromResponse(parsed));
    } catch {
      if (controller.signal.aborted || currentIdRef.current !== requestedId) {
        return;
      }
      setPhase("notice");
      setNotice({
        state: "unavailable",
        message:
          "Could not reach the runtime measurement endpoint. Check your connection and retry.",
        retryKind: "measure",
      });
    }
  }, [applyReport, canRender, receipt.id]);

  const selection = useMemo(() => {
    if (!report?.context) return null;
    return computeRuntimeSelection(report.context, selected);
  }, [report, selected]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggleTool = useCallback((index: number) => {
    setSelected((prev) =>
      prev.includes(index)
        ? prev.filter((item) => item !== index)
        : [...prev, index].sort((a, b) => a - b)
    );
  }, []);

  const downloadAnalysis = useCallback(() => {
    if (!report) return;
    window.clearTimeout(exportTimerRef.current);
    try {
      const payload = buildRuntimeAnalysisReport(
        receipt,
        report,
        selected,
        { origin: window.location?.origin ?? null }
      );
      const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = buildRuntimeAnalysisFilename(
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
    exportTimerRef.current = window.setTimeout(
      () => setExportStatus("idle"),
      EXPORT_RESET_MS
    );
  }, [receipt, report, selected]);

  if (!canRender || hidden) return null;

  const experiment = status?.experiment;
  const limitations = experiment?.limitations ?? [
    ...(profile?.limitations ?? []),
    "Only startup and tool discovery are exercised; no MCP tool is invoked.",
    "Startup measurements do not prove package safety.",
  ];

  if (phase === "checking") {
    return (
      <section aria-label="Runtime tax" className={CARD_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-bold uppercase tracking-widest text-[#18181B]">
            Runtime tax
          </h3>
          <span className="rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900">
            Experimental
          </span>
        </div>
        <p className="mt-2 leading-relaxed text-zinc-700" role="status">
          Checking runtime measurement availability…
        </p>
      </section>
    );
  }

  if (phase === "measuring") {
    return (
      <section
        aria-label="Runtime tax"
        aria-busy="true"
        className={CARD_CLASS}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-bold uppercase tracking-widest text-[#18181B]">
            Runtime tax
          </h3>
          <span
            className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${statusBadgeClass("measuring")}`}
          >
            Measuring
          </span>
        </div>
        <p className="mt-2 leading-relaxed text-zinc-700" role="status">
          Installing {receipt.pkg}@{receipt.resolvedVersion} in another
          disposable VM, starting its documented MCP entrypoint and listing
          tools. This can take up to about a minute.
        </p>
        <p className="mt-1 text-[11px] leading-relaxed text-zinc-600">
          No MCP tool is invoked. Startup measurements do not prove package
          safety.
        </p>
      </section>
    );
  }

  if (phase === "idle") {
    return (
      <section aria-label="Runtime tax" className={CARD_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-bold uppercase tracking-widest text-[#18181B]">
            Runtime tax
          </h3>
          <span className="rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900">
            Experimental
          </span>
        </div>
        <p className="mt-2 leading-relaxed text-zinc-700">
          Measure what happens when {receipt.pkg}@{receipt.resolvedVersion}{" "}
          actually starts: additional retained disk, startup timing, network
          observations and the size of its MCP tool schemas.
        </p>
        <p className="mt-1.5 leading-relaxed text-zinc-700">
          This runs the supported package inside another disposable VM with
          fixed, credential-free MCP stdio arguments. It installs the exact
          version, initializes the server and lists tools. It never invokes MCP
          tools, uses host files or supplies credentials.
        </p>
        <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-zinc-600">
          {limitations.slice(0, 4).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={runMeasure}
            aria-label={`Measure startup runtime tax for ${receipt.pkg}`}
            className={PRIMARY_BUTTON_CLASS}
          >
            Measure startup behavior
          </button>
          <span className="text-[11px] leading-relaxed text-zinc-600">
            Explicit action · up to one additional disposable VM
          </span>
        </div>
      </section>
    );
  }

  if (phase === "notice" && notice) {
    const badgeLabel =
      notice.state === "unsupported"
        ? "Unsupported"
        : notice.state === "invalid"
          ? "Invalid baseline"
          : notice.state === "timeout"
            ? "Timed out"
            : notice.state === "limited"
              ? "Rate limited"
              : notice.state === "measuring"
                ? "Measuring"
                : "Unavailable";
    return (
      <section aria-label="Runtime tax" className={CARD_CLASS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-bold uppercase tracking-widest text-[#18181B]">
            Runtime tax
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900">
              Experimental
            </span>
            <span
              className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${statusBadgeClass(notice.state)}`}
            >
              {badgeLabel}
            </span>
          </div>
        </div>
        <p
          role={notice.state === "error" ? "alert" : "status"}
          className="mt-2 leading-relaxed text-zinc-800"
        >
          {notice.message}
        </p>
        {notice.retryAfterSeconds !== undefined && (
          <p className="mt-1 text-[11px] leading-relaxed text-zinc-600">
            Suggested wait: {notice.retryAfterSeconds}s. No automatic retry is
            performed.
          </p>
        )}
        {notice.retryKind !== "none" && (
          <div className="mt-2.5">
            <button
              type="button"
              onClick={
                notice.retryKind === "status"
                  ? () => void loadStatus()
                  : () => void runMeasure()
              }
              className={SECONDARY_BUTTON_CLASS}
            >
              {notice.retryKind === "status"
                ? "Check status again"
                : notice.state === "measuring"
                  ? "Check again"
                  : "Retry measurement"}
            </button>
          </div>
        )}
      </section>
    );
  }

  if (!report) return null;

  const filesystem = report.filesystem;
  const network = report.network;
  const mcp = report.mcp;
  const context = report.context;
  const initialized =
    mcp.negotiatedProtocolVersion !== null &&
    mcp.protocolSupported === true &&
    mcp.initializationMs !== null;
  const startupFailed = report.status === "partial" && !initialized;
  const discoveryFailed =
    report.status === "partial" &&
    initialized &&
    (mcp.error !== null || !mcp.complete);
  const resultBadge = report.status === "complete"
    ? "Complete"
    : startupFailed
      ? "Partial — startup failed"
      : discoveryFailed
        ? "Partial — discovery incomplete"
        : "Partial";
  const resultTone =
    report.status === "complete"
      ? "complete"
      : startupFailed
        ? "error"
        : "partial";
  const destinations = network.observedOutboundDestinations;
  const destinationSummary = network.available
    ? destinations.length === 0
      ? "None observed"
      : `${destinations.length} observed`
    : "Not observed";
  const contextTools = context?.tools ?? [];
  const largestTools = context
    ? contextTools
        .slice()
        .sort((a, b) => b.serializedBytes - a.serializedBytes)
        .slice(0, 5)
    : [];
  const toolLimitReached =
    context !== null &&
    report.mcp.tools.length >= report.experiment.maxTools;

  return (
    <section aria-label="Runtime tax" className={CARD_CLASS}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold uppercase tracking-widest text-[#18181B]">
          Runtime tax
        </h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="rounded-sm border border-amber-600/60 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-900">
            Experimental
          </span>
          <span
            className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${statusBadgeClass(resultTone)}`}
          >
            {resultBadge}
          </span>
          {reportCached && (
            <span className="rounded-sm border border-zinc-400 bg-white/70 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-700">
              Cached
            </span>
          )}
        </div>
      </div>

      <p className="mt-1.5 break-all text-[11px] leading-relaxed text-zinc-600">
        {report.package.name}@{report.package.resolvedVersion} · measured{" "}
        {report.measuredAt.slice(0, 10)} UTC · separate disposable VM
      </p>

      <dl className="mt-2.5 grid grid-cols-2 gap-2 [overflow-wrap:anywhere]">
        <div className="min-w-0 rounded border border-zinc-300 bg-white/50 p-2">
          <dt className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">
            Additional disk
          </dt>
          <dd className="mt-0.5 break-words text-sm font-extrabold tabular-nums text-[#18181B]">
            {formatSignedBytes(filesystem.additionalRetainedApparentBytes)}
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-600">
            retained after startup
          </dd>
        </div>
        <div className="min-w-0 rounded border border-zinc-300 bg-white/50 p-2">
          <dt className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">
            Startup time
          </dt>
          <dd className="mt-0.5 break-words text-sm font-extrabold tabular-nums text-[#18181B]">
            {mcp.startupMs === null
              ? "Unavailable"
              : formatDuration(mcp.startupMs)}
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-600">
            launch to initialize response
            {mcp.initializationMs !== null
              ? ` · initialize ${formatDuration(mcp.initializationMs)}`
              : ""}
          </dd>
        </div>
        <div className="min-w-0 rounded border border-zinc-300 bg-white/50 p-2">
          <dt className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">
            Destinations
          </dt>
          <dd className="mt-0.5 break-words text-sm font-extrabold tabular-nums text-[#18181B]">
            {destinationSummary}
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-600">
            {network.available
              ? `${formatInt(network.connectionAttempts)} connect attempts · ${network.successfulTcpConnections === null ? "TCP outcomes unavailable" : `${formatInt(network.successfulTcpConnections)} TCP connected`}`
              : "network observer unavailable in this VM"}
          </dd>
        </div>
        <div className="min-w-0 rounded border border-zinc-300 bg-white/50 p-2">
          <dt className="text-[10px] font-bold uppercase tracking-widest text-zinc-600">
            Files created / removed
          </dt>
          <dd className="mt-0.5 break-words text-sm font-extrabold tabular-nums text-[#18181B]">
            {filesystem.filesCreated === null || filesystem.filesRemoved === null
              ? "Unavailable"
              : `${formatInt(filesystem.filesCreated)} / ${formatInt(filesystem.filesRemoved)}`}
          </dd>
          <dd className="mt-0.5 text-[10px] leading-snug text-zinc-600">
            isolated home/cache growth:{" "}
            {formatSignedBytes(filesystem.homeDirectory.deltaBytes)}
          </dd>
        </div>
      </dl>

      {network.available && destinations.length > 0 && (
        <p className="mt-1.5 break-all text-[11px] leading-relaxed text-zinc-700">
          Outbound destinations: {destinations.slice(0, 6).join(", ")}
          {destinations.length > 6 ? ` +${destinations.length - 6} more` : ""}
        </p>
      )}

      {report.status === "partial" && (
        <div className="mt-2 rounded border border-amber-600/60 bg-amber-50/80 p-2 text-[11px] leading-relaxed text-amber-950">
          <p className="font-bold uppercase tracking-wide">
            {startupFailed
              ? "Startup did not complete"
              : discoveryFailed
                ? "Tool discovery did not complete"
                : "Partial runtime measurement"}
          </p>
          <p className="mt-0.5">
            {mcp.error
              ? describeMcpError(mcp.error)
              : discoveryFailed
                ? "Tool listing stopped before a complete inventory was captured."
                : "Some runtime observations were incomplete. No complete measurement claim is made."}
          </p>
          {mcp.error && (
            <p className="mt-0.5 text-[10px] text-amber-900/80">
              Recorded code: {mcp.error}
            </p>
          )}
        </div>
      )}

      {context && selection && (
        <div className="mt-3 border-t border-dashed border-zinc-400 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[11px] font-bold uppercase tracking-widest text-[#18181B]">
              Context tax
            </h4>
            <span
              className={`rounded-sm border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                context.complete
                  ? "border-emerald-700/50 bg-emerald-50 text-emerald-900"
                  : "border-amber-600/60 bg-amber-50 text-amber-900"
              }`}
            >
              {context.complete
                ? "Complete inventory"
                : "Partial inventory"}
            </span>
          </div>
          {!context.complete && (
            <p className="mt-1 text-[11px] leading-relaxed text-amber-950">
              {toolLimitReached
                ? `Captured the first ${context.toolCount} tools before a probe limit; this is not the server's complete inventory.`
                : "Tool discovery stopped or was truncated; the captured list is not necessarily the server's complete inventory."}
            </p>
          )}
          {context.toolCount === 0 ? (
            <p className="mt-2 text-[11px] leading-relaxed text-zinc-700">
              {context.complete
                ? "No tools exposed by this server in the captured tools/list result."
                : "No valid tool definitions were captured before discovery stopped; this is not a confirmed empty inventory."}
            </p>
          ) : (
            <>
              <div className="mt-2 rounded-md border border-zinc-300 bg-white/70 p-3">
                <p className="text-[11px] font-semibold text-zinc-700">
                  {context.toolCount} {context.complete ? "tools" : "tools captured"} · {context.totalSchemaBytes.toLocaleString("en-US")} schema bytes
                </p>
                <div role="status" aria-live="polite" className="mt-2">
                  <p className="text-[11px] uppercase tracking-wide">Estimated tokens · {selection.selectedToolCount} selected</p>
                  <p className="mt-1 break-words text-lg font-bold tabular-nums">
                    {selection.selectedEstimatedTokens.toLocaleString("en-US")}
                    <span className="text-xs font-normal text-zinc-600"> of {context.estimatedTokens.toLocaleString("en-US")}</span>
                  </p>
                  <div aria-hidden="true" className="my-2 h-2 overflow-hidden rounded-full bg-zinc-200">
                    <div className="h-full bg-amber-500" style={{ width: (100 - (selection.potentialReductionPct ?? 0)) + "%" }} />
                  </div>
                  {selection.potentialReductionBytes > 0 ? (
                    <p className="text-xs font-bold text-emerald-900">
                      {formatPct(selection.potentialReductionPct)} fewer schema bytes · ~{selection.potentialReductionEstimatedTokens.toLocaleString("en-US")} fewer tokens
                    </p>
                  ) : <p className="font-sans text-xs text-zinc-700">Uncheck tools to estimate a smaller context.</p>}
                  <p className="mt-1 text-[11px] text-zinc-600">{formatBytes(selection.selectedSchemaBytes)} selected · estimate rounded up at 4 bytes per token</p>
                </div>
              </div>
              <details className="mt-1">
                <summary className="cursor-pointer py-2 font-sans text-xs font-semibold underline underline-offset-2">Largest tool schemas</summary>
                <ol className="space-y-1 text-[11px]">
                  {largestTools.map((tool, i) => (
                    <li key={i} className="flex justify-between gap-2">
                      <span className="break-all">{tool.name}</span>
                      <span className="shrink-0">{formatBytes(tool.serializedBytes)}</span>
                    </li>
                  ))}
                </ol>
              </details>
              <details className="mt-1 rounded border border-zinc-400 bg-white/60">
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-[11px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
                  <span>
                    Choose tools ({selection.selectedToolCount} of{" "}
                    {selection.totalToolCount} selected)
                  </span>
                  <span className="text-[10px] font-normal normal-case text-zinc-600">
                    local simulation
                  </span>
                </summary>
                <div className="border-t border-zinc-300 p-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => setSelected(contextTools.map((_, index) => index))}>
                      Select all
                    </button>
                    <button type="button" className={SECONDARY_BUTTON_CLASS} onClick={() => setSelected([])}>
                      Clear selection
                    </button>
                  </div>
                  <div className="mt-2 flex max-h-64 flex-col gap-1.5 overflow-y-auto p-1">
                    {contextTools.map((tool, index) => (
                      <ToolRow
                        key={`${tool.name}-${index}`}
                        tool={tool}
                        totalBytes={context.totalSchemaBytes}
                        checked={selectedSet.has(index)}
                        onToggle={() => toggleTool(index)}
                      />
                    ))}
                  </div>
                </div>
              </details>

              <p className="mt-2 font-sans text-xs leading-relaxed text-zinc-700">
                Local simulation only. No tools run or change. Actual model usage varies by client and tokenizer.
              </p>
            </>
          )}
        </div>
      )}

      <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <button
          type="button"
          onClick={downloadAnalysis}
          aria-label={`Download runtime and context analysis JSON for ${receipt.pkg}`}
          className={SECONDARY_BUTTON_CLASS}
        >
          {exportStatus === "done"
            ? "Analysis JSON downloaded ✓"
            : "Download analysis JSON"}
        </button>
        <p role="status" aria-live="polite" className="sr-only">
          {exportStatus === "done"
            ? "Runtime analysis JSON downloaded."
            : exportStatus === "failed"
              ? "Runtime analysis JSON download failed."
              : ""}
        </p>
      </div>

      <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">
        Only installation, startup, MCP initialization and tools/list discovery
        were exercised. Features requiring an MCP tool invocation may download
        additional assets later. Startup measurements do not prove package
        safety.
      </p>

      <details className="mt-2 rounded border border-zinc-300 bg-white/50">
        <summary className="flex min-h-11 cursor-pointer items-center px-2.5 py-2 text-[11px] font-bold uppercase tracking-wider text-zinc-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]">
          View evidence
        </summary>
        <div className="border-t border-zinc-300 p-2.5">
          <dl className="flex flex-col gap-1 text-[11px] leading-relaxed">
            <EvidenceRow
              label="Post-install apparent bytes"
              value={
                filesystem.postInstallApparentBytes === null
                  ? "Unavailable"
                  : `${formatBytes(filesystem.postInstallApparentBytes)} (${filesystem.postInstallApparentBytes.toLocaleString("en-US")} bytes)`
              }
            />
            <EvidenceRow
              label="Post-startup apparent bytes"
              value={
                filesystem.postStartupApparentBytes === null
                  ? "Unavailable"
                  : `${formatBytes(filesystem.postStartupApparentBytes)} (${filesystem.postStartupApparentBytes.toLocaleString("en-US")} bytes)`
              }
            />
            <EvidenceRow
              label="Additional retained apparent bytes"
              value={formatSignedBytes(filesystem.additionalRetainedApparentBytes)}
            />
            <EvidenceRow
              label="Allocated bytes"
              value={
                filesystem.postInstallAllocatedBytes === null ||
                filesystem.postStartupAllocatedBytes === null
                  ? "Unavailable (stat blocks unavailable)"
                  : `${formatSignedBytes(filesystem.additionalRetainedAllocatedBytes)} · ${filesystem.postInstallAllocatedBytes.toLocaleString("en-US")} → ${filesystem.postStartupAllocatedBytes.toLocaleString("en-US")} bytes`
              }
            />
            <EvidenceRow
              label="node_modules delta"
              value={formatSignedBytes(filesystem.nodeModules.deltaBytes)}
            />
            <EvidenceRow
              label="Isolated home/cache delta"
              value={formatSignedBytes(filesystem.homeDirectory.deltaBytes)}
            />
            <EvidenceRow
              label="Sandbox workspace delta"
              value={formatSignedBytes(filesystem.workspace.deltaBytes)}
            />
            <EvidenceRow
              label="Home subdirectories"
              value={filesystem.homeCacheDirectories
                .map((dir) => `${dir.name} ${formatSignedBytes(dir.deltaBytes)}`)
                .join(" · ")}
            />
            <EvidenceRow
              label="Files created / removed / changed"
              value={`${formatInt(filesystem.filesCreated)} / ${formatInt(filesystem.filesRemoved)} / ${formatInt(filesystem.filesChanged)}`}
            />
            {filesystem.createdPaths.length > 0 && (
              <EvidenceRow
                label="Created paths (sample)"
                value={filesystem.createdPaths.slice(0, 5).join(", ")}
              />
            )}
            {filesystem.removedPaths.length > 0 && (
              <EvidenceRow
                label="Removed paths (sample)"
                value={filesystem.removedPaths.slice(0, 5).join(", ")}
              />
            )}
            <EvidenceRow
              label="Measured roots"
              value={`${filesystem.measuredRoots.join(", ")} (excludes ${filesystem.excludedFromMeasurement.join("; ")})`}
            />
            <EvidenceRow
              label="Network coverage"
              value={
                network.available
                  ? `${network.method} · ${formatInt(network.connectionAttempts)} connect attempts · ${network.successfulTcpConnections === null ? "TCP outcomes unavailable" : `${formatInt(network.successfulTcpConnections)} TCP connected`} · ${formatInt(network.dnsQueryAttempts)} DNS attempts`
                  : "Unavailable (observer not present in this VM)"
              }
            />
            <EvidenceRow
              label="Observed destinations"
              value={
                network.available
                  ? destinations.length === 0
                    ? "None observed"
                    : destinations.join(", ")
                  : "Unavailable"
              }
            />
            <EvidenceRow
              label="DNS query names"
              value={
                network.dnsQueries.length > 0
                  ? network.dnsQueries.join(", ")
                  : network.available
                    ? "Not captured (only DNS attempt counts observed)"
                    : "Unavailable"
              }
            />
            <EvidenceRow
              label="Network transfer bytes"
              value="Not directly measured (never inferred from disk growth)"
            />
            <EvidenceRow
              label="MCP server"
              value={
                [
                  mcp.serverInfo.name,
                  mcp.serverInfo.version ? `v${mcp.serverInfo.version}` : null,
                ]
                  .filter(Boolean)
                  .join(" ") || "Identity not provided"
              }
            />
            <EvidenceRow
              label="Protocol"
              value={`requested ${mcp.requestedProtocolVersion} · negotiated ${mcp.negotiatedProtocolVersion ?? "none"} · ${mcp.protocolSupported === true ? "supported" : mcp.protocolSupported === false ? "unsupported" : "unknown"}`}
            />
            {mcp.serverSupportedProtocolVersions.length > 0 && (
              <EvidenceRow
                label="Server-declared protocol versions"
                value={mcp.serverSupportedProtocolVersions.join(", ")}
              />
            )}
            <EvidenceRow
              label="Discovery"
              value={`${mcp.toolsListCaptured ? "tools/list captured" : "no tools/list result"} · ${mcp.complete ? "complete" : "incomplete"} · truncated ${mcp.truncated ? "yes" : "no"} · pages ${formatInt(mcp.paginationRequests)} · next cursor ${mcp.nextCursorPresent ? "present" : "absent"}`}
            />
            <EvidenceRow
              label="Protocol anomalies"
              value={`${mcp.serverRequestsObserved} server requests · ${mcp.stdoutNonJsonLines} non-JSON lines · ${mcp.malformedJsonRpcMessages} malformed JSON-RPC · ${mcp.invalidToolsSkipped} invalid tools skipped`}
            />
            <EvidenceRow
              label="Serialization"
              value="Compact JSON (JSON.stringify) of each exact tools/list tool object, UTF-8 bytes, no whitespace or client wrapper."
            />
            <EvidenceRow
              label="Token estimate"
              value="ceil(UTF-8 schema bytes / 4), labelled ESTIMATED. Not exact billed tokens across all models or MCP clients."
            />
            {mcp.error && (
              <EvidenceRow label="MCP error code" value={mcp.error} />
            )}
            <EvidenceRow
              label="Experiment boundaries"
              value={`guest ${report.experiment.guestTimeoutSec}s · host ${report.experiment.hostTimeoutMs}ms · MCP startup ${report.experiment.mcpStartupTimeoutMs}ms · request ${report.experiment.mcpRequestTimeoutMs}ms · total ${report.experiment.mcpTotalTimeoutMs}ms · max tools ${report.experiment.maxTools} · max pages ${report.experiment.maxPaginationRequests} · max schema depth ${report.experiment.maxSchemaDepth} · max message ${report.experiment.maxMessageBytes} bytes`}
            />
            <EvidenceRow
              label="Fixed entrypoint"
              value={`${report.experiment.entrypointBin}${report.experiment.fixedArgs.length > 0 ? ` ${report.experiment.fixedArgs.join(" ")}` : ""}`}
            />
          </dl>
          {(filesystem.notes.length > 0 ||
            network.notes.length > 0 ||
            mcp.notes.length > 0) && (
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-zinc-600">
              {[...filesystem.notes, ...network.notes, ...mcp.notes]
                .slice(0, 10)
                .map((note) => (
                  <li key={note}>{note}</li>
                ))}
            </ul>
          )}
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[11px] leading-relaxed text-zinc-600">
            {report.limitations.slice(0, 8).map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] leading-relaxed text-zinc-600">
            Original receipt{" "}
            <a
              href={`/r/${receipt.id}`}
              className="underline decoration-zinc-400 underline-offset-2 hover:text-zinc-950"
            >
              #{receipt.id}
            </a>{" "}
            · runtime measured {report.measuredAt} UTC. The original install
            receipt was not modified.
          </p>
        </div>
      </details>
    </section>
  );
}
