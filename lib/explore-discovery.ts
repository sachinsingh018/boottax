import type { ExploreRow } from "@/lib/explore";

export type QuickFilter = "all" | "heavy" | "hooks" | "zero" | "mcp";

export function matchesQuickFilter(row: ExploreRow, filter: QuickFilter): boolean {
  switch (filter) {
    case "all": return true;
    case "heavy": return row.diskBytes >= 10 * 1024 * 1024;
    case "hooks": return (row.hookCount ?? 0) > 0;
    case "zero": return row.depCount === 0;
    case "mcp": return /(?:^|[^a-z0-9])(?:mcp|modelcontextprotocol)(?:[^a-z0-9]|$)/i.test(row.pkg);
  }
}

export function relativeTime(iso: string, now: number): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "Unknown time";
  const delta = Math.max(0, now - then);
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (delta < minute) return "just now";
  if (delta < hour) return `${Math.floor(delta / minute)}m ago`;
  if (delta < day) return `${Math.floor(delta / hour)}h ago`;
  if (delta < 30 * day) return `${Math.floor(delta / day)}d ago`;
  return new Date(then).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
