// lib/explore.ts
// Rankings require measured receipts. History can also show labelled partial runs.
import { CURATED_PAIRS, normalizePackageName } from "./alternatives";
import {
  dedupeLatestMeasured,
  toCompactEvidence,
  formatPkgWithVersion,
  type CompactEvidence,
} from "./decision";
import { formatBytes, formatDuration } from "./format";
import type { Ecosystem, Receipt } from "./types";

export interface ExploreRow {
  id: string;
  ecosystem: CompactEvidence["ecosystem"];
  pkg: string;
  resolvedVersion: string;
  createdAt: string;
  diskBytes: number;
  depCount: number;
  installMs?: number;
  hasInstallScripts?: boolean;
  hookCount?: number;
  estimate?: boolean;
}

export interface ExploreComparison {
  id: string;
  href: string;
  label: string;
  category: string;
  caveat: string;
}

export interface ExploreLink {
  href: string;
  label: string;
}

export interface ExploreData {
  storage: "ok" | "unavailable";
  windowLimit: number;
  windowCount: number;
  latestCount: number;
  latest: ExploreRow[];
  heaviest: ExploreRow[];
  leanest: ExploreRow[];
  recent: ExploreRow[];
  comparisons: ExploreComparison[];
  priorComparisonLinks: ExploreLink[];
}

export const EXPLORE_WINDOW_LIMIT = 100;
export const EXPLORE_FEED_LIMIT = 1000;
export const EXPLORE_PAGE_SIZE = 50;

