import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertVerificationComplete,
  buildCatalogIndex,
  buildLedger,
  buildOverlay,
  collectRegistryEvidence,
  dedupeAgainstCatalogs,
  leadKey,
  LEDGER_PATH,
  normalizeLead,
  OVERLAY_PATH,
  RESEARCH_PATH,
  runImport,
  serializeJson,
  validateDecisionsFile,
  validateResearchFile,
  verifyNpmExactVersion,
  verifyPypiExactVersion,
  versionSatisfiesRange,
  type DecisionsFile,
  type LedgerRow,
  type RegistryEvidence,
  type ResearchFile,
} from "@/scripts/import-v7-alternatives";
import {
  getAllDiscoveredAlternatives,
  getDiscoveredAlternatives,
  getDiscoveredNativeSuggestions,
} from "@/lib/alternatives.server";

const research = validateResearchFile(
  JSON.parse(readFileSync(resolve(RESEARCH_PATH), "utf8"))
);
const decisions = validateDecisionsFile(
  JSON.parse(readFileSync(resolve("research/v7/review-decisions.json"), "utf8"))
);
const ledgerFile = JSON.parse(
  readFileSync(resolve(LEDGER_PATH), "utf8")
) as {
  totals: {
    rows: number;
    accepted: number;
    duplicate: number;
    rejected: number;
    pending: number;
    acceptedPackageEdges: number;
    acceptedNativeSubstitutions: number;
    newlyCoveredSourcePackages: { npm: string[]; pypi: string[]; total: number };
  };
  rows: LedgerRow[];
};
const overlayFile = JSON.parse(
  readFileSync(resolve(OVERLAY_PATH), "utf8")
) as {
  packageAlternatives: Array<{
    source: { ecosystem: string; normalizedPkg: string };
    target: { ecosystem: string; normalizedPkg: string };
    notDropIn: boolean;
    sourceUrls: string[];
  }>;
  nativeSubstitutions: Array<{ ecosystem: string; source: { normalizedPkg: string }; name: string; minRuntime: string }>;
};

function evidence(partial: Partial<RegistryEvidence> = {}): RegistryEvidence {
  return {
    registry: "npm",
    normalizedName: "pkg",
    version: "1.0.0",
    status: "present",
    httpStatus: 200,
    registryUrl: "https://registry.npmjs.org/pkg/1.0.0",
    deprecated: false,
    checkedOn: "2026-12-19",
    ...partial,
  };
}

function acceptedDecisionFor(row: ResearchFile["results"][number]) {
  return {
    disposition: "accept" as const,
    category: "Test category",
    sharedUseCase: "A shared reviewed test use case with sufficient length.",
    caveat: "Not drop-in: APIs, edge cases and migration behavior differ.",
    reason: "Synthetic test decision with verified identifiers.",
    sourceRange: `>=${row.base.version} <999.0.0`,
    ...(row.kind === "stdlib"
      ? {
          native: {
            minRuntime: "Python 3",
            setup: "Built into the Python standard library.",
          },
        }
      : { targetRange: `>=${row.candidate.version} <999.0.0` }),
  };
}

