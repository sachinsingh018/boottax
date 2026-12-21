import { describe, expect, it } from "vitest";
import type { ExploreRow } from "@/lib/explore";
import { matchesQuickFilter, relativeTime } from "@/lib/explore-discovery";

const row = (patch: Partial<ExploreRow> = {}): ExploreRow => ({ id: "x", ecosystem: "npm", pkg: "example", resolvedVersion: "1.0", createdAt: "2026-01-01T00:00:00Z", diskBytes: 0, depCount: 0, ...patch });

describe("Explore quick filters", () => {
  it("filters heavy at 10 MiB inclusively and detects only recorded hooks", () => {
    expect(matchesQuickFilter(row({ diskBytes: 10 * 1024 * 1024 }), "heavy")).toBe(true);
    expect(matchesQuickFilter(row({ hookCount: 1 }), "hooks")).toBe(true);
    expect(matchesQuickFilter(row(), "hooks")).toBe(false);
  });
  it("matches zero and conservatively recognizes MCP as a name token", () => {
    expect(matchesQuickFilter(row({ depCount: 2 }), "zero")).toBe(false);
    expect(matchesQuickFilter(row({ diskBytes: 300 }), "zero")).toBe(true);
    expect(matchesQuickFilter(row({ pkg: "mcp-client" }), "mcp")).toBe(true);
    expect(matchesQuickFilter(row({ pkg: "mycompact" }), "mcp")).toBe(false);
  });
});

describe("relativeTime", () => {
  it("formats recent intervals and invalid dates", () => {
    const now = Date.parse("2026-06-01T12:00:00Z");
    expect(relativeTime("2026-06-01T11:00:00Z", now)).toBe("1h ago");
    expect(relativeTime("bad", now)).toBe("Unknown time");
  });
});
