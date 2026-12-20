import { describe, expect, it } from "vitest";
import { normalizePackageName } from "@/lib/alternatives";
import {
  REVIEWED_CATALOG,
  REVIEWED_CATALOG_VERIFIED_ON,
  type ReviewedCatalogRecord,
} from "@/lib/reviewed-catalog";
import { validatePackageSpec } from "@/lib/validate";
import type { Ecosystem } from "@/lib/types";

function key(record: ReviewedCatalogRecord): string {
  return `${record.ecosystem}:${normalizePackageName(
    record.ecosystem,
    record.pkg
  )}->${record.partnerEcosystem}:${normalizePackageName(
    record.partnerEcosystem,
    record.partnerPkg
  )}`;
}

function reverseKey(record: ReviewedCatalogRecord): string {
  return `${record.partnerEcosystem}:${normalizePackageName(
    record.partnerEcosystem,
    record.partnerPkg
  )}->${record.ecosystem}:${normalizePackageName(
    record.ecosystem,
    record.pkg
  )}`;
}

describe("reviewed PyPI and MCP catalog", () => {
  it("exports unique directional records with valid registry identifiers", () => {
    expect(REVIEWED_CATALOG.length).toBeGreaterThanOrEqual(10);
    const seen = new Set<string>();
    for (const record of REVIEWED_CATALOG) {
      const id = key(record);
      expect(seen.has(id), `duplicate record ${id}`).toBe(false);
      seen.add(id);

      expect(["npm", "pypi"]).toContain(record.ecosystem);
      expect(["npm", "pypi"]).toContain(record.partnerEcosystem);
      expect(["library", "mcp"]).toContain(record.kind);
      expect(record.pkg).not.toBe(record.partnerPkg);
      expect(record.sharedUseCase.trim().length).toBeGreaterThan(20);
      expect(record.migrationCaveat.trim().length).toBeGreaterThan(20);
      expect(record.migrationCaveat.toLowerCase()).toContain("not ");
      expect(record.verifiedOn).toBe(REVIEWED_CATALOG_VERIFIED_ON);
      expect(Number.isFinite(Date.parse(record.verifiedOn))).toBe(true);

      for (const [pkg, ecosystem] of [
        [record.pkg, record.ecosystem],
        [record.partnerPkg, record.partnerEcosystem],
      ] as Array<[string, Ecosystem]>) {
        const validation = validatePackageSpec(pkg, ecosystem);
        expect(validation.ok, `${ecosystem}:${pkg} must be valid`).toBe(true);
        if (validation.ok) {
          expect(validation.pkg).toBe(normalizePackageName(ecosystem, pkg));
        }
      }
    }
  });

  it("contains both directions for every pair with mirrored evidence", () => {
    const byKey = new Map(
      REVIEWED_CATALOG.map((record) => [key(record), record])
    );
    for (const record of REVIEWED_CATALOG) {
      const reverse = byKey.get(reverseKey(record));
      expect(reverse, `missing reverse of ${key(record)}`).toBeDefined();
      if (!reverse) continue;
      expect(reverse.kind).toBe(record.kind);
      expect(reverse.sharedUseCase).toBe(record.sharedUseCase);
      expect(reverse.migrationCaveat).toBe(record.migrationCaveat);
      expect(reverse.sourceUrls).toEqual(record.sourceUrls);
      expect(reverse.verifiedOn).toBe(record.verifiedOn);
      if (record.mcp) {
        expect(reverse.mcp).toEqual({
          sharedOperations: record.mcp.sharedOperations,
          transport: {
            pkg: record.mcp.transport.partnerPkg,
            partnerPkg: record.mcp.transport.pkg,
          },
          auth: {
            pkg: record.mcp.auth.partnerPkg,
            partnerPkg: record.mcp.auth.pkg,
          },
          runtime: {
            pkg: record.mcp.runtime.partnerPkg,
            partnerPkg: record.mcp.runtime.pkg,
          },
        });
      } else {
        expect(reverse.mcp).toBeUndefined();
      }
    }
  });

  it("uses https primary documentation URLs and never claims drop-in compatibility", () => {
    for (const record of REVIEWED_CATALOG) {
      expect(record.sourceUrls.length).toBeGreaterThanOrEqual(2);
      for (const raw of record.sourceUrls) {
        const url = new URL(raw);
        expect(url.protocol).toBe("https:");
        expect(url.hostname.length).toBeGreaterThan(0);
      }
      const caveat = record.migrationCaveat.toLowerCase();
      expect(
        caveat.includes("not drop-in") || caveat.includes("not a drop-in"),
        `${key(record)} must state it is not drop-in`
      ).toBe(true);
      expect(caveat).not.toMatch(/seamless|automatic replacement|guaranteed savings/);
      expect(record.sharedUseCase.toLowerCase()).not.toMatch(
        /guaranteed|automatic savings/
      );
    }
  });

  it("verifies Python library coverage starting with requests/httpx", () => {
    const pairs = [
      ["pypi:requests", "httpx"],
      ["pypi:Flask", "fastapi"],
      ["pypi:click", "typer"],
      ["pypi:pandas", "polars"],
      ["pypi:PyYAML", "ruamel.yaml"],
    ] as const;
    for (const [from, partner] of pairs) {
      const [ecosystem, pkg] = from.split(":") as [Ecosystem, string];
      const record = REVIEWED_CATALOG.find(
        (entry) =>
          entry.ecosystem === ecosystem &&
          normalizePackageName(ecosystem, entry.pkg) ===
            normalizePackageName(ecosystem, pkg) &&
          normalizePackageName(ecosystem, entry.partnerPkg) ===
            normalizePackageName(ecosystem, partner)
      );
      expect(record, `${from} -> ${partner}`).toBeDefined();
      expect(record?.kind).toBe("library");
      expect(record?.ecosystem).toBe("pypi");
      expect(record?.partnerEcosystem).toBe("pypi");
      expect(record?.mcp).toBeUndefined();
    }
  });

  it("verifies shared MCP operations, transport, auth and runtime requirements", () => {
    const mcpRecords = REVIEWED_CATALOG.filter((record) => record.kind === "mcp");
    expect(mcpRecords.length).toBeGreaterThanOrEqual(6);
    for (const record of mcpRecords) {
      expect(record.mcp, `${key(record)} needs MCP details`).toBeDefined();
      if (!record.mcp) continue;
      expect(record.mcp.sharedOperations.length).toBeGreaterThanOrEqual(3);
      for (const operation of record.mcp.sharedOperations) {
        expect(operation.trim().length).toBeGreaterThan(2);
      }
      for (const value of [
        record.mcp.transport.pkg,
        record.mcp.transport.partnerPkg,
        record.mcp.auth.pkg,
        record.mcp.auth.partnerPkg,
        record.mcp.runtime.pkg,
        record.mcp.runtime.partnerPkg,
      ]) {
        expect(value.trim().length).toBeGreaterThan(15);
      }
    }

    const git = mcpRecords.find(
      (record) => record.pkg === "mcp-server-git"
    );
    expect(git?.ecosystem).toBe("pypi");
    expect(git?.partnerPkg).toBe("@cyanheads/git-mcp-server");
    expect(git?.partnerEcosystem).toBe("npm");
    expect(git?.mcp?.runtime.partnerPkg).toContain("Node.js");

    const browser = mcpRecords.find(
      (record) => record.pkg === "@playwright/mcp"
    );
    expect(browser?.ecosystem).toBe("npm");
    expect(browser?.partnerPkg).toBe("@browsermcp/mcp");
    expect(browser?.mcp?.transport.partnerPkg).toContain("stdio");

    const search = mcpRecords.find(
      (record) => record.pkg === "firecrawl-mcp"
    );
    expect(search?.partnerPkg).toBe("tavily-mcp");
    expect(search?.mcp?.auth.pkg).toContain("FIRECRAWL_API_KEY");
    expect(search?.mcp?.auth.partnerPkg).toContain("TAVILY_API_KEY");
  });
});