describe("V7 review ledger and overlay", () => {
  it("accounts for all 84 leads with evidence and no unresolved overlay entries", () => {
    expect(ledgerFile.totals.rows).toBe(84);
    expect(ledgerFile.rows).toHaveLength(84);
    const totals = ledgerFile.totals;
    expect(
      totals.accepted + totals.duplicate + totals.rejected + totals.pending
    ).toBe(84);
    expect(totals.pending).toBe(0);
    expect(totals.acceptedPackageEdges).toBe(70);
    expect(totals.acceptedNativeSubstitutions).toBe(7);
    expect(totals.newlyCoveredSourcePackages.total).toBe(
      totals.newlyCoveredSourcePackages.npm.length +
        totals.newlyCoveredSourcePackages.pypi.length
    );
    for (const row of ledgerFile.rows) {
      expect(row.checkedDate).toBe("2026-12-19");
      expect(row.dispositionReason.length).toBeGreaterThan(10);
      expect(row.leadKey).toContain(row.base.name);
      if (row.disposition === "accepted") {
        expect(row.evidenceUrls.length).toBeGreaterThanOrEqual(2);
        for (const url of row.evidenceUrls) {
          expect(() => new URL(url)).not.toThrow();
        }
        expect(row.registry.base.status).toMatch(/present|deprecated/);
      }
      if (row.disposition === "rejected") {
        expect(row.reason.length).toBeGreaterThan(10);
      }
    }
    expect(overlayFile.packageAlternatives).toHaveLength(70);
    expect(overlayFile.nativeSubstitutions).toHaveLength(7);
    expect(
      overlayFile.packageAlternatives.every(
        (record) => record.notDropIn === true && record.sourceUrls.length >= 2
      )
    ).toBe(true);
    expect(
      overlayFile.nativeSubstitutions.every(
        (record) => record.name !== "" && record.minRuntime.length > 0
      )
    ).toBe(true);
  });

  it("deduplicates directional existing edges and never creates reverse edges", () => {
    const catalog = buildCatalogIndex();
    // Existing dataset edge axios -> ky.
    const existing = research.results.find(
      (row) => row.base.name === "axios"
    );
    expect(existing).toBeDefined();
    const syntheticLead = {
      ecosystem: "npm",
      kind: "package",
      base: { name: "axios", version: "1.22.0" },
      candidate: { name: "ky", version: "2.3.0" },
    };
    const normalized = normalizeLead(syntheticLead);
    expect(normalized.error).toBeUndefined();
    expect(dedupeAgainstCatalogs(syntheticLead, normalized, catalog)).toEqual({
      duplicate: true,
      duplicateOf: "e18e-dataset",
    });
    const reverse = normalizeLead({
      ...syntheticLead,
      base: { name: "ky", version: "2.3.0" },
      candidate: { name: "axios", version: "1.22.0" },
    });
    expect(dedupeAgainstCatalogs({
      ...syntheticLead,
      base: { name: "ky", version: "2.3.0" },
      candidate: { name: "axios", version: "1.22.0" },
    }, reverse, catalog).duplicate).toBe(false);

    // Curated bidirectional pair is already present in both directions.
    const zodToValibot = normalizeLead({
      ecosystem: "npm",
      kind: "package",
      base: { name: "zod", version: "4.6.7" },
      candidate: { name: "valibot", version: "1.6.0" },
    });
    expect(dedupeAgainstCatalogs({
      ecosystem: "npm",
      kind: "package",
      base: { name: "zod", version: "4.6.7" },
      candidate: { name: "valibot", version: "1.6.0" },
    }, zodToValibot, catalog)).toEqual({
      duplicate: true,
      duplicateOf: "curated-pair:npm",
    });

    // V7 overlaid edges stay directional.
    expect(getAllDiscoveredAlternatives("npm", "moment").some((a) => a.pkg === "dayjs")).toBe(true);
    expect(getAllDiscoveredAlternatives("npm", "dayjs").some((a) => a.pkg === "moment")).toBe(false);
    expect(getAllDiscoveredAlternatives("npm", "date-fns").map((a) => a.pkg)).toContain("dayjs");
    expect(getAllDiscoveredAlternatives("npm", "dayjs").some((a) => a.pkg === "date-fns")).toBe(false);
  });

  it("handles unknown rows, missing decisions, collisions and invalid targets fail-closed", () => {
    expect(() =>
      validateResearchFile({
        results: [
          {
            ecosystem: "rubygems",
            kind: "package",
            base: { name: "a" },
            candidate: { name: "b" },
          },
        ],
      })
    ).toThrow(/unsupported ecosystem/i);

    expect(() =>
      validateDecisionsFile({
        schemaVersion: 2,
        reviewedOn: "2026-12-19",
        decisions: {},
      })
    ).toThrow(/schemaVersion/i);

    const unknownDecision = validateDecisionsFile({
      schemaVersion: 1,
      reviewedOn: "2026-12-19",
      decisions: {
        "npm|package|unknown@1.0.0->other@1.0.0": {
          disposition: "accept",
          reason: "Unknown synthetic decision that must not be silently ignored.",
        },
      },
    });
    const syntheticResearch: ResearchFile = {
      results: [
        {
          ecosystem: "npm",
          kind: "package",
          base: { name: "known", version: "1.0.0" },
          candidate: { name: "other", version: "1.0.0" },
        },
      ],
    };
    expect(() =>
      buildLedger({
        research: syntheticResearch,
        decisions: unknownDecision,
        catalog: buildCatalogIndex(),
        registry: [
          [
            evidence({ normalizedName: "known" }),
            evidence({ normalizedName: "other", registry: "npm" }),
          ],
        ],
      })
    ).toThrow(/unknown lead/i);

    // Missing decision becomes pending and stays out of the overlay.
    const missingDecision = validateDecisionsFile({
      schemaVersion: 1,
      reviewedOn: "2026-12-19",
      decisions: {},
    });
    const pendingLedger = buildLedger({
      research: syntheticResearch,
      decisions: missingDecision,
      catalog: buildCatalogIndex(),
      registry: [
        [
          evidence({ normalizedName: "known" }),
          evidence({ normalizedName: "other" }),
        ],
      ],
    });
    expect(pendingLedger.rows[0]?.disposition).toBe("pending");
    expect(buildOverlay(pendingLedger).packageAlternatives).toEqual([]);

    // Collision with an existing catalog edge becomes duplicate, not accepted.
    const collisionRow = {
      ecosystem: "npm",
      kind: "package",
      base: { name: "yup", version: "1.7.1" },
      candidate: { name: "valibot", version: "1.6.0" },
    } as const;
    const collisionDecisions = validateDecisionsFile({
      schemaVersion: 1,
      reviewedOn: "2026-12-19",
      decisions: {
        [leadKey(collisionRow)]: acceptedDecisionFor(collisionRow),
      },
    });
    const collisionLedger = buildLedger({
      research: { results: [collisionRow] },
      decisions: collisionDecisions,
      catalog: buildCatalogIndex(),
      registry: [
        [
          evidence({ normalizedName: "yup" }),
          evidence({ normalizedName: "valibot" }),
        ],
      ],
    });
    expect(collisionLedger.rows[0]?.disposition).toBe("duplicate");
    expect(buildOverlay(collisionLedger).packageAlternatives).toEqual([]);

    // Invalid targets never become accepted.
    const invalidLead = {
      ecosystem: "npm",
      kind: "package",
      base: { name: "@scope/Base", version: "1.0.0" },
      candidate: { name: "https://evil.example/pkg", version: "1.0.0" },
    } as const;
    const invalidNormalized = normalizeLead(invalidLead);
    expect(invalidNormalized.error).toMatch(/invalid target/i);
    expect(invalidNormalized.sourcePkg).toBe("@scope/base");
  });

  it("preserves scoped packages, exact versions and Python normalization", () => {
    const scoped = normalizeLead({
      ecosystem: "npm",
      kind: "package",
      base: {
        name: "@modelcontextprotocol/server-filesystem",
        version: "2.5.0",
      },
      candidate: {
        name: "@danielsuguimoto/readonly-server-filesystem",
        version: "0.6.3",
      },
    });
    expect(scoped).toMatchObject({
      ecosystem: "npm",
      sourcePkg: "@modelcontextprotocol/server-filesystem",
      targetEcosystem: "npm",
      targetPkg: "@danielsuguimoto/readonly-server-filesystem",
      sourceVersion: "2.5.0",
      targetVersion: "0.6.3",
    });

    const python = normalizeLead({
      ecosystem: "pypi",
      kind: "package",
      base: { name: "Django", version: "6.1.4" },
      candidate: { name: "Flask", version: "3.1.3" },
    });
    expect(python).toMatchObject({
      ecosystem: "pypi",
      sourcePkg: "django",
      targetEcosystem: "pypi",
      targetPkg: "flask",
    });
    const pythonAlt = normalizeLead({
      ecosystem: "pypi",
      kind: "package",
      base: { name: "python_dotenv", version: "1.2.4" },
      candidate: { name: "python-decouple", version: "3.8" },
    });
    expect(pythonAlt.sourcePkg).toBe("python-dotenv");
    expect(pythonAlt.targetPkg).toBe("python-decouple");

    expect(
      getDiscoveredAlternatives("pypi", "requests").map((item) => item.pkg)
    ).toEqual(["httpx", "urllib3"]);
    const typerNative = getDiscoveredNativeSuggestions("pypi", "typer");
    expect(typerNative).toEqual([
      expect.objectContaining({ name: "argparse", kind: "native" }),
    ]);
    expect(typerNative[0]?.description).toContain("Python 3.7+");
  });

  it("keeps native standard-library substitutions separate from package targets", () => {
    const nativeRows = ledgerFile.rows.filter((row) => row.kind === "native");
    expect(nativeRows).toHaveLength(7);
    for (const row of nativeRows) {
      expect(row.disposition).toBe("accepted");
      expect(row.normalizedTarget.kind).toBe("native");
      expect(row.normalizedTarget.ecosystem).toBeNull();
      expect(row.candidate.version).toBeNull();
    }
    expect(
      overlayFile.packageAlternatives.some(
        (record) =>
          record.source.ecosystem === "pypi" &&
          ["argparse", "json", "array", "datetime", "zoneinfo", "logging"].includes(
            record.target.normalizedPkg
          )
      )
    ).toBe(false);
    expect(
      overlayFile.nativeSubstitutions.map((record) => record.name)
    ).toEqual(
      expect.arrayContaining(["argparse", "array", "json", "datetime", "zoneinfo", "logging"])
    );

    const invalidNative = normalizeLead({
      ecosystem: "pypi",
      kind: "stdlib",
      base: { name: "typer", version: "0.29.5" },
      candidate: { name: "os.system" },
    });
    expect(invalidNative.error).toMatch(/allowlist/i);
  });

  it("drops missing or deprecated targets from accepted eligibility", () => {
    const row = {
      ecosystem: "npm",
      kind: "package",
      base: { name: "moment", version: "2.31.0" },
      candidate: { name: "dayjs", version: "1.11.23" },
    } as const;
    const accept = validateDecisionsFile({
      schemaVersion: 1,
      reviewedOn: "2026-12-19",
      decisions: {
        [leadKey(row)]: acceptedDecisionFor(row),
      },
    });
    const deprecatedLedger = buildLedger({
      research: { results: [row] },
      decisions: accept,
      catalog: buildCatalogIndex(),
      registry: [
        [
          evidence({ normalizedName: "moment", version: "2.31.0" }),
          evidence({
            normalizedName: "dayjs",
            version: "1.11.23",
            status: "deprecated",
            deprecated: true,
          }),
        ],
      ],
    });
    expect(deprecatedLedger.rows[0]?.disposition).toBe("rejected");
    expect(deprecatedLedger.rows[0]?.dispositionReason).toMatch(/deprecated/i);
    expect(buildOverlay(deprecatedLedger).packageAlternatives).toEqual([]);

    const missingLedger = buildLedger({
      research: { results: [row] },
      decisions: accept,
      catalog: buildCatalogIndex(),
      registry: [
        [
          evidence({ normalizedName: "moment", version: "2.31.0" }),
          evidence({
            normalizedName: "dayjs",
            version: "1.11.23",
            status: "missing",
            httpStatus: 404,
          }),
        ],
      ],
    });
    expect(missingLedger.rows[0]?.disposition).toBe("rejected");
    expect(missingLedger.rows[0]?.dispositionReason).toMatch(/not available/i);
    expect(
      versionSatisfiesRange("1.11.23", ">=1.11.0 <2.0.0")
    ).toBe(true);
    expect(versionSatisfiesRange("2.0.0", ">=1.11.0 <2.0.0")).toBe(false);
  });

  it("verifies exact registry versions and fails closed on transient or unexpected responses", async () => {
    const npmOk = await verifyNpmExactVersion("dayjs", "1.11.23", {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ name: "dayjs", version: "1.11.23" }),
          { status: 200 }
        ),
    });
    expect(npmOk).toMatchObject({
      status: "present",
      httpStatus: 200,
      deprecated: false,
    });

    const pypiOk = await verifyPypiExactVersion("Flask", "3.1.3", {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            info: { name: "Flask", version: "3.1.3" },
            urls: [{ yanked: false }],
          }),
          { status: 200 }
        ),
    });
    expect(pypiOk).toMatchObject({
      status: "present",
      normalizedName: "flask",
    });

    let transientCalls = 0;
    await expect(
      verifyNpmExactVersion("flaky", "1.0.0", {
        attempts: 2,
        retryBaseMs: 1,
        fetchImpl: async () => {
          transientCalls += 1;
          return new Response("", { status: 429 });
        },
      })
    ).rejects.toThrow(/transient HTTP 429/);
    expect(transientCalls).toBe(2);

    await expect(
      verifyNpmExactVersion("blocked", "1.0.0", {
        attempts: 1,
        fetchImpl: async () => new Response("", { status: 403 }),
      })
    ).rejects.toThrow(/Unexpected npm registry status 403/);

    await expect(
      verifyPypiExactVersion("missing", "1.0.0", {
        attempts: 1,
        fetchImpl: async () => new Response("", { status: 404 }),
      })
    ).resolves.toMatchObject({ status: "missing", httpStatus: 404 });

    await expect(
      verifyPypiExactVersion("bad", "1.0.0", {
        attempts: 1,
        fetchImpl: async () => new Response("", { status: 503 }),
      })
    ).rejects.toThrow(/transient HTTP 503/);

    await expect(
      verifyNpmExactVersion("noname", "1.0.0", {
        attempts: 1,
        fetchImpl: async () =>
          new Response(JSON.stringify({ version: "1.0.0" }), { status: 200 }),
      })
    ).rejects.toThrow(/identity mismatch/i);

    await expect(
      verifyPypiExactVersion("noname", "1.0.0", {
        attempts: 1,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ info: { version: "1.0.0" }, urls: [{ yanked: false }] }),
            { status: 200 }
          ),
      })
    ).rejects.toThrow(/identity mismatch/i);

    await expect(
      verifyPypiExactVersion("nofiles", "1.0.0", {
        attempts: 1,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ info: { name: "nofiles", version: "1.0.0" }, urls: [] }),
            { status: 200 }
          ),
      })
    ).rejects.toThrow(/no release files/i);

    await expect(
      collectRegistryEvidence(
        {
          results: [
            {
              ecosystem: "npm",
              kind: "package",
              base: { name: "axios", version: "1.22.0" },
              candidate: { name: "ky", version: "2.3.0" },
            },
          ],
        } as ResearchFile,
        {
          attempts: 1,
          fetchImpl: async () => new Response("", { status: 403 }),
        }
      )
    ).rejects.toThrow(/Unexpected npm registry status 403/);
  });

  it("refuses incomplete verification and never replaces outputs on an upstream failure", async () => {
    const row = ledgerFile.rows[0];
    expect(() =>
      assertVerificationComplete([
        {
          ...row,
          disposition: "accepted",
          registry: {
            base: evidence({ status: "not-checked", httpStatus: null }),
            candidate: row.registry.candidate,
          },
        },
      ])
    ).toThrow(/incomplete registry verification/i);

    expect(() =>
      assertVerificationComplete([
        {
          ...row,
          disposition: "rejected",
          registry: {
            base: evidence({ status: "not-checked", httpStatus: null }),
            candidate: row.registry.candidate,
          },
        },
      ])
    ).toThrow(/incomplete registry verification/i);

    const dir = mkdtempSync(join(tmpdir(), "boottax-v7-import-"));
    const outLedger = join(dir, "ledger.json");
    const outOverlay = join(dir, "overlay.json");
    try {
      await expect(
        runImport({
          researchPath: RESEARCH_PATH,
          decisionsPath: "research/v7/review-decisions.json",
          ledgerPath: outLedger,
          overlayPath: outOverlay,
          fetchOptions: {
            attempts: 1,
            fetchImpl: async () => new Response("", { status: 503 }),
          },
        })
      ).rejects.toThrow(/transient HTTP 503/);
      expect(() => readFileSync(outLedger)).toThrow();
      expect(() => readFileSync(outOverlay)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("regenerates deterministic outputs offline from reviewed records", async () => {
    const regenerated = await runImport({ offline: true, write: false });
    const committedLedger = JSON.parse(
      readFileSync(resolve(LEDGER_PATH), "utf8")
    );
    const committedOverlay = JSON.parse(
      readFileSync(resolve(OVERLAY_PATH), "utf8")
    );
    expect(serializeJson(regenerated.ledger)).toBe(
      serializeJson(committedLedger)
    );
    expect(serializeJson(regenerated.overlay)).toBe(
      serializeJson(committedOverlay)
    );
  });
});
