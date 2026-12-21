"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArchitectureTab } from "@/components/ArchitectureTab";
import { BackgroundGrid3D } from "@/components/BackgroundGrid3D";
import { ExploreTab } from "@/components/ExploreTab";
import { GuessBootTax } from "@/components/GuessBootTax";
import { ProfileClient } from "@/components/ProfileClient";
import type { ReceiptProvenance } from "@/components/ThermalReceipt";
import type { ExploreData } from "@/lib/explore";
import type { Receipt } from "@/lib/types";

type TabId = "profiler" | "under-the-hood" | "explore" | "play";

const TABS: readonly { id: TabId; label: string; hash: string }[] = [
  { id: "profiler", label: "Profiler", hash: "#profiler" },
  { id: "under-the-hood", label: "Under the Hood", hash: "#under-the-hood" },
  { id: "explore", label: "Explore", hash: "#explore" },
  { id: "play", label: "Play", hash: "#play" },
] as const;

function tabFromHash(hash: string): TabId {
  if (hash === "#under-the-hood") return "under-the-hood";
  if (hash === "#explore") return "explore";
  if (hash === "#play") return "play";
  return "profiler";
}

function NavIcon({ id, active }: { id: TabId; active: boolean }) {
  const cls = `hidden h-3.5 w-3.5 shrink-0 sm:inline-block ${
    active ? "text-amber-300" : "text-zinc-400 group-hover:text-zinc-200"
  }`;
  if (id === "profiler") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={cls}>
        <path
          d="M3.5 2.5h9v11l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1v-11Z"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
        <path
          d="M5.5 6h5M5.5 8.5h3.5"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (id === "under-the-hood") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={cls}>
        <rect
          x="2"
          y="3"
          width="12"
          height="10"
          rx="1.5"
          stroke="currentColor"
          strokeWidth="1.4"
        />
        <path
          d="M4.5 6.5 6.5 8l-2 1.5M8 9.5h3"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (id === "explore") {
    return (
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={cls}>
        <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
        <path
          d="m10.3 5.7-1.4 3.5-3.2 1.1 1.4-3.5 3.2-1.1Z"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" className={cls}>
      <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M6.7 5.7 10.6 8l-3.9 2.3V5.7Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface BootTaxShellProps {
  initialReceipt?: Receipt | null;
  initialProvenance?: ReceiptProvenance;
  storageState: "ok" | "unavailable";
  enablePypi: boolean;
  enableOptimizer?: boolean;
  enableRuntime?: boolean;
  exploreData: ExploreData;
}

export function BootTaxShell({
  initialReceipt = null,
  initialProvenance = "sample",
  storageState,
  enablePypi,
  enableOptimizer = false,
  enableRuntime = false,
  exploreData,
}: BootTaxShellProps) {
  const [activeTab, setActiveTab] = useState<TabId>("profiler");
  const [vmActive, setVmActive] = useState(false);

  const focusProfiler = useCallback(() => {
    requestAnimationFrame(() => {
      if (location.hash !== "#profiler") return;
      const input = document.getElementById("boottax-package-input");
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
    });
  }, []);

  useEffect(() => {
    const syncFromLocation = () => {
      setActiveTab(tabFromHash(window.location.hash));
      if (window.location.hash === "#profiler") focusProfiler();
    };
    syncFromLocation();
    window.addEventListener("hashchange", syncFromLocation);
    window.addEventListener("popstate", syncFromLocation);
    return () => {
      window.removeEventListener("hashchange", syncFromLocation);
      window.removeEventListener("popstate", syncFromLocation);
    };
  }, [focusProfiler]);

  const selectTab = useCallback((tab: TabId) => {
    setActiveTab(tab);
    if (typeof window === "undefined") return;
    const target = TABS.find((item) => item.id === tab)?.hash ?? "#profiler";
    if (window.location.hash !== target) {
      window.history.pushState(null, "", target);
    }
    // Navbar switches keep the header visible. Direct #profiler links focus the input.
    window.scrollTo({ top: 0, behavior: "instant" });
  }, []);

  const hero = (
    <div className="flex max-w-[620px] flex-col gap-2 sm:gap-4">
      <p className="flex items-center gap-2 font-mono text-xs uppercase tracking-[0.14em] sm:tracking-[0.2em] text-amber-400">
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 rounded-full bg-amber-400"
        />
        Free · No login · Linux microVMs
      </p>
      <h1 className="text-balance text-[clamp(2rem,10.6vw,2.6rem)] font-semibold leading-[0.95] tracking-[-0.045em] text-zinc-50 sm:text-[3.4rem] lg:text-[4.1rem]">
        Every install comes with a{" "}
        <span className="text-amber-400">bill.</span>
      </h1>
      <p className="max-w-lg text-[15px] leading-snug sm:leading-relaxed text-zinc-300 sm:text-[17px]">
        Audit {enablePypi ? "npm, PyPI and MCP" : "npm and MCP"} installs in isolation. See disk usage and scripts, compare versions and find lighter alternatives.
        {enableOptimizer && " Test whether skipping optional npm dependencies saves space."}
      </p>
      <div className="flex flex-wrap items-center gap-2 pt-0.5 font-mono text-[13px]">
        <button
          type="button"
          onClick={() => selectTab("explore")}
          className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-1 text-amber-200 transition hover:border-amber-400/60 hover:bg-amber-400/15 focus-visible:outline-2 focus-visible:outline-amber-400"
        >
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          <span>200+ install runs</span>
          <span className="text-amber-400">· Explore →</span>
        </button>
        <a
          href="https://dev.to/sachinsingh018/what-if-npm-install-gave-you-a-receipt-1nai"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900/70 px-2.5 py-1 text-zinc-200 transition hover:border-amber-400/60 hover:text-amber-200 focus-visible:outline-2 focus-visible:outline-amber-400"
        >
          <span>Developer feedback on DEV.to</span>
          <span aria-hidden="true" className="text-amber-400">↗</span>
        </a>
        <a
          href="https://github.com/sachinsingh018/boottax"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-900/70 px-2.5 py-1 text-zinc-200 transition hover:border-amber-400/60 hover:text-amber-200 focus-visible:outline-2 focus-visible:outline-amber-400"
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor" className="h-3.5 w-3.5 text-zinc-300">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
          </svg>
          <span>GitHub</span>
          <span aria-hidden="true" className="text-amber-400">↗</span>
        </a>
      </div>
    </div>
  );

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[#09090B] text-zinc-100">
      <BackgroundGrid3D active={vmActive} />

      <div className="relative z-10 flex min-h-screen flex-col">
        <header className="border-b border-zinc-800/80 bg-[#09090B]/80">
          <div className="mx-auto flex w-full max-w-[1120px] flex-wrap items-center justify-between gap-x-4 gap-y-0 px-4 py-1 sm:gap-y-2 sm:py-3 sm:px-8 lg:px-10">
            <button
              type="button"
              onClick={() => { selectTab("profiler"); window.history.replaceState(null, "", location.pathname); window.scrollTo(0, 0); }}
              className="flex items-center gap-2 rounded-md py-1 font-sans text-lg font-semibold tracking-tight text-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
              aria-label="BootTax Profiler"
            >
              <img
                src="/boottax-logo.jpg"
                alt=""
                width={28}
                height={28}
                className="h-7 w-7 rounded-md border border-zinc-700/80 object-cover"
              />
              BootTax
            </button>

            <nav
              aria-label="Views"
              className="flex flex-wrap items-center divide-x divide-zinc-800 overflow-hidden rounded-md border border-zinc-800 bg-zinc-900/60"
            >
              {TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    onClick={() => selectTab(tab.id)}
                    className={`group inline-flex min-h-11 cursor-pointer items-center gap-1.5 px-2.5 py-2 font-sans text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-amber-400 sm:px-3.5 sm:text-sm ${
                      selected
                        ? "bg-zinc-800/95 text-amber-300"
                        : "text-zinc-300 hover:bg-zinc-800/40 hover:text-zinc-100"
                    }`}
                  >
                    <NavIcon id={tab.id} active={selected} />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1120px] flex-1 px-4 py-3 sm:px-8 sm:py-10 lg:px-10">
          <section
            id="profiler"
            aria-label="Profiler"
            hidden={activeTab !== "profiler"}
          >
            <ProfileClient
              initialReceipt={initialReceipt}
              initialProvenance={initialProvenance}
              storageState={storageState}
              enablePypi={enablePypi}
              enableOptimizer={enableOptimizer}
              enableRuntime={enableRuntime}
              hero={hero}
              onVmActivityChange={setVmActive}
              onExplore={() => selectTab("explore")}
            />
          </section>

          {activeTab === "under-the-hood" && (
            <section id="under-the-hood" aria-label="Under the Hood">
              <ArchitectureTab />
            </section>
          )}

          {activeTab === "explore" && (
            <section id="explore" aria-label="Explore">
              <ExploreTab data={exploreData} enableRuntime={enableRuntime} enableOptimizer={enableOptimizer} />
            </section>
          )}

          {activeTab === "play" && (
            <section id="play" aria-label="Guess the BootTax game">
              <GuessBootTax exploreData={exploreData} />
            </section>
          )}
        </main>

        <footer className="relative z-10 border-t border-zinc-900 bg-[#09090B]/90 px-4 py-6 text-center font-mono text-[11px] text-zinc-400 sm:px-8">
          <div className="mx-auto flex max-w-[1120px] flex-col items-center gap-4">
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <span className="text-[10px] uppercase tracking-widest text-zinc-500">
                Built with
              </span>
              <span className="inline-flex min-h-9 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-3 py-1.5">
                <img
                  src="/logos/luxor.png"
                  alt="Luxor"
                  className="h-4 w-auto object-contain"
                />
                <span className="text-[10px] text-zinc-400">microVMs</span>
              </span>
              <a
                href="https://asi1.ai/ai/boottax-npm-receipt"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-9 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 transition hover:border-amber-400/50 focus-visible:outline-2 focus-visible:outline-amber-400"
              >
                <img
                  src="/logos/fetch-ai.png"
                  alt="Fetch.ai"
                  className="h-3.5 w-auto object-contain"
                />
                <span aria-hidden="true" className="text-zinc-600">·</span>
                <img
                  src="/logos/asi-one.png"
                  alt="ASI:One"
                  className="h-3.5 w-auto object-contain"
                />
                <span aria-hidden="true" className="text-[10px] text-amber-400">↗</span>
              </a>
              <span className="inline-flex min-h-9 items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/70 px-3 py-1.5">
                <img
                  src="/logos/shelled-ai.png"
                  alt="Shelled AI"
                  className="h-4 w-4 object-contain"
                />
                <span className="text-[11px] font-medium text-zinc-200">
                  Shelled AI
                </span>
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1">
              <Link
                href="/methodology"
                className="inline-flex min-h-11 items-center text-amber-300 underline underline-offset-4"
              >
                How we measure installs
              </Link>
              <a
                href="https://github.com/sachinsingh018/boottax"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-1.5 text-zinc-200 underline underline-offset-4 hover:text-amber-300"
              >
                Source on GitHub ↗
              </a>
            </div>
            <p className="text-zinc-500">
              Free · No login · Packages run in disposable microVMs
            </p>
          </div>
        </footer>
      </div>
    </div>
  );
}
