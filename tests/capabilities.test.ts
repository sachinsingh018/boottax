import { describe, expect, it } from "vitest";
import {
  CAPABILITY_SUPPORT_LABELS,
  DEFAULT_MAX_CANDIDATE_AGE_MS,
  DEFAULT_RUNTIME,
  capabilityPackageIdentity,
  evaluatePackageFit,
  getCapabilityOptions,
  matchCapabilities,
  versionInRange,
  type CapabilityCatalog,
  type CapabilityDefinition,
  type CapabilityPackage,
} from "@/lib/capabilities";
import {
  CAPABILITY_CATALOG,
  CAPABILITY_FAMILIES,
} from "@/lib/capability-catalog.server";
import { getAllDiscoveredAlternatives } from "@/lib/alternatives.server";
import { BYTES_PER_MB } from "@/lib/decision";
import type { Ecosystem, Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const FRESH = "2026-12-19T10:00:00.000Z";
const STALE = "2026-12-16T10:00:00.000Z";

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  const pkg = overrides.pkg ?? "axios";
  const ecosystem = overrides.ecosystem ?? "npm";
  const defaultId = `test${pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8).padEnd(8, "0")}`;
  return {
    id: overrides.id ?? defaultId,
    ecosystem,
    pkg,
    requestedSpec: pkg,
    resolvedVersion: overrides.resolvedVersion ?? (ecosystem === "pypi" ? "2.34.2" : "1.22.0"),
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 4 * MB,
    depCount: 3,
    fileCount: 100,
    installMs: 1500,
    importMs: 30,
    coldBootMs: 1530,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 300,
    fallbackReason: null,
    createdAt: FRESH,
    ...overrides,
  };
}

function linksFor(ecosystem: Ecosystem, pkg: string) {
  return getAllDiscoveredAlternatives(ecosystem, pkg).map((item) => ({
    ecosystem: item.ecosystem,
    pkg: item.pkg,
    caveat: item.caveat,
    source: item.source,
  }));
}

function receiptMap(entries: Array<[Ecosystem, string, Receipt | unknown]>): Record<string, unknown> {
  return Object.fromEntries(
    entries.map(([ecosystem, pkg, receipt]) => [
      capabilityPackageIdentity(ecosystem, pkg),
      receipt,
    ])
  );
}

