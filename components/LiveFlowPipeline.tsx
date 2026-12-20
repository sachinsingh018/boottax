// components/LiveFlowPipeline.tsx
// Shared stage definitions used by the profiler pipeline and Under the Hood.
// Stage labels/activation are driven only by observed SSE events and elapsedMs.
import { formatDuration } from "@/lib/format";
import type { SseProgressEvent, SseStage } from "@/lib/types";

export type PipelineStageId = "validate" | "cache" | "vm" | "install" | "receipt";

export interface StageCommand {
  label: string;
  code: string;
}

export interface StageDefinition {
  id: PipelineStageId;
  label: string;
  sseStages: readonly SseStage[];
  summary: string;
  detail: string;
  sourceHints: readonly string[];
  commands: readonly StageCommand[];
}

export const STAGE_DEFINITIONS: readonly StageDefinition[] = [
  {
    id: "validate",
    label: "Validate",
    sseStages: ["validating"],
    summary: "Allowlist gate, then npm registry check.",
    detail:
      "Every package or command is extracted and checked against a strict package-spec allowlist before Redis, the registry or a VM is touched. npm packages are checked against the public registry ahead of a VM run; typos and missing packages fail without booting a microVM. PyPI runs are gated behind ENABLE_PYPI_V2.",
    sourceHints: ["lib/validate.ts", "app/api/profile/route.ts", "lib/npm-registry.ts"],
    commands: [],
  },
  {
    id: "cache",
    label: "Cache",
    sseStages: ["cache_hit", "waiting_inflight"],
    summary: "24h Redis cache and 30s singleflight lock.",
    detail:
      "A measured receipt is cached for 24 hours under its resolved version. An uncached request takes a 30-second Redis singleflight lease (SET NX EX 30) so concurrent visitors join the existing run instead of booting another VM. Cache hits skip the VM and install entirely and keep the original cold install time separate from retrieval time.",
    sourceHints: ["lib/redis.ts"],
    commands: [
      { label: "Cache TTL", code: "CACHE_TTL_SECONDS = 60 * 60 * 24" },
      { label: "Inflight lease", code: "SET <inflight key> <token> NX EX 30" },
    ],
  },
  {
    id: "vm",
    label: "VM",
    sseStages: ["booting_vm"],
    summary: "Disposable Luxor Linux microVM per uncached run.",
    detail:
      "Each uncached leader boots an ephemeral Luxor microVM and runs the probe script. The VM is discarded after the run and is never reused as a package cache across users. Sandbox failures are reported as infrastructure errors, never stamped as a package measurement.",
    sourceHints: ["lib/luxor.ts", "app/api/profile/route.ts"],
    commands: [{ label: "Runner", code: "runScriptInLuxorSandbox({ script, guestTimeoutSec: 10, hostTimeoutMs: 12_000 })" }],
  },
  {
    id: "install",
    label: "Install",
    sseStages: ["installing", "measuring"],
    summary: "npm or uv install, then scoped measurement.",
    detail:
      "The exact resolved version or tag target is installed in a temporary clean-room directory. npm uses the standard installer; PyPI uses uv with an isolated virtual environment. Total disk weight is measured with du -sb on the installed tree; the top-5 per-package breakdown expands scoped npm packages as node_modules/@scope/pkg rather than collapsing them to @scope. Package lifecycle hooks are recorded as declarations, not proof of execution or safety.",
    sourceHints: ["lib/probes.ts"],
    commands: [
      {
        label: "npm install",
        code: 'npm install --no-audit --no-fund --prefer-online --cache "$CACHE_DIR" -- "$SPEC"',
      },
      {
        label: "uv install",
        code: 'uv pip install --python "$VENV_DIR/bin/python" --no-cache --quiet "$SPEC"',
      },
      {
        label: "Installed disk size",
        code: 'DISK_BYTES="$(du -sb node_modules | awk \'{print $1}\')"',
      },
      {
        label: "Top-5 scoped breakdown",
        code: 'du -sb "${PKG_PATHS[@]}" 2>/dev/null | sort -rn | head -n 5 > "$TOP5_FILE" || true',
      },
    ],
  },
  {
    id: "receipt",
    label: "Receipt",
    sseStages: ["complete", "fallback"],
    summary: "Persist permanent receipt plus 24h cache entry.",
    detail:
      "Measured results are sealed as a permanent /r/<id> receipt, written to the 24h version cache and recent feed, and can power the README badge and Open Graph share card. Timeouts become a TIMED_OUT_HEAVY partial estimate with a fallback reason; they are excluded from rankings and optimization claims.",
    sourceHints: ["lib/redis.ts", "lib/probes.ts", "lib/format.ts"],
    commands: [
      { label: "Receipt record", code: "SET receipt:<id> <receipt>" },
      { label: "Version cache", code: "SET cache:<eco>:<pkg>:<resolvedVersion> <receipt> EX 86400" },
    ],
  },
] as const;

