import { afterEach, describe, expect, it } from "vitest";
import { GET as routeGET, POST as routePOST } from "@/app/api/runtime/route";
import { LuxorTimeoutError, type RunProbeOptions } from "@/lib/luxor";
import { BYTES_PER_MB } from "@/lib/decision";
import {
  handleRuntimeGet,
  handleRuntimePost,
  type RuntimeDeps,
  type RuntimeStore,
} from "@/lib/runtime.server";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const RECEIPT_ID = "rtReceipt01";
const pkg = "@modelcontextprotocol/server-filesystem";
const version = "2.5.0";

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  const packageName = overrides.pkg ?? pkg;
  const resolvedVersion = overrides.resolvedVersion ?? version;
  return {
    id: RECEIPT_ID,
    ecosystem: "npm",
    pkg: packageName,
    requestedSpec: packageName,
    resolvedVersion,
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
  const setCalls: Array<{
    key: string;
    options: { ex: number; nx?: boolean };
  }> = [];
  const evalCalls: string[][] = [];
  const store: RuntimeStore = {
    async get(key) {
      getCalls.push(key);
      return data.has(key) ? data.get(key) : null;
    },
    async set(key, value, options) {
      setCalls.push({ key, options });
      if (options.nx && data.has(key)) return null;
      data.set(key, value);
      return "OK";
    },
    async eval(_script, keys, args) {
      evalCalls.push([keys[0], args[0]]);
      if (data.get(keys[0]) === args[0]) {
        data.delete(keys[0]);
        return 1;
      }
      return 0;
    },
  };
  return { store, data, getCalls, setCalls, evalCalls };
}

function makeTool(overrides: Record<string, unknown> = {}) {
  return {
    name: "read_file",
    descriptionLength: 24,
    descriptionTruncated: false,
    inputSchemaBytes: 54,
    serializedBytes: 120,
    schemaDepth: 3,
    schemaTruncated: false,
    ...overrides,
  };
}

function makeGuestPayload(
  overrides: {
    resolvedVersion?: string;
    filesystem?: Record<string, unknown>;
    network?: Record<string, unknown>;
    mcp?: Record<string, unknown>;
  } = {}
) {
  return {
    resolvedVersion: overrides.resolvedVersion ?? version,
    filesystem: {
      postInstallApparentBytes: 1000,
      postStartupApparentBytes: 1300,
      additionalRetainedApparentBytes: 999,
      postInstallAllocatedBytes: null,
      postStartupAllocatedBytes: null,
      additionalRetainedAllocatedBytes: null,
      allocationMethod: null,
      nodeModules: {
        apparentBeforeBytes: 700,
        apparentAfterBytes: 900,
        deltaBytes: 200,
      },
      homeDirectory: {
        apparentBeforeBytes: 200,
        apparentAfterBytes: 300,
        deltaBytes: 100,
      },
      workspace: {
        apparentBeforeBytes: 100,
        apparentAfterBytes: 100,
        deltaBytes: 0,
      },
      homeCacheDirectories: [
        { name: ".cache", apparentBeforeBytes: 0, apparentAfterBytes: 100, deltaBytes: 100 },
      ],
      filesCreated: 2,
      filesRemoved: 0,
      filesChanged: 1,
      createdPaths: ["home/.cache/a.bin", "workspace/b.txt"],
      removedPaths: [],
      notes: ["fixture note"],
      ...(overrides.filesystem ?? {}),
    },
    network:
      overrides.network !== undefined
        ? overrides.network
        : {
            available: false,
            method: "none",
            observedOutboundDestinations: [],
            dnsQueries: [],
            dnsQueryAttempts: null,
            connectionAttempts: null,
            successfulTcpConnections: null,
            networkTransferBytes: null,
            notes: ["observer unavailable"],
          },
    mcp: {
      attempted: true,
      status: "complete",
      serverInfo: { name: "filesystem-mcp", version: "1.0.0", title: null },
      negotiatedProtocolVersion: "2025-06-18",
      protocolSupported: true,
      tools: [makeTool()],
      toolsListCaptured: true,
      complete: true,
      truncated: false,
      paginationRequests: 1,
      nextCursorPresent: false,
      serverRequestsObserved: 0,
      stdoutNonJsonLines: 0,
      malformedJsonRpcMessages: 0,
      invalidToolsSkipped: 0,
      error: null,
      notes: [],
      startupMs: 180,
      initializationMs: 45,
      ...(overrides.mcp ?? {}),
    },
  };
}

