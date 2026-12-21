"use client";

import { AskAgent } from "@/components/AskAgent";
import { BuiltInPublic } from "@/components/BuiltInPublic";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AdvicePanel,
  type AlternativeMeasureMeta,
} from "@/components/AdvicePanel";
import { LighterSection } from "@/components/LighterSection";
import { LiveFlowPipeline } from "@/components/LiveFlowPipeline";
import {
  ThermalReceipt,
  type ReceiptProvenance,
} from "@/components/ThermalReceipt";
import type { AdviceAttribution } from "@/lib/advice-contract";
import { formatBytes, formatDuration } from "@/lib/format";
import {
  DEMO_PACKAGES,
  type Ecosystem,
  type Receipt,
  type SseProgressEvent,
  type SseStage,
} from "@/lib/types";
import {
  extractCommandSpec,
  isValidEcosystem,
  validatePackageSpec,
} from "@/lib/validate";

interface ProfileClientProps {
  initialReceipt?: Receipt | null;
  initialProvenance?: ReceiptProvenance;
  storageState?: "ok" | "unavailable";
  enablePypi?: boolean;
  enableOptimizer?: boolean;
  enableRuntime?: boolean;
  hero?: ReactNode;
  onVmActivityChange?: (active: boolean) => void;
  belowControls?: ReactNode;
  onExplore?: () => void;
}

const PRIMARY_DEMOS = [
  {
    ecosystem: "npm",
    pkg: "@modelcontextprotocol/server-filesystem",
    label: "Filesystem MCP",
    hint: "Official MCP server",
  },
  { ecosystem: "npm", pkg: "zod", label: "Zod", hint: "Schema validator" },
  { ecosystem: "npm", pkg: "valibot", label: "Valibot", hint: "Lean validator" },
] as const;

const PYPI_PRIMARY_DEMOS = [
  { ecosystem: "pypi", pkg: "requests", label: "requests", hint: "HTTP client" },
  { ecosystem: "pypi", pkg: "fastapi", label: "fastapi", hint: "Web framework" },
  { ecosystem: "pypi", pkg: "pydantic", label: "pydantic", hint: "Data validation" },
  { ecosystem: "pypi", pkg: "httpx", label: "httpx", hint: "Async HTTP client" },
] as const;

const featureExamples = [
  { focus: "optimize", label: "Optimize an install", pkg: "pg@8.23.1", example: "pg@8.23.1" },
  { focus: "alternatives", label: "Find alternatives", pkg: "zod", example: "Zod" },
  { focus: "hooks", label: "Inspect install scripts", pkg: "esbuild@0.28.2", example: "esbuild" },
  { focus: "runtime", label: "Estimate MCP tokens", pkg: "@modelcontextprotocol/server-filesystem", example: "Filesystem MCP" },
] as const;
type FeatureFocus = typeof featureExamples[number]["focus"];

const FEATURED_RECOMMENDATIONS = [
  { ecosystem: "npm", base: "zod", target: "valibot" },
  { ecosystem: "npm", base: "axios", target: "ofetch" },
  { ecosystem: "npm", base: "chalk", target: "picocolors" },
  { ecosystem: "npm", base: "moment", target: "date-fns" },
] as const;

const STAGE_STATUS: Record<SseStage, string> = {
  validating: "Validating package…",
  cache_hit: "Retrieved from cache",
  waiting_inflight: "Joining an existing run",
  booting_vm: "Booting disposable VM…",
  installing: "Installing in clean room…",
  measuring: "Measuring installed tree…",
  complete: "Sealing receipt…",
  fallback: "Recording partial estimate…",
  error: "Profiling failed",
};

function formatReceiptAnnouncement(receipt: Receipt, partial: boolean): string {
  const join = receipt.ecosystem === "pypi" ? "==" : "@";
  return `${receipt.pkg}${join}${receipt.resolvedVersion} — ${formatBytes(receipt.diskBytes)} installed size${partial ? " (partial estimate)" : ""}.`;
}

