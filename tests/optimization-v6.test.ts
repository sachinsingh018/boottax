import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GET as exportGET } from "@/app/api/optimize/export/route";
import { POST as optimizePOST } from "@/app/api/optimize/route";
import { GET as reportGET } from "@/app/api/optimize/report/route";
import { BYTES_PER_MB, isExactResolvedVersion } from "@/lib/decision";
import type {
  OptimizeResponse,
  OptimizeVariant,
} from "@/lib/optimization-contract";
import {
  classifyOptimizeResult,
  evaluateOptimizeBaseline,
  getOptimizationPrescription,
  REVIEWED_OPTIMIZATIONS,
} from "@/lib/optimization-eligibility";
import {
  buildOptimizationReadme,
  buildOptimizationReport,
  buildOptimizationReportJson,
  buildOptimizedSetupArchive,
  buildStarterPackageJson,
  computeOptimizationSavings,
  OPTIMIZATION_ARCHIVE_FILE_NAMES,
  STARTER_NPMRC,
  validateOptimizationArtifacts,
} from "@/lib/optimization-report";
import {
  handleOptimizeExportRequest,
  handleOptimizeReportRequest,
  handleOptimizeRequest,
  OPT_CACHE_TTL_SECONDS,
  type OptimizationDeps,
  type OptimizeStore,
} from "@/lib/optimization.server";
import {
  buildReceiptReport,
  buildReceiptReportFilename,
} from "@/lib/receipt-report";
import type { Receipt } from "@/lib/types";
import {
  buildOptimizedZipFilename,
  buildSafePackageSlug,
  buildStoredZip,
  crc32,
} from "@/lib/zip";

const MB = BYTES_PER_MB;
const FIXED_NOW = Date.parse("2026-12-19T12:00:00.000Z");
const PG_ID = "optPgBase12";
const ZOD_ID = "optZodCtrl1";
const EXPRESS_ID = "optExpBase1";
const RESULT_KEY = (id: string) => `opt:v1:omit-optional:${id}`;
const LOCK_KEY = (id: string) => `optlock:v1:${id}`;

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
    fileCount: null,
    installMs: 1500,
    importMs: 40,
    coldBootMs: 1540,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: null,
    fallbackReason: null,
    createdAt: new Date(FIXED_NOW - 2 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function pgBaseline(overrides: Partial<Receipt> = {}): Receipt {
  return makeReceipt({
    id: PG_ID,
    pkg: "pg",
    requestedSpec: "pg",
    resolvedVersion: "8.23.1",
    ...overrides,
  });
}

function zodBaseline(overrides: Partial<Receipt> = {}): Receipt {
  return makeReceipt({
    id: ZOD_ID,
    pkg: "zod",
    requestedSpec: "zod",
    resolvedVersion: "4.6.7",
    ...overrides,
  });
}

function expressBaseline(overrides: Partial<Receipt> = {}): Receipt {
  return makeReceipt({
    id: EXPRESS_ID,
    pkg: "express",
    requestedSpec: "express",
    resolvedVersion: "5.1.0",
    ...overrides,
  });
}

function probePayload(
  baseline: Receipt,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    resolvedVersion: baseline.resolvedVersion,
    diskBytes: 2 * MB,
    depCount: 1,
    fileCount: 120,
    installMs: 800,
    importMs: 15,
    topHeavyDeps: [],
    installHooks: [],
    egressHosts: [],
    ...overrides,
  };
}

function probeStdout(payload: Record<string, unknown>): string {
  return `noise\n__BOOTTAX_JSON__:${JSON.stringify(payload)}\n`;
}