function payloadResult(payload: unknown, exitCode = 0) {
  return {
    exitCode,
    stdout: `__BOOTTAX_RUNTIME_JSON__:${JSON.stringify(payload)}\n`,
    stderr: "",
    sandboxBootMs: 300,
    execMs: 3000,
  };
}

function makeDeps(options: {
  receipt?: Receipt | null;
  store?: ReturnType<typeof makeStore>;
  runner?: RuntimeDeps["runScript"];
  rateLimit?: RuntimeDeps["checkRateLimit"];
  receiptError?: Error;
} = {}) {
  const store = options.store ?? makeStore();
  const receiptCalls: string[] = [];
  const rateLimitCalls: string[] = [];
  const runnerCalls: RunProbeOptions[] = [];
  let lockSetCount = 0;
  const wrappedStore: RuntimeStore = {
    get(key) {
      return store.store.get(key);
    },
    set(key, value, opts) {
      if (key.startsWith("runtimelock:")) lockSetCount += 1;
      return store.store.set(key, value, opts);
    },
    eval(script, keys, args) {
      return store.store.eval(script, keys, args);
    },
  };
  const deps: RuntimeDeps = {
    async getReceiptById(id) {
      receiptCalls.push(id);
      if (options.receiptError) throw options.receiptError;
      if (id !== RECEIPT_ID) return null;
      return options.receipt !== undefined ? options.receipt : makeReceipt();
    },
    async checkRateLimit(ip) {
      rateLimitCalls.push(ip);
      if (options.rateLimit) return options.rateLimit(ip);
      return {
        allowed: true,
        limit: 6,
        remaining: 5,
        resetMs: NOW + 60_000,
        retryAfterSeconds: 60,
      };
    },
    getStore() {
      return wrappedStore;
    },
    async runScript(runOptions) {
      runnerCalls.push(runOptions);
      if (options.runner) return options.runner(runOptions);
      return payloadResult(makeGuestPayload());
    },
    now: () => NOW,
    randomToken: () => "rt-token",
  };
  return {
    deps,
    store,
    receiptCalls,
    rateLimitCalls,
    runnerCalls,
    getLockSetCount: () => lockSetCount,
  };
}

