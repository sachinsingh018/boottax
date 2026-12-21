"use client";

import { Fragment, useRef, useState, type KeyboardEvent } from "react";
import {
  STAGE_DEFINITIONS,
  type PipelineStageId,
} from "@/components/LiveFlowPipeline";

const FLOW_META: Record<
  PipelineStageId,
  { nodeLabel: string; nodeSub: string }
> = {
  validate: { nodeLabel: "Validation", nodeSub: "allowlist + registry" },
  cache: { nodeLabel: "Redis", nodeSub: "24h cache + 60s lock" },
  vm: { nodeLabel: "Luxor VM", nodeSub: "disposable microVM" },
  install: { nodeLabel: "Install", nodeSub: "npm / uv + measure" },
  receipt: { nodeLabel: "Receipt", nodeSub: "permanent /r/<id>" },
};

function PlatformMark({
  kind,
  className = "h-4 w-4 shrink-0",
}: {
  kind: "validate" | "cache" | "vm" | "install" | "receipt" | "luxor" | "upstash" | "fetch" | "nextjs";
  className?: string;
}) {
  if (kind === "luxor" || kind === "vm") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={className}>
        <path
          d="M8 1.5 13.5 4.7v6.6L8 14.5 2.5 11.3V4.7L8 1.5Z"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinejoin="round"
        />
        <path
          d="M2.5 4.7 8 7.9l5.5-3.2M8 7.9v6.6"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "upstash" || kind === "cache") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={className}>
        <ellipse cx="8" cy="4.2" rx="5" ry="1.9" stroke="currentColor" strokeWidth="1.35" />
        <path
          d="M3 4.2v3.8c0 1.05 2.24 1.9 5 1.9s5-.85 5-1.9V4.2M3 8v3.8c0 1.05 2.24 1.9 5 1.9s5-.85 5-1.9V8"
          stroke="currentColor"
          strokeWidth="1.35"
        />
      </svg>
    );
  }
  if (kind === "fetch") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={className}>
        <circle cx="8" cy="8" r="2.2" fill="currentColor" />
        <circle cx="3.5" cy="4.5" r="1.2" fill="currentColor" />
        <circle cx="12.5" cy="4.5" r="1.2" fill="currentColor" />
        <circle cx="3.5" cy="11.5" r="1.2" fill="currentColor" />
        <circle cx="12.5" cy="11.5" r="1.2" fill="currentColor" />
        <path
          d="m4.5 5.3 2.1 1.6m4.9-1.6-2.1 1.6m-4.9 3.8 2.1-1.6m4.9 1.6-2.1-1.6"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === "nextjs") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={className}>
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" />
        <path
          d="M5.7 10.8V5.2l5.4 7"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path d="M10.3 5.2v3.3" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "validate") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={className}>
        <path
          d="M8 1.8 13 3.8v3.7c0 3.2-2.1 5.6-5 6.7-2.9-1.1-5-3.5-5-6.7V3.8l5-2Z"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinejoin="round"
        />
        <path
          d="m5.8 8 1.5 1.5 3-3"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "install") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={className}>
        <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.6" stroke="currentColor" strokeWidth="1.35" />
        <path
          d="M5 6.5 7 8 5 9.5M8.2 9.5H11"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={className}>
      <path
        d="M3.5 2.5h9v11l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1v-11Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <path d="M5.5 6h5M5.5 8.5h3.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