export function mergeRuns(rows: readonly ExploreRow[], byPackage = false) {
  const seen = new Set<string>();
  return [...rows].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
    b.id.localeCompare(a.id)).filter(row => {
    if (byPackage && row.estimate) return false;
    const key = byPackage ? row.ecosystem + ":" + row.pkg : row.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Advance a bounded feed cursor without stepping beyond retained history. */
export function nextExploreOffset(offset: number, received: number): number {
  const current = Math.min(Math.max(0, Math.floor(offset) || 0), EXPLORE_FEED_LIMIT);
  const count = Math.max(0, Math.floor(received) || 0);
  return Math.min(current + count, EXPLORE_FEED_LIMIT);
}

/** Curated real-measurement pairings surfaced in the Explore insights strip. */
const INSIGHT_PAIRS: readonly [Ecosystem, string, string][] = [
  ["npm", "express", "zod"],
  ["npm", "zod", "valibot"],
  ["npm", "axios", "ofetch"],
  ["npm", "chalk", "picocolors"],
  ["npm", "moment", "date-fns"],
  ["pypi", "requests", "httpx"],
];

/**
 * Derive comparison text strictly from the measured rows in this Explore
 * window. No estimates, cross-window claims or synthetic numbers.
 */
export function buildExploreInsights(rows: readonly ExploreRow[]): string[] {
  const valid = rows.filter(
    (row) =>
      Number.isFinite(row.diskBytes) &&
      row.diskBytes > 0 &&
      Number.isFinite(row.depCount) &&
      row.depCount >= 0
  );
  if (valid.length === 0) return [];
  const insights: string[] = [];

  const byDisk = [...valid].sort(
    (a, b) =>
      b.diskBytes - a.diskBytes ||
      a.pkg.localeCompare(b.pkg) ||
      a.id.localeCompare(b.id)
  );
  const heaviest = byDisk[0];
  const leanest = byDisk[byDisk.length - 1];
  if (
    heaviest &&
    leanest &&
    heaviest.id !== leanest.id &&
    heaviest.diskBytes > leanest.diskBytes
  ) {
    const ratio = heaviest.diskBytes / leanest.diskBytes;
    insights.push(
      `${heaviest.pkg} measures ${formatBytes(heaviest.diskBytes)} vs ${leanest.pkg} ${formatBytes(leanest.diskBytes)} — ${ratio >= 10 ? ratio.toFixed(0) : ratio.toFixed(1)}× in this window.`
    );
  }

  const byDeps = [...valid].sort(
    (a, b) =>
      b.depCount - a.depCount ||
      b.diskBytes - a.diskBytes ||
      a.pkg.localeCompare(b.pkg)
  );
  const mostDeps = byDeps[0];
  const fewestDeps = byDeps[byDeps.length - 1];
  if (
    mostDeps &&
    fewestDeps &&
    mostDeps.id !== fewestDeps.id &&
    mostDeps.depCount !== fewestDeps.depCount
  ) {
    insights.push(
      `${mostDeps.pkg} pulls ${mostDeps.depCount} dependencies; ${fewestDeps.pkg} has ${fewestDeps.depCount}.`
    );
  }

  const timed = valid.filter(
    (row): row is ExploreRow & { installMs: number } =>
      typeof row.installMs === "number" &&
      Number.isFinite(row.installMs) &&
      row.installMs >= 0
  );
  if (timed.length >= 2) {
    const byTime = [...timed].sort(
      (a, b) =>
        b.installMs - a.installMs ||
        a.pkg.localeCompare(b.pkg) ||
        a.id.localeCompare(b.id)
    );
    const slowest = byTime[0];
    const fastest = byTime[byTime.length - 1];
    if (slowest.id !== fastest.id) {
      insights.push(
        `Cold install ranged from ${formatDuration(fastest.installMs)} (${fastest.pkg}) to ${formatDuration(slowest.installMs)} (${slowest.pkg}) across separate clean-room runs.`
      );
    }
  }

  for (const [ecosystem, a, b] of INSIGHT_PAIRS) {
    const rowA = valid.find(
      (row) =>
        row.ecosystem === ecosystem &&
        normalizePackageName(ecosystem, row.pkg) ===
          normalizePackageName(ecosystem, a)
    );
    const rowB = valid.find(
      (row) =>
        row.ecosystem === ecosystem &&
        normalizePackageName(ecosystem, row.pkg) ===
          normalizePackageName(ecosystem, b)
    );
    if (rowA && rowB && rowA.diskBytes !== rowB.diskBytes) {
      const diff = Math.abs(rowA.diskBytes - rowB.diskBytes);
      insights.push(
        `${formatPkgWithVersion(rowA.ecosystem, rowA.pkg, rowA.resolvedVersion)} (${formatBytes(rowA.diskBytes)}) vs ${formatPkgWithVersion(rowB.ecosystem, rowB.pkg, rowB.resolvedVersion)} (${formatBytes(rowB.diskBytes)}) — ${formatBytes(diff)} apart.`
      );
      break;
    }
  }

  return insights.slice(0, 4);
}

/** Existing compare URLs kept accessible on Explore. */
export const PRIOR_COMPARISON_LINKS: readonly ExploreLink[] = [
  { href: "/compare/zod/vs/valibot", label: "zod vs valibot" },
  {
    href: "/compare/%40modelcontextprotocol%2Fserver-filesystem/vs/%40playwright%2Fmcp",
    label: "@modelcontextprotocol/server-filesystem vs @playwright/mcp",
  },
] as const;

function toRow(evidence: CompactEvidence): ExploreRow {
  const row: ExploreRow = {
    id: evidence.id,
    ecosystem: evidence.ecosystem,
    pkg: evidence.pkg,
    resolvedVersion: evidence.resolvedVersion,
    createdAt: evidence.createdAt,
    diskBytes: evidence.diskBytes,
    depCount: evidence.depCount,
  };
  if (typeof evidence.installMs === "number") {
    row.installMs = evidence.installMs;
  }
  if (typeof evidence.hasInstallScripts === "boolean") {
    row.hasInstallScripts = evidence.hasInstallScripts;
  }
  return row;
}

export function buildExploreData(
  receipts: readonly Receipt[],
  storage: "ok" | "unavailable"
): ExploreData {
  if (storage === "unavailable") {
    return {
      storage,
      windowLimit: EXPLORE_WINDOW_LIMIT,
      windowCount: 0,
      latestCount: 0,
      latest: [],
      heaviest: [],
      leanest: [],
      recent: [],
      comparisons: [],
      priorComparisonLinks: [...PRIOR_COMPARISON_LINKS],
    };
  }

  const hookCountById = new Map<string, number>();
  for (const receipt of receipts) {
    if (Array.isArray(receipt.installHooks)) {
      hookCountById.set(receipt.id, receipt.installHooks.length);
    }
  }
  const withHookCount = (row: ExploreRow): ExploreRow => {
    const hc = hookCountById.get(row.id);
    return typeof hc === "number" ? { ...row, hookCount: hc } : row;
  };

  const latestEvidence = dedupeLatestMeasured(receipts);
  const latest = latestEvidence.map((ev) => withHookCount(toRow(ev)));
  const heaviest = [...latest]
    .sort(
      (a, b) =>
        b.diskBytes - a.diskBytes ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    .slice(0, 5);
  const leanest = [...latest]
    .sort(
      (a, b) =>
        a.diskBytes - b.diskBytes ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    .slice(0, 5);
  // Every measured run belongs in history, even for a previously seen package.
  const recent = receipts.flatMap<ExploreRow>(receipt => {
    if (receipt.status === "TIMED_OUT_HEAVY" && /^[a-zA-Z0-9_-]{8,24}$/.test(receipt.id)
        && Number.isFinite(Date.parse(receipt.createdAt))) {
      const { id, ecosystem, pkg, resolvedVersion, createdAt, diskBytes, depCount } = receipt;
      return [{ id, ecosystem, pkg, resolvedVersion, createdAt, diskBytes, depCount, hookCount: Array.isArray(receipt.installHooks) ? receipt.installHooks.length : 0, estimate: true }];
    }
    const evidence = toCompactEvidence(receipt);
    return evidence.ok ? [withHookCount(toRow(evidence.value))] : [];
  }).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  const comparisons: ExploreComparison[] = CURATED_PAIRS.map((pair) => {
    const [a, b] = pair.members;
    return {
      id: pair.id,
      href: `/compare/${encodeURIComponent(a)}/vs/${encodeURIComponent(b)}`,
      label: `${a} vs ${b}`,
      category: pair.category,
      caveat: pair.caveat,
    };
  });

  return {
    storage,
    windowLimit: EXPLORE_WINDOW_LIMIT,
    windowCount: receipts.length,
    latestCount: latest.length,
    latest,
    heaviest,
    leanest,
    recent,
    comparisons,
    priorComparisonLinks: [...PRIOR_COMPARISON_LINKS],
  };
}