function postRequest(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://boottax.example/api/runtime", {
    method: "POST",
    headers: {
      Origin: "https://boottax.example",
      "Content-Type": "application/json",
      "x-forwarded-for": "203.0.113.10",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function getParams(id = RECEIPT_ID) {
  return new URLSearchParams(`receiptId=${encodeURIComponent(id)}`);
}

const originalRuntimeFlag = process.env.ENABLE_RUNTIME_TAX;
afterEach(() => {
  if (originalRuntimeFlag === undefined) {
    delete process.env.ENABLE_RUNTIME_TAX;
  } else {
    process.env.ENABLE_RUNTIME_TAX = originalRuntimeFlag;
  }
});

describe("runtime route flag and request security", () => {
  it("returns 404 disabled for both GET and POST when ENABLE_RUNTIME_TAX is not true", async () => {
    delete process.env.ENABLE_RUNTIME_TAX;
    const getResponse = await routeGET(
      new Request(
        `https://boottax.example/api/runtime?receiptId=${RECEIPT_ID}`
      )
    );
    expect(getResponse.status).toBe(404);
    expect(await getResponse.json()).toMatchObject({ state: "disabled" });
    expect(getResponse.headers.get("cache-control")).toBe("no-store");

    const postResponse = await routePOST(postRequest({ receiptId: RECEIPT_ID }));
    expect(postResponse.status).toBe(404);
    expect(await postResponse.json()).toMatchObject({ state: "disabled" });
    expect(postResponse.headers.get("cache-control")).toBe("no-store");
  });

  it("enforces same-origin browser requests and strict JSON body without touching storage or VM", async () => {
    const { deps, store, runnerCalls, receiptCalls } = makeDeps();
    const crossOrigin = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }, { Origin: "https://evil.example" }),
      deps
    );
    expect(crossOrigin.status).toBe(400);
    expect(crossOrigin.body.state).toBe("invalid");
    expect(receiptCalls).toEqual([]);
    expect(runnerCalls).toEqual([]);
    expect(store.setCalls).toEqual([]);

    const invalidBodies: Array<Request> = [
      postRequest({ receiptId: RECEIPT_ID, extra: true }),
      postRequest({ receiptId: "short" }),
      postRequest({ receiptId: RECEIPT_ID }, { "Content-Type": "text/plain" }),
      postRequest("not-json"),
      postRequest({ receiptId: RECEIPT_ID }, { "Content-Length": "5000" }),
    ];
    for (const request of invalidBodies) {
      const out = await handleRuntimePost(request, deps);
      expect(out.status).toBe(400);
      expect(out.body.state).toBe("invalid");
    }
    expect(receiptCalls).toEqual([]);
    expect(runnerCalls).toEqual([]);
  });

  it("checks local Host and Origin pairs consistently", async () => {
    const { deps, runnerCalls } = makeDeps();
    const mismatch = await handleRuntimePost(
      new Request("http://localhost:3000/api/runtime", {
        method: "POST",
        headers: {
          Host: "127.0.0.1:3000",
          Origin: "http://localhost:3000",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ receiptId: RECEIPT_ID }),
      }),
      deps
    );
    expect(mismatch.status).toBe(400);
    expect(runnerCalls).toEqual([]);
  });

  it("validates GET query parameters strictly", async () => {
    const { deps, receiptCalls } = makeDeps();
    const extra = await handleRuntimeGet(
      new URLSearchParams(`receiptId=${RECEIPT_ID}&foo=1`),
      deps
    );
    expect(extra.status).toBe(400);
    expect(extra.body.state).toBe("invalid");
    const duplicate = await handleRuntimeGet(
      new URLSearchParams(`receiptId=${RECEIPT_ID}&receiptId=${RECEIPT_ID}`),
      deps
    );
    expect(duplicate.status).toBe(400);
    const invalidId = await handleRuntimeGet(
      new URLSearchParams("receiptId=bad"),
      deps
    );
    expect(invalidId.status).toBe(400);
    expect(receiptCalls).toEqual([]);
  });
});