describe("reviewed capability catalog coverage", () => {
  it("covers 12 families with 4-8 capabilities and 55 packages plus 4 native options", () => {
    expect(CAPABILITY_FAMILIES).toHaveLength(12);
    expect(CAPABILITY_CATALOG.families).toHaveLength(12);
    for (const family of CAPABILITY_CATALOG.families) {
      expect(family.capabilities.length, family.id).toBeGreaterThanOrEqual(4);
      expect(family.capabilities.length, family.id).toBeLessThanOrEqual(8);
      const ids = family.capabilities.map((capability) => capability.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const capability of family.capabilities) {
        expect(capability.label.length).toBeGreaterThan(2);
        expect(capability.description.length).toBeGreaterThan(10);
      }
    }
    const packages = Object.values(CAPABILITY_CATALOG.packages);
    const installable = packages.filter((entry) => entry.kind === "package");
    const natives = packages.filter((entry) => entry.kind === "native");
    expect(installable).toHaveLength(55);
    expect(natives).toHaveLength(4);
    expect(packages.length).toBeGreaterThanOrEqual(40);
    expect(packages.length).toBeLessThanOrEqual(60);

    const familiesById = new Map(
      CAPABILITY_CATALOG.families.map((family) => [family.id, family])
    );
    for (const entry of packages) {
      const family = familiesById.get(entry.family);
      expect(family, entry.id).toBeDefined();
      if (!family) continue;
      const familyCapabilityIds = new Set(
        family.capabilities.map((capability) => capability.id)
      );
      for (const [capabilityId, assertion] of Object.entries(entry.capabilities)) {
        expect(familyCapabilityIds.has(capabilityId), `${entry.id} ${capabilityId}`).toBe(true);
        expect(assertion.applicableVersions.length).toBeGreaterThan(0);
        expect(assertion.source).toMatch(/^https:\/\//);
        expect(["supported", "conditional", "unsupported", "unknown"]).toContain(assertion.support);
        if (assertion.support === "conditional") {
          expect(assertion.condition?.length, `${entry.id} ${capabilityId} condition`).toBeGreaterThan(3);
        }
      }
      if (entry.kind === "native") {
        expect(entry.ecosystem).toBeUndefined();
        expect(entry.pkg).toBeUndefined();
        expect(entry.native?.noPackageRequired).toBe(true);
        expect(entry.native?.minRuntime.length).toBeGreaterThan(2);
        expect(entry.native?.setup.length).toBeGreaterThan(10);
      } else {
        expect(entry.ecosystem === "npm" || entry.ecosystem === "pypi").toBe(true);
        expect(entry.pkg?.length).toBeGreaterThan(0);
        expect(entry.reviewedVersion).toMatch(/^\d+\.\d+/);
        expect(entry.docsUrl).toMatch(/^https:\/\//);
      }
    }
  });

  it("uses stable support labels and validates version ranges", () => {
    expect(CAPABILITY_SUPPORT_LABELS).toEqual({
      supported: "Supported",
      conditional: "Conditional",
      unsupported: "Unsupported",
      unknown: "Unknown",
    });
    expect(versionInRange("1.11.23", ">=1.11.0 <2.0.0")).toBe(true);
    expect(versionInRange("2.0.0", ">=1.11.0 <2.0.0")).toBe(false);
    expect(versionInRange("2.0.0-beta.1", ">=1.0.0")).toBe(false);
    expect(versionInRange("3.10rc1", ">=3.0.0")).toBe(false);
    expect(versionInRange("bad", ">=1.0.0")).toBe(false);
    expect(versionInRange("1.0.0", "invalid")).toBe(false);
  });

  it("offers 4-8 selection checkboxes for supported packages and rejects unknown packages", () => {
    const axiosOptions = getCapabilityOptions(CAPABILITY_CATALOG, "npm", "axios");
    expect(axiosOptions.supported).toBe(true);
    if (axiosOptions.supported) {
      expect(axiosOptions.capabilities.map((item) => item.id)).toEqual([
        "http.json",
        "http.timeout",
        "http.interceptors",
        "http.uploadProgress",
        "http.retries",
        "http.cancel",
      ]);
      expect(axiosOptions.nativeOptions.map((item) => item.name)).toContain("fetch");
    }
    const unknown = getCapabilityOptions(CAPABILITY_CATALOG, "npm", "zzz-unknown-package");
    expect(unknown.supported).toBe(false);
  });
});

describe("pure support states and matching rules", () => {
  const base = makeReceipt({
    id: "axiosBase1",
    pkg: "axios",
    resolvedVersion: "1.22.0",
    diskBytes: 5 * MB,
  });
  const axiosLinks = linksFor("npm", "axios");

  it("treats supported, conditional, unsupported and unknown separately", () => {
    const selection = ["http.json", "http.uploadProgress", "http.retries", "http.timeout"];
    const result = matchCapabilities({
      base,
      selectedCapabilities: selection,
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0", diskBytes: 2 * MB })],
        ["npm", "ofetch", makeReceipt({ id: "ofetch1234", pkg: "ofetch", resolvedVersion: "1.5.1", diskBytes: 3 * MB })],
        ["npm", "redaxios", makeReceipt({ id: "redaxios12", pkg: "redaxios", resolvedVersion: "0.5.1", diskBytes: MB })],
      ]),
      nowMs: NOW,
    });
    expect(result.state).toBe("ok");
    expect(result.ranked.map((item) => item.pkg)).toEqual(["ky"]);
    // ofetch upload progress is unknown, so it cannot earn a match.
    expect(result.excluded.map((item) => item.pkg)).toEqual(
      expect.arrayContaining(["ofetch", "redaxios"])
    );
    const ofetch = result.excluded.find((item) => item.pkg === "ofetch");
    expect(ofetch?.capabilityResults.find((cap) => cap.capabilityId === "http.uploadProgress")?.status).toBe("unknown");
    expect(ofetch?.reasons.some((reason) => /unknown|no reviewed evidence/i.test(reason))).toBe(true);
    const redaxios = result.excluded.find((item) => item.pkg === "redaxios");
    const timeout = redaxios?.capabilityResults.find((cap) => cap.capabilityId === "http.timeout");
    expect(timeout?.status).toBe("unsupported");
    const retries = redaxios?.capabilityResults.find((cap) => cap.capabilityId === "http.retries");
    expect(retries?.status).toBe("unsupported");
  });

  it("qualifies only affirmative evidence for every selected feature and separates conditional matches", () => {
    const result = matchCapabilities({
      base,
      selectedCapabilities: ["http.json", "http.cancel"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0", diskBytes: 2 * MB })],
        ["npm", "ofetch", makeReceipt({ id: "ofetch1234", pkg: "ofetch", resolvedVersion: "1.5.1", diskBytes: 3 * MB })],
        ["npm", "redaxios", makeReceipt({ id: "redaxios12", pkg: "redaxios", resolvedVersion: "0.5.1", diskBytes: MB })],
      ]),
      nowMs: NOW,
    });
    expect(result.ranked.map((item) => item.pkg)).toEqual(["ky", "ofetch"]);
    expect(result.conditional.map((item) => item.pkg)).toEqual(["redaxios"]);
    expect(result.conditional[0]?.conditions[0]).toContain("AbortSignal");
    expect(result.conditional[0]?.qualified).toBe(false);
    expect(result.conditional[0]?.conditional).toBe(true);
    // Losing a mandatory feature removes a candidate from primary matches.
    const withUpload = matchCapabilities({
      base,
      selectedCapabilities: ["http.json", "http.cancel", "http.uploadProgress"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0", diskBytes: 2 * MB })],
        ["npm", "redaxios", makeReceipt({ id: "redaxios12", pkg: "redaxios", resolvedVersion: "0.5.1", diskBytes: MB })],
      ]),
      nowMs: NOW,
    });
    expect(withUpload.ranked.map((item) => item.pkg)).toEqual(["ky"]);
    expect(withUpload.conditional.some((item) => item.pkg === "redaxios")).toBe(false);
  });

  it("rejects incompatible runtime targets and capability runtime constraints", () => {
    const mismatched = matchCapabilities({
      base,
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0" })],
        ["npm", "ofetch", makeReceipt({ id: "ofetch1234", pkg: "ofetch", resolvedVersion: "1.5.1" })],
      ]),
      runtime: { node: "18.0.0" },
      nowMs: NOW,
    });
    expect(mismatched.ranked.map((item) => item.pkg)).toEqual(["ofetch"]);
    const ky = mismatched.excluded.find((item) => item.pkg === "ky");
    expect(ky?.runtimeCompatible).toBe(false);
    expect(ky?.reasons.some((reason) => /requires Node/i.test(reason))).toBe(true);

    const nativeRuntimeMismatch = matchCapabilities({
      base,
      selectedCapabilities: ["http.json", "http.cancel"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      runtime: { node: "16.0.0" },
      nowMs: NOW,
    });
    expect(nativeRuntimeMismatch.nativeOptions).toEqual([]);
    const excludedFetch = nativeRuntimeMismatch.nativeExcluded.find(
      (item) => item.name === "fetch"
    );
    expect(excludedFetch?.runtimeCompatible).toBe(false);
    expect(
      excludedFetch?.reasons.some((reason) => /requires Node/i.test(reason))
    ).toBe(true);

    const syntheticCapabilities: CapabilityDefinition[] = [
      {
        id: "demo.edge",
        label: "Edge runtime",
        description: "Requires Node 22+",
        runtimeRequirement: { runtime: "node", range: ">=22.0.0" },
      },
    ];
    const makePkg = (eco: "npm" | "pypi", pkg: string): CapabilityPackage => ({
      id: `${eco}:${pkg}`,
      kind: "package",
      ecosystem: eco,
      pkg,
      name: pkg,
      family: "demo",
      reviewedVersion: "1.0.0",
      migrationCost: "low",
      summary: "demo",
      docsUrl: "https://example.test/docs",
      capabilities: {
        "demo.edge": {
          support: "supported",
          source: "https://example.test/docs",
          applicableVersions: ">=1.0.0 <2.0.0",
        },
      },
    });
    const syntheticCatalog: CapabilityCatalog = {
      version: "test",
      families: [{ id: "demo", label: "Demo", capabilities: syntheticCapabilities }],
      packages: { "npm:base": makePkg("npm", "base"), "npm:cand": makePkg("npm", "cand") },
    };
    const syntheticResult = matchCapabilities({
      base: makeReceipt({ pkg: "base", resolvedVersion: "1.0.0" }),
      selectedCapabilities: ["demo.edge"],
      catalog: syntheticCatalog,
      relationships: [{ ecosystem: "npm", pkg: "cand" }],
      candidateReceipts: receiptMap([["npm", "cand", makeReceipt({ pkg: "cand", resolvedVersion: "1.0.0" })]]),
      runtime: { node: "18.0.0" },
      nowMs: NOW,
    });
    expect(syntheticResult.ranked).toEqual([]);
    expect(syntheticResult.excluded[0]?.reasons.some((reason) => /Capability "Edge runtime" requires Node/i.test(reason))).toBe(true);
  });

  it("invalidates evidence on version drift, missing source, or downstream version range", () => {
    const drifted = matchCapabilities({
      base,
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "3.0.0", diskBytes: 2 * MB })],
        ["npm", "ofetch", makeReceipt({ id: "ofetch1234", pkg: "ofetch", resolvedVersion: "1.5.1", diskBytes: 3 * MB })],
      ]),
      nowMs: NOW,
    });
    expect(drifted.ranked.map((item) => item.pkg)).toEqual(["ofetch"]);
    const ky = drifted.excluded.find((item) => item.pkg === "ky");
    expect(ky?.capabilityResults[0]?.status).toBe("unknown");
    expect(ky?.reasons.some((reason) => /outside the reviewed evidence range/i.test(reason))).toBe(true);

    const unknownBase = matchCapabilities({
      base: makeReceipt({ pkg: "zzz-unknown-package", resolvedVersion: "1.0.0" }),
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      nowMs: NOW,
    });
    expect(unknownBase.state).toBe("unsupported");

    const syntheticCatalog: CapabilityCatalog = {
      version: "test",
      families: [
        {
          id: "demo",
          label: "Demo",
          capabilities: [
            { id: "demo.a", label: "A", description: "A capability" },
            { id: "demo.b", label: "B", description: "B capability" },
          ],
        },
      ],
      packages: {
        "npm:base": {
          id: "npm:base",
          kind: "package",
          ecosystem: "npm",
          pkg: "base",
          name: "base",
          family: "demo",
          reviewedVersion: "1.0.0",
          migrationCost: "low",
          summary: "base",
          docsUrl: "https://example.test",
          capabilities: {
            "demo.a": { support: "supported", source: "", applicableVersions: "" },
            "demo.b": { support: "conditional", source: "https://example.test", applicableVersions: ">=1.0.0 <2.0.0" },
          },
        },
      },
    };
    const evalResult = evaluatePackageFit(
      syntheticCatalog,
      syntheticCatalog.packages["npm:base"],
      ["demo.a", "demo.b", "demo.missing"],
      DEFAULT_RUNTIME,
      "1.0.0"
    );
    expect(evalResult.results.find((item) => item.capabilityId === "demo.a")?.status).toBe("unknown");
    expect(evalResult.results.find((item) => item.capabilityId === "demo.b")?.status).toBe("unknown");
    expect(evalResult.results.find((item) => item.capabilityId === "demo.missing")?.status).toBe("unknown");
    expect(evalResult.supportedAll).toBe(false);
  });

  it("excludes partial, stale, malformed and identity-mismatched candidate receipts", () => {
    const partial = makeReceipt({
      id: "kyPartial1",
      pkg: "ky",
      resolvedVersion: "2.3.0",
      status: "TIMED_OUT_HEAVY",
    });
    const stale = makeReceipt({
      id: "ofetchOld1",
      pkg: "ofetch",
      resolvedVersion: "1.5.1",
      createdAt: STALE,
    });
    const malformed = { id: "bad1", pkg: "redaxios", status: "MEASURED" };
    const result = matchCapabilities({
      base,
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: [
        ...axiosLinks,
        { ecosystem: "npm", pkg: "ky" },
        { ecosystem: "npm", pkg: "axios" },
      ],
      candidateReceipts: receiptMap([
        ["npm", "ky", partial],
        ["npm", "ofetch", stale],
        ["npm", "redaxios", malformed],
      ]),
      nowMs: NOW,
    });
    expect(result.state).toBe("ok");
    expect(result.ranked).toEqual([]);
    expect(result.unmeasured.map((item) => [item.pkg, item.receiptStatus])).toEqual([
      ["ky", "partial"],
      ["ofetch", "stale"],
      ["redaxios", "invalid"],
    ]);
    expect(result.unmeasured.every((item) => item.savedBytes === null)).toBe(true);
    expect(result.comparison.outcome).toBe("no-measured-candidates");
    expect(result.comparison.winner).toBe("none");

    const partialBase = matchCapabilities({
      base: makeReceipt({ status: "TIMED_OUT_HEAVY" }),
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      nowMs: NOW,
    });
    expect(partialBase.state).toBe("partial");

    const staleBase = matchCapabilities({
      base: makeReceipt({ createdAt: STALE }),
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      nowMs: NOW,
    });
    expect(staleBase.state).toBe("ok");
    expect(staleBase.baseFresh).toBe(false);
    expect(staleBase.warnings[0]).toContain("older than 24 hours");
    expect(DEFAULT_MAX_CANDIDATE_AGE_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("ranks by bytes, breaks ties deterministically and reports original-winning or tie outcomes", () => {
    const kyLinks = linksFor("npm", "axios");
    const tied = matchCapabilities({
      base: makeReceipt({ diskBytes: 5 * MB }),
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: kyLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0", diskBytes: 2 * MB, depCount: 4 })],
        ["npm", "ofetch", makeReceipt({ id: "ofetch1234", pkg: "ofetch", resolvedVersion: "1.5.1", diskBytes: 2 * MB, depCount: 1 })],
        ["npm", "redaxios", makeReceipt({ id: "redaxios12", pkg: "redaxios", resolvedVersion: "0.5.1", diskBytes: 2 * MB, depCount: 0 })],
      ]),
      nowMs: NOW,
    });
    // Same bytes -> migration cost (redaxios high, ofetch medium? await compare)
    const ranked = tied.ranked;
    expect(ranked.every((item) => item.evidence?.diskBytes === 2 * MB)).toBe(true);
    const costRank = { low: 0, medium: 1, high: 2 } as const;
    const tuple = (item: (typeof ranked)[number]) => [
      item.evidence?.diskBytes ?? Number.POSITIVE_INFINITY,
      costRank[item.migrationCost],
      item.evidence?.depCount ?? Number.POSITIVE_INFINITY,
      item.id,
    ] as const;
    for (let i = 1; i < ranked.length; i += 1) {
      const a = tuple(ranked[i - 1]);
      const b = tuple(ranked[i]);
      const ordered =
        a[0] !== b[0]
          ? a[0] < b[0]
          : a[1] !== b[1]
            ? a[1] < b[1]
            : a[2] !== b[2]
              ? a[2] < b[2]
              : a[3].localeCompare(b[3]) <= 0;
      expect(ordered).toBe(true);
    }
    expect(tied.comparison.outcome).toBe("candidate-smaller");
    expect(tied.comparison.winner).toBe("tie");
    expect(tied.comparison.tiedCandidateIds.length).toBeGreaterThan(1);
    expect(ranked.every((item) => item.tiedOnBytes)).toBe(true);

    const originalWins = matchCapabilities({
      base: makeReceipt({ diskBytes: 1 * MB }),
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: kyLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0", diskBytes: 2 * MB })],
      ]),
      nowMs: NOW,
    });
    expect(originalWins.comparison.outcome).toBe("original-smallest");
    expect(originalWins.comparison.winner).toBe("original");
    expect(originalWins.comparison.noBenefit).toBe(true);
    expect(originalWins.ranked[0]?.savedBytes).toBe(-MB);

    const originalTie = matchCapabilities({
      base: makeReceipt({ diskBytes: 2 * MB }),
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: kyLinks,
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0", diskBytes: 2 * MB })],
      ]),
      nowMs: NOW,
    });
    expect(originalTie.comparison.outcome).toBe("tie");
    expect(originalTie.comparison.winner).toBe("tie");
    expect(originalTie.comparison.winnerIds).toContain(
      capabilityPackageIdentity("npm", "axios")
    );
    expect(originalWins.comparison.winnerIds).toEqual(["npm:axios"]);
  });

  it("keeps no-selection, duplicates, self and native options honest", () => {
    const noSelection = matchCapabilities({
      base,
      selectedCapabilities: [],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      nowMs: NOW,
    });
    expect(noSelection.state).toBe("no-selection");
    expect(noSelection.capabilities?.length).toBeGreaterThanOrEqual(4);
    expect(noSelection.capabilities?.length).toBeLessThanOrEqual(8);
    expect(noSelection.ranked).toEqual([]);

    const duplicates = matchCapabilities({
      base,
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: [
        { ecosystem: "npm", pkg: "ky" },
        { ecosystem: "npm", pkg: "ky" },
        { ecosystem: "npm", pkg: "axios" },
        { ecosystem: "npm", pkg: "unknown-partner" },
      ],
      candidateReceipts: receiptMap([
        ["npm", "ky", makeReceipt({ id: "kyFresh123", pkg: "ky", resolvedVersion: "2.3.0", diskBytes: 2 * MB })],
      ]),
      nowMs: NOW,
    });
    expect(duplicates.ranked).toHaveLength(1);
    expect(duplicates.ranked[0]?.pkg).toBe("ky");
    expect(duplicates.unreviewedRelationshipCount).toBe(1);

    const native = matchCapabilities({
      base,
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      nowMs: NOW,
    });
    expect(native.nativeOptions.map((item) => item.name)).toEqual(["fetch"]);
    expect(native.nativeOptions[0]?.noPackageRequired).toBe(true);
    expect(native.nativeOptions[0]?.setup).toContain("fetch");
    expect(native.ranked).toEqual([]);
    const nativeExcluded = matchCapabilities({
      base,
      selectedCapabilities: ["http.interceptors"],
      catalog: CAPABILITY_CATALOG,
      relationships: axiosLinks,
      nowMs: NOW,
    });
    expect(nativeExcluded.nativeOptions).toEqual([]);
    expect(nativeExcluded.nativeExcluded.map((item) => item.name)).toContain("fetch");

    const pyNative = matchCapabilities({
      base: makeReceipt({
        ecosystem: "pypi",
        pkg: "pydantic",
        requestedSpec: "pydantic",
        resolvedVersion: "2.14.4",
      }),
      selectedCapabilities: ["pyval.typedModels"],
      catalog: CAPABILITY_CATALOG,
      relationships: linksFor("pypi", "pydantic"),
      nowMs: NOW,
    });
    expect(pyNative.nativeOptions.map((item) => item.name)).toEqual(["dataclasses"]);
    expect(pyNative.nativeOptions[0]?.noPackageRequired).toBe(true);
  });

  it("models filesystem MCP read-only versus write requirements without treating them as equal", () => {
    const base = makeReceipt({
      id: "fsMcpBase1",
      pkg: "@modelcontextprotocol/server-filesystem",
      requestedSpec: "@modelcontextprotocol/server-filesystem",
      resolvedVersion: "2.5.0",
      diskBytes: 4 * MB,
    });
    const links = linksFor("npm", "@modelcontextprotocol/server-filesystem");
    const readonlyReceipt = makeReceipt({
      id: "readonly123",
      pkg: "@danielsuguimoto/readonly-server-filesystem",
      requestedSpec: "@danielsuguimoto/readonly-server-filesystem",
      resolvedVersion: "0.6.3",
      diskBytes: 1 * MB,
    });
    const readOnly = matchCapabilities({
      base,
      selectedCapabilities: ["fs.read", "fs.list", "fs.search", "fs.metadata"],
      catalog: CAPABILITY_CATALOG,
      relationships: links,
      candidateReceipts: receiptMap([
        ["npm", "@danielsuguimoto/readonly-server-filesystem", readonlyReceipt],
      ]),
      nowMs: NOW,
    });
    expect(readOnly.ranked.map((item) => item.pkg)).toEqual([
      "@danielsuguimoto/readonly-server-filesystem",
    ]);
    const withWrite = matchCapabilities({
      base,
      selectedCapabilities: ["fs.read", "fs.write"],
      catalog: CAPABILITY_CATALOG,
      relationships: links,
      candidateReceipts: receiptMap([
        ["npm", "@danielsuguimoto/readonly-server-filesystem", readonlyReceipt],
      ]),
      nowMs: NOW,
    });
    expect(withWrite.ranked).toEqual([]);
    const readonly = withWrite.excluded.find(
      (item) => item.pkg === "@danielsuguimoto/readonly-server-filesystem"
    );
    expect(readonly?.capabilityResults.find((cap) => cap.capabilityId === "fs.write")?.status).toBe("unsupported");
    expect(readonly?.reasons.some((reason) => /read-only/i.test(reason))).toBe(true);

    const withDelete = matchCapabilities({
      base,
      selectedCapabilities: ["fs.delete"],
      catalog: CAPABILITY_CATALOG,
      relationships: links,
      nowMs: NOW,
    });
    expect(withDelete.original?.conditions[0]).toContain("confirmation");
  });

  it("marks cross-ecosystem measured candidates incomparable instead of claiming savings", () => {
    const syntheticCatalog: CapabilityCatalog = {
      version: "test",
      families: [
        {
          id: "demo",
          label: "Demo",
          capabilities: [
            { id: "demo.a", label: "A", description: "Demo capability" },
            { id: "demo.b", label: "B", description: "Demo capability" },
          ],
        },
      ],
      packages: {
        "npm:base": {
          id: "npm:base",
          kind: "package",
          ecosystem: "npm",
          pkg: "base",
          name: "base",
          family: "demo",
          reviewedVersion: "1.0.0",
          migrationCost: "low",
          summary: "base",
          docsUrl: "https://example.test",
          capabilities: {
            "demo.a": { support: "supported", source: "https://example.test", applicableVersions: ">=1.0.0 <2.0.0" },
          },
        },
        "pypi:cand": {
          id: "pypi:cand",
          kind: "package",
          ecosystem: "pypi",
          pkg: "cand",
          name: "cand",
          family: "demo",
          reviewedVersion: "1.0.0",
          migrationCost: "low",
          summary: "cand",
          docsUrl: "https://example.test",
          capabilities: {
            "demo.a": { support: "supported", source: "https://example.test", applicableVersions: ">=1.0.0 <2.0.0" },
          },
        },
      },
    };
    const result = matchCapabilities({
      base: makeReceipt({ pkg: "base", resolvedVersion: "1.0.0", diskBytes: 5 * MB }),
      selectedCapabilities: ["demo.a"],
      catalog: syntheticCatalog,
      relationships: [{ ecosystem: "pypi", pkg: "cand" }],
      candidateReceipts: receiptMap([
        ["pypi", "cand", makeReceipt({ ecosystem: "pypi", pkg: "cand", resolvedVersion: "1.0.0", diskBytes: 1 * MB })],
      ]),
      nowMs: NOW,
    });
    expect(result.ranked).toEqual([]);
    expect(result.incomparable).toHaveLength(1);
    expect(result.incomparable[0]?.byteComparisonComparable).toBe(false);
    expect(result.incomparable[0]?.savedBytes).toBeNull();
    expect(result.comparison.outcome).toBe("no-measured-candidates");
  });
});
