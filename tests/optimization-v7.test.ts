import { describe, expect, it } from "vitest";
import { BYTES_PER_MB } from "@/lib/decision";
import {
  buildEvidenceLabels,
  buildOpportunitySummary,
} from "@/lib/optimization-opportunity";
import {
  handleOptimizeExportRequest,
  handleOptimizeRequest,
  type OptimizationDeps,
  type OptimizeStore,
} from "@/lib/optimization.server";
import {
  buildOptimizationReportJson,
  buildOptimizedSetupArchive,
} from "@/lib/optimization-report";
import { parseProbeOutput } from "@/lib/probes";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const PG_ID = "optPgV7Base1";

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  const pkg = overrides.pkg ?? "pg";
  const version = overrides.resolvedVersion ?? "8.23.1";
  return {
    id: PG_ID,
    ecosystem: "npm",
    pkg,
    requestedSpec: pkg,
    resolvedVersion: version,
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 4 * MB,
    depCount: 3,
    fileCount: 120,
    installMs: 1500,
    importMs: 40,
    coldBootMs: 1540,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 300,
    fallbackReason: null,
    createdAt: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function makeStore(seed: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(seed));
  const getCalls: string[] = [];
  const store: OptimizeStore = {
    async get(key) {
      getCalls.push(key);
      return data.has(key) ? data.get(key) : null;
    },
    async set(key, value, options) {
      if (options.nx && data.has(key)) return null;
      data.set(key, value);
      return "OK";
    },
    async eval(_script, keys, args) {
      if (data.get(keys[0]) === args[0]) {
        data.delete(keys[0]);
        return 1;
      }
      return 0;
    },
  };
  return { store, data, getCalls };
}

function makeDeps(options: {
  receipt: Receipt;
  store?: ReturnType<typeof makeStore>;
  variant?: Record<string, unknown>;
}) {
  const store = options.store ?? makeStore();
  const receiptCalls: string[] = [];
  const rateLimitCalls: string[] = [];
  const runnerCalls: unknown[] = [];
  const deps: OptimizationDeps = {
    async getReceiptById(id) {
      receiptCalls.push(id);
      return id === options.receipt.id ? options.receipt : null;
    },
    async checkRateLimit(ip) {
      rateLimitCalls.push(ip);
      return {
        allowed: true,
        limit: 6,
        remaining: 5,
        resetMs: NOW + 60_000,
        retryAfterSeconds: 60,
      };
    },
    getStore() {
      return store.store;
    },
    async runScript(runOptions) {
      runnerCalls.push(runOptions);
      const payload = {
        resolvedVersion: options.receipt.resolvedVersion,
        diskBytes: 2 * MB,
        depCount: 1,
        fileCount: 80,
        installMs: 800,
        importMs: 15,
        topHeavyDeps: [],
        installHooks: [],
        egressHosts: [],
        ...(options.variant ?? {}),
      };
      return {
        exitCode: 0,
        stdout: `__BOOTTAX_JSON__:${JSON.stringify(payload)}\n`,
        stderr: "",
        sandboxBootMs: 200,
        execMs: 900,
      };
    },
    now: () => NOW,
    randomToken: () => "v7-token",
  };
  return { deps, store, receiptCalls, rateLimitCalls, runnerCalls };
}

function optimizeRequest(body: unknown): Request {
  return new Request("https://boottax.example/api/optimize", {
    method: "POST",
    headers: {
      Origin: "https://boottax.example",
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.10",
    },
    body: JSON.stringify(body),
  });
}

function exportRequest(receiptId: string): Request {
  return new Request(
    `https://boottax.example/api/optimize/export?receiptId=${encodeURIComponent(receiptId)}`
  );
}

function storedOmitResult(receipt: Receipt) {
  const variant = {
    resolvedVersion: receipt.resolvedVersion,
    diskBytes: 2 * MB,
    depCount: 1,
    installMs: 800,
    importMs: 15,
    hasInstallScripts: false,
  };
  return {
    state: "measured",
    baselineId: receipt.id,
    policy: "omit-optional",
    measuredAt: new Date(NOW).toISOString(),
    variant,
    delta: {
      savedBytes: receipt.diskBytes - variant.diskBytes,
      savedPct: (100 * (receipt.diskBytes - variant.diskBytes)) / receipt.diskBytes,
      depDelta: variant.depCount - receipt.depCount,
      installDeltaMs: variant.installMs - receipt.installMs,
    },
    importCheck: {
      baselineLoaded: true,
      variantLoaded: true,
      regression: false,
      verified: true,
    },
  };
}