describe("runtime eligibility and states", () => {
  it("returns eligible on read-only GET without acquiring locks, rate limits or VMs", async () => {
    const { deps, store, runnerCalls, rateLimitCalls } = makeDeps();
    const out = await handleRuntimeGet(getParams(), deps);
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("eligible");
    expect(out.body.experiment).toMatchObject({
      packageName: pkg,
      resolvedVersion: version,
      strategy: "npm-install-then-stdio-mcp",
      entrypointBin: "mcp-server-filesystem",
      fixedArgs: [],
      requiresSandboxDirectoryArg: true,
    });
    expect(out.body.limitations?.join(" ")).toMatch(/do not prove a package is safe/i);
    expect(runnerCalls).toEqual([]);
    expect(rateLimitCalls).toEqual([]);
    expect(store.setCalls).toEqual([]);
    expect(store.getCalls).toEqual([`runtime:v1:${RECEIPT_ID}`]);
  });

  it("reports unsupported packages, partial receipts, expired baselines and invalid versions without VM work", async () => {
    const cases: Array<{ receipt: Receipt; reason: string; state: string; postStatus: number }> = [
      {
        receipt: makeReceipt({ pkg: "zod", requestedSpec: "zod" }),
        reason: "unreviewed-runtime-package",
        state: "unsupported",
        postStatus: 409,
      },
      {
        receipt: makeReceipt({ status: "TIMED_OUT_HEAVY" }),
        reason: "partial-receipt",
        state: "unsupported",
        postStatus: 409,
      },
      {
        receipt: makeReceipt({
          createdAt: new Date(NOW - 25 * 60 * 60 * 1000).toISOString(),
        }),
        reason: "expired-baseline",
        state: "unsupported",
        postStatus: 409,
      },
      {
        receipt: makeReceipt({ resolvedVersion: "latest" }),
        reason: "invalid-version",
        state: "unsupported",
        postStatus: 409,
      },
      {
        receipt: makeReceipt({ ecosystem: "pypi" }),
        reason: "unsupported-ecosystem",
        state: "unsupported",
        postStatus: 409,
      },
    ];
    for (const item of cases) {
      const { deps, runnerCalls, rateLimitCalls, store } = makeDeps({
        receipt: item.receipt,
      });
      const getOut = await handleRuntimeGet(getParams(), deps);
      expect(getOut.status).toBe(200);
      expect(getOut.body.state).toBe(item.state);
      expect(getOut.body.reason).toBe(item.reason);

      const postOut = await handleRuntimePost(
        postRequest({ receiptId: RECEIPT_ID }),
        deps
      );
      expect(postOut.status).toBe(item.postStatus);
      expect(postOut.body.state).toBe(item.state);
      expect(postOut.body.reason).toBe(item.reason);
      expect(runnerCalls).toEqual([]);
      expect(rateLimitCalls).toEqual([]);
      expect(store.setCalls).toEqual([]);
    }
  });

  it("returns invalid for missing receipts and unavailable for storage outages", async () => {
    const missing = makeDeps({ receipt: null });
    const missingGet = await handleRuntimeGet(getParams(), missing.deps);
    expect(missingGet.status).toBe(404);
    expect(missingGet.body.state).toBe("invalid");
    const missingPost = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      missing.deps
    );
    expect(missingPost.status).toBe(404);
    expect(missingPost.body.state).toBe("invalid");

    const outage = makeDeps({ receiptError: new Error("storage down") });
    const outageGet = await handleRuntimeGet(getParams(), outage.deps);
    expect(outageGet.status).toBe(503);
    expect(outageGet.body.state).toBe("unavailable");
  });
});