function FlowConnector() {
  return (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center text-zinc-600 xl:w-4"
    >
      <svg
        viewBox="0 0 20 24"
        className="h-5 w-5 rotate-90 xl:rotate-0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path
          d="M3 12h13M11 6l6 6-6 6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function ArchitectureTab() {
  const [selected, setSelected] = useState<PipelineStageId>("validate");
  const stageButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(
    0,
    STAGE_DEFINITIONS.findIndex((stage) => stage.id === selected)
  );
  const active = STAGE_DEFINITIONS[activeIndex] ?? STAGE_DEFINITIONS[0];
  const activeMeta = FLOW_META[active.id];

  function handleStageKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number
  ) {
    const count = STAGE_DEFINITIONS.length;
    let nextIndex = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (index + 1) % count;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex = (index - 1 + count) % count;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = count - 1;
    }
    if (nextIndex < 0) return;
    event.preventDefault();
    const nextStage = STAGE_DEFINITIONS[nextIndex];
    if (!nextStage) return;
    setSelected(nextStage.id);
    stageButtonRefs.current[nextIndex]?.focus();
  }

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8">
      <header className="flex max-w-3xl flex-col gap-3">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-amber-400">
          Under the Hood
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-50 sm:text-4xl">
          What happens between a package name and a receipt.
        </h1>
        <p className="text-base leading-relaxed text-zinc-300">
          BootTax measures an install in a disposable Luxor Linux microVM. It
          never runs the package on your machine, and it never calls an AI model
          to calculate a size or a comparison.
        </p>
      </header>

      <section aria-labelledby="pipeline-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2
            id="pipeline-heading"
            className="font-mono text-xs uppercase tracking-widest text-zinc-300"
          >
            User → Validation → Redis → Luxor VM → Receipt
          </h2>
          <span className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
            Select a stage · arrow keys move
          </span>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 sm:p-4">
          <div
            role="group"
            aria-label="Pipeline stages"
            className="flex flex-col gap-2 xl:flex-row xl:items-stretch"
          >
            <div className="flex shrink-0 items-center gap-2 rounded-lg border border-dashed border-zinc-700 bg-zinc-950/50 px-3 py-2.5 xl:w-28 xl:flex-col xl:justify-center xl:text-center">
              <span className="font-mono text-[9px] uppercase tracking-widest text-zinc-400">
                User
              </span>
              <span className="text-xs font-medium leading-snug text-zinc-200">
                Package or command
              </span>
            </div>

            {STAGE_DEFINITIONS.map((stage, index) => {
              const isSelected = stage.id === active.id;
              const meta = FLOW_META[stage.id];
              return (
                <Fragment key={stage.id}>
                  <FlowConnector />
                  <button
                    ref={(element) => {
                      stageButtonRefs.current[index] = element;
                    }}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => setSelected(stage.id)}
                    onKeyDown={(event) => handleStageKeyDown(event, index)}
                    className={`min-h-[4.75rem] min-w-0 flex-1 cursor-pointer rounded-lg border p-3 text-left transition-[border-color,background-color,box-shadow,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
                      isSelected
                        ? "border-amber-400 bg-amber-400/[0.12] text-amber-50 shadow-[0_0_0_1px_rgba(251,191,36,0.25),0_0_28px_-14px_rgba(251,191,36,0.6)]"
                        : "border-zinc-700 bg-zinc-950/60 text-zinc-200 hover:-translate-y-px hover:border-amber-400/60 hover:bg-zinc-900 active:translate-y-0"
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2 font-mono text-[9px] uppercase tracking-widest text-zinc-400">
                      <span>Step {index + 1}</span>
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${
                          isSelected ? "bg-amber-400" : "bg-zinc-600"
                        }`}
                      />
                    </span>
                    <span
                      className={`mt-1 flex items-center gap-1.5 break-words font-mono text-xs font-bold ${
                        isSelected ? "text-amber-200" : "text-zinc-100"
                      }`}
                    >
                      <PlatformMark
                        kind={stage.id}
                        className={`h-3.5 w-3.5 shrink-0 ${
                          isSelected ? "text-amber-300" : "text-zinc-400"
                        }`}
                      />
                      <span>{meta.nodeLabel}</span>
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-snug text-zinc-400">
                      {meta.nodeSub}
                    </span>
                  </button>
                </Fragment>
              );
            })}
          </div>
        </div>

        <article
          aria-live="polite"
          className="relative overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 pl-6"
        >
          <span
            aria-hidden="true"
            className="absolute inset-y-0 left-0 w-1 bg-amber-400"
          />
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
            <span className="text-amber-300">
              Stage {activeIndex + 1} of {STAGE_DEFINITIONS.length} ·{" "}
              {active.label}
            </span>
            <span>Observed events drive the live pipeline</span>
          </div>
          <h3 className="mt-1.5 text-lg font-semibold text-zinc-50">
            {activeMeta.nodeLabel}
          </h3>
          <p className="mt-1 text-sm font-medium text-amber-200">
            {active.summary}
          </p>
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-zinc-300">
            {active.detail}
          </p>

          {active.commands.length > 0 && (
            <div className="mt-4 flex flex-col gap-2">
              {active.commands.map((command) => (
                <div
                  key={command.label}
                  className="rounded border border-zinc-800 bg-zinc-950/80 p-3"
                >
                  <div className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                    {command.label}
                  </div>
                  <code className="mt-1 block select-all whitespace-pre-wrap break-words font-mono text-xs text-zinc-200">
                    {command.code}
                  </code>
                </div>
              ))}
            </div>
          )}

          {active.sourceHints.length > 0 && (
            <p className="mt-4 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
              Source: {active.sourceHints.join(" · ")}
            </p>
          )}
        </article>
      </section>

      <section
        aria-labelledby="bundle-heading"
        className="flex flex-col gap-3"
      >
        <h2
          id="bundle-heading"
          className="font-mono text-xs uppercase tracking-widest text-zinc-300"
        >
          Browser bundle vs installed disk
        </h2>
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-zinc-700 bg-zinc-900/60 p-4">
            <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
              Not measured by BootTax
            </p>
            <h3 className="mt-1 text-lg font-semibold text-zinc-100">
              Browser bundle
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-zinc-300">
              The code your site or app ships to visitors. Shaped by your
              bundler and tree-shaking, not measured by BootTax.
            </p>
            <p className="mt-2 text-xs leading-relaxed text-zinc-400">
              Different question: what reaches the browser, not what lands in
              node_modules or site-packages.
            </p>
          </div>
          <div className="rounded-xl border border-amber-400/50 bg-amber-400/[0.06] p-4">
            <p className="font-mono text-[10px] uppercase tracking-widest text-amber-300">
              What a receipt ranks
            </p>
            <h3 className="mt-1 text-lg font-semibold text-zinc-50">
              Installed disk · clean-room footprint
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-zinc-200">
              Apparent bytes of the unpacked install tree (node_modules or
              site-packages) inside the disposable VM. Receipts rank this
              number.
            </p>
            <p className="mt-2 text-xs leading-relaxed text-zinc-300">
              The full installed tree on disk, including transitive dependencies
              and files your bundle may never include.
            </p>
          </div>
        </div>
        <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 text-sm leading-relaxed text-zinc-300">
          <span className="font-mono text-[10px] font-bold uppercase tracking-widest text-zinc-400">
            Separate metric · cold install
          </span>
          <p className="mt-1">
            Wall-clock time for one clean-room install run. It is one
            observation, not a guaranteed runtime performance score.
          </p>
        </div>
        <p className="text-xs leading-relaxed text-zinc-400">
          No fixed latency claims are made. Every elapsed time shown on a receipt
          comes from that specific observed run. The product is free, has no
          login wall and stores no payment information.
        </p>
      </section>

      <section
        aria-labelledby="stage-details-heading"
        className="flex flex-col gap-3"
      >
        <h2
          id="stage-details-heading"
          className="font-mono text-xs uppercase tracking-widest text-zinc-300"
        >
          The guarantees behind the receipt
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-sm leading-relaxed text-zinc-300">
            <h3 className="font-mono text-xs uppercase tracking-wider text-amber-300">
              Allowlist and npm registry check
            </h3>
            <p className="mt-2">
              Package specs are checked by a strict allowlist before any Redis,
              registry or VM call. npm names are also checked against the public
              registry first, so a typo can fail without starting a microVM.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-sm leading-relaxed text-zinc-300">
            <h3 className="font-mono text-xs uppercase tracking-wider text-amber-300">
              24h cache and 60s lock
            </h3>
            <p className="mt-2">
              Version-pinned results stay in Redis for 24 hours. An uncached run
              takes a 60-second singleflight lease; other visitors join that
              existing run instead of starting a second VM. Retrieval time and
              original cold install time are shown separately.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-sm leading-relaxed text-zinc-300">
            <h3 className="font-mono text-xs uppercase tracking-wider text-amber-300">
              Disposable VM and scoped measurement
            </h3>
            <p className="mt-2">
              Each uncached run gets an ephemeral Luxor microVM. Disk size is
              measured on the unpacked install tree, expanding scoped npm
              packages as node_modules/@scope/pkg rather than collapsing them
              into @scope.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4 text-sm leading-relaxed text-zinc-300">
            <h3 className="font-mono text-xs uppercase tracking-wider text-amber-300">
              Persistence and partial estimates
            </h3>
            <p className="mt-2">
              Measured receipts are saved permanently at /r/&lt;id&gt; and cached
              for 24h. Hooks are recorded declarations detected in the installed
              tree, not proof of execution or safety. Timed-out runs are partial
              estimates and are excluded from rankings and optimization claims.
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="stack-heading" className="flex flex-col gap-3">
        <h2
          id="stack-heading"
          className="font-mono text-xs uppercase tracking-widest text-zinc-300"
        >
          Technology in the pipeline
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
            <h3 className="flex items-center gap-2.5 font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
              <img
                src="/logos/luxor.png"
                alt="Luxor"
                className="h-4 w-auto object-contain"
              />
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-zinc-300">
              Ephemeral Linux microVM for every uncached install, destroyed
              after the run.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
            <h3 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
              <PlatformMark kind="upstash" className="h-4 w-4 text-emerald-400" />
              <span>Upstash Redis</span>
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-zinc-300">
              24h receipt cache, 60s singleflight lock and request rate limits.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
            <h3 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
              <img
                src="/logos/fetch-ai.png"
                alt="Fetch.ai"
                className="h-3.5 w-auto object-contain"
              />
              <span aria-hidden="true" className="text-zinc-500">·</span>
              <img
                src="/logos/asi-one.png"
                alt="ASI:One"
                className="h-3.5 w-auto object-contain"
              />
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-zinc-300">
              Chat interface for profiling and read-only package comparisons.
            </p>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-4">
            <h3 className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
              <PlatformMark kind="nextjs" className="h-4 w-4 text-zinc-100" />
              <span>Next.js App Router</span>
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-zinc-300">
              Server-rendered receipts, streaming profile events and the
              read-only advice API.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