export function ProfileClient({
  initialReceipt = null,
  initialProvenance = "saved",
  storageState = "ok",
  enablePypi = false,
  enableOptimizer = false,
  enableRuntime = false,
  hero,
  onVmActivityChange,
  belowControls,
  onExplore,
}: ProfileClientProps) {
  const [ecosystem, setEcosystem] = useState<Ecosystem>(
    initialReceipt?.ecosystem === "pypi" && enablePypi ? "pypi" : "npm"
  );
  const [input, setInput] = useState("");
  const [refreshPin, setRefreshPin] = useState("");
  useEffect(() => {
    if (!enableOptimizer) return;
    const pin = new URLSearchParams(window.location.search).get("optimize");
    if (!pin) return;
    const checked = validatePackageSpec(pin, "npm");
    if (!checked.ok || checked.version === "latest" || checked.requestedSpec !== pin) return;
    setInput(pin);
    setEcosystem("npm");
    setRefreshPin(pin);
  }, [enableOptimizer]);
  const refreshing = !!refreshPin && input === refreshPin && ecosystem === "npm";
  const [loading, setLoading] = useState(false);
  const [events, setEvents] = useState<SseProgressEvent[]>([]);
  const [receipt, setReceipt] = useState<Receipt | null>(initialReceipt);
  const [provenance, setProvenance] =
    useState<ReceiptProvenance>(initialProvenance);
  const [retrievalMs, setRetrievalMs] = useState<number | null>(null);
  const [animate, setAnimate] = useState(false);
  const [revealSeq, setRevealSeq] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [vmActive, setVmActive] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [feature, setFeature] = useState<FeatureFocus>();
  const [reopenAdviceId, setReopenAdviceId] = useState<string | null>(null);
  const [exactPair, setExactPair] = useState<{
    base: Receipt;
    candidate: Receipt;
    caveat?: string;
    attribution?: AdviceAttribution;
  } | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const inFlightRef = useRef(false);
  const pendingBaselineRef = useRef<{
    baseline: Receipt;
    caveat?: string;
    attribution?: AdviceAttribution;
  } | null>(null);
  const retainedProvenanceRef = useRef<ReceiptProvenance | null>(null);
  const router = useRouter();

  const reportVmActivity = useCallback(
    (active: boolean) => {
      setVmActive(active);
      onVmActivityChange?.(active);
    },
    [onVmActivityChange]
  );

  const closeStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      inFlightRef.current = false;
      closeStream();
      onVmActivityChange?.(false);
    },
    [closeStream, onVmActivityChange]
  );

  const startProfile = useCallback(
    (
      rawPkg: string,
      eco: Ecosystem,
      options?: {
        pairedBaseline?: {
          baseline: Receipt;
          caveat?: string;
          attribution?: AdviceAttribution;
        } | null;
        autoAdvice?: boolean;
        focus?: FeatureFocus;
      }
    ) => {
      if (inFlightRef.current) return;
      setMoreOpen(false);
      const shouldAutoOpenAdvice = options?.autoAdvice === true;
      const detected = extractCommandSpec(rawPkg);
      const cleaned = detected.pkg;
      if (!cleaned) {
        setErrorMsg(
          "Enter an npm package or MCP server name (e.g. @modelcontextprotocol/server-filesystem)."
        );
        return;
      }

      let effectiveEco: Ecosystem = eco;
      if (detected.ecosystem === "pypi" && enablePypi) {
        effectiveEco = "pypi";
      } else if (detected.ecosystem === "npm") {
        effectiveEco = "npm";
      }

      const validated = validatePackageSpec(cleaned, effectiveEco);
      if (!validated.ok) {
        setErrorMsg(validated.error);
        return;
      }

      inFlightRef.current = true;
      closeStream();
      reportVmActivity(false);
      pendingBaselineRef.current = options?.pairedBaseline ?? null;
      setFeature(undefined);
      setReopenAdviceId(null);
      setExactPair(null);
      setInput(cleaned);
      setEcosystem(effectiveEco);
      setLoading(true);
      setErrorMsg(null);
      setEvents([]);
      setStatusNote(null);
      setRetrievalMs(null);
      setAnimate(false);
      retainedProvenanceRef.current = receipt ? provenance : null;
      if (receipt) setProvenance("previous");

      const url = `/api/profile?ecosystem=${encodeURIComponent(effectiveEco)}&pkg=${encodeURIComponent(cleaned)}`;
      const es = new EventSource(url);
      esRef.current = es;

      // A stream that was already replaced (new run, unmount) must never touch state.
      const isActive = () => esRef.current === es;
      let sawCacheHit = false;
      let sawWaiting = false;
      let sawVmWork = false;

      const finishStream = () => {
        if (!isActive()) return;
        inFlightRef.current = false;
        setLoading(false);
        closeStream();
        reportVmActivity(false);
      };

      es.addEventListener("progress", (event) => {
        if (!isActive()) return;

        let parsed: SseProgressEvent;
        try {
          parsed = JSON.parse(
            (event as MessageEvent<string>).data
          ) as SseProgressEvent;
        } catch {
          pendingBaselineRef.current = null;
          if (retainedProvenanceRef.current) {
            setProvenance(retainedProvenanceRef.current);
          }
          retainedProvenanceRef.current = null;
          setErrorMsg(
            "Received malformed progress frame from profiler. Retry the run."
          );
          finishStream();
          return;
        }

        setEvents((prev) => [...prev, parsed]);

        if (parsed.stage === "waiting_inflight") sawWaiting = true;
        if (parsed.stage === "cache_hit") sawCacheHit = true;
        if (
          parsed.stage === "booting_vm" ||
          parsed.stage === "installing" ||
          parsed.stage === "measuring"
        ) {
          sawVmWork = true;
          reportVmActivity(true);
        }
        if (
          parsed.stage === "cache_hit" ||
          parsed.stage === "waiting_inflight" ||
          parsed.stage === "validating"
        ) {
          reportVmActivity(false);
        }

        if (parsed.stage === "complete" || parsed.stage === "fallback") {
          if (parsed.receipt) {
            const next = parsed.receipt;
            const partial =
              parsed.stage === "fallback" || next.status !== "MEASURED";
            const nextProvenance: ReceiptProvenance = partial
              ? "partial"
              : sawWaiting
                ? "shared"
                : sawCacheHit
                  ? "retrieved"
                  : sawVmWork
                    ? "measured"
                    : "saved";
            const pairedBaseline = pendingBaselineRef.current;
            pendingBaselineRef.current = null;
            if (
              pairedBaseline &&
              next.status === "MEASURED" &&
              pairedBaseline.baseline.id !== next.id &&
              next.ecosystem === effectiveEco && next.pkg === validated.pkg &&
              pairedBaseline.baseline.pkg !== next.pkg
            ) {
              setExactPair({
                base: pairedBaseline.baseline,
                candidate: next,
                caveat: pairedBaseline.caveat,
                attribution: pairedBaseline.attribution,
              });
            }
            retainedProvenanceRef.current = null;
            setRefreshPin("");
            setFeature(next.status === "MEASURED" ? options?.focus : undefined);
            setReceipt(next);
            setProvenance(nextProvenance);
            setRetrievalMs(
              nextProvenance === "retrieved" || nextProvenance === "shared"
                ? parsed.elapsedMs
                : null
            );
            setAnimate(true);
            setRevealSeq((seq) => seq + 1);
            setStatusNote(formatReceiptAnnouncement(next, partial));
            if (
              shouldAutoOpenAdvice &&
              next.status === "MEASURED" &&
              (next.ecosystem === "npm" || enablePypi)
            ) {
              setReopenAdviceId(next.id);
            }
            finishStream();
            // Refresh server-rendered Explore data without re-animating this receipt.
            router.refresh();
          } else {
            if (retainedProvenanceRef.current) {
              setProvenance(retainedProvenanceRef.current);
            }
            retainedProvenanceRef.current = null;
            setErrorMsg(
              "Profiler finished without returning a receipt. Retry the run."
            );
            finishStream();
          }
        } else if (parsed.stage === "error") {
          pendingBaselineRef.current = null;
          if (retainedProvenanceRef.current) {
            setProvenance(retainedProvenanceRef.current);
          }
          retainedProvenanceRef.current = null;
          const baseMessage =
            parsed.error?.message ||
            parsed.message ||
            "Profiler reported an error without a message.";
          const retry = parsed.error?.retryAfterSeconds;
          const retrySuffix =
            typeof retry === "number" && !/retry/i.test(baseMessage)
              ? ` Retry in ${retry}s.`
              : "";
          setErrorMsg(
            `${baseMessage}${retrySuffix} The typed package is preserved.`
          );
          setStatusNote(null);
          finishStream();
        }
      });

      es.onerror = () => {
        if (!isActive()) return;
        pendingBaselineRef.current = null;
        if (retainedProvenanceRef.current) {
          setProvenance(retainedProvenanceRef.current);
        }
        retainedProvenanceRef.current = null;
        setErrorMsg(
          "Connection interrupted while profiling package. No receipt was issued for this run — check your network and retry."
        );
        setStatusNote(null);
        finishStream();
      };
    },
    [closeStream, enablePypi, provenance, receipt, reportVmActivity, router]
  );

  const measureAlternative = useCallback(
    (eco: Ecosystem, pkg: string, meta?: AlternativeMeasureMeta) => {
      if (!receipt) return;
      startProfile(pkg, eco, {
        pairedBaseline: {
          baseline: receipt,
          caveat: meta?.caveat,
          attribution: meta?.attribution,
        },
      });
    },
    [receipt, startProfile]
  );

  function returnToAlternatives(base: Receipt) {
    // Restore the pinned receipt locally. Only the read-only advice list needs refreshing.
    setExactPair(null);
    setFeature(undefined);
    setReceipt(base);
    setEcosystem(base.ecosystem);
    setInput(base.requestedSpec);
    setProvenance("saved");
    setRetrievalMs(null);
    setEvents([]);
    setAnimate(false);
    setStatusNote("Showing saved alternatives for " + base.pkg);
    setReopenAdviceId(base.id);
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // Guard implicit (Enter-key) submissions: a second run would boot a second VM.
    if (loading || inFlightRef.current) return;
    startProfile(input, ecosystem, refreshing ? { focus: "optimize" } : undefined);
  };

  const activePrimaryDemos =
    ecosystem === "pypi" && enablePypi ? PYPI_PRIMARY_DEMOS : PRIMARY_DEMOS;
  const demoPills = enablePypi
    ? DEMO_PACKAGES.filter((demo) => demo.ecosystem === ecosystem)
    : DEMO_PACKAGES.filter((demo) => demo.ecosystem === "npm");
  const primaryKeys = new Set<string>(
    activePrimaryDemos.map((demo) => `${demo.ecosystem}:${demo.pkg}`)
  );
  const secondaryDemos = demoPills.filter(
    (demo) => !primaryKeys.has(`${demo.ecosystem}:${demo.pkg}`)
  );
  const filteredFeatured = FEATURED_RECOMMENDATIONS.filter(
    (item) => item.ecosystem === ecosystem
  );

  const latestEvent = events.length > 0 ? events[events.length - 1] : null;
  let statusLine = statusNote ?? "";
  if (loading) {
    const stage = latestEvent?.stage;
    const base = stage ? STAGE_STATUS[stage] : "Starting profiler…";
    const elapsed =
      latestEvent && Number.isFinite(latestEvent.elapsedMs)
        ? ` · ${formatDuration(latestEvent.elapsedMs)} elapsed`
        : "";
    statusLine = `${base}${elapsed}`;
  } else if (errorMsg) {
    statusLine = "";
  }

  const isVmWorking =
    loading &&
    (latestEvent?.stage === "booting_vm" ||
      latestEvent?.stage === "installing" ||
      latestEvent?.stage === "measuring");
  const isPartialReceipt =
    receipt !== null &&
    (receipt.status !== "MEASURED" || provenance === "partial");
  const ledTone = errorMsg && !loading
    ? "error"
    : isPartialReceipt
      ? "partial"
      : vmActive || isVmWorking
        ? "vm"
        : loading
          ? "busy"
          : receipt
            ? "done"
            : "idle";
  const ledClass =
    ledTone === "vm" || ledTone === "busy"
      ? "bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.75)]"
      : ledTone === "done"
        ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.65)]"
        : ledTone === "error" || ledTone === "partial"
          ? "bg-red-400"
          : "bg-zinc-600";
  const showAdvice =
    receipt !== null &&
    receipt.status === "MEASURED" &&
    (receipt.ecosystem === "npm" || enablePypi) &&
    provenance !== "previous" &&
    provenance !== "partial";
  const showLighter =
    receipt !== null &&
    receipt.status === "MEASURED" &&
    provenance !== "previous" &&
    provenance !== "partial";
  // Cached, shared, saved and permalink receipts can reach the optimizer when
  // their baseline passes server-side freshness/measurement checks. The server
  // remains authoritative; the panel distinguishes expired/partial/unsupported.
  const showOptimize =
    enableOptimizer &&
    receipt !== null &&
    receipt.ecosystem === "npm" &&
    provenance !== "previous";
  const showLighterSection = showLighter || showOptimize;
  const ledLabel =
    ledTone === "vm"
      ? "VM run"
      : ledTone === "busy"
        ? "Busy"
        : ledTone === "done"
          ? provenance === "measured"
            ? "Sealed"
            : provenance === "retrieved" || provenance === "shared"
              ? "Cached"
              : provenance === "partial"
                ? "Partial"
                : provenance === "sample"
                  ? "Sample"
                  : "Printed"
          : ledTone === "error"
            ? "Error"
            : ledTone === "partial"
              ? "Partial"
              : "Idle";

  return (
    <div className="w-full">
      <div className="grid gap-3 lg:grid-cols-[52fr_48fr] lg:items-start lg:gap-12">
        <div className="flex min-w-0 flex-col gap-3">
          {hero}

          <form
            onSubmit={handleSubmit}
            aria-busy={loading}
            className="flex flex-col gap-2.5"
          >
            <div className="flex flex-col gap-1.5">
              <label
                htmlFor="boottax-package-input"
                className="font-mono text-xs uppercase tracking-[0.16em] text-zinc-300"
              >
                Package or command
                <span className="ml-2 inline-block normal-case tracking-normal text-zinc-400">
                  {ecosystem === "npm" ? "Pin · zod@4.6.7" : "Pin · requests==2.32.3"}
                </span>
              </label>
              <div className="flex flex-wrap gap-2 sm:flex-nowrap sm:gap-3">
                {enablePypi && (
                  <select
                    aria-label="Registry"
                    value={ecosystem}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (isValidEcosystem(next)) setEcosystem(next);
                    }}
                    className="min-h-11 shrink-0 whitespace-nowrap rounded-md border border-zinc-700 bg-zinc-900/90 px-3 py-2.5 font-mono text-base text-zinc-100 shadow-[inset_0_1px_2px_rgba(0,0,0,0.5)] transition-colors hover:border-zinc-500 focus:border-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 sm:text-sm"
                  >
                    <option value="npm">npm</option>
                    <option value="pypi">pypi (uv)</option>
                  </select>
                )}
                <input
                  id="boottax-package-input"
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={ecosystem === "npm" ? "e.g. axios" : "e.g. requests"}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  enterKeyHint="go"
                  className="min-h-11 min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900/90 px-3.5 py-2.5 font-mono text-base text-zinc-100 shadow-[inset_0_1px_2px_rgba(0,0,0,0.5)] transition-colors placeholder:text-zinc-500 hover:border-zinc-500 focus:border-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 sm:text-sm"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="min-h-11 w-full shrink-0 cursor-pointer rounded-md border border-amber-300/60 bg-amber-400 px-5 py-2.5 font-sans text-sm font-bold text-zinc-950 shadow-[0_4px_0_0_#b45309,0_8px_18px_-8px_rgba(251,191,36,0.55)] transition-[transform,background-color,box-shadow] duration-150 hover:bg-amber-300 active:translate-y-[3px] active:shadow-[0_1px_0_0_#b45309,inset_0_2px_5px_rgba(0,0,0,0.25)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300 disabled:translate-y-0 disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none sm:w-auto"
                >
                  {loading ? "Profiling…" : "Print receipt"}
                </button>
              </div>
            </div>

            {refreshing && !loading && (
              <p className="text-xs text-amber-200">Print a fresh receipt to reopen the optimizer. An uncached run uses a sandbox.</p>
            )}
            <div className="flex gap-2 sm:hidden">
              <button
                type="button"
                aria-expanded={moreOpen}
                aria-controls="primary-examples boottax-more-examples featured-examples"
                onClick={() => setMoreOpen((open) => !open)}
                className="min-h-11 rounded-md border border-zinc-700 px-3 font-mono text-xs text-zinc-200 focus-visible:outline-2 focus-visible:outline-amber-400"
              >
                Examples {moreOpen ? "−" : "+"}
              </button>
            </div>

            <div id="primary-examples" className={`${moreOpen ? "flex" : "hidden"} flex-wrap items-center gap-1.5 sm:flex`}>
              <span className="mr-0.5 font-mono text-xs uppercase tracking-[0.14em] text-zinc-400">
                Examples
              </span>
              {activePrimaryDemos.map((demo) => (
                <button
                  key={`${demo.ecosystem}:${demo.pkg}`}
                  type="button"
                  disabled={loading}
                  title={demo.hint}
                  onClick={() => startProfile(demo.pkg, demo.ecosystem)}
                  className="min-h-11 cursor-pointer rounded-md border border-zinc-700 bg-zinc-900/80 px-2.5 py-2 font-mono text-xs text-zinc-200 transition-[border-color,background-color,color,transform] duration-150 hover:-translate-y-px hover:border-amber-400/70 hover:bg-zinc-900 hover:text-amber-200 active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {demo.label}
                </button>
              ))}
              {secondaryDemos.length > 0 && (
                <button
                  type="button"
                  aria-expanded={moreOpen}
                  aria-controls="boottax-more-examples featured-examples"
                  onClick={() => setMoreOpen((open) => !open)}
                  className="min-h-11 cursor-pointer rounded-md border border-zinc-700 hidden bg-transparent px-2.5 sm:inline-block py-2 font-mono text-xs text-zinc-300 transition hover:border-amber-400/70 hover:text-amber-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {moreOpen ? "Fewer examples" : "More examples"}
                </button>
              )}
            </div>

            {secondaryDemos.length > 0 && (
              <div
                id="boottax-more-examples"
                className={`${moreOpen ? "flex" : "hidden"} flex-wrap gap-2 rounded-md border border-zinc-800 bg-zinc-900/50 p-2.5`}
              >
                {secondaryDemos.map((demo) => (
                  <button
                    key={`${demo.ecosystem}:${demo.pkg}`}
                    type="button"
                    disabled={loading}
                    onClick={() => startProfile(demo.pkg, demo.ecosystem)}
                    title={demo.hint}
                    className="max-w-full cursor-pointer truncate rounded border border-zinc-700 bg-zinc-900 px-2.5 py-2 font-mono text-xs text-zinc-200 transition hover:border-amber-400/70 hover:text-amber-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {demo.label}
                  </button>
                ))}
              </div>
            )}
          </form>

          {ecosystem === "npm" && (
            <section aria-label="Guided examples" className="flex flex-col gap-2">
              <p className="font-mono text-xs uppercase tracking-[0.14em] text-zinc-400">Try a feature</p>
              <div className="grid grid-cols-2 gap-1.5 [&>button:last-child:nth-child(odd)]:col-span-2">
                {featureExamples.filter(item => item.focus !== "optimize" || enableOptimizer)
                  .filter(item => item.focus !== "runtime" || enableRuntime)
                  .map(item => (
                    <button
                      key={item.focus}
                      type="button"
                      disabled={loading}
                      onClick={() => startProfile(item.pkg, "npm", {
                        focus: item.focus, autoAdvice: item.focus === "alternatives",
                      })}
                      className="min-h-11 rounded-md border border-zinc-700 bg-zinc-900/60 px-2.5 py-2 text-left text-xs font-semibold text-zinc-100 hover:border-amber-400/60 focus-visible:outline-2 focus-visible:outline-amber-400 disabled:opacity-50"
                    >
                      {item.label}
                      <span className="mt-0.5 block font-mono text-[11px] font-normal text-amber-300">{item.example} →</span>
                    </button>
                  ))}
              </div>
              <p className="text-xs text-zinc-400">Each example profiles one package. Extra tests are opt-in.</p>
            </section>
          )}

          {filteredFeatured.length > 0 && (
            <div id="featured-examples" className={`${moreOpen ? "flex" : "hidden"} flex-col gap-2`}>
              <p className="text-xs text-zinc-400">Compare against saved alternatives</p>
              <div className="flex flex-wrap gap-1.5">
                {filteredFeatured.map((item) => (
                  <button
                    key={`${item.ecosystem}:${item.base}:${item.target}`}
                    type="button"
                    disabled={loading}
                    onClick={() =>
                      startProfile(item.base, item.ecosystem, {
                        autoAdvice: true,
                      })
                    }
                    title={`Profile ${item.base}, then show alternatives such as ${item.target}`}
                    className="min-h-11 cursor-pointer rounded-md border border-zinc-700 bg-zinc-900/60 px-2.5 py-2 font-mono text-xs text-zinc-200 transition-[border-color,background-color,transform] duration-150 hover:-translate-y-px hover:border-amber-400/70 hover:text-amber-100 active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {item.base}
                    <span aria-hidden="true" className="text-amber-400">
                      {" "}
                      →{" "}
                    </span>
                    <span className="text-zinc-400">{item.target}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5 sm:gap-2 has-[p:empty:only-child]:hidden min-w-0">
            <p
              role="status"
              aria-live="polite"
              className="font-mono text-xs leading-relaxed text-zinc-300 empty:hidden"
            >
              {statusLine}
            </p>

            <LiveFlowPipeline
              events={events}
              loading={loading}
              failed={Boolean(errorMsg) && !loading}
            />

            {errorMsg && (
              <div
                role="alert"
                className="rounded-md border border-red-700/70 bg-red-950/50 p-3 font-mono text-xs leading-relaxed text-red-100"
              >
                {errorMsg}
              </div>
            )}

            {events.length > 0 && (
              <details className="rounded-md border border-zinc-800 bg-zinc-900/50">
                <summary className="cursor-pointer px-3 py-2 font-mono text-[11px] uppercase tracking-wider text-zinc-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400">
                  Run details ({events.length} event
                  {events.length === 1 ? "" : "s"})
                </summary>
                <ol className="flex flex-col gap-1 border-t border-zinc-800 px-3 py-2 font-mono text-[11px] text-zinc-300">
                  {events.map((evt, idx) => (
                    <li
                      key={`${evt.stage}-${idx}`}
                      className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
                    >
                      <span className="tabular-nums text-zinc-500">
                        [{(evt.elapsedMs / 1000).toFixed(2)}s]
                      </span>
                      <span className="uppercase text-amber-300">
                        {evt.stage}
                      </span>
                      <span className="min-w-0 break-words text-zinc-200">
                        {evt.message}
                      </span>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </div>
          <div className="hidden lg:block">{belowControls}</div>
          <div className="hidden lg:block"><AskAgent /></div>
          <div className="hidden lg:block">
            <BuiltInPublic
              enableOptimizer={enableOptimizer}
              enableRuntime={enableRuntime}
              onExplore={onExplore}
            />
          </div>
        </div>

        {/* Printer + paper: full receipt in normal document flow (no nested scroll) */}
        <div className="min-w-0 w-full lg:max-w-[490px] lg:justify-self-end">
          <div className="printer-housing relative rounded-2xl border border-zinc-700/80 p-2 sm:p-3">
            <div className="printer-header mb-2 flex items-center justify-between gap-2 rounded-lg px-2 py-1.5">
              <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-300">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-2.5 rounded-sm bg-zinc-500 shadow-[inset_0_1px_1px_rgba(255,255,255,0.25)]"
                />
                Thermal printer
              </span>
              <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-300">
                {ledLabel}
                <span className="flex h-4 w-4 items-center justify-center rounded-full border border-zinc-600 bg-zinc-950 shadow-[inset_0_1px_3px_rgba(0,0,0,0.9)]">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-full ${ledClass} ${
                      ledTone === "vm" || ledTone === "busy" ? "led-pulse" : ""
                    }`}
                  />
                </span>
              </span>
            </div>
            <div className="printer-mouth rounded-xl p-1.5 sm:p-2.5">
              <div
                aria-hidden="true"
                className="printer-slot mx-auto mb-2 h-2 w-[92%] rounded-full"
              />
              <div
                aria-hidden="true"
                className="perforated-edge mx-auto mb-0 h-2 w-full max-w-[480px] opacity-80"
              />
              {receipt ? (
                <div className="relative">
                  {loading && provenance === "previous" && (
                    <p className="mb-2 text-center font-mono text-[10px] uppercase tracking-widest text-amber-200/85">
                      Previous receipt · new run in progress
                    </p>
                  )}
                  <ThermalReceipt
                    key={`${receipt.id}:${revealSeq}`}
                    receipt={receipt}
                    provenance={provenance}
                    retrievalMs={retrievalMs}
                    animate={animate}
                    enablePypi={enablePypi}
                    enableRuntime={enableRuntime}
                    enableOptimizer={enableOptimizer}
                    feature={feature}
                    reopenAdvice={reopenAdviceId === receipt.id}
                    onAdviceOpened={() => setReopenAdviceId(null)}
                    afterSummary={
                      showLighterSection ? (
                        <LighterSection
                          onRefresh={(pin) => startProfile(pin, "npm", { focus: "optimize" })}
                          preferOptimizer={feature === "optimize"}
                          receipt={receipt}
                          enableOptimizer={enableOptimizer}
                          enablePypi={enablePypi}
                          advice={
                            showAdvice ? (
                              <AdvicePanel
                                receipt={receipt}
                                enablePypi={enablePypi}
                                reopen={reopenAdviceId === receipt.id}
                                onReturn={returnToAlternatives}
                                onMeasureAlternative={measureAlternative}
                                exactPair={
                                  exactPair &&
                                  exactPair.candidate.id === receipt.id
                                    ? exactPair
                                    : null
                                }
                              />
                            ) : undefined
                          }
                        />
                      ) : undefined
                    }
                  />
                </div>
              ) : (
                <div className="paper-texture mx-auto w-full max-w-[480px] bg-[#FAF8F2] px-5 py-7 font-mono text-[#18181B] shadow-[0_18px_40px_-18px_rgba(0,0,0,0.65)]">
                  {storageState === "unavailable" ? (
                    <>
                      <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-zinc-700">
                        Paper feed
                      </p>
                      <p className="mt-3 text-base font-semibold">
                        Recent measurements unavailable
                      </p>
                      <p className="mt-1.5 text-xs leading-relaxed text-zinc-700">
                        The receipt feed could not be reached. The profiling form
                        still works — print a fresh receipt or retry in a
                        moment.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-zinc-700">
                        Unprinted paper stub
                      </p>
                      <p className="mt-3 text-base font-semibold">
                        {loading
                          ? "Printing your receipt…"
                          : "No receipt selected yet."}
                      </p>
                      <p className="mt-1.5 text-xs leading-relaxed text-zinc-700">
                        Enter a package or command to measure its disk size,
                        dependencies and recorded install hooks in a disposable
                        microVM.
                      </p>
                      {!loading && (
                        <button
                          type="button"
                          onClick={() =>
                            startProfile(
                              "@modelcontextprotocol/server-filesystem",
                              "npm"
                            )
                          }
                          className="mt-4 min-h-11 cursor-pointer rounded-md bg-[#18181B] px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-[#FAF8F2] transition hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#18181B]"
                        >
                          Try Filesystem MCP
                        </button>
                      )}
                    </>
                  )}
                  <svg
                    aria-hidden="true"
                    focusable="false"
                    viewBox={`0 0 ${TEAR_WIDTH} ${TEAR_HEIGHT}`}
                    preserveAspectRatio="none"
                    className="mt-5 block h-3 w-full"
                  >
                    <path d={TEAR_PATH_FOR_STUB} fill="#FAF8F2" />
                  </svg>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="lg:hidden"><AskAgent /></div>
        <div className="lg:hidden">
          <BuiltInPublic
            enableOptimizer={enableOptimizer}
            enableRuntime={enableRuntime}
            onExplore={onExplore}
          />
        </div>
      </div>
    </div>
  );
}

const TEAR_WIDTH = 240;
const TEAR_HEIGHT = 10;
const TEAR_PATH_FOR_STUB = (() => {
  const step = TEAR_WIDTH / 30;
  let d = `M0 0H${TEAR_WIDTH}`;
  for (let i = 0; i <= 30; i += 1) {
    const x = Number((TEAR_WIDTH - i * step).toFixed(2));
    const y = i % 2 === 0 ? 2 : TEAR_HEIGHT;
    d += `L${x} ${y}`;
  }
  return `${d}Z`;
})();