function stageState(
  def: StageDefinition,
  events: readonly SseProgressEvent[],
  loading: boolean,
  failed: boolean
): {
  observed: boolean;
  active: boolean;
  failed: boolean;
  elapsedMs: number | null;
  terminal: boolean;
  fallback: boolean;
} {
  let observed = false;
  let elapsedMs: number | null = null;
  for (const event of events) {
    if (def.sseStages.includes(event.stage)) {
      observed = true;
      if (Number.isFinite(event.elapsedMs)) elapsedMs = event.elapsedMs;
    }
  }
  const lastEvent = events.length > 0 ? events[events.length - 1] : null;
  const active =
    loading && lastEvent !== null && def.sseStages.includes(lastEvent.stage);
  const sawFallback = events.some((event) => event.stage === "fallback");
  const isReceiptStage = def.sseStages.includes("complete");
  const isTerminal = isReceiptStage && observed;
  const failedHere = failed && observed && !active && elapsedMs !== null && !isTerminal;
  return {
    observed,
    active,
    failed: failedHere,
    elapsedMs,
    terminal: isTerminal,
    fallback: sawFallback,
  };
}

interface LiveFlowPipelineProps {
  events: readonly SseProgressEvent[];
  loading: boolean;
  failed?: boolean;
}

export function LiveFlowPipeline({
  events,
  loading,
  failed = false,
}: LiveFlowPipelineProps) {
  if (events.length === 0) return null;
  const lastEvent = events[events.length - 1];

  return (
    <div
      aria-label="Profiling pipeline (driven by observed server events)"
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
        <span>Observed pipeline</span>
        {lastEvent && Number.isFinite(lastEvent.elapsedMs) && (
          <span>event clock {formatDuration(lastEvent.elapsedMs)}</span>
        )}
      </div>
      <ol className="flex flex-wrap items-center gap-1.5">
        {STAGE_DEFINITIONS.map((def) => {
          const state = stageState(def, events, loading, failed);
          const dotClass = state.active
            ? "bg-amber-400"
            : state.failed
              ? "bg-red-400"
              : state.terminal
                ? state.fallback
                  ? "bg-amber-400"
                  : "bg-emerald-400"
                : state.observed
                  ? "bg-zinc-200"
                  : "bg-zinc-600";
          const pillClass = state.active
            ? "border-amber-400/70 bg-amber-400/10 text-amber-200"
            : state.failed
              ? "border-red-500/60 bg-red-500/10 text-red-200"
              : state.observed
                ? "border-zinc-600 bg-zinc-900 text-zinc-200"
                : "border-zinc-800 bg-zinc-950/50 text-zinc-500";
          return (
            <li key={def.id} className="min-w-0">
              <span
                className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px] uppercase tracking-wider ${pillClass}`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
                />
                {def.label}
                {state.elapsedMs !== null && state.observed && (
                  <span className="tabular-nums text-[9px] text-zinc-400">
                    {formatDuration(state.elapsedMs)}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {loading && lastEvent && lastEvent.stage === "waiting_inflight" && (
        <p className="font-mono text-[11px] text-amber-200/90">
          Joining an existing run — no new VM is being booted.
        </p>
      )}
    </div>
  );
}