describe("runtime measurement, cache, singleflight and limits", () => {
  it("runs one isolated measurement, recomputes deltas/context and stores only runtime keys", async () => {
    const { deps, store, runnerCalls, rateLimitCalls, getLockSetCount } = makeDeps({
      runner: async () =>
        payloadResult(
          makeGuestPayload({
            filesystem: {
              postStartupAllocatedBytes: 2048,
              postInstallAllocatedBytes: 1024,
              additionalRetainedAllocatedBytes: 9999,
            },
            network: {
              available: true,
              method: "strace-connect-sendto",
              observedOutboundDestinations: ["203.0.113.9:443"],
              dnsQueries: [],
              dnsQueryAttempts: 1,
              connectionAttempts: 1,
              successfulTcpConnections: 1,
              networkTransferBytes: 123456,
              notes: ["trace note"],
            },
          })
        ),
    });
    const out = await handleRuntimePost(postRequest({ receiptId: RECEIPT_ID }), deps);
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("complete");
    expect(out.body.cached).toBe(false);
    expect(out.body.report?.status).toBe("complete");
    expect(out.body.report?.filesystem.additionalRetainedApparentBytes).toBe(300);
    expect(out.body.report?.filesystem.additionalRetainedAllocatedBytes).toBe(1024);
    expect(out.body.report?.filesystem.allocationMethod).toBe("stat-blocks-512");
    expect(out.body.report?.network.networkTransferBytes).toBeNull();
    expect(out.body.report?.network.connectionAttempts).toBe(1);
    expect(out.body.report?.context?.toolCount).toBe(1);
    expect(out.body.report?.context?.totalSchemaBytes).toBe(120);
    expect(out.body.report?.context?.estimatedTokens).toBe(30);
    expect(out.body.report?.context?.tools[0].name).toBe("read_file");

    expect(runnerCalls).toHaveLength(1);
    expect(runnerCalls[0]).toMatchObject({
      guestTimeoutSec: 32,
      hostTimeoutMs: 36_000,
      bootTimeoutMs: 12_000,
      namePrefix: "bt-runtime",
    });
    const script = runnerCalls[0].script;
    expect(script).toContain(`SPEC='${pkg}@${version}'`);
    expect(script).toContain("BIN_NAME='mcp-server-filesystem'");
    expect(script).toContain("REQUIRES_DIR='1'");
    expect(rateLimitCalls).toEqual(["203.0.113.10"]);
    expect(getLockSetCount()).toBe(1);
    expect(store.setCalls.some((call) => call.options.nx === true && call.key.startsWith("runtimelock:"))).toBe(true);
    const resultSets = store.setCalls.filter((call) => call.key.startsWith("runtime:v1:"));
    expect(resultSets).toHaveLength(1);
    expect(resultSets[0].options.ex).toBeGreaterThan(0);
    expect(resultSets[0].options.ex).toBeLessThanOrEqual(22 * 3600);
    expect(store.data.has(`runtime:v1:${RECEIPT_ID}`)).toBe(true);
    expect(store.data.has(`runtimelock:v1:${RECEIPT_ID}`)).toBe(false);
    expect(store.data.has(`receipt:${RECEIPT_ID}`)).toBe(false);
    expect([...store.data.keys()].some((key) => key.startsWith("cache:"))).toBe(false);
    // Stored value is serialized bounded JSON findings only.
    const stored = String(store.data.get(`runtime:v1:${RECEIPT_ID}`));
    expect(JSON.parse(stored).kind).toBe("boottax-runtime-report");
    expect(stored.length).toBeLessThan(100_000);
  });

  it("serves cache hits on GET and POST without another VM, rate limit or lock", async () => {
    const first = makeDeps();
    const firstOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      first.deps
    );
    expect(firstOut.status).toBe(200);
    const storedValue = first.store.data.get(`runtime:v1:${RECEIPT_ID}`);

    const secondStore = makeStore({
      [`runtime:v1:${RECEIPT_ID}`]: storedValue,
    });
    const second = makeDeps({ store: secondStore });
    const getOut = await handleRuntimeGet(getParams(), second.deps);
    expect(getOut.status).toBe(200);
    expect(getOut.body.state).toBe("complete");
    expect(getOut.body.cached).toBe(true);
    expect(getOut.body.report?.cached).toBe(true);
    expect(second.runnerCalls).toEqual([]);
    expect(second.rateLimitCalls).toEqual([]);
    expect(secondStore.setCalls).toEqual([]);

    const postOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      second.deps
    );
    expect(postOut.status).toBe(200);
    expect(postOut.body.cached).toBe(true);
    expect(second.runnerCalls).toEqual([]);
    expect(second.rateLimitCalls).toEqual([]);
    expect(secondStore.setCalls).toEqual([]);
  });

  it("treats malformed or contradictory cached findings as a cache miss", async () => {
    const baseFirst = makeDeps();
    const baseOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      baseFirst.deps
    );
    expect(baseOut.status).toBe(200);
    const validStored = JSON.parse(
      String(baseFirst.store.data.get(`runtime:v1:${RECEIPT_ID}`))
    ) as Record<string, unknown>;
    const mcp = validStored.mcp as Record<string, unknown>;
    const variants: Array<Record<string, unknown>> = [
      { ...validStored, mcp: { ...mcp, tools: undefined } },
      { ...validStored, mcp: { ...mcp, tools: "not-an-array" } },
      { ...validStored, mcp: { ...mcp, truncated: true } },
      { ...validStored, mcp: { ...mcp, negotiatedProtocolVersion: null } },
      { ...validStored, mcp: { ...mcp, toolsListCaptured: false } },
    ];
    for (const variant of variants) {
      const store = makeStore({
        [`runtime:v1:${RECEIPT_ID}`]: JSON.stringify(variant),
      });
      const { deps, runnerCalls } = makeDeps({ store });
      const getOut = await handleRuntimeGet(getParams(), deps);
      expect(getOut.body.state).toBe("eligible");
      expect(getOut.body.report).toBeUndefined();
      expect(runnerCalls).toEqual([]);
      const postOut = await handleRuntimePost(
        postRequest({ receiptId: RECEIPT_ID }),
        deps
      );
      expect(postOut.status).toBe(200);
      expect(runnerCalls).toHaveLength(1);
    }

    const plainStore = makeStore({
      [`runtime:v1:${RECEIPT_ID}`]: "not-json",
    });
    const plain = makeDeps({ store: plainStore });
    const getOut = await handleRuntimeGet(getParams(), plain.deps);
    expect(getOut.body.state).toBe("eligible");
  });

  it("returns measuring on singleflight contention without starting a second VM", async () => {
    const store = makeStore({ [`runtimelock:v1:${RECEIPT_ID}`]: "other-token" });
    const { deps, runnerCalls, rateLimitCalls } = makeDeps({ store });
    const out = await handleRuntimePost(postRequest({ receiptId: RECEIPT_ID }), deps);
    expect(out.status).toBe(202);
    expect(out.body.state).toBe("measuring");
    expect(out.body.retryAfterSeconds).toBe(5);
    expect(out.headers?.["Retry-After"]).toBe("5");
    expect(runnerCalls).toEqual([]);
    expect(rateLimitCalls).toEqual([]);
    expect(store.data.get(`runtimelock:v1:${RECEIPT_ID}`)).toBe("other-token");

    // Status checks stay read-only after contention; no second VM is started.
    store.data.delete(`runtimelock:v1:${RECEIPT_ID}`);
    const statusOut = await handleRuntimeGet(getParams(), deps);
    expect(statusOut.body.state).toBe("eligible");
    expect(runnerCalls).toEqual([]);
    expect(rateLimitCalls).toEqual([]);
  });

  it("enforces the dedicated rate limit and limiter outages before any VM run", async () => {
    const limited = makeDeps({
      rateLimit: async () => ({
        allowed: false,
        limit: 6,
        remaining: 0,
        resetMs: NOW + 30_000,
        retryAfterSeconds: 30,
      }),
    });
    const limitedOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      limited.deps
    );
    expect(limitedOut.status).toBe(429);
    expect(limitedOut.body.state).toBe("unavailable");
    expect(limitedOut.body.reason).toBe("rate-limited");
    expect(limitedOut.headers?.["Retry-After"]).toBe("30");
    expect(limited.runnerCalls).toEqual([]);
    expect(limited.store.data.has(`runtimelock:v1:${RECEIPT_ID}`)).toBe(false);

    const outage = makeDeps({
      rateLimit: async () => ({
        allowed: true,
        limit: 0,
        remaining: 0,
        resetMs: 0,
        retryAfterSeconds: 1,
      }),
    });
    const outageOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      outage.deps
    );
    expect(outageOut.status).toBe(503);
    expect(outageOut.body.state).toBe("unavailable");
    expect(outageOut.body.reason).toBe("rate-limiter-unavailable");
    expect(outage.runnerCalls).toEqual([]);
  });

  it("bounds cache TTL to remaining baseline freshness", async () => {
    const receipt = makeReceipt({
      createdAt: new Date(NOW - (24 * 60 * 60 * 1000 - 90_000)).toISOString(),
    });
    const { deps, store } = makeDeps({ receipt });
    const out = await handleRuntimePost(postRequest({ receiptId: RECEIPT_ID }), deps);
    expect(out.status).toBe(200);
    const resultSet = store.setCalls.find((call) => call.key.startsWith("runtime:v1:"));
    expect(resultSet).toBeDefined();
    expect(resultSet!.options.ex).toBeGreaterThan(0);
    expect(resultSet!.options.ex).toBeLessThanOrEqual(90);
  });
});