describe("optimizer opportunity summary and evidence labels", () => {
  it("distinguishes declared, observed, duplicates, native risks and unknowns", () => {
    const missing = buildOpportunitySummary(undefined);
    expect(missing.metadataPresent).toBe(false);
    expect(missing.declaredOptionalDependencies).toBeNull();
    expect(missing.observedInstalledOptionalDependencies).toBeNull();
    expect(missing.optionalOpportunity).toBe("unknown");
    expect(missing.safeToPrescribe).toBe(true);
    expect(missing.notes.join(" ")).toMatch(/missing data is not absence/i);

    const incomplete = buildOpportunitySummary({
      declaredOptionalDependencies: ["pg-cloudflare"],
      observedOptionalDependencies: ["pg-cloudflare"],
      duplicateVersions: [],
      nativeRisks: [],
      scanComplete: false,
    });
    expect(incomplete.declaredOptionalDependencies).toBeNull();
    expect(incomplete.observedInstalledOptionalDependencies).toBeNull();
    expect(incomplete.nativeRiskDetected).toBeNull();
    expect(incomplete.notes.join(" ")).toMatch(/incomplete/i);

    const incompleteRisk = buildOpportunitySummary({
      declaredOptionalDependencies: ["pg-cloudflare"],
      observedOptionalDependencies: ["pg-cloudflare"],
      duplicateVersions: [],
      nativeRisks: [{ name: "sharp", reason: "declares os linux" }],
      scanComplete: false,
    });
    expect(incompleteRisk.declaredOptionalDependencies).toBeNull();
    expect(incompleteRisk.nativeRisks).toEqual([
      { name: "sharp", reason: "declares os linux" },
    ]);
    expect(incompleteRisk.nativeRiskDetected).toBe(true);
    expect(incompleteRisk.safeToPrescribe).toBe(false);
    expect(incompleteRisk.notes.join(" ")).toMatch(/incomplete/i);
    expect(incompleteRisk.notes.join(" ")).toMatch(/suppressed/i);

    const possible = buildOpportunitySummary({
      declaredOptionalDependencies: ["pg-cloudflare"],
      observedOptionalDependencies: ["pg-cloudflare"],
      duplicateVersions: [{ name: "dep", versions: ["1.0.0", "2.0.0"] }],
      nativeRisks: [],
      scanComplete: true,
    });
    expect(possible.optionalOpportunity).toBe("possible");
    expect(possible.declaredOptionalDependencies).toEqual(["pg-cloudflare"]);
    expect(possible.observedInstalledOptionalDependencies).toEqual(["pg-cloudflare"]);
    expect(possible.duplicateVersions).toEqual([
      { name: "dep", versions: ["1.0.0", "2.0.0"] },
    ]);
    expect(possible.nativeRiskDetected).toBe(false);
    expect(possible.safeToPrescribe).toBe(true);
    expect(possible.notes.join(" ")).toMatch(/does not guarantee deduplication/i);

    const notDeclared = buildOpportunitySummary({
      declaredOptionalDependencies: [],
      observedOptionalDependencies: [],
      duplicateVersions: [],
      nativeRisks: [],
      scanComplete: true,
    });
    expect(notDeclared.optionalOpportunity).toBe("not-declared");

    const nativeRisk = buildOpportunitySummary({
      declaredOptionalDependencies: ["@img/sharp-linux-x64"],
      observedOptionalDependencies: ["@img/sharp-linux-x64"],
      duplicateVersions: [],
      nativeRisks: [
        { name: "@img/sharp-linux-x64", reason: "declares os linux; declares cpu x64" },
      ],
      scanComplete: true,
    });
    expect(nativeRisk.nativeRiskDetected).toBe(true);
    expect(nativeRisk.safeToPrescribe).toBe(false);
    expect(nativeRisk.notes.join(" ")).toMatch(/suppressed/i);
  });

  it("records only checks actually performed in plain evidence labels", () => {
    expect(
      buildEvidenceLabels({
        measured: true,
        importCheck: { verified: true, regression: false },
      })
    ).toEqual({
      proposed: true,
      measured: true,
      bothImportsPassed: true,
      selectedBehaviorTested: null,
      applicationTested: null,
    });
    expect(
      buildEvidenceLabels({
        measured: true,
        importCheck: { verified: false, regression: true },
      }).bothImportsPassed
    ).toBe(false);
    expect(
      buildEvidenceLabels({
        measured: false,
        importCheck: null,
      })
    ).toMatchObject({
      measured: false,
      bothImportsPassed: null,
      selectedBehaviorTested: null,
      applicationTested: null,
    });
  });

  it("parses opportunity metadata from probe payloads without treating malformed fields as zero", () => {
    const parsed = parseProbeOutput(
      `__BOOTTAX_JSON__:${JSON.stringify({
        resolvedVersion: "8.23.1",
        diskBytes: 1000,
        depCount: 1,
        fileCount: 2,
        installMs: 10,
        importMs: 1,
        topHeavyDeps: [],
        installHooks: [],
        egressHosts: [],
        opportunityMetadata: {
          declaredOptionalDependencies: ["pg-cloudflare", 42],
          observedOptionalDependencies: ["pg-cloudflare"],
          duplicateVersions: [{ name: "dep", versions: ["1.0.0", "2.0.0", 7] }],
          nativeRisks: [{ name: "native-dep", reason: "declares os linux" }],
          scanComplete: true,
        },
      })}\n`,
      ""
    );
    expect(parsed.opportunityMetadata).toEqual({
      declaredOptionalDependencies: ["pg-cloudflare"],
      observedOptionalDependencies: ["pg-cloudflare"],
      duplicateVersions: [{ name: "dep", versions: ["1.0.0", "2.0.0"] }],
      nativeRisks: [{ name: "native-dep", reason: "declares os linux" }],
      scanComplete: true,
    });
    const malformed = parseProbeOutput(
      `__BOOTTAX_JSON__:${JSON.stringify({
        resolvedVersion: "8.23.1",
        diskBytes: 1000,
        depCount: 1,
        fileCount: 2,
        installMs: 10,
        importMs: 1,
        topHeavyDeps: [],
        installHooks: [],
        egressHosts: [],
        opportunityMetadata: {
          declaredOptionalDependencies: "nope",
          observedOptionalDependencies: [],
          duplicateVersions: "bad",
          nativeRisks: {},
          scanComplete: true,
        },
      })}\n`,
      ""
    );
    expect(malformed.diskBytes).toBe(1000);
    expect(malformed.opportunityMetadata).toEqual({
      declaredOptionalDependencies: null,
      observedOptionalDependencies: null,
      duplicateVersions: null,
      nativeRisks: null,
      scanComplete: true,
    });
  });
});

