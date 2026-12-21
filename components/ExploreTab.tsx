"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { matchesQuickFilter, relativeTime, type QuickFilter } from "@/lib/explore-discovery";
import { getRuntimeProfile } from "@/lib/runtime-allowlist";
import { getReviewedOptimization, OPT_BASELINE_MAX_AGE_MS } from "@/lib/optimization-eligibility";
import type { Receipt } from "@/lib/types";
import {
  buildExploreData, mergeRuns, nextExploreOffset, EXPLORE_PAGE_SIZE, EXPLORE_FEED_LIMIT,
  type ExploreData,
  type ExploreRow,
} from "@/lib/explore";
import {
  formatBytes,
  formatDepCount,
  formatDuration,
} from "@/lib/format";
import { formatPkgWithVersion } from "@/lib/decision";
import type { Ecosystem } from "@/lib/types";

type EcosystemFilter = "all" | Ecosystem;
type SortKey = "disk" | "deps" | "install";
type SortDirection = "desc" | "asc";

const ECOSYSTEM_FILTERS: readonly {
  value: EcosystemFilter;
  label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "npm", label: "npm" },
  { value: "pypi", label: "PyPI" },
];

const SORT_OPTIONS: readonly { value: SortKey; label: string }[] = [
  { value: "disk", label: "Installed disk" },
  { value: "deps", label: "Dependencies" },
  { value: "install", label: "Cold install" },
];

function metricValue(row: ExploreRow, key: SortKey): number | null {
  if (key === "disk") return row.diskBytes;
  if (key === "deps") return row.depCount;
  return typeof row.installMs === "number" && Number.isFinite(row.installMs)
    ? row.installMs
    : null;
}

function filterAndSortRows(
  rows: readonly ExploreRow[],
  query: string,
  ecosystem: EcosystemFilter,
  sortKey: SortKey,
  direction: SortDirection
): ExploreRow[] {
  const needle = query.trim().toLowerCase();
  const filtered = rows.filter((row) => {
    if (ecosystem !== "all" && row.ecosystem !== ecosystem) return false;
    if (!needle) return true;
    return `${row.pkg} ${row.resolvedVersion} ${row.id}`
      .toLowerCase()
      .includes(needle);
  });
  return [...filtered].sort((a, b) => {
    const av = metricValue(a, sortKey);
    const bv = metricValue(b, sortKey);
    if (av === null && bv === null) {
      return a.pkg.localeCompare(b.pkg) || a.id.localeCompare(b.id);
    }
    if (av === null) return 1;
    if (bv === null) return -1;
    const diff = direction === "desc" ? bv - av : av - bv;
    if (diff !== 0) return diff;
    return (
      b.diskBytes - a.diskBytes ||
      a.pkg.localeCompare(b.pkg) ||
      a.id.localeCompare(b.id)
    );
  });
}

const filters: [QuickFilter, string][] = [
  ["all", "All packages"], ["heavy", "10 MB+"], ["hooks", "Has hooks"],
  ["zero", "Zero dependencies"], ["mcp", "MCP packages"],
];

const pairs = [
  ["zod", "valibot"], ["axios", "ofetch"], ["moment", "date-fns"],
  ["@modelcontextprotocol/server-filesystem", "@playwright/mcp"],
];

