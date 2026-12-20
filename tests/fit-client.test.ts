import { describe, expect, it } from "vitest";
import {
  buildMeasurableJobs,
  buildMeasuredOverridesParam,
  defaultJobSelection,
  isFitResultPayload,
  normalizedIdentityFor,
} from "@/lib/fit-client";
import { matchCapabilities, type FitResult } from "@/lib/capabilities";
import { CAPABILITY_CATALOG } from "@/lib/capability-catalog.server";
import { getAllDiscoveredAlternatives } from "@/lib/alternatives.server";
import { BYTES_PER_MB } from "@/lib/decision";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const FRESH = "2026-12-19T10:00:00.000Z";

function receipt(pkg: string, overrides: Partial<Receipt> = {}): Receipt {
  const id = `id${pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8).padEnd(8, "0")}`;
  return {
    id,
    ecosystem: "npm",
    pkg,
    requestedSpec: pkg,
    resolvedVersion: "1.22.0",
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

describe("fit client helpers", () => {
  it("validates fit payloads fail-closed", () => {
    expect(isFitResultPayload(null)).toBe(false);
    expect(isFitResultPayload({})).toBe(false);
    expect(isFitResultPayload({ state: "weird" })).toBe(false);
    expect(
      isFitResultPayload({
        state: "ok",
        runtime: {},
        comparison: {},
        ranked: [],
        unmeasured: [],
        shortlist: [],
        conditional: [],
        excluded: [],
        incomparable: [],
        nativeOptions: [],
        nativeExcluded: [],
        warnings: [],
      })
    ).toBe(true);
    expect(
      isFitResultPayload({
        state: "ok",
        runtime: {},
        comparison: {},
        ranked: "nope",
      })
    ).toBe(false);
  });

  it("filters measurable jobs to qualified missing/stale/partial candidates only", () => {
    const base = receipt("axios");
    const links = getAllDiscoveredAlternatives("npm", "axios").map((item) => ({
      ecosystem: item.ecosystem,
      pkg: item.pkg,
      source: item.source,
    }));
    const result = matchCapabilities({
      base,
      selectedCapabilities: ["http.json"],
      catalog: CAPABILITY_CATALOG,
      relationships: links,
      candidateReceipts: {
        "npm:ky": receipt("ky", {
          id: "kyStale123",
          createdAt: "2026-12-15T10:00:00.000Z",
          resolvedVersion: "2.3.0",
        }),
        "npm:ofetch": receipt("ofetch", {
          id: "ofetchPart1",
          status: "TIMED_OUT_HEAVY",
          resolvedVersion: "1.5.1",
        }),
        "npm:redaxios": null,
      },
      nowMs: NOW,
    });
    expect(result.state).toBe("ok");
    const jobs = buildMeasurableJobs(result, false);
    expect(jobs.map((job) => [job.pkg, job.pinnedSpec])).toEqual([
      ["ky", "ky@2.3.0"],
      ["ofetch", "ofetch@1.5.1"],
      ["redaxios", "redaxios@0.5.1"],
    ]);
    // Measured hits and original are never offered for measurement.
    expect(jobs.some((job) => job.pkg === "axios")).toBe(false);
    const defaultSelection = defaultJobSelection(jobs);
    expect(defaultSelection).toHaveLength(1);
    expect(defaultSelection[0]).toBe(jobs[0].identity);
    expect(defaultJobSelection([])).toEqual([]);
  });

  it("excludes PyPI measurement jobs when PyPI profiling is disabled", () => {
    const base = receipt("requests", {
      ecosystem: "pypi",
      pkg: "requests",
      resolvedVersion: "2.34.2",
    });
    const links = getAllDiscoveredAlternatives("pypi", "requests").map((item) => ({
      ecosystem: item.ecosystem,
      pkg: item.pkg,
      source: item.source,
    }));
    const result = matchCapabilities({
      base,
      selectedCapabilities: ["pyhttp.sync"],
      catalog: CAPABILITY_CATALOG,
      relationships: links,
      candidateReceipts: {},
      nowMs: NOW,
    });
    expect(result.state).toBe("ok");
    expect(buildMeasurableJobs(result, false)).toEqual([]);
    const enabled = buildMeasurableJobs(result, true);
    expect(enabled.map((job) => job.pkg)).toEqual(["httpx", "urllib3"]);
    expect(enabled[0]?.pinnedSpec).toBe("httpx==0.29.0");
  });

  it("builds exact measured overrides with validation, dedupe and a three-entry cap", () => {
    expect(
      buildMeasuredOverridesParam([
        { ecosystem: "npm", pkg: "@scope/pkg", receiptId: "receipt12345" },
        { ecosystem: "npm", pkg: "@Scope/Pkg", receiptId: "receipt67890" },
        { ecosystem: "pypi", pkg: "Flask", receiptId: "receiptPy123" },
        { ecosystem: "npm", pkg: "bad pkg", receiptId: "receiptBad1" },
        { ecosystem: "npm", pkg: "ky", receiptId: "bad" },
        { ecosystem: "npm", pkg: "ofetch", receiptId: "receiptOf123" },
      ])
    ).toBe("npm:@scope/pkg:receipt12345,pypi:flask:receiptPy123,npm:ofetch:receiptOf123");
    expect(normalizedIdentityFor("pypi", "Python_DotEnv")).toBe(
      "pypi:python-dotenv"
    );
    const synthetic = {
      state: "ok",
      runtime: {},
      comparison: {},
      ranked: [],
      unmeasured: Array.from({ length: 4 }, (_, index) => ({
        id: `npm:pkg${index}`,
        kind: "package",
        ecosystem: "npm",
        pkg: `pkg${index}`,
        name: `pkg${index}`,
        reviewedVersion: "1.0.0",
        pinnedSpec: `pkg${index}@1.0.0`,
        migrationCost: "low",
        docsUrl: "https://example.test",
        summary: "test",
        receiptStatus: "missing",
        receiptStatusReason: null,
        evidence: null,
        hasInstallScripts: null,
        hookCount: null,
        receiptId: null,
        capabilityResults: [],
        qualified: true,
        conditional: false,
        conditions: [],
        reasons: [],
        runtimeCompatible: true,
        byteComparisonComparable: false,
        savedBytes: null,
        savedPct: null,
        rank: null,
        tiedOnBytes: false,
        caveat: null,
        source: null,
      })),
      shortlist: [],
      conditional: [],
      excluded: [],
      incomparable: [],
      nativeOptions: [],
      nativeExcluded: [],
      warnings: [],
      unreviewedRelationshipCount: 0,
    } as unknown as FitResult;
    expect(buildMeasurableJobs(synthetic, false)).toHaveLength(3);
  });
});