describe("runtime failures, partial results and output validation", () => {
  it("maps timeout, invalid output, install failure and not-found truthfully without storing a report", async () => {
    const timeout = makeDeps({
      runner: async () => {
        throw new LuxorTimeoutError("timeout", 1000);
      },
    });
    const timeoutOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      timeout.deps
    );
    expect(timeoutOut.status).toBe(504);
    expect(timeoutOut.body.state).toBe("timeout");
    expect(timeout.store.data.has(`runtime:v1:${RECEIPT_ID}`)).toBe(false);

    const exitTimeout = makeDeps({
      runner: async () => ({
        exitCode: 124,
        stdout: "",
        stderr: "",
        sandboxBootMs: 1,
        execMs: 1,
      }),
    });
    const exitTimeoutOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      exitTimeout.deps
    );
    expect(exitTimeoutOut.status).toBe(504);
    expect(exitTimeoutOut.body.state).toBe("timeout");

    const invalid = makeDeps({
      runner: async () => ({
        exitCode: 0,
        stdout: "not a sentinel\n",
        stderr: "",
        sandboxBootMs: 1,
        execMs: 1,
      }),
    });
    const invalidOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      invalid.deps
    );
    expect(invalidOut.status).toBe(502);
    expect(invalidOut.body.state).toBe("invalid");
    expect(invalid.store.data.has(`runtime:v1:${RECEIPT_ID}`)).toBe(false);

    const wrongVersion = makeDeps({
      runner: async () =>
        payloadResult(makeGuestPayload({ resolvedVersion: "9.9.9" })),
    });
    const wrongVersionOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      wrongVersion.deps
    );
    expect(wrongVersionOut.status).toBe(502);
    expect(wrongVersionOut.body.state).toBe("invalid");

    const installFailed = makeDeps({
      runner: async () => ({
        exitCode: 3,
        stdout: "__BOOTTAX_RUNTIME_ERR__:INSTALL_FAILED\n",
        stderr: "",
        sandboxBootMs: 1,
        execMs: 1,
      }),
    });
    const installFailedOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      installFailed.deps
    );
    expect(installFailedOut.status).toBe(502);
    expect(installFailedOut.body.state).toBe("error");
    expect(installFailedOut.body.reason).toBe("install-failed");

    const notFound = makeDeps({
      runner: async () => ({
        exitCode: 2,
        stdout: "__BOOTTAX_RUNTIME_ERR__:NOT_FOUND\n",
        stderr: "",
        sandboxBootMs: 1,
        execMs: 1,
      }),
    });
    const notFoundOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      notFound.deps
    );
    expect(notFoundOut.status).toBe(409);
    expect(notFoundOut.body.state).toBe("unsupported");
    expect(notFoundOut.body.reason).toBe("package-not-found");
  });

  it("stores partial startup failures with null context and startup diagnostics", async () => {
    const { deps, store } = makeDeps({
      runner: async () =>
        payloadResult(
          makeGuestPayload({
            filesystem: {
              postStartupApparentBytes: 1000,
              additionalRetainedApparentBytes: 0,
            },
            mcp: {
              status: "error",
              complete: false,
              toolsListCaptured: false,
              tools: [],
              error: "entrypointUnavailable",
              startupMs: null,
              initializationMs: null,
            },
          })
        ),
    });
    const out = await handleRuntimePost(postRequest({ receiptId: RECEIPT_ID }), deps);
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("partial");
    expect(out.body.report?.status).toBe("partial");
    expect(out.body.report?.context).toBeNull();
    expect(out.body.report?.reason).toBe("entrypointUnavailable");
    expect(out.body.report?.mcp.error).toBe("entrypointUnavailable");
    expect(store.data.has(`runtime:v1:${RECEIPT_ID}`)).toBe(true);

    const cachedStore = makeStore({
      [`runtime:v1:${RECEIPT_ID}`]: store.data.get(`runtime:v1:${RECEIPT_ID}`),
    });
    const cached = makeDeps({ store: cachedStore });
    const getOut = await handleRuntimeGet(getParams(), cached.deps);
    expect(getOut.body.state).toBe("partial");
    expect(getOut.body.cached).toBe(true);
    expect(getOut.body.report?.context).toBeNull();
  });

  it("sanitizes untrusted strings and skips malformed tools instead of trusting output", async () => {
    const { deps } = makeDeps({
      runner: async () =>
        payloadResult(
          makeGuestPayload({
            network: undefined,
            mcp: {
              serverInfo: {
                name: "bad\u0000name\u0007",
                version: "<b>1</b>",
                title: "x".repeat(500),
              },
              serverSupportedProtocolVersions: [
                "2026-07-28",
                "bad",
                "2025-06-18",
                "2025-06-18",
                "1999-01-01",
                42,
                "2026-07-29",
                "2026-07-30",
              ],
              tools: [
                makeTool({ name: "bad\u0001tool" }),
                makeTool({ name: "good_tool", serializedBytes: 40 }),
                makeTool({ name: "", serializedBytes: 10 }),
              ],
              invalidToolsSkipped: 0,
            },
          })
        ),
    });
    const out = await handleRuntimePost(postRequest({ receiptId: RECEIPT_ID }), deps);
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("partial");
    expect(out.body.report?.mcp.tools.map((tool) => tool.name)).toEqual(["good_tool"]);
    expect(out.body.report?.mcp.invalidToolsSkipped).toBeGreaterThanOrEqual(2);
    expect(out.body.report?.mcp.serverInfo.name).toBe("bad name");
    expect(out.body.report?.mcp.serverInfo.title?.length).toBeLessThanOrEqual(200);
    expect(out.body.report?.mcp.serverSupportedProtocolVersions).toEqual([
      "2026-07-28",
      "2025-06-18",
      "1999-01-01",
      "2026-07-29",
      "2026-07-30",
    ]);
    expect(out.body.report?.network.available).toBe(false);
    expect(out.body.report?.network.connectionAttempts).toBeNull();
  });

  it("preserves negative disk deltas when startup removes more than it adds", async () => {
    const { deps } = makeDeps({
      runner: async () =>
        payloadResult(
          makeGuestPayload({
            filesystem: {
              postInstallApparentBytes: 5000,
              postStartupApparentBytes: 1000,
              additionalRetainedApparentBytes: 123,
              nodeModules: {
                apparentBeforeBytes: 4000,
                apparentAfterBytes: 1000,
                deltaBytes: 999,
              },
            },
          })
        ),
    });
    const out = await handleRuntimePost(postRequest({ receiptId: RECEIPT_ID }), deps);
    expect(out.status).toBe(200);
    expect(out.body.report?.filesystem.additionalRetainedApparentBytes).toBe(-4000);
    expect(out.body.report?.filesystem.nodeModules.deltaBytes).toBe(-3000);
  });

  it("keeps original receipt untouched and maps storage failures to unavailable", async () => {
    const failingHarness = makeStore();
    failingHarness.store.get = async () => {
      throw new Error("down");
    };
    failingHarness.store.set = async () => {
      throw new Error("down");
    };
    failingHarness.store.eval = async () => {
      throw new Error("down");
    };
    const storeFailure = makeDeps({ store: failingHarness });
    const getOut = await handleRuntimeGet(getParams(), storeFailure.deps);
    expect(getOut.status).toBe(503);
    expect(getOut.body.state).toBe("unavailable");
    const postOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      storeFailure.deps
    );
    expect(postOut.status).toBe(503);
    expect(postOut.body.state).toBe("unavailable");

    const setFailure = makeDeps({
      runner: async () => payloadResult(makeGuestPayload()),
    });
    const failingStore: RuntimeStore = {
      async get() {
        return null;
      },
      async set(key) {
        if (key.startsWith("runtimelock:")) return "OK";
        throw new Error("cannot store");
      },
      async eval() {
        return 1;
      },
    };
    setFailure.deps.getStore = () => failingStore;
    const setOut = await handleRuntimePost(
      postRequest({ receiptId: RECEIPT_ID }),
      setFailure.deps
    );
    expect(setOut.status).toBe(503);
    expect(setOut.body.state).toBe("unavailable");
    expect(setFailure.runnerCalls).toHaveLength(1);
  });
});