export function ExploreTab({ data, enableRuntime, enableOptimizer }: {
  data: ExploreData; enableRuntime?: boolean; enableOptimizer?: boolean;
}) {
  const [quick, setQuick] = useState<QuickFilter>("all");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const [query, setQuery] = useState("");
  const [ecosystem, setEcosystem] = useState<EcosystemFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("disk");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [history, setHistory] = useState(false);
  const [runs, setRuns] = useState(data.recent);
  const [offset, setOffset] = useState(data.windowCount);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [feedEnded, setFeedEnded] = useState(data.windowCount < data.windowLimit);
  const latest = useMemo(() => mergeRuns(runs, true), [runs]);
  const fresh = (row: ExploreRow) => {
    const age = now - Date.parse(row.createdAt);
    return age >= 0 && age < OPT_BASELINE_MAX_AGE_MS;
  };
  const npm = new Map(latest.filter(row => row.ecosystem === "npm" && fresh(row)).map(row => [row.pkg, row]));
  const comparisons = pairs.filter(([a, b]) => npm.has(a) && npm.has(b))
    .map(([a, b]) => ({ a, b, href: "/compare/" + encodeURIComponent(a) + "/vs/" + encodeURIComponent(b) }));
  const largest = latest.reduce((a, b) => a.diskBytes >= b.diskBytes ? a : b, latest[0]);
  const most = latest.reduce((a, b) => a.depCount >= b.depCount ? a : b, latest[0]);
  const hooks = latest.filter(row => matchesQuickFilter(row, "hooks")).length;
  const shownRows = useMemo(
    () =>
      filterAndSortRows(
        latest.filter(row => matchesQuickFilter(row, quick)),
        query,
        ecosystem,
        sortKey,
        sortDirection
      ),
    [latest, quick, query, ecosystem, sortKey, sortDirection]
  );
  const loadMore = async () => {
    if (loadingMore || feedEnded) return;
    setLoadingMore(true);
    setLoadError("");
    try {
      const response = await fetch(`/api/receipts?limit=${EXPLORE_PAGE_SIZE}&offset=${offset}`, { cache: "no-store" });
      const payload = await response.json() as { ok?: boolean; receipts?: Receipt[] };
      if (!response.ok || !payload.ok || !Array.isArray(payload.receipts)) throw new Error("Unavailable");
      const page = buildExploreData(payload.receipts, "ok");
      setRuns(current => mergeRuns([...current, ...page.recent]));
      const next = nextExploreOffset(offset, payload.receipts.length);
      setOffset(next);
      setFeedEnded(payload.receipts.length < EXPLORE_PAGE_SIZE || next >= EXPLORE_FEED_LIMIT);
    } catch { setLoadError("Could not load older receipts. Retry in a moment."); }
    finally { setLoadingMore(false); }
  };

  const maxDisk = useMemo(
    () =>
      shownRows.reduce(
        (largest, row) => Math.max(largest, row.diskBytes),
        1
      ),
    [shownRows]
  );

  if (data.storage === "unavailable") {
    return (
      <div className="mx-auto flex max-w-4xl flex-col gap-6">
        <header className="flex max-w-3xl flex-col gap-3">
          <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-amber-400">
            Explore
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-zinc-50 sm:text-4xl">
            Explore what packages really cost.
          </h1>
        </header>
        <div
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-zinc-900/80 p-4 text-sm text-amber-100"
        >
          Recent measurements unavailable — the receipt store could not be
          reached. The profiler still works; retry this view in a moment.
        </div>
      </div>
    );
  }

  const hasRows = latest.length > 0;
  const filtersActive = quick !== "all" || query.trim().length > 0 || ecosystem !== "all";
  const sortDirectionLabel =
    sortDirection === "desc" ? "Descending" : "Ascending";

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-8">
      <header className="flex max-w-3xl flex-col gap-3">
        <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-amber-400">
          Explore
        </p>
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-50 sm:text-4xl">
          Explore what packages really cost.
        </h1>
        <p className="text-sm leading-relaxed text-zinc-300">
          Browse installed sizes, dependencies and scripts from isolated Linux runs. {latest.length} ranked packages · {runs.length} runs loaded.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {[false, true].map(showRuns => (
            <button type="button" key={String(showRuns)} aria-pressed={history === showRuns}
              onClick={() => setHistory(showRuns)}
              className="min-h-11 cursor-pointer rounded-md border border-zinc-700 px-3 text-sm font-semibold text-zinc-300 aria-pressed:border-amber-400 aria-pressed:bg-amber-400 aria-pressed:text-zinc-950">
              {showRuns ? "Recent runs" : "Leaderboard"}
            </button>
          ))}
          {!feedEnded && <button type="button" disabled={loadingMore} onClick={loadMore}
            className="min-h-11 px-2 text-sm text-amber-300 underline underline-offset-4">
            {loadingMore ? "Loading…" : "Load older receipts"}
          </button>}
        </div>
        {loadError && <p role="alert" className="text-sm text-amber-200">{loadError}</p>}
      </header>

      {history ? (
        <section aria-label="Recent runs">
          {!runs.length && <p>No recent runs available.</p>}
          <ol className="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-950/80">
            {runs.map(row => (
              <li key={row.id}>
                <Link href={`/r/${row.id}`} prefetch={false} className="flex items-center justify-between gap-3 p-4 hover:bg-zinc-900">
                  <div className="min-w-0">
                    <p className="break-all font-mono text-sm text-zinc-100">{row.pkg}{row.ecosystem === "npm" ? "@" : "=="}{row.resolvedVersion}</p>
                    <p className="mt-1 text-xs text-zinc-400">{row.ecosystem} · <time dateTime={row.createdAt} title={row.createdAt}>{relativeTime(row.createdAt, now)}</time></p>
                  </div>
                  <span className="shrink-0 font-mono text-xs text-amber-300">{row.estimate ? "Estimate" : formatBytes(row.diskBytes)} ↗</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ) : !hasRows ? (
        <div className="rounded-lg border border-dashed border-zinc-700 bg-zinc-900/40 p-5 text-sm text-zinc-300">
          No measured receipts are in this recent window yet. Print the first
          receipt from the{" "}
          <a
            href="#profiler"
            className="text-amber-300 underline decoration-amber-400/60 underline-offset-2 hover:text-amber-200"
          >
            Profiler
          </a>
          .
        </div>
      ) : (
        <>
          <div aria-label="Highlights from loaded measurements" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {([[largest, "Heaviest install", formatBytes(largest.diskBytes)], [most, "Most dependencies", most.depCount]] as const).map(([row, label, value]) => (
              <Link key={label} href={"/r/" + row.id} prefetch={false}
                className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 hover:border-amber-400/60">
                <span className="font-mono text-[11px] uppercase text-zinc-400">{label}</span>
                <strong className="block text-lg text-zinc-50">{value}</strong>
                <span className="block truncate font-mono text-xs text-amber-300">{row.pkg} ↗</span>
              </Link>
            ))}
            <button type="button" disabled={!hooks} onClick={() => {
              setQuick("hooks"); setQuery(""); setEcosystem("all");
              document.getElementById("explore-leaderboard-heading")?.scrollIntoView();
            }} className="col-span-2 flex flex-wrap items-center justify-between gap-1 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 text-left enabled:hover:border-amber-400/60 sm:col-span-1 sm:block">
              <span className="font-mono text-[11px] uppercase text-zinc-400">Packages with hooks</span>
              <strong className="block text-lg text-zinc-50">{hooks}</strong>
              {hooks > 0 && <span className="font-mono text-xs text-amber-300">Inspect scripts ↓</span>}
            </button>
          </div>
          {comparisons.length > 0 && (
            <nav aria-label="Compare recent npm installs" className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs uppercase tracking-widest text-zinc-400">Compare latest</span>
              {comparisons.map(({a, b, href}) => (
                <Link key={a} prefetch={false} href={href}
                  className="inline-flex min-h-11 items-center rounded-md border border-zinc-700 px-3 font-mono text-xs text-amber-200 hover:border-amber-400/60">
                  {a.startsWith("@") ? "Filesystem vs Playwright" : a + " vs " + b} ↗
                </Link>
              ))}
            </nav>
          )}
          <section
            aria-labelledby="explore-leaderboard-heading"
            className="flex flex-col gap-3"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="explore-leaderboard-heading"
                className="font-mono text-xs uppercase tracking-widest text-zinc-300"
              >
                Measured leaderboard
              </h2>
              <span className="font-mono text-[10px] uppercase tracking-widest text-zinc-500">
                Latest measured receipt per package
              </span>
            </div>

            <div className="flex flex-col gap-3 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
              <div role="group" aria-label="Quick filters" className="flex flex-wrap gap-1.5">
                {filters.map(([key, label]) => (
                  <button key={key} type="button" aria-pressed={quick === key} onClick={() => setQuick(key)}
                    className="min-h-11 rounded-md border border-zinc-700 px-2.5 font-mono text-xs text-zinc-300 hover:border-amber-400/60 aria-pressed:border-amber-400/50 aria-pressed:bg-amber-400/10 aria-pressed:text-amber-300">
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <label
                    htmlFor="explore-search"
                    className="font-mono text-[10px] uppercase tracking-widest text-zinc-400"
                  >
                    Search this window
                  </label>
                  <input
                    id="explore-search"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Package, version or receipt #"
                    autoComplete="off"
                    spellCheck={false}
                    className="min-h-11 w-full min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-3 font-mono text-base text-zinc-100 shadow-[inset_0_1px_2px_rgba(0,0,0,0.5)] transition-colors placeholder:text-zinc-500 hover:border-zinc-500 focus:border-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 sm:text-sm"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <span className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                    Ecosystem
                  </span>
                  <div
                    role="group"
                    aria-label="Filter by ecosystem"
                    className="flex gap-1"
                  >
                    {ECOSYSTEM_FILTERS.map((option) => {
                      const selected = ecosystem === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => setEcosystem(option.value)}
                          className={`min-h-11 cursor-pointer rounded-md border px-3 font-mono text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 ${
                            selected
                              ? "border-amber-400 bg-amber-400 text-zinc-950"
                              : "border-zinc-700 bg-zinc-950/60 text-zinc-200 hover:border-amber-400/70 hover:text-amber-200"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="explore-sort"
                    className="font-mono text-[10px] uppercase tracking-widest text-zinc-400"
                  >
                    Sort by
                  </label>
                  <select
                    id="explore-sort"
                    value={sortKey}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (
                        next === "disk" ||
                        next === "deps" ||
                        next === "install"
                      ) {
                        setSortKey(next);
                      }
                    }}
                    className="min-h-11 rounded-md border border-zinc-700 bg-zinc-950 px-3 font-mono text-base text-zinc-100 transition-colors hover:border-zinc-500 focus:border-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 sm:text-sm"
                  >
                    {SORT_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setSortDirection((current) =>
                      current === "desc" ? "asc" : "desc"
                    )
                  }
                  aria-label={`Sort ${sortDirection === "desc" ? "ascending" : "descending"}`}
                  className="min-h-11 cursor-pointer rounded-md border border-zinc-700 bg-zinc-950/60 px-3 font-mono text-xs font-semibold text-zinc-200 transition hover:border-amber-400/70 hover:text-amber-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  {sortDirection === "desc" ? "↓ Desc" : "↑ Asc"}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[10px] text-zinc-400">
                <span>
                  Showing {shownRows.length} of {latest.length} measured
                  package{latest.length === 1 ? "" : "s"} ·{" "}
                  {SORT_OPTIONS.find((option) => option.value === sortKey)?.label}{" "}
                  {sortDirectionLabel.toLowerCase()}
                </span>
                <span>Bar length is proportional to installed disk among rows shown.</span>
              </div>
            </div>

            {shownRows.length === 0 ? (
              <div className="rounded-lg border border-dashed border-zinc-700 bg-zinc-900/40 p-4 text-sm text-zinc-300">
                <p>No measured packages match this filter in the current window.</p>
                {filtersActive && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuick("all");
                      setQuery("");
                      setEcosystem("all");
                    }}
                    className="mt-3 min-h-11 cursor-pointer rounded-md border border-zinc-600 px-3 py-2 font-mono text-xs font-semibold text-zinc-200 transition hover:border-amber-400/70 hover:text-amber-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <ol
                aria-label="Measured package leaderboard"
                className="flex flex-col gap-2"
              >
                {shownRows.map((row, index) => {
                  const eligible = row.ecosystem === "npm" && fresh(row);
                  const pair = eligible && comparisons.find(({a,b}) => a === row.pkg || b === row.pkg);
                  const action = row.hookCount
                    ? ["hooks", "Inspect hooks"]
                    : eligible && enableRuntime && getRuntimeProfile(row.pkg)
                      ? ["runtime", "MCP context"]
                      : eligible && enableOptimizer && getReviewedOptimization(row.ecosystem, row.pkg)?.verifiedVersions.includes(row.resolvedVersion)
                        ? ["optimize", "Optimize"] : null;
                  const pct = Math.max(
                    2,
                    Math.round((row.diskBytes / maxDisk) * 100)
                  );
                  return (
                    <li
                      key={row.id}
                      className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3 transition-colors hover:border-zinc-700"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                        <div className="flex min-w-0 items-baseline gap-2.5">
                          <span className="w-6 shrink-0 font-mono text-xs tabular-nums text-zinc-500">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="min-w-0 break-words font-mono text-sm font-semibold text-zinc-50 [overflow-wrap:anywhere]">
                                {formatPkgWithVersion(
                                  row.ecosystem,
                                  row.pkg,
                                  row.resolvedVersion
                                )}
                              </span>
                              <span className="rounded-sm border border-zinc-700 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-zinc-400">
                                {row.ecosystem === "pypi" ? "PyPI" : "npm"}
                              </span>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-zinc-500">
                              <span>{row.createdAt.slice(0, 10)}</span>
                              <span aria-hidden="true">·</span>
                              <Link
                                prefetch={false} href={`/r/${row.id}`}
                                className="break-all text-amber-300 underline decoration-amber-400/50 underline-offset-2 hover:text-amber-200"
                              >
                                View receipt ↗
                              </Link>
                              {action ? (
                                <Link prefetch={false} href={"/r/" + row.id + "#" + action[0]}
                                  className="text-amber-200 underline underline-offset-2">{action[1]} ↗</Link>
                              ) : pair ? (
                                <Link prefetch={false} href={pair.href} className="text-amber-200 underline underline-offset-2">Compare latest ↗</Link>
                              ) : null}
                              <span className="text-zinc-400">#{row.id}</span>
                            </div>
                          </div>
                        </div>

                        <dl className="flex flex-wrap items-baseline gap-x-4 gap-y-1 font-mono">
                          <div>
                            <dt className="text-[9px] uppercase tracking-widest text-zinc-500">
                              Disk
                            </dt>
                            <dd className="text-lg font-extrabold tabular-nums leading-tight text-zinc-50">
                              {formatBytes(row.diskBytes)}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[9px] uppercase tracking-widest text-zinc-500">
                              Deps
                            </dt>
                            <dd className="text-sm font-semibold tabular-nums text-zinc-200">
                              {formatDepCount(row.depCount, "MEASURED")}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[9px] uppercase tracking-widest text-zinc-500">
                              Install
                            </dt>
                            <dd className="text-sm font-semibold tabular-nums text-zinc-200">
                              {typeof row.installMs === "number"
                                ? formatDuration(row.installMs)
                                : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[9px] uppercase tracking-widest text-zinc-500">
                              Hooks
                            </dt>
                            <dd
                              className={`text-sm font-semibold tabular-nums ${
                                (row.hookCount ?? 0) > 0
                                  ? "text-rose-300"
                                  : row.hasInstallScripts
                                    ? "text-amber-300"
                                    : "text-zinc-400"
                              }`}
                            >
                              {(row.hookCount ?? 0) > 0
                                ? row.hookCount
                                : row.hasInstallScripts
                                  ? "Flagged"
                                  : 0}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      <div className="mt-2.5 pl-8">
                        <div
                          aria-hidden="true"
                          className="h-2 w-full overflow-hidden rounded-full bg-zinc-800"
                        >
                          <div
                            className="h-full rounded-full bg-amber-400/80 transition-[width] duration-500 ease-out motion-reduce:transition-none"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </>
      )}

      {!feedEnded && hasRows && (
        <button type="button" onClick={loadMore} disabled={loadingMore} className="min-h-11 rounded-md border border-zinc-700 text-sm text-zinc-200 hover:border-amber-400">
          {loadingMore ? "Loading…" : "Load older receipts"}
        </button>
      )}

    </div>
  );
}
