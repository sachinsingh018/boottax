import { describe, expect, it, afterEach } from "vitest";
import { POST } from "@/app/api/optimize/route";
import {
  buildOmitOptionalProbeScript,
  handleOptimizeRequest,
  OPT_CACHE_TTL_SECONDS,
  OPT_LOCK_TTL_SECONDS,
  type OptimizationDeps,
  type OptimizeStore,
} from "@/lib/optimization.server";
import { buildNpmProbeScript } from "@/lib/probes";
import { BYTES_PER_MB } from "@/lib/decision";
import type { RateLimitCheck } from "@/lib/redis";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const FIXED_NOW = Date.parse("2026-12-19T12:00:00.000Z");
const BASE_ID = "optBase1234";
const RESULT_KEY = `opt:v1:omit-optional:${BASE_ID}`;
const LOCK_KEY = `optlock:v1:${BASE_ID}`;
const VALID_VERSION = "3.25.76";

function makeBaseline(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: BASE_ID,
    ecosystem: "npm",
    pkg: "zod",
    requestedSpec: "zod",
    resolvedVersion: VALID_VERSION,
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 4 * MB,
    depCount: 3,
    fileCount: 200,
    installMs: 1500,
    importMs: 40,
    coldBootMs: 1540,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 400,
    fallbackReason: null,
    createdAt: new Date(FIXED_NOW - 2 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function probePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    resolvedVersion: VALID_VERSION,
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

function probeStdout(overrides: Record<string, unknown> = {}): string {
  return `noise\n__BOOTTAX_JSON__:${JSON.stringify(probePayload(overrides))}\n`;
}

interface MockStore {
  store: OptimizeStore;
  data: Map<string, unknown>;
  getCalls: string[];
  setCalls: Array<{ key: string; value: unknown; options: { ex: number; nx?: boolean } }>;
  evalCalls: Array<{ script: string; keys: string[]; args: string[] }>;
}

function makeStore(seed: Record<string, unknown> = {}): MockStore {
  const data = new Map<string, unknown>(Object.entries(seed));
  const getCalls: string[] = [];
  const setCalls: MockStore["setCalls"] = [];
  const evalCalls: MockStore["evalCalls"] = [];
  const store: OptimizeStore = {
    async get(key) {
      getCalls.push(key);
      return data.has(key) ? data.get(key) : null;
    },
    async set(key, value, options) {
      setCalls.push({ key, value, options });
      if (options.nx && data.has(key)) return null;
      data.set(key, value);
      return "OK";
    },
    async eval(script, keys, args) {
      evalCalls.push({ script, keys, args });
      if (data.get(keys[0]) === args[0]) {
        data.delete(keys[0]);
        return 1;
      }
      return 0;
    },
  };
  return { store, data, getCalls, setCalls, evalCalls };
}

interface DepsOptions {
  receipt?: Receipt | null;
  receiptError?: Error;
  mockStore?: MockStore;
  storeError?: Error;
  rateLimit?: RateLimitCheck;
  rateLimitError?: Error;
  runner?: OptimizationDeps["runScript"];
  now?: () => number;
  token?: string;
}

function makeDeps(options: DepsOptions = {}) {
  const store = options.mockStore ?? makeStore();
  const receiptCalls: string[] = [];
  const rateLimitCalls: string[] = [];
  const runnerCalls: Parameters<OptimizationDeps["runScript"]>[0][] = [];
  const deps: OptimizationDeps = {
    async getReceiptById(id) {
      receiptCalls.push(id);
      if (options.receiptError) throw options.receiptError;
      return options.receipt === undefined
        ? makeBaseline()
        : options.receipt;
    },
    async checkRateLimit(ip) {
      rateLimitCalls.push(ip);
      if (options.rateLimitError) throw options.rateLimitError;
      return (
        options.rateLimit ?? {
          allowed: true,
          limit: 6,
          remaining: 5,
          resetMs: FIXED_NOW + 60_000,
          retryAfterSeconds: 60,
        }
      );
    },
    getStore() {
      if (options.storeError) throw options.storeError;
      return store.store;
    },
    async runScript(runOptions) {
      runnerCalls.push(runOptions);
      if (options.runner) return options.runner(runOptions);
      return {
        exitCode: 0,
        stdout: probeStdout(),
        stderr: "",
        sandboxBootMs: 300,
        execMs: 900,
      };
    },
    now: options.now ?? (() => FIXED_NOW),
    randomToken: () => options.token ?? "owner-token-1",
  };
  return { deps, store, receiptCalls, rateLimitCalls, runnerCalls };
}

function optimizeRequest(
  body: unknown = { receiptId: BASE_ID },
  headers: Record<string, string> = {},
  url = "https://boottax.example/api/optimize"
): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      Origin: "https://boottax.example",
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.9",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

// Promise.withResolvers is unavailable under the pinned ES2022 lib.
class Deferred {
  promise: Promise<void>;
  resolve!: () => void;

  constructor() {
    this.promise = new Promise<void>((resolve) => {
      this.resolve = resolve;
    });
  }
}

const originalOptimizerFlag = process.env.ENABLE_NPM_OPTIMIZER;
afterEach(() => {
  if (originalOptimizerFlag === undefined) {
    delete process.env.ENABLE_NPM_OPTIMIZER;
  } else {
    process.env.ENABLE_NPM_OPTIMIZER = originalOptimizerFlag;
  }
});

describe("omit-optional probe wrapper", () => {
  it("preserves the shebang and body while prepending the constant export", () => {
    const base = buildNpmProbeScript("zod@3.25.76", "zod", false);
    const wrapped = buildOmitOptionalProbeScript("zod@3.25.76", "zod");
    const baseLines = base.split("\n");
    const wrappedLines = wrapped.split("\n");
    expect(wrappedLines[0]).toBe(baseLines[0]);
    expect(wrappedLines[0].startsWith("#!")).toBe(true);
    expect(wrappedLines[1]).toBe("export npm_config_omit=optional");
    expect(wrappedLines.slice(2).join("\n")).toBe(baseLines.slice(1).join("\n"));
    expect(wrapped).toContain(
      'npm install --no-audit --no-fund --prefer-online --cache "$CACHE_DIR" -- "$SPEC"'
    );
  });

  it("rejects unsafe specs through the shared probe validator", () => {
    expect(() =>
      buildOmitOptionalProbeScript("zod --registry=http://evil", "zod")
    ).toThrow();
    expect(() =>
      buildOmitOptionalProbeScript("https://evil.example/zod.tgz", "zod")
    ).toThrow();
  });
});

describe("route flag and request validation", () => {
  it("returns 404 when ENABLE_NPM_OPTIMIZER is not true", async () => {
    delete process.env.ENABLE_NPM_OPTIMIZER;
    const response = await POST(optimizeRequest());
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ state: "disabled" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each([
    ["127.0.0.1:3000", "http://127.0.0.1:3000", 200],
    ["localhost:3000", "http://localhost:3000", 200],
    ["127.0.0.1:3000", "http://localhost:3000", 400],
    ["localhost:3000", "http://127.0.0.1:3000", 400],
    ["127.0.0.1:3001", "http://127.0.0.1:3001", 400],
    ["127.0.0.1:3000", "https://127.0.0.1:3000", 400],
    ["other.example", "http://other.example", 400],
  ] as const)("checks local Host %s against browser origin %s", async (host, origin, expected) => {
    const { deps, receiptCalls } = makeDeps();
    const response = await handleOptimizeRequest(
      new Request("http://localhost:3000/api/optimize", {
        method: "POST",
        headers: { Host: host, Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ receiptId: BASE_ID }),
      }),
      deps
    );
    expect(response.status).toBe(expected);
    if (expected === 400) expect(receiptCalls).toEqual([]);
  });

  it("rejects cross-origin requests before storage", async () => {
    const { deps, receiptCalls } = makeDeps();
    const response = await handleOptimizeRequest(
      optimizeRequest({ receiptId: BASE_ID }, { Origin: "https://evil.example" }),
      deps
    );
    expect(response.status).toBe(400);
    expect(response.body.state).toBe("invalid");
    expect(receiptCalls).toEqual([]);
  });

  it("accepts missing Origin only with same-origin sec-fetch-site", async () => {
    const { deps } = makeDeps();
    const request = new Request("https://boottax.example/api/optimize", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify({ receiptId: BASE_ID }),
    });
    const response = await handleOptimizeRequest(request, deps);
    expect(response.status).toBe(200);
    expect(response.body.state).toBe("measured");
  });

  it("rejects malicious, unknown, oversized and malformed bodies without storage", async () => {
    const { deps, receiptCalls } = makeDeps();
    const oversized = optimizeRequest("x".repeat(1500));
    expect(oversized.headers.get("content-length")).toBeNull();
    const invalidUtf8 = new Request("https://boottax.example/api/optimize", {
      method: "POST",
      headers: {
        Origin: "https://boottax.example",
        "Content-Type": "application/json",
      },
      body: new Uint8Array([0xff, 0xfe, 0xfd]),
    });
    const cases: Array<Request> = [
      optimizeRequest({ receiptId: BASE_ID, extra: true }),
      optimizeRequest({ pkg: "zod" }),
      optimizeRequest({ receiptId: "bad" }),
      optimizeRequest({ receiptId: 123 }),
      optimizeRequest([BASE_ID]),
      optimizeRequest("null"),
      optimizeRequest("{not json"),
      optimizeRequest("x".repeat(1500)),
      optimizeRequest({ receiptId: BASE_ID }, { "Content-Type": "text/plain" }),
      invalidUtf8,
    ];
    for (const request of cases) {
      const response = await handleOptimizeRequest(request, deps);
      expect(response.status).toBe(400);
      expect(response.body.state).toBe("invalid");
    }
    expect(receiptCalls).toEqual([]);
  });
});

describe("baseline eligibility", () => {
  it("returns 404 for an absent receipt and 503 for receipt storage failure", async () => {
    const missing = makeDeps({ receipt: null });
    const missingOut = await handleOptimizeRequest(
      optimizeRequest(),
      missing.deps
    );
    expect(missingOut.status).toBe(404);
    expect(missingOut.body.state).toBe("absent");

    const outage = makeDeps({ receiptError: new Error("upstream secret") });
    const outageOut = await handleOptimizeRequest(optimizeRequest(), outage.deps);
    expect(outageOut.status).toBe(503);
    expect(JSON.stringify(outageOut.body)).not.toContain("secret");
  });

  it("rejects PyPI receipts, timeout baselines and mismatched IDs", async () => {
    for (const overrides of [
      { ecosystem: "pypi" as const, pkg: "mcp-server-fetch", requestedSpec: "mcp-server-fetch" },
      { status: "TIMED_OUT_HEAVY" as const },
      { id: "other12345" },
    ]) {
      const { deps, store, runnerCalls } = makeDeps({
        receipt: makeBaseline(overrides),
      });
      const response = await handleOptimizeRequest(optimizeRequest(), deps);
      expect(response.status).toBe(409);
      expect(response.body.state).toBe("ineligible");
      expect(runnerCalls).toEqual([]);
      expect(store.setCalls).toEqual([]);
    }
  });

  it("rejects missing, tag, mismatched and unround-trippable versions", async () => {
    const cases: Partial<Receipt>[] = [
      { resolvedVersion: "" },
      { resolvedVersion: "latest" },
      { resolvedVersion: "3.25.76-beta?" },
      { resolvedVersion: "3.25.76+build" },
      { requestedSpec: "zod@3.22.0", resolvedVersion: "3.25.76" },
    ];
    for (const overrides of cases) {
      const { deps, runnerCalls } = makeDeps({
        receipt: makeBaseline(overrides),
      });
      const response = await handleOptimizeRequest(optimizeRequest(), deps);
      expect(response.status, JSON.stringify(overrides)).toBe(409);
      expect(response.body.state).toBe("ineligible");
      expect(runnerCalls).toEqual([]);
    }
  });

  it("rejects stale receipts older than 24h", async () => {
    const stale = makeBaseline({
      createdAt: new Date(FIXED_NOW - 24 * 60 * 60 * 1000 - 1000).toISOString(),
    });
    const { deps, runnerCalls } = makeDeps({ receipt: stale });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(409);
    expect(response.body.state).toBe("ineligible");
    expect(runnerCalls).toEqual([]);
  });

  it("rejects fractional baseline install timing before limiter or runner", async () => {
    const { deps, runnerCalls, rateLimitCalls, store } = makeDeps({
      receipt: makeBaseline({ installMs: 1500.5 }),
    });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(409);
    expect(response.body.state).toBe("ineligible");
    expect(runnerCalls).toEqual([]);
    expect(rateLimitCalls).toEqual([]);
    expect(store.setCalls).toEqual([]);
  });
});

describe("isolated optimization flow", () => {
  it("runs one sandbox with the wrapped probe and stores only isolated keys", async () => {
    const mockStore = makeStore();
    const { deps, receiptCalls, rateLimitCalls, runnerCalls } = makeDeps({
      mockStore,
      token: "token-abc",
    });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(200);
    expect(response.body.state).toBe("measured");
    expect(response.body.baselineId).toBe(BASE_ID);
    expect(response.body.policy).toBe("omit-optional");
    expect(response.body.measuredAt).toBe(new Date(FIXED_NOW).toISOString());
    expect(response.body.variant).toEqual({
      resolvedVersion: VALID_VERSION,
      diskBytes: 2 * MB,
      depCount: 1,
      installMs: 800,
      importMs: 15,
      hasInstallScripts: false,
    });
    expect(response.body.delta).toEqual({
      savedBytes: 2 * MB,
      savedPct: 50,
      depDelta: -2,
      installDeltaMs: -700,
    });
    expect(response.body.importCheck).toEqual({
      baselineLoaded: true,
      variantLoaded: true,
      regression: false,
      verified: true,
    });
    // zod is a reviewed alternative-package pair, not a reviewed optimization
    // prescription, so no copyable command is authorized.
    expect(response.body.command).toBeUndefined();
    expect(response.body.reviewedOptimization).toMatchObject({
      packageReviewed: false,
      versionReviewed: false,
      eligible: false,
    });

    expect(receiptCalls).toEqual([BASE_ID]);
    expect(rateLimitCalls).toEqual(["203.0.113.9"]);
    expect(runnerCalls).toHaveLength(1);
    const runOptions = runnerCalls[0];
    expect(runOptions.script).toContain("export npm_config_omit=optional");
    expect(runOptions.script.startsWith("#!")).toBe(true);
    expect(runOptions.guestTimeoutSec).toBe(10);
    expect(runOptions.hostTimeoutMs).toBe(12_000);
    expect(runOptions.namePrefix).toBe("bt-opt");

    expect(mockStore.setCalls).toEqual([
      {
        key: LOCK_KEY,
        value: "token-abc",
        options: { nx: true, ex: OPT_LOCK_TTL_SECONDS },
      },
      {
        key: RESULT_KEY,
        value: JSON.stringify(response.body),
        options: { ex: OPT_CACHE_TTL_SECONDS - 2 * 60 * 60 },
      },
    ]);
    // No receipt, cache/latest alias, leaderboard or normal inflight writes.
    expect(mockStore.setCalls.map((c) => c.key)).toEqual([
      LOCK_KEY,
      RESULT_KEY,
    ]);
    expect(mockStore.getCalls).toEqual([RESULT_KEY, RESULT_KEY]);
    expect(mockStore.evalCalls).toHaveLength(1);
    expect(mockStore.evalCalls[0].keys).toEqual([LOCK_KEY]);
    expect(mockStore.evalCalls[0].args).toEqual(["token-abc"]);
    expect(mockStore.data.has(LOCK_KEY)).toBe(false);
    expect(mockStore.data.has(RESULT_KEY)).toBe(true);
  });

  it("limits the cache TTL to remaining baseline freshness", async () => {
    const nearExpiry = makeBaseline({
      createdAt: new Date(FIXED_NOW - (24 * 60 * 60 - 10) * 1000).toISOString(),
    });
    const mockStore = makeStore();
    const { deps } = makeDeps({ receipt: nearExpiry, mockStore });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(200);
    const resultSet = mockStore.setCalls.find((c) => c.key === RESULT_KEY);
    expect(resultSet?.options.ex).toBe(10);
    expect(resultSet?.options.ex).toBeLessThanOrEqual(10);
  });

  it("skips result caching if baseline freshness expires during the run", async () => {
    const mockStore = makeStore();
    let call = 0;
    const { deps } = makeDeps({
      mockStore,
      now: () => {
        call += 1;
        if (call === 1) return FIXED_NOW;
        return FIXED_NOW + 23 * 60 * 60 * 1000;
      },
    });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(200);
    expect(mockStore.setCalls.some((c) => c.key === RESULT_KEY)).toBe(false);
    expect(mockStore.data.has(LOCK_KEY)).toBe(false);
  });

  it("serves a validated cache hit without lock, limiter or sandbox", async () => {
    const firstStore = makeStore();
    const first = makeDeps({ mockStore: firstStore });
    const initial = await handleOptimizeRequest(optimizeRequest(), first.deps);
    expect(initial.status).toBe(200);
    const cachedJson = firstStore.data.get(RESULT_KEY);
    expect(typeof cachedJson).toBe("string");

    const hitStore = makeStore({ [RESULT_KEY]: cachedJson });
    const hit = makeDeps({ mockStore: hitStore });
    const response = await handleOptimizeRequest(optimizeRequest(), hit.deps);
    expect(response.status).toBe(200);
    expect(response.body).toEqual(initial.body);
    expect(hit.runnerCalls).toEqual([]);
    expect(hit.rateLimitCalls).toEqual([]);
    expect(hitStore.setCalls).toEqual([]);
    expect(hitStore.evalCalls).toEqual([]);
  });

  it("ignores polluted cache identity, policy and tampered delta, then overwrites", async () => {
    const validStore = makeStore();
    const valid = makeDeps({ mockStore: validStore });
    const validBody = (await handleOptimizeRequest(optimizeRequest(), valid.deps)).body;
    const pollutedVariants = [
      { ...validBody, policy: "other-policy" },
      { ...validBody, baselineId: "other12345" },
      {
        ...validBody,
        variant: { ...validBody.variant!, resolvedVersion: "9.9.9" },
      },
      {
        ...validBody,
        delta: { ...validBody.delta!, savedBytes: 99 * MB },
      },
      { ...validBody, state: "unavailable" },
    ];
    for (const polluted of pollutedVariants) {
      const mockStore = makeStore({ [RESULT_KEY]: JSON.stringify(polluted) });
      const { deps, runnerCalls } = makeDeps({ mockStore });
      const response = await handleOptimizeRequest(optimizeRequest(), deps);
      expect(response.status).toBe(200);
      expect(response.body.delta?.savedBytes).toBe(2 * MB);
      expect(runnerCalls).toHaveLength(1);
      const stored = JSON.parse(String(mockStore.data.get(RESULT_KEY))) as {
        delta: { savedBytes: number };
      };
      expect(stored.delta.savedBytes).toBe(2 * MB);
    }
  });

  it("rechecks cache after acquiring the lock", async () => {
    const data = new Map<string, unknown>();
    let getCount = 0;
    let cachedBody: string | null = null;
    const store: OptimizeStore = {
      async get(key) {
        if (key !== RESULT_KEY) return null;
        getCount += 1;
        if (getCount === 1) return null;
        return cachedBody;
      },
      async set(key, value) {
        data.set(key, value);
        if (key === LOCK_KEY) {
          const validStore = makeStore();
          const valid = makeDeps({ mockStore: validStore });
          cachedBody = JSON.stringify(
            (await handleOptimizeRequest(optimizeRequest(), valid.deps)).body
          );
        }
        return "OK";
      },
      async eval(_script, keys, args) {
        if (data.get(keys[0]) === args[0]) data.delete(keys[0]);
        return 1;
      },
    };
    const deps: OptimizationDeps = {
      async getReceiptById() {
        return makeBaseline();
      },
      async checkRateLimit() {
        throw new Error("limiter should not run on post-lock cache hit");
      },
      getStore: () => store,
      async runScript() {
        throw new Error("sandbox should not run on post-lock cache hit");
      },
      now: () => FIXED_NOW,
      randomToken: () => "post-lock-token",
    };
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(200);
    expect(response.body.state).toBe("measured");
    expect(getCount).toBe(2);
    expect(data.has(LOCK_KEY)).toBe(false);
  });

  it("returns 202 busy without a second sandbox while another run holds the lease", async () => {
    const mockStore = makeStore({ [LOCK_KEY]: "someone-else" });
    const { deps, runnerCalls, rateLimitCalls } = makeDeps({ mockStore });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(202);
    expect(response.body.state).toBe("busy");
    expect(response.headers?.["Retry-After"]).toBe("5");
    expect(runnerCalls).toEqual([]);
    expect(rateLimitCalls).toEqual([]);
    expect(mockStore.evalCalls).toEqual([]);
  });

  it("handles simultaneous requests with one sandbox and one 202 busy", async () => {
    const mockStore = makeStore();
    const started = new Deferred();
    const done = new Deferred();
    let runCalls = 0;
    const { deps } = makeDeps({
      mockStore,
      token: "concurrent-token",
      runner: async () => {
        runCalls += 1;
        started.resolve();
        await done.promise;
        return {
          exitCode: 0,
          stdout: probeStdout(),
          stderr: "",
          sandboxBootMs: 100,
          execMs: 100,
        };
      },
    });
    const firstPromise = handleOptimizeRequest(optimizeRequest(), deps);
    await started.promise;
    const second = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(second.status).toBe(202);
    expect(second.body.state).toBe("busy");
    done.resolve();
    const first = await firstPromise;
    expect(first.status).toBe(200);
    expect(runCalls).toBe(1);
    expect(mockStore.evalCalls).toHaveLength(1);
  });

  it("denies with 429 when the limiter rejects and releases the lock", async () => {
    const mockStore = makeStore();
    const { deps, runnerCalls } = makeDeps({
      mockStore,
      rateLimit: {
        allowed: false,
        limit: 6,
        remaining: 0,
        resetMs: FIXED_NOW + 42_000,
        retryAfterSeconds: 42,
      },
    });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(429);
    expect(response.body.state).toBe("limited");
    expect(response.body.retryAfterSeconds).toBe(42);
    expect(response.headers?.["Retry-After"]).toBe("42");
    expect(runnerCalls).toEqual([]);
    expect(mockStore.setCalls.some((c) => c.key === RESULT_KEY)).toBe(false);
    expect(mockStore.evalCalls).toHaveLength(1);
    expect(mockStore.data.has(LOCK_KEY)).toBe(false);
  });

  it("fails closed on limiter and storage outages", async () => {
    // Upstash Ratelimit timeout response: success:true, limit:0, reset:0.
    const limiterTimeoutStore = makeStore();
    const limiterTimeout = makeDeps({
      mockStore: limiterTimeoutStore,
      rateLimit: {
        allowed: true,
        limit: 0,
        remaining: 0,
        resetMs: 0,
        retryAfterSeconds: 1,
      },
    });
    const timeoutOut = await handleOptimizeRequest(
      optimizeRequest(),
      limiterTimeout.deps
    );
    expect(timeoutOut.status).toBe(503);
    expect(timeoutOut.body.state).toBe("unavailable");
    expect(limiterTimeout.runnerCalls).toEqual([]);
    expect(limiterTimeoutStore.data.has(LOCK_KEY)).toBe(false);
    expect(
      limiterTimeoutStore.setCalls.some((c) => c.key === RESULT_KEY)
    ).toBe(false);

    const limiterOut = makeDeps({ rateLimitError: new Error("limiter down") });
    const r1 = await handleOptimizeRequest(optimizeRequest(), limiterOut.deps);
    expect(r1.status).toBe(503);
    expect(r1.body.state).toBe("unavailable");
    expect(limiterOut.runnerCalls).toEqual([]);
    expect(limiterOut.store.data.has(LOCK_KEY)).toBe(false);

    const storeOut = makeDeps({ storeError: new Error("redis down") });
    const r2 = await handleOptimizeRequest(optimizeRequest(), storeOut.deps);
    expect(r2.status).toBe(503);
    expect(r2.body.state).toBe("unavailable");

    const writeFailStore = makeStore();
    writeFailStore.store.set = async (key, value, options) => {
      writeFailStore.setCalls.push({ key, value, options });
      if (key === RESULT_KEY) throw new Error("write down");
      writeFailStore.data.set(key, value);
      return "OK";
    };
    const writeFail = makeDeps({ mockStore: writeFailStore });
    const r3 = await handleOptimizeRequest(optimizeRequest(), writeFail.deps);
    expect(r3.status).toBe(503);
    expect(r3.body.state).toBe("unavailable");
    expect(writeFailStore.evalCalls).toHaveLength(1);
    expect(writeFailStore.data.has(LOCK_KEY)).toBe(false);
  });

  it("releases the owner-checked lock on sandbox throw and times out cleanly", async () => {
    const mockStore = makeStore();
    const { deps } = makeDeps({
      mockStore,
      token: "throw-token",
      runner: async () => {
        throw new Error("sandbox exploded with raw stderr");
      },
    });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(503);
    expect(response.body.state).toBe("unavailable");
    expect(JSON.stringify(response.body)).not.toContain("raw stderr");
    expect(mockStore.evalCalls).toHaveLength(1);
    expect(mockStore.evalCalls[0].keys).toEqual([LOCK_KEY]);
    expect(mockStore.evalCalls[0].args).toEqual(["throw-token"]);
    expect(mockStore.evalCalls[0].script).toContain('redis.call("get", KEYS[1]) == ARGV[1]');
    expect(mockStore.data.has(LOCK_KEY)).toBe(false);

    const timeoutStore = makeStore();
    const timeout = makeDeps({
      mockStore: timeoutStore,
      runner: async () => {
        const err = new Error("timeout");
        err.name = "LuxorTimeoutError";
        throw err;
      },
    });
    const timedOut = await handleOptimizeRequest(optimizeRequest(), timeout.deps);
    expect(timedOut.status).toBe(504);
    expect(timedOut.body.state).toBe("timeout");
    expect(timeoutStore.setCalls.some((c) => c.key === RESULT_KEY)).toBe(false);
    expect(timeoutStore.data.has(LOCK_KEY)).toBe(false);
  });

  it("checks exitCode before parsing probe output", async () => {
    const mockStore = makeStore();
    const { deps } = makeDeps({
      mockStore,
      runner: async () => ({
        exitCode: 1,
        // Valid JSON stdout must not become a savings claim on non-zero exit.
        stdout: probeStdout({ diskBytes: 1 }),
        stderr: "raw stderr should never surface",
        sandboxBootMs: 100,
        execMs: 100,
      }),
    });
    const response = await handleOptimizeRequest(optimizeRequest(), deps);
    expect(response.status).toBe(503);
    expect(response.body.state).toBe("unavailable");
    expect(JSON.stringify(response.body)).not.toContain("raw stderr");
    expect(mockStore.setCalls.some((c) => c.key === RESULT_KEY)).toBe(false);
    expect(mockStore.evalCalls).toHaveLength(1);
  });

  it("rejects invalid output, version mismatch and invalid disk metrics", async () => {
    const cases: Array<{ stdout: string; exitCode?: number }> = [
      { stdout: "no sentinel" },
      { stdout: probeStdout({ resolvedVersion: "9.9.9" }) },
      { stdout: probeStdout({ resolvedVersion: undefined }) },
      { stdout: probeStdout({ diskBytes: 0 }) },
      { stdout: probeStdout({ diskBytes: -5 }) },
      { stdout: probeStdout({ diskBytes: 2.5 }) },
      { stdout: probeStdout({ diskBytes: "1024" }) },
      { stdout: probeStdout({ diskBytes: undefined }) },
      { stdout: probeStdout({ diskBytes: 2 * 1024 * 1024 * 1024 * 1024 }) },
      { stdout: probeStdout({ depCount: -1 }) },
      { stdout: probeStdout({ depCount: undefined }) },
      { stdout: probeStdout({ installMs: -1 }) },
      { stdout: probeStdout({ installMs: undefined }) },
      { stdout: probeStdout({ importMs: -5 }) },
      { stdout: probeStdout({ importMs: 1.5 }) },
      { stdout: probeStdout({ importMs: undefined }) },
      { stdout: probeStdout({ installHooks: undefined }) },
      { stdout: probeStdout({ installHooks: {} }) },
    ];
    for (const item of cases) {
      const mockStore = makeStore();
      const { deps } = makeDeps({
        mockStore,
        runner: async () => ({
          exitCode: item.exitCode ?? 0,
          stdout: item.stdout,
          stderr: "",
          sandboxBootMs: 100,
          execMs: 100,
        }),
      });
      const response = await handleOptimizeRequest(optimizeRequest(), deps);
      expect(response.status).toBe(503);
      expect(response.body.state).toBe("unavailable");
      expect(mockStore.setCalls.some((c) => c.key === RESULT_KEY)).toBe(false);
    }
  });
});

describe("import checks, command gating and observations", () => {
  async function runWith(
    output: Record<string, unknown>,
    baselineOverrides: Partial<Receipt> = {}
  ) {
    const mockStore = makeStore();
    const { deps } = makeDeps({
      mockStore,
      receipt: makeBaseline(baselineOverrides),
      runner: async () => ({
        exitCode: 0,
        stdout: probeStdout(output),
        stderr: "",
        sandboxBootMs: 100,
        execMs: 500,
      }),
    });
    return handleOptimizeRequest(optimizeRequest(), deps);
  }

  it("treats 0 import times as loaded and offers the command for a reviewed optimization version", async () => {
    const response = await runWith(
      { importMs: 0, resolvedVersion: "8.23.1" },
      {
        importMs: 0,
        pkg: "pg",
        requestedSpec: "pg",
        resolvedVersion: "8.23.1",
      }
    );
    expect(response.body.importCheck).toEqual({
      baselineLoaded: true,
      variantLoaded: true,
      regression: false,
      verified: true,
    });
    expect(response.body.reviewedOptimization).toMatchObject({
      packageReviewed: true,
      versionReviewed: true,
      eligible: true,
    });
    expect(response.body.command).toBe(
      "npm install --omit=optional -- pg@8.23.1"
    );
  });

  it("marks regression when baseline loads but the variant import is null", async () => {
    const response = await runWith({ importMs: null }, { importMs: 40 });
    expect(response.body.importCheck).toEqual({
      baselineLoaded: true,
      variantLoaded: null,
      regression: true,
      verified: false,
    });
    expect(response.body.command).toBeUndefined();
  });

  it("marks unverified when baseline import is unknown or both are unknown", async () => {
    const unknownBaseline = await runWith({ importMs: 15 }, { importMs: null });
    expect(unknownBaseline.body.importCheck).toEqual({
      baselineLoaded: null,
      variantLoaded: true,
      regression: false,
      verified: false,
    });
    expect(unknownBaseline.body.command).toBeUndefined();

    const bothUnknown = await runWith(
      { importMs: null, resolvedVersion: VALID_VERSION },
      { importMs: null, pkg: "@playwright/mcp", requestedSpec: "@playwright/mcp", resolvedVersion: VALID_VERSION }
    );
    expect(bothUnknown.body.importCheck).toEqual({
      baselineLoaded: null,
      variantLoaded: null,
      regression: false,
      verified: false,
    });
    expect(bothUnknown.body.command).toBeUndefined();
  });

  it("reports unchanged, negative savings and no command", async () => {
    const unchanged = await runWith({ diskBytes: 4 * MB });
    expect(unchanged.status).toBe(200);
    expect(unchanged.body.delta?.savedBytes).toBe(0);
    expect(unchanged.body.command).toBeUndefined();

    const larger = await runWith({ diskBytes: 5 * MB });
    expect(larger.status).toBe(200);
    expect(larger.body.state).toBe("measured");
    expect(larger.body.delta?.savedBytes).toBe(-1 * MB);
    expect(larger.body.delta?.savedPct).toBe(-25);
    expect(larger.body.importCheck?.verified).toBe(true);
    expect(larger.body.command).toBeUndefined();
  });

  it("withholds the command for unreviewed packages even with verified savings", async () => {
    const response = await runWith(
      {},
      { pkg: "express", requestedSpec: "express", resolvedVersion: VALID_VERSION }
    );
    expect(response.status).toBe(200);
    expect(response.body.delta?.savedBytes).toBe(2 * MB);
    expect(response.body.importCheck?.verified).toBe(true);
    expect(response.body.command).toBeUndefined();
  });

  it("withholds the command for unknown scoped CLI/MCP packages", async () => {
    const response = await runWith(
      { importMs: null },
      {
        pkg: "@modelcontextprotocol/server-filesystem",
        requestedSpec: "@modelcontextprotocol/server-filesystem",
        resolvedVersion: VALID_VERSION,
        importMs: null,
      }
    );
    expect(response.status).toBe(200);
    expect(response.body.delta?.savedBytes).toBe(2 * MB);
    expect(response.body.importCheck?.verified).toBe(false);
    expect(response.body.command).toBeUndefined();
  });
});
