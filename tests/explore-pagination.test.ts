import { describe, expect, it } from "vitest";
import { EXPLORE_FEED_LIMIT, nextExploreOffset, mergeRuns } from "@/lib/explore";

describe("Explore receipt pagination", () => {
  it("keeps repeated runs but ranks only the newest per ecosystem across pages", () => {
    const a = { id: "one", pkg: "demo", ecosystem: "npm" as const, resolvedVersion: "1.0.0",
      createdAt: "2026-12-19T00:00:00Z", diskBytes: 300, depCount: 1 };
    const b = { ...a, id: "two", createdAt: "2026-12-18T00:00:00Z" };
    const c = { ...b, id: "three", ecosystem: "pypi" as const };
    expect(mergeRuns([b, a, a, c])).toHaveLength(3);
    expect(mergeRuns([b, a, a, c, { ...a, id: "partial", estimate: true, pkg: "other" }], true)).toEqual([a, c]);
  });
  it("advances by the returned page size", () => { expect(nextExploreOffset(100, 50)).toBe(150); });
  it("stops at retained feed boundary", () => { expect(nextExploreOffset(EXPLORE_FEED_LIMIT - 25, 50)).toBe(EXPLORE_FEED_LIMIT); });
  it("normalizes invalid or negative inputs", () => { expect(nextExploreOffset(-4, -2)).toBe(0); });
});