describe("optimizer v7 server behavior", () => {
  it("includes opportunity/evidence labels and preserves safe pg positive export", async () => {
    const receipt = makeReceipt({
      opportunityMetadata: {
        declaredOptionalDependencies: ["pg-cloudflare"],
        observedOptionalDependencies: ["pg-cloudflare"],
        duplicateVersions: [],
        nativeRisks: [],
        scanComplete: true,
      },
    });
    const { deps } = makeDeps({ receipt });
    const outcome = await handleOptimizeRequest(
      optimizeRequest({ receiptId: receipt.id }),
      deps
    );
    expect(outcome.status).toBe(200);
    expect(outcome.body.state).toBe("measured");
    expect(outcome.body.command).toBe("npm install --omit=optional -- pg@8.23.1");
    expect(outcome.body.opportunity).toMatchObject({
      metadataPresent: true,
      declaredOptionalDependencies: ["pg-cloudflare"],
      observedInstalledOptionalDependencies: ["pg-cloudflare"],
      nativeRiskDetected: false,
      safeToPrescribe: true,
      optionalOpportunity: "possible",
    });
    expect(outcome.body.evidence).toEqual({
      proposed: true,
      measured: true,
      bothImportsPassed: true,
      selectedBehaviorTested: null,
      applicationTested: null,
    });
  });

  it("suppresses command, archive export and keeps truthful report on native/platform risk", async () => {
    const receipt = makeReceipt({
      opportunityMetadata: {
        declaredOptionalDependencies: ["@img/sharp-linux-x64"],
        observedOptionalDependencies: ["@img/sharp-linux-x64"],
        duplicateVersions: [],
        nativeRisks: [
          { name: "@img/sharp-linux-x64", reason: "declares os linux; declares cpu x64" },
        ],
        scanComplete: false,
      },
    });
    const flow = makeDeps({ receipt });
    const outcome = await handleOptimizeRequest(
      optimizeRequest({ receiptId: receipt.id }),
      flow.deps
    );
    expect(outcome.status).toBe(200);
    expect(outcome.body.state).toBe("measured");
    expect(outcome.body.command).toBeUndefined();
    expect(outcome.body.opportunity).toMatchObject({
      nativeRiskDetected: true,
      safeToPrescribe: false,
    });
    expect(outcome.body.evidence?.bothImportsPassed).toBe(true);

    const exportStore = makeStore({
      [`opt:v1:omit-optional:${receipt.id}`]: JSON.stringify(storedOmitResult(receipt)),
    });
    const exportDeps = makeDeps({ receipt, store: exportStore });
    const exported = await handleOptimizeExportRequest(
      exportRequest(receipt.id),
      exportDeps.deps
    );
    expect(exported.status).toBe(409);
    expect(exported.body).toMatchObject({
      state: "ineligible",
      reason: "native-risk",
    });
    expect(() =>
      buildOptimizedSetupArchive(receipt, {
        ...storedOmitResult(receipt),
        opportunity: outcome.body.opportunity,
        evidence: outcome.body.evidence,
      } as never)
    ).toThrow(/native-sensitive/i);

    const report = buildOptimizationReportJson(
      receipt,
      {
        ...storedOmitResult(receipt),
        opportunity: outcome.body.opportunity,
        evidence: outcome.body.evidence,
      } as never
    );
    const parsed = JSON.parse(report.json) as {
      opportunitySummary: { safeToPrescribe: boolean };
      evidenceLabels: { bothImportsPassed: boolean; applicationTested: null };
    };
    expect(parsed.opportunitySummary.safeToPrescribe).toBe(false);
    expect(parsed.evidenceLabels.bothImportsPassed).toBe(true);
    expect(parsed.evidenceLabels.applicationTested).toBeNull();
  });

  it("keeps zero-gain and missing-import controls report-only", async () => {
    const zero = makeDeps({
      receipt: makeReceipt({ pkg: "zod", requestedSpec: "zod", resolvedVersion: "4.6.7" }),
      variant: { diskBytes: 4 * MB, depCount: 3 },
    });
    const zeroOutcome = await handleOptimizeRequest(
      optimizeRequest({ receiptId: PG_ID }),
      zero.deps
    );
    expect(zeroOutcome.body.state).toBe("measured");
    expect(zeroOutcome.body.command).toBeUndefined();

    const missingImport = makeDeps({
      receipt: makeReceipt(),
      variant: { importMs: null },
    });
    const importOutcome = await handleOptimizeRequest(
      optimizeRequest({ receiptId: PG_ID }),
      missingImport.deps
    );
    expect(importOutcome.body.state).toBe("measured");
    expect(importOutcome.body.command).toBeUndefined();
    expect(importOutcome.body.evidence?.bothImportsPassed).toBe(false);
  });

  it("disables dedupe policy without touching omit-optional cache/locks/rate limits/VM", async () => {
    const receipt = makeReceipt();
    const store = makeStore({
      [`opt:v1:omit-optional:${receipt.id}`]: JSON.stringify(storedOmitResult(receipt)),
      [`opt:v1:dedupe:${receipt.id}`]: JSON.stringify(storedOmitResult(receipt)),
    });
    const { deps, receiptCalls, rateLimitCalls, runnerCalls } = makeDeps({ receipt, store });
    const outcome = await handleOptimizeRequest(
      optimizeRequest({ receiptId: receipt.id, policy: "dedupe" }),
      deps
    );
    expect(outcome.status).toBe(409);
    expect(outcome.body).toMatchObject({
      state: "unavailable",
      policy: "dedupe",
      reason: "dedupe-disabled",
    });
    expect(receiptCalls).toEqual([]);
    expect(rateLimitCalls).toEqual([]);
    expect(runnerCalls).toEqual([]);
    expect(store.getCalls).toEqual([]);

    const invalidPolicy = await handleOptimizeRequest(
      optimizeRequest({ receiptId: receipt.id, policy: "rewrite" }),
      deps
    );
    expect(invalidPolicy.status).toBe(400);
    expect(invalidPolicy.body.state).toBe("invalid");
    expect(store.getCalls).toEqual([]);
  });

  it("rejects cross-policy cache contamination for omit-optional results", async () => {
    const receipt = makeReceipt();
    const store = makeStore({
      // A dedupe-keyed record must never satisfy the omit-optional path.
      [`opt:v1:dedupe:${receipt.id}`]: JSON.stringify(storedOmitResult(receipt)),
    });
    const { deps, runnerCalls } = makeDeps({ receipt, store });
    const outcome = await handleOptimizeRequest(
      optimizeRequest({ receiptId: receipt.id }),
      deps
    );
    expect(outcome.status).toBe(200);
    expect(outcome.body.state).toBe("measured");
    expect(runnerCalls).toHaveLength(1);
    expect(store.data.has(`opt:v1:omit-optional:${receipt.id}`)).toBe(true);
  });
});