function makeStore(seed: Record<string, unknown> = {}): {
  store: OptimizeStore;
  data: Map<string, unknown>;
} {
  const data = new Map<string, unknown>(Object.entries(seed));
  const store: OptimizeStore = {
    async get(key) {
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
  return { store, data };
}

interface FlowOptions {
  receipt: Receipt;
  variant?: Record<string, unknown>;
  baseline?: Partial<Receipt>;
  now?: () => number;
  store?: ReturnType<typeof makeStore>;
}

async function runFlow(options: FlowOptions): Promise<{
  response: OptimizeResponse;
  status: number;
  store: ReturnType<typeof makeStore>;
}> {
  const receipt = { ...options.receipt, ...(options.baseline ?? {}) };
  const mockStore = options.store ?? makeStore();
  const deps: OptimizationDeps = {
    async getReceiptById() {
      return receipt;
    },
    async checkRateLimit() {
      return {
        allowed: true,
        limit: 6,
        remaining: 5,
        resetMs: FIXED_NOW + 60_000,
        retryAfterSeconds: 60,
      };
    },
    getStore: () => mockStore.store,
    async runScript() {
      const payload = probePayload(receipt, options.variant ?? {});
      return {
        exitCode: 0,
        stdout: probeStdout(payload),
        stderr: "",
        sandboxBootMs: 200,
        execMs: 500,
      };
    },
    now: options.now ?? (() => FIXED_NOW),
    randomToken: () => "token-v6",
  };
  const request = new Request("https://boottax.example/api/optimize", {
    method: "POST",
    headers: {
      Origin: "https://boottax.example",
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.10",
    },
    body: JSON.stringify({ receiptId: receipt.id }),
  });
  const outcome = await handleOptimizeRequest(request, deps);
  return {
    response: outcome.body,
    status: outcome.status,
    store: mockStore,
  };
}

function downloadDeps(
  receipt: Receipt,
  storedResult: unknown,
  calls: string[],
  now: number = FIXED_NOW
): OptimizationDeps {
  const mock = makeStore({
    [RESULT_KEY(receipt.id)]: storedResult,
  });
  return {
    async getReceiptById(id) {
      calls.push(`receipt:${id}`);
      return id === receipt.id ? receipt : null;
    },
    async checkRateLimit() {
      calls.push("rateLimit");
      throw new Error("downloads must never call the rate limiter");
    },
    getStore() {
      calls.push("store");
      return mock.store;
    },
    async runScript() {
      calls.push("runScript");
      throw new Error("downloads must never run a sandbox");
    },
    now: () => now,
    randomToken: () => "unused",
  };
}

function exportRequest(receiptId: string, path = "export"): Request {
  return new Request(
    `https://boottax.example/api/optimize/${path}?receiptId=${encodeURIComponent(receiptId)}`,
    { method: "GET" }
  );
}

function manualResult(
  receipt: Receipt,
  variantOverrides: Partial<OptimizeVariant> = {}
): OptimizeResponse {
  const version = receipt.resolvedVersion;
  const variant: OptimizeVariant = {
    resolvedVersion: version,
    diskBytes: 2 * MB,
    depCount: 1,
    installMs: 800,
    importMs: 15,
    hasInstallScripts: false,
    ...variantOverrides,
  };
  const savings = computeOptimizationSavings(receipt.diskBytes, variant.diskBytes);
  const baselineLoaded = receipt.importMs !== null ? true : null;
  const variantLoaded = variant.importMs !== null ? true : null;
  const prescription = getOptimizationPrescription({
    ecosystem: receipt.ecosystem,
    pkg: receipt.pkg,
    resolvedVersion: receipt.resolvedVersion,
  });
  const body: OptimizeResponse = {
    state: "measured",
    baselineId: receipt.id,
    policy: "omit-optional",
    measuredAt: new Date(FIXED_NOW).toISOString(),
    variant,
    delta: {
      savedBytes: savings.savedBytes,
      savedPct: savings.savedPct,
      depDelta: variant.depCount - receipt.depCount,
      installDeltaMs: variant.installMs - receipt.installMs,
    },
    importCheck: {
      baselineLoaded,
      variantLoaded,
      regression: baselineLoaded === true && variantLoaded !== true,
      verified: baselineLoaded === true && variantLoaded === true,
    },
    reviewedOptimization: {
      packageReviewed: prescription.packageReviewed,
      versionReviewed: prescription.versionReviewed,
      eligible: prescription.eligible,
      caveats: prescription.caveats,
    },
  };
  if (
    body.delta!.savedBytes > 0 &&
    body.importCheck!.verified &&
    prescription.eligible
  ) {
    body.command = `npm install --omit=optional -- ${receipt.pkg}@${receipt.resolvedVersion}`;
  }
  return body;
}

const originalOptimizerFlag = process.env.ENABLE_NPM_OPTIMIZER;
afterEach(() => {
  if (originalOptimizerFlag === undefined) {
    delete process.env.ENABLE_NPM_OPTIMIZER;
  } else {
    process.env.ENABLE_NPM_OPTIMIZER = originalOptimizerFlag;
  }
});

describe("reviewed optimization eligibility", () => {
  it("keeps alternative mappings separate and authorizes only verified pg version", () => {
    expect(REVIEWED_OPTIMIZATIONS.map((entry) => entry.pkg)).toEqual(["pg"]);
    const zod = getOptimizationPrescription({
      ecosystem: "npm",
      pkg: "zod",
      resolvedVersion: "4.6.7",
    });
    expect(zod.packageReviewed).toBe(false);
    expect(zod.eligible).toBe(false);
    expect(zod.caveats.join(" ")).toContain("not been reviewed");

    const pgVerified = getOptimizationPrescription({
      ecosystem: "npm",
      pkg: "pg",
      resolvedVersion: "8.23.1",
    });
    expect(pgVerified).toMatchObject({
      packageReviewed: true,
      versionReviewed: true,
      eligible: true,
    });
    expect(pgVerified.caveats.join(" ")).toContain("pg-cloudflare");

    const pgOther = getOptimizationPrescription({
      ecosystem: "npm",
      pkg: "pg",
      resolvedVersion: "8.13.0",
    });
    expect(pgOther).toMatchObject({
      packageReviewed: true,
      versionReviewed: false,
      eligible: false,
    });
  });

  it("classifies verified reduction, no benefit, regression, import failure and unverified", () => {
    const base = pgBaseline();
    const verified = manualResult(base);
    expect(classifyOptimizeResult(verified).kind).toBe("verified-reduction");

    const zero = manualResult(base, { diskBytes: base.diskBytes });
    expect(classifyOptimizeResult(zero).kind).toBe("no-benefit");

    const larger = manualResult(base, { diskBytes: base.diskBytes + MB });
    expect(classifyOptimizeResult(larger).kind).toBe("regression");

    const importFailed = manualResult(base, { importMs: null });
    expect(classifyOptimizeResult(importFailed).kind).toBe("import-failure");

    const unverified = manualResult(
      { ...base, importMs: null },
      { importMs: null }
    );
    expect(classifyOptimizeResult(unverified).kind).toBe("unverified");
  });

  it("distinguishes eligible, partial, expired and unsupported baselines client-side", () => {
    expect(
      evaluateOptimizeBaseline(pgBaseline({ cached: true }), FIXED_NOW).status
    ).toBe("eligible");
    expect(
      evaluateOptimizeBaseline(
        pgBaseline({ status: "TIMED_OUT_HEAVY" }),
        FIXED_NOW
      ).status
    ).toBe("partial");
    expect(
      evaluateOptimizeBaseline(
        pgBaseline({
          createdAt: new Date(FIXED_NOW - 25 * 60 * 60 * 1000).toISOString(),
        }),
        FIXED_NOW
      ).status
    ).toBe("expired");
    expect(
      evaluateOptimizeBaseline(
        pgBaseline({ ecosystem: "pypi", pkg: "requests", requestedSpec: "requests" }),
        FIXED_NOW
      ).status
    ).toBe("unsupported");
    expect(
      evaluateOptimizeBaseline(
        pgBaseline({ resolvedVersion: "latest" }),
        FIXED_NOW
      ).status
    ).toBe("unsupported");
    expect(evaluateOptimizeBaseline(pgBaseline(), FIXED_NOW).status).toBe(
      "eligible"
    );
  });
});

describe("optimizer server flows and gated downloads", () => {
  it("measures positive pg reduction with reviewed prescription and exports a valid archive", async () => {
    const receipt = pgBaseline();
    const flow = await runFlow({ receipt });
    expect(flow.status).toBe(200);
    expect(flow.response.state).toBe("measured");
    expect(flow.response.delta?.savedBytes).toBe(2 * MB);
    expect(flow.response.delta?.savedPct).toBe(50);
    expect(flow.response.reviewedOptimization?.eligible).toBe(true);
    expect(flow.response.command).toBe(
      "npm install --omit=optional -- pg@8.23.1"
    );
    const stored = flow.store.data.get(RESULT_KEY(PG_ID));
    expect(typeof stored).toBe("string");

    const calls: string[] = [];
    const deps = downloadDeps(receipt, stored, calls);
    const exported = await handleOptimizeExportRequest(
      exportRequest(PG_ID, "export"),
      deps
    );
    expect(exported.status).toBe(200);
    expect(exported.body).toBeInstanceOf(Uint8Array);
    expect(exported.headers?.["content-type"]).toBe("application/zip");
    expect(exported.headers?.["content-disposition"]).toBe(
      'attachment; filename="boottax-pg-8.23.1-optimized.zip"'
    );
    expect(exported.headers?.["cache-control"]).toBe("no-store");
    expect(calls).toEqual([`receipt:${PG_ID}`, "store"]);
    expect(calls).not.toContain("runScript");
    expect(calls).not.toContain("rateLimit");

    const report = await handleOptimizeReportRequest(
      exportRequest(PG_ID, "report"),
      deps
    );
    expect(report.status).toBe(200);
    expect(report.body).toBeInstanceOf(Uint8Array);
    const reportBody = JSON.parse(
      new TextDecoder().decode(report.body as Uint8Array)
    ) as Record<string, unknown>;
    expect(reportBody.kind).toBe("boottax-optimization-report");
    expect(reportBody.reportOnly).toBe(true);
    expect(reportBody.usableOptimizedInstallation).toBe(false);
    expect(calls).toEqual([
      `receipt:${PG_ID}`,
      "store",
      `receipt:${PG_ID}`,
      "store",
    ]);
  });

  it("zero-benefit zod control produces no command and no ZIP but a truthful JSON report", async () => {
    const receipt = zodBaseline();
    const flow = await runFlow({
      receipt,
      variant: { diskBytes: receipt.diskBytes, depCount: receipt.depCount },
    });
    expect(flow.status).toBe(200);
    expect(classifyOptimizeResult(flow.response).kind).toBe("no-benefit");
    expect(flow.response.command).toBeUndefined();
    expect(flow.response.reviewedOptimization?.eligible).toBe(false);
    const stored = flow.store.data.get(RESULT_KEY(ZOD_ID));

    const calls: string[] = [];
    const deps = downloadDeps(receipt, stored, calls);
    const exported = await handleOptimizeExportRequest(
      exportRequest(ZOD_ID),
      deps
    );
    expect(exported.status).toBe(409);
    expect((exported.body as OptimizeResponse).state).toBe("ineligible");
    expect((exported.body as OptimizeResponse).reason).toBe(
      "not-verified-reduction"
    );

    const reported = await handleOptimizeReportRequest(
      exportRequest(ZOD_ID, "report"),
      deps
    );
    expect(reported.status).toBe(200);
    const report = JSON.parse(
      new TextDecoder().decode(reported.body as Uint8Array)
    ) as { classification: { kind: string }; optimizedSetupIncluded: boolean };
    expect(report.classification.kind).toBe("no-benefit");
    expect(report.optimizedSetupIncluded).toBe(false);
    expect(calls).not.toContain("runScript");
  });

  it("regression and failed import never produce a ZIP or command", async () => {
    const receipt = pgBaseline();
    const larger = await runFlow({
      receipt,
      variant: { diskBytes: receipt.diskBytes + MB },
    });
    expect(classifyOptimizeResult(larger.response).kind).toBe("regression");
    expect(larger.response.delta?.savedBytes).toBe(-MB);
    expect(larger.response.command).toBeUndefined();
    const largerStored = larger.store.data.get(RESULT_KEY(PG_ID));
    const largerExport = await handleOptimizeExportRequest(
      exportRequest(PG_ID),
      downloadDeps(receipt, largerStored, [])
    );
    expect(largerExport.status).toBe(409);
    expect((largerExport.body as OptimizeResponse).reason).toBe(
      "not-verified-reduction"
    );

    const failedImport = await runFlow({
      receipt,
      variant: { importMs: null },
    });
    expect(classifyOptimizeResult(failedImport.response).kind).toBe(
      "import-failure"
    );
    expect(failedImport.response.importCheck).toEqual({
      baselineLoaded: true,
      variantLoaded: null,
      regression: true,
      verified: false,
    });
    expect(failedImport.response.command).toBeUndefined();
    const failedStored = failedImport.store.data.get(RESULT_KEY(PG_ID));
    const failedExport = await handleOptimizeExportRequest(
      exportRequest(PG_ID),
      downloadDeps(receipt, failedStored, [])
    );
    expect(failedExport.status).toBe(409);
    expect((failedExport.body as OptimizeResponse).reason).toBe(
      "not-verified-reduction"
    );
    const failedReport = await handleOptimizeReportRequest(
      exportRequest(PG_ID, "report"),
      downloadDeps(receipt, failedStored, [])
    );
    expect(failedReport.status).toBe(200);
    const failedReportBody = JSON.parse(
      new TextDecoder().decode(failedReport.body as Uint8Array)
    ) as { importVerification: { regression: boolean } };
    expect(failedReportBody.importVerification.regression).toBe(true);
  });

  it("withholds export for positive savings on an unreviewed package but keeps the report", async () => {
    const receipt = expressBaseline();
    const flow = await runFlow({ receipt });
    expect(flow.status).toBe(200);
    expect(flow.response.state).toBe("measured");
    expect(flow.response.delta?.savedBytes).toBe(2 * MB);
    expect(flow.response.reviewedOptimization).toMatchObject({
      packageReviewed: false,
      versionReviewed: false,
      eligible: false,
    });
    expect(flow.response.command).toBeUndefined();
    const stored = flow.store.data.get(RESULT_KEY(EXPRESS_ID));

    const exported = await handleOptimizeExportRequest(
      exportRequest(EXPRESS_ID),
      downloadDeps(receipt, stored, [])
    );
    expect(exported.status).toBe(409);
    expect((exported.body as OptimizeResponse).reason).toBe(
      "unreviewed-package"
    );

    const report = await handleOptimizeReportRequest(
      exportRequest(EXPRESS_ID, "report"),
      downloadDeps(receipt, stored, [])
    );
    expect(report.status).toBe(200);
    const body = JSON.parse(
      new TextDecoder().decode(report.body as Uint8Array)
    ) as {
      package: { name: string };
      reviewedOptimization: { eligible: boolean };
      savings: { absoluteBytes: number; percentageOfBaseline: number };
    };
    expect(body.package.name).toBe("express");
    expect(body.reviewedOptimization.eligible).toBe(false);
    expect(body.savings.absoluteBytes).toBe(2 * MB);
    expect(body.savings.percentageOfBaseline).toBe(50);
  });

  it("withholds export for another pg version that was not verified", async () => {
    const receipt = pgBaseline({
      resolvedVersion: "8.13.0",
      requestedSpec: "pg",
    });
    const flow = await runFlow({ receipt });
    expect(flow.status).toBe(200);
    expect(flow.response.reviewedOptimization).toMatchObject({
      packageReviewed: true,
      versionReviewed: false,
      eligible: false,
    });
    expect(flow.response.command).toBeUndefined();
    const stored = flow.store.data.get(RESULT_KEY(PG_ID));
    const exported = await handleOptimizeExportRequest(
      exportRequest(PG_ID),
      downloadDeps(receipt, stored, [])
    );
    expect(exported.status).toBe(409);
    expect((exported.body as OptimizeResponse).reason).toBe(
      "version-not-reviewed"
    );
  });

  it("rejects partial, stale, unsupported and missing stored results", async () => {
    const partialReceipt = pgBaseline({ status: "TIMED_OUT_HEAVY" });
    const partialFlow = await runFlow({ receipt: partialReceipt });
    expect(partialFlow.status).toBe(409);
    expect(partialFlow.response.state).toBe("ineligible");
    expect(partialFlow.response.reason).toBe("partial");

    const pypiReceipt = pgBaseline({
      ecosystem: "pypi",
      pkg: "requests",
      requestedSpec: "requests",
      resolvedVersion: "2.32.3",
    });
    const pypiFlow = await runFlow({ receipt: pypiReceipt });
    expect(pypiFlow.status).toBe(409);
    expect(pypiFlow.response.reason).toBe("unsupported");

    const freshReceipt = pgBaseline({ cached: true });
    const freshFlow = await runFlow({ receipt: freshReceipt });
    expect(freshFlow.status).toBe(200);
    expect(freshFlow.response.state).toBe("measured");

    const staleNow = () => FIXED_NOW + OPT_CACHE_TTL_SECONDS * 1000 + 1000;
    const staleReceipt = pgBaseline();
    const staleFlow = await runFlow({
      receipt: staleReceipt,
      now: staleNow,
    });
    expect(staleFlow.status).toBe(409);
    expect(staleFlow.response.reason).toBe("expired");
    const staleExport = await handleOptimizeExportRequest(
      exportRequest(PG_ID),
      downloadDeps(staleReceipt, "{}", [], staleNow())
    );
    expect(staleExport.status).toBe(409);
    expect((staleExport.body as OptimizeResponse).reason).toBe("expired");

    const missingExport = await handleOptimizeExportRequest(
      exportRequest(PG_ID),
      downloadDeps(pgBaseline(), null, [])
    );
    expect(missingExport.status).toBe(404);
    expect((missingExport.body as OptimizeResponse).state).toBe("absent");

    const staleStoredReport = await handleOptimizeReportRequest(
      exportRequest(PG_ID, "report"),
      downloadDeps(pgBaseline(), null, [], staleNow())
    );
    expect(staleStoredReport.status).toBe(409);
  });

  it("keeps all optimizer routes disabled unless the feature flag is true", async () => {
    delete process.env.ENABLE_NPM_OPTIMIZER;
    const post = await optimizePOST(
      new Request("https://boottax.example/api/optimize", {
        method: "POST",
        headers: {
          Origin: "https://boottax.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ receiptId: PG_ID }),
      })
    );
    expect(post.status).toBe(404);
    expect(await post.json()).toMatchObject({ state: "disabled" });

    const zip = await exportGET(exportRequest(PG_ID));
    expect(zip.status).toBe(404);
    expect(await zip.json()).toMatchObject({ state: "disabled" });

    const report = await reportGET(exportRequest(PG_ID, "report"));
    expect(report.status).toBe(404);
    expect(await report.json()).toMatchObject({ state: "disabled" });
  });

  it("serves a cached result with stale caveat text and recomputes derived review", async () => {
    const receipt = pgBaseline();
    const flow = await runFlow({ receipt });
    expect(flow.status).toBe(200);
    const stale = JSON.parse(
      String(flow.store.data.get(RESULT_KEY(PG_ID)))
    ) as Record<string, unknown>;
    stale.reviewedOptimization = {
      packageReviewed: false,
      versionReviewed: false,
      eligible: false,
      caveats: ["stale caveat text from an earlier review"],
    };
    stale.command = "npm install --omit=optional -- stale-old-command";
    const storedJson = JSON.stringify(stale);
    const mock = makeStore({ [RESULT_KEY(PG_ID)]: storedJson });
    const runnerCalls: string[] = [];
    const deps: OptimizationDeps = {
      async getReceiptById() {
        return receipt;
      },
      async checkRateLimit() {
        throw new Error("cached hit must not call the limiter");
      },
      getStore: () => mock.store,
      async runScript() {
        runnerCalls.push("run");
        throw new Error("cached hit must not start a VM");
      },
      now: () => FIXED_NOW,
      randomToken: () => "stale-token",
    };
    const response = await handleOptimizeRequest(
      new Request("https://boottax.example/api/optimize", {
        method: "POST",
        headers: {
          Origin: "https://boottax.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ receiptId: PG_ID }),
      }),
      deps
    );
    expect(response.status).toBe(200);
    expect(runnerCalls).toEqual([]);
    expect(response.body.state).toBe("measured");
    expect(response.body.reviewedOptimization).toMatchObject({
      packageReviewed: true,
      versionReviewed: true,
      eligible: true,
    });
    expect(response.body.reviewedOptimization?.caveats).not.toContain(
      "stale caveat text from an earlier review"
    );
    expect(response.body.command).toBe(
      "npm install --omit=optional -- pg@8.23.1"
    );
    expect(response.body.delta?.savedBytes).toBe(2 * MB);

    const exported = await handleOptimizeExportRequest(
      exportRequest(PG_ID),
      deps
    );
    expect(exported.status).toBe(200);
    expect(exported.body).toBeInstanceOf(Uint8Array);
  });

  it("rejects tampered stored deltas, import checks and versions", () => {
    const receipt = pgBaseline();
    const valid = manualResult(receipt);
    expect(validateOptimizationArtifacts(receipt, valid).ok).toBe(true);
    const badDelta: OptimizeResponse = {
      ...valid,
      delta: { ...valid.delta!, savedBytes: valid.delta!.savedBytes + 1 },
    };
    expect(validateOptimizationArtifacts(receipt, badDelta).ok).toBe(false);
    const badImport: OptimizeResponse = {
      ...valid,
      importCheck: { ...valid.importCheck!, verified: false },
    };
    expect(validateOptimizationArtifacts(receipt, badImport).ok).toBe(false);
    const badVersion: OptimizeResponse = {
      ...valid,
      variant: { ...valid.variant!, resolvedVersion: "8.23.2" },
    };
    expect(validateOptimizationArtifacts(receipt, badVersion).ok).toBe(false);
    expect(() => buildOptimizedSetupArchive(receipt, badDelta)).toThrow();
  });
});

describe("optimized starter archive", () => {
  it("builds correct package.json, .npmrc, report and README without a lockfile", () => {
    const receipt = pgBaseline();
    const result = manualResult(receipt);
    const archive = buildOptimizedSetupArchive(receipt, result);
    expect(archive.filename).toBe("boottax-pg-8.23.1-optimized.zip");
    expect(Object.keys(archive.files).sort()).toEqual(
      [...OPTIMIZATION_ARCHIVE_FILE_NAMES].sort()
    );
    expect(archive.files[".npmrc"]).toBe(STARTER_NPMRC);
    expect(STARTER_NPMRC).toBe("omit=optional\n");

    const pkg = JSON.parse(archive.files["package.json"]) as Record<
      string,
      unknown
    >;
    expect(pkg.private).toBe(true);
    expect(pkg.scripts).toBeUndefined();
    expect(pkg.dependencies).toEqual({ pg: "8.23.1" });
    expect(pkg.name).toBe("boottax-optimized-pg");
    expect(pkg.version).toBe("0.0.0");
    expect(JSON.stringify(pkg)).not.toContain("http");

    const report = JSON.parse(
      archive.files["optimization-report.json"]
    ) as Record<string, unknown>;
    expect(report).toMatchObject({
      kind: "boottax-optimization-report",
      reportOnly: true,
      optimizedSetupIncluded: true,
      usableOptimizedInstallation: false,
      method: { id: "omit-optional" },
      baseline: {
        receiptId: PG_ID,
        installedBytes: receipt.diskBytes,
        measuredAt: receipt.createdAt,
      },
      optimized: {
        installedBytes: 2 * MB,
        measuredAt: result.measuredAt,
      },
      savings: {
        absoluteBytes: 2 * MB,
        percentageOfBaseline: 50,
      },
      importVerification: {
        baselineLoaded: true,
        variantLoaded: true,
        regression: false,
        verified: true,
      },
      evidence: {
        receiptReference: { id: PG_ID, path: `/r/${PG_ID}` },
      },
    });
    expect((report.compatibilityCaveats as string[]).join(" ")).toContain(
      "pg-cloudflare"
   );

    const readme = archive.files["README.md"];
    expect(readme).toContain("npm install");
    expect(readme).toContain("package-lock.json");
    expect(readme).toContain("npm ci");
    expect(readme).toContain("omit=optional");
    expect(readme).toContain("--include=optional");
    expect(readme).toContain("does not need to be regenerated");
    expect(readme).not.toContain("regenerate the lockfile");
    expect(readme).toContain("registry");
    expect(readme).toContain("vary");
    expect(readme).toContain("not complete compatibility testing");
    expect(readme).toContain("pg-cloudflare");
    expect(readme).toContain(`/r/${PG_ID}`);

    expect(
      Object.keys(archive.files).some((name) =>
        /package-lock|node_modules|\.bin/i.test(name)
      )
    ).toBe(false);
    expect(archive.files["README.md"]).not.toContain("npm ci` is supported");
  });

  it("produces a structurally valid stored ZIP with expected CRC and entries", () => {
    const receipt = pgBaseline();
    const archive = buildOptimizedSetupArchive(receipt, manualResult(receipt));
    const bytes = archive.zip;
    const view = new DataView(bytes.buffer);
    let offset = 0;
    const entries = new Map<string, Uint8Array>();
    const decoder = new TextDecoder();
    while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
      const compression = view.getUint16(offset + 8, true);
      const crc = view.getUint32(offset + 14, true);
      const size = view.getUint32(offset + 18, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      expect(compression).toBe(0);
      const name = decoder.decode(bytes.slice(offset + 30, offset + 30 + nameLen));
      const dataStart = offset + 30 + nameLen + extraLen;
      const data = bytes.slice(dataStart, dataStart + size);
      expect(crc32(data)).toBe(crc);
      entries.set(name, data);
      offset = dataStart + size;
    }
    expect([...entries.keys()].sort()).toEqual(
      [...OPTIMIZATION_ARCHIVE_FILE_NAMES].sort()
    );
    expect(decoder.decode(entries.get(".npmrc"))).toBe("omit=optional\n");
    expect(entries.has("package-lock.json")).toBe(false);
    expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
    // Deterministic output.
    expect(
      buildOptimizedSetupArchive(receipt, manualResult(receipt)).zip
    ).toEqual(archive.zip);
  });

  it("is independently extractable with Python zipfile", () => {
    const receipt = pgBaseline();
    const archive = buildOptimizedSetupArchive(receipt, manualResult(receipt));
    const dir = mkdtempSync(join(tmpdir(), "boottax-zip-"));
    try {
      const zipPath = join(dir, "setup.zip");
      const outDir = join(dir, "out");
      writeFileSync(zipPath, archive.zip);
      const script =
        "import sys, zipfile\n" +
        "z = zipfile.ZipFile(sys.argv[1])\n" +
        "assert z.testzip() is None\n" +
        "names = z.namelist()\n" +
        "z.extractall(sys.argv[2])\n" +
        "print('\\n'.join(names))\n";
      let run = spawnSync("python", ["-c", script, zipPath, outDir], {
        encoding: "utf8",
      });
      if (run.error) {
        run = spawnSync("py", ["-c", script, zipPath, outDir], {
          encoding: "utf8",
        });
      }
      expect(run.status, run.stderr || String(run.error)).toBe(0);
      const names = (run.stdout ?? "").trim().split(/\r?\n/).sort();
      expect(names).toEqual(
        [...OPTIMIZATION_ARCHIVE_FILE_NAMES].sort()
      );
      for (const name of OPTIMIZATION_ARCHIVE_FILE_NAMES) {
        expect(readFileSync(join(outDir, name), "utf8")).toBe(
          archive.files[name]
        );
      }
      expect(
        readFileSync(join(outDir, "package.json"), "utf8")
      ).toBe(archive.files["package.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles scoped packages safely in names and starter metadata", () => {
    expect(buildSafePackageSlug("@scope/pkg", "1.2.3")).toBe("scope-pkg");
    expect(buildOptimizedZipFilename("@scope/pkg", "1.2.3")).toBe(
      "boottax-scope-pkg-1.2.3-optimized.zip"
    );
    expect(buildReceiptReportFilename("@scope/pkg", "1.2.3")).toBe(
      "boottax-receipt-scope-pkg-1.2.3.json"
    );
    const scoped = makeReceipt({
      id: "optScope1234",
      pkg: "@scope/pkg",
      requestedSpec: "@scope/pkg",
      resolvedVersion: "1.2.3",
    });
    const result = manualResult(scoped);
    const pkgJson = JSON.parse(buildStarterPackageJson(scoped, result)) as {
      name: string;
      dependencies: Record<string, string>;
    };
    expect(pkgJson.name).toBe("boottax-optimized-scope-pkg");
    expect(pkgJson.dependencies).toEqual({ "@scope/pkg": "1.2.3" });
    const report = buildOptimizationReport(scoped, result);
    expect(report.package).toEqual({
      ecosystem: "npm",
      name: "@scope/pkg",
      version: "1.2.3",
    });
    expect(report.reviewedOptimization).toMatchObject({
      packageReviewed: false,
      versionReviewed: false,
      eligible: false,
    });
    // Scoped unreviewed packages can produce a truthful JSON report.
    const jsonReport = buildOptimizationReportJson(scoped, result);
    expect(jsonReport.filename).toBe(
      "boottax-optimize-scope-pkg-1.2.3-report.json"
    );
  });

  it("validates filenames, archive paths and exported values", () => {
    expect(() => buildSafePackageSlug("bad/name", "1.2.3")).toThrow();
    expect(() => buildSafePackageSlug("pg", "latest")).toThrow();
    expect(() => buildSafePackageSlug("pg", "../1.2.3")).toThrow();
    expect(() => buildSafePackageSlug("pg", "1.2.3/../../x")).toThrow();
    expect(() => buildOptimizedZipFilename("pg", "1.2.3?x")).toThrow();
    expect(isExactResolvedVersion("npm", "8.23.1")).toBe(true);
    expect(isExactResolvedVersion("npm", "latest")).toBe(false);

    expect(() =>
      buildStoredZip([{ name: "/etc/passwd", data: "x" }])
    ).toThrow();
    expect(() =>
      buildStoredZip([{ name: "../escape.txt", data: "x" }])
    ).toThrow();
    expect(() =>
      buildStoredZip([{ name: "a\\b.txt", data: "x" }])
    ).toThrow();
    expect(() =>
      buildStoredZip([{ name: "a.txt", data: "x" }])
    ).not.toThrow();
    expect(() =>
      buildStoredZip([
        { name: "a.txt", data: "x" },
        { name: "a.txt", data: "y" },
      ])
    ).toThrow();
  });

  it("recomputes savings arithmetic exactly and rejects inconsistent results", () => {
    expect(computeOptimizationSavings(4 * MB, 3 * MB)).toEqual({
      savedBytes: MB,
      savedPct: 25,
    });
    expect(computeOptimizationSavings(4 * MB, 4 * MB)).toEqual({
      savedBytes: 0,
      savedPct: 0,
    });
    expect(computeOptimizationSavings(4 * MB, 5 * MB)).toEqual({
      savedBytes: -MB,
      savedPct: -25,
    });
    const receipt = pgBaseline();
    const result = manualResult(receipt);
    // Tiny savings are preserved as exact bytes, never rounded to zero.
    const tiny = manualResult({ ...receipt, diskBytes: 1001 }, { diskBytes: 1000 });
    expect(tiny.delta?.savedBytes).toBe(1);
    expect(tiny.delta?.savedPct).toBeCloseTo((100 * 1) / 1001, 10);
    expect(validateOptimizationArtifacts(receipt, result).ok).toBe(true);
    const zero = manualResult(receipt, { diskBytes: receipt.diskBytes });
    expect(validateOptimizationArtifacts(receipt, zero).ok).toBe(true);
    // Archive builder refuses zero-benefit and unreviewed results.
    expect(() => buildOptimizedSetupArchive(receipt, zero)).toThrow();
    const express = expressBaseline();
    expect(() =>
      buildOptimizedSetupArchive(express, manualResult(express))
    ).toThrow();
  });
});

describe("portable receipt JSON report", () => {
  it("preserves nulls, hook declarations, provenance and receipt URL without network work", () => {
    const receipt = makeReceipt({
      id: "recvReport1",
      pkg: "@modelcontextprotocol/server-filesystem",
      requestedSpec: "@modelcontextprotocol/server-filesystem",
      resolvedVersion: "0.6.2",
      status: "TIMED_OUT_HEAVY",
      verdict: "EXTREME",
      diskBytes: 123_456,
      depCount: 4,
      fileCount: null,
      installMs: 10_000,
      importMs: null,
      coldBootMs: 10_000,
      sandboxBootMs: null,
      fallbackReason: "Clean-room install exceeded the 10s ceiling.",
      topHeavyDeps: [
        { name: "heavy-pkg", bytes: 1000, sharePct: 0.8 },
        { name: "@scope/dep", bytes: 500, sharePct: 0.4 },
      ],
      installHooks: [
        { pkg: "heavy-pkg", hook: "postinstall", command: "node build.js" },
      ],
      hasInstallScripts: true,
      egressHosts: [],
    });
    const report = buildReceiptReport(receipt, {
      origin: "https://boottax.example/",
      provenance: "partial",
    }) as {
      kind: string;
      package: Record<string, unknown>;
      receipt: Record<string, unknown>;
      measurement: Record<string, unknown>;
      heaviestDependencies: Array<Record<string, unknown>>;
      lifecycleHooks: {
        declarations: Array<Record<string, unknown>>;
        declarationsObserved: boolean;
        hasInstallScriptsFlag: boolean;
        flagSource: string;
        note: string;
      };
    };
    expect(report.kind).toBe("boottax-receipt-report");
    expect(report.package).toMatchObject({
      ecosystem: "npm",
      name: "@modelcontextprotocol/server-filesystem",
      resolvedVersion: "0.6.2",
    });
    expect(report.receipt).toMatchObject({
      id: "recvReport1",
      path: "/r/recvReport1",
      url: "https://boottax.example/r/recvReport1",
      status: "TIMED_OUT_HEAVY",
      provenance: "partial",
      measuredAt: receipt.createdAt,
    });
    expect(report.measurement).toMatchObject({
      status: "TIMED_OUT_HEAVY",
      measured: {
        installedBytes: null,
        dependencyCount: null,
        fileCount: null,
        coldInstallMs: null,
        importCheckMs: null,
        coldBootMs: null,
      },
      sandboxBootMs: null,
      fallback: {
        isMeasured: false,
        reason: "Clean-room install exceeded the 10s ceiling.",
        registryBaseline: {
          installedBytesEstimate: 123_456,
          dependencyCountEstimate: 4,
          fileCountEstimate: null,
          entries: [
            { name: "heavy-pkg", bytes: 1000, sharePct: 0.8 },
            { name: "@scope/dep", bytes: 500, sharePct: 0.4 },
          ],
        },
        timeoutCeilingMs: 10_000,
      },
    });
    // Partial receipts carry fallback metadata, never measured dependency lists
    // or synthetic hook declarations.
    expect(report.heaviestDependencies).toEqual([]);
    expect(report.lifecycleHooks.declarations).toEqual([]);
    expect(report.lifecycleHooks.declarationsObserved).toBe(false);
    expect(report.lifecycleHooks.hasInstallScriptsFlag).toBe(true);
    expect(report.lifecycleHooks.flagSource).toBe(
      "registry_metadata_fallback_only"
    );
    expect(report.lifecycleHooks.note).toContain("no hook declarations");
    // Untrusted/invalid origin falls back to a relative path.
    const noOrigin = buildReceiptReport(receipt, {
      origin: "javascript:alert(1)",
    }) as { receipt: { url: string } };
    expect(noOrigin.receipt.url).toBe("/r/recvReport1");
    // Filenames stay safe for scoped and malformed values.
    expect(buildReceiptReportFilename("@scope/pkg", "1.0.0+build.1")).toBe(
      "boottax-receipt-scope-pkg-1.0.0+build.1.json"
    );
    expect(buildReceiptReportFilename("../../etc", "??")).toBe(
      "boottax-receipt-etc-unknown.json"
    );
  });

  it("exports measured hook declarations and measured values only for MEASURED receipts", () => {
    const measured = makeReceipt({
      id: "recvMeasured1",
      pkg: "pg",
      requestedSpec: "pg",
      resolvedVersion: "8.23.1",
      status: "MEASURED",
      verdict: "MODERATE",
      diskBytes: 2_000_000,
      depCount: 2,
      fileCount: 80,
      installMs: 1200,
      importMs: 14,
      coldBootMs: 1214,
      sandboxBootMs: 400,
      topHeavyDeps: [{ name: "pg", bytes: 1_500_000, sharePct: 75 }],
      installHooks: [
        { pkg: "pg", hook: "postinstall", command: "node build.js" },
      ],
      hasInstallScripts: true,
    });
    const report = buildReceiptReport(measured, { provenance: "measured" }) as {
      measurement: {
        measured: Record<string, unknown>;
        fallback: unknown;
      };
      heaviestDependencies: Array<Record<string, unknown>>;
      lifecycleHooks: {
        declarations: Array<Record<string, unknown>>;
        declarationsObserved: boolean;
        flagSource: string;
      };
    };
    expect(report.measurement.measured).toEqual({
      installedBytes: 2_000_000,
      dependencyCount: 2,
      fileCount: 80,
      coldInstallMs: 1200,
      importCheckMs: 14,
      coldBootMs: 1214,
    });
    expect(report.measurement.fallback).toBeNull();
    expect(report.heaviestDependencies).toHaveLength(1);
    expect(report.lifecycleHooks.declarations).toEqual([
      { package: "pg", hook: "postinstall", command: "node build.js" },
    ]);
    expect(report.lifecycleHooks.declarationsObserved).toBe(true);
    expect(report.lifecycleHooks.flagSource).toBe(
      "measured_tree_and_registry_metadata"
    );
  });

  it("markdown/readme builders only state factual caveats", () => {
    const receipt = pgBaseline();
    const result = manualResult(receipt);
    const readme = buildOptimizationReadme(receipt, result);
    expect(readme).toContain("optimized starter project");
    expect(readme).toContain("redistributed npm package");
    expect(() =>
      buildOptimizationReadme(receipt, {
        ...result,
        delta: { ...result.delta!, savedBytes: 999 },
      })
    ).toThrow();
  });
});
