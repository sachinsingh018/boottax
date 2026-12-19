"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ThermalReceipt } from "@/components/ThermalReceipt";
import {
  DEMO_PACKAGES,
  type Ecosystem,
  type Receipt,
  type SseProgressEvent,
} from "@/lib/types";
import { extractPackageFromCommand, isValidEcosystem } from "@/lib/validate";

interface ProfileClientProps {
  initialReceipt?: Receipt | null;
  enablePypi?: boolean;
}

export function ProfileClient({
  initialReceipt = null,
  enablePypi = false,
}: ProfileClientProps) {
  const [ecosystem, setEcosystem] = useState<Ecosystem>("npm");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [events, setEvents] = useState<SseProgressEvent[]>([]);
  const [receipt, setReceipt] = useState<Receipt | null>(initialReceipt);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const router = useRouter();

  const closeStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  }, []);

  useEffect(() => closeStream, [closeStream]);

  const startProfile = useCallback(
    (rawPkg: string, eco: Ecosystem) => {
      const cleaned = extractPackageFromCommand(rawPkg);
      if (!cleaned) {
        setErrorMsg(
          "Enter an npm package or MCP server name (e.g. @playwright/mcp)."
        );
        return;
      }

      closeStream();
      setInput(cleaned);
      setEcosystem(eco);
      setLoading(true);
      setErrorMsg(null);
      setEvents([]);

      const url = `/api/profile?ecosystem=${encodeURIComponent(eco)}&pkg=${encodeURIComponent(cleaned)}`;
      const es = new EventSource(url);
      esRef.current = es;

      // A stream that was already replaced (new run, unmount) must never touch state.
      const isActive = () => esRef.current === es;

      const finishStream = () => {
        if (!isActive()) return;
        setLoading(false);
        closeStream();
      };

      es.addEventListener("progress", (event) => {
        if (!isActive()) return;

        let parsed: SseProgressEvent;
        try {
          parsed = JSON.parse(
            (event as MessageEvent<string>).data
          ) as SseProgressEvent;
        } catch {
          setErrorMsg("Received malformed progress frame from profiler.");
          finishStream();
          return;
        }

        setEvents((prev) => [...prev, parsed]);

        if (parsed.stage === "complete" || parsed.stage === "fallback") {
          if (parsed.receipt) {
            setReceipt(parsed.receipt);
            // Re-render the server-rendered "Recent Clean-Room Receipts" feed
            // so the freshly sealed receipt appears without a manual reload.
            router.refresh();
          }
          finishStream();
        } else if (parsed.stage === "error") {
          setErrorMsg(
            parsed.error?.message ||
              parsed.message ||
              "Profiler reported an error without a message."
          );
          finishStream();
        }
      });

      es.onerror = () => {
        if (!isActive()) return;
        setErrorMsg(
          "Connection interrupted while profiling package. Check your network and retry."
        );
        finishStream();
      };
    },
    [closeStream, router]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // Guard implicit (Enter-key) submissions: a second run would boot a second VM.
    if (loading) return;
    startProfile(input, ecosystem);
  };

  // PyPI pills only appear once the v2 feature flag is on; otherwise they could
  // only ever fail with UNSUPPORTED_ECOSYSTEM.
  const demoPills = enablePypi
    ? DEMO_PACKAGES
    : DEMO_PACKAGES.filter((demo) => demo.ecosystem === "npm");

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <form
        onSubmit={handleSubmit}
        aria-busy={loading}
        className="flex flex-col gap-3"
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          {enablePypi && (
            <select
              aria-label="Ecosystem"
              value={ecosystem}
              onChange={(e) => {
                const next = e.target.value;
                if (isValidEcosystem(next)) setEcosystem(next);
              }}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-3 font-mono text-sm text-zinc-100 focus:border-amber-400 focus:outline-none"
            >
              <option value="npm">npm</option>
              <option value="pypi">pypi (uv)</option>
            </select>
          )}
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Paste package or command: npx -y @playwright/mcp"
            aria-label="Package name"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-4 py-3 font-mono text-sm text-zinc-100 placeholder-zinc-500 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading}
            className="w-full shrink-0 cursor-pointer rounded-md bg-amber-400 px-6 py-3 font-mono text-sm font-bold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
          >
            {loading ? "PROFILING..." : "PRINT RECEIPT"}
          </button>
        </div>

        {/* 6 pre-seeded instant demo pills */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-xs uppercase tracking-wider text-zinc-500">
            Instant demos:
          </span>
          {demoPills.map((demo) => (
            <button
              key={`${demo.ecosystem}:${demo.pkg}`}
              type="button"
              disabled={loading}
              onClick={() => startProfile(demo.pkg, demo.ecosystem)}
              className="max-w-full cursor-pointer truncate rounded border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 font-mono text-xs text-zinc-300 transition hover:border-amber-400/70 hover:text-amber-300 disabled:cursor-not-allowed disabled:opacity-50"
              title={demo.hint}
            >
              {demo.label}
            </button>
          ))}
        </div>

        <p className="font-mono text-[11px] text-zinc-500">
          Verdict scale:{" "}
          <span className="text-emerald-400">&lt;2 MB Feather</span> ·{" "}
          <span className="text-sky-400">2–10 MB Moderate</span> ·{" "}
          <span className="text-amber-400">10–35 MB Heavy</span> ·{" "}
          <span className="text-orange-400">35–100 MB Chonky</span> ·{" "}
          <span className="text-red-400">100+ MB Extreme</span>
        </p>
      </form>

      {/* Live SSE terminal log */}
      {(loading || events.length > 0) && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-zinc-800 bg-zinc-900/80 p-3 font-mono text-xs text-zinc-300"
        >
          {events.map((evt, idx) => (
            <div
              key={`${evt.stage}-${idx}`}
              className="flex items-center gap-2 py-0.5"
            >
              <span className="shrink-0 text-zinc-500">
                [{(evt.elapsedMs / 1000).toFixed(2)}s]
              </span>
              <span className="shrink-0 uppercase text-amber-400">
                {evt.stage}
              </span>
              <span className="min-w-0 break-words text-zinc-200">
                {evt.message}
              </span>
            </div>
          ))}
          {loading && events.length === 0 && (
            <div className="text-zinc-400">
              Opening clean-room telemetry stream...
            </div>
          )}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-md border border-red-800 bg-red-950/60 p-3 font-mono text-xs text-red-200"
        >
          {errorMsg}
        </div>
      )}

      {receipt && <ThermalReceipt receipt={receipt} />}
    </div>
  );
}
