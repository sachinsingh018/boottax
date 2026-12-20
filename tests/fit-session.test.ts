import { describe, expect, it } from "vitest";
import { getAllDiscoveredAlternatives } from "@/lib/alternatives.server";
import type { CandidateProfileResponse } from "@/lib/candidate-queue";
import { matchCapabilities } from "@/lib/capabilities";
import { CAPABILITY_CATALOG } from "@/lib/capability-catalog.server";
import { BYTES_PER_MB } from "@/lib/decision";
import {
  CapabilityFitSession,
  type FitFetchFn,
  type FitQuery,
} from "@/lib/fit-session";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const FRESH = "2026-12-19T11:00:00.000Z";

function receipt(pkg: string, overrides: Partial<Receipt> = {}): Receipt {
  const id = `fit${pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8).padEnd(8, "0")}`;
  return {
    id,
    ecosystem: "npm",
    pkg,
    requestedSpec: pkg,
    resolvedVersion: "1.22.0",
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 5 * MB,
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

const baseReceipt = receipt("axios", { id: "axiosBase1" });

function links() {
  return getAllDiscoveredAlternatives("npm", "axios").map((item) => ({
    ecosystem: item.ecosystem,
    pkg: item.pkg,
    caveat: item.caveat,
    source: item.source,
  }));
}

function optionsResult() {
  return matchCapabilities({
    base: baseReceipt,
    selectedCapabilities: [],
    catalog: CAPABILITY_CATALOG,
    nowMs: NOW,
  });
}

function missingFitResult() {
  return matchCapabilities({
    base: baseReceipt,
    selectedCapabilities: ["http.json"],
    catalog: CAPABILITY_CATALOG,
    relationships: links(),
    candidateReceipts: {},
    nowMs: NOW,
  });
}

function cachedFitResult() {
  return matchCapabilities({
    base: baseReceipt,
    selectedCapabilities: ["http.json"],
    catalog: CAPABILITY_CATALOG,
    relationships: links(),
    candidateReceipts: {
      "npm:ofetch": receipt("ofetch", {
        id: "ofetchCac1",
        resolvedVersion: "1.5.1",
        diskBytes: 2 * MB,
      }),
      "npm:ky": receipt("ky", {
        id: "kyCached12",
        resolvedVersion: "2.3.0",
        diskBytes: 2 * MB,
      }),
      "npm:redaxios": receipt("redaxios", {
        id: "redCached1",
        resolvedVersion: "0.5.1",
        diskBytes: 2 * MB,
      }),
    },
    nowMs: NOW,
  });
}

function emptyPayload(state: string) {
  return {
    state,
    runtime: {},
    comparison: {
      outcome: "no-measured-candidates",
      winner: "none",
      winnerIds: [],
      originalBytes: 0,
      smallestCandidateBytes: null,
      tiedCandidateIds: [],
      savingsBytes: null,
      savingsPct: null,
      noBenefit: true,
    },
    ranked: [],
    unmeasured: [],
    shortlist: [],
    conditional: [],
    excluded: [],
    incomparable: [],
    nativeOptions: [],
    nativeExcluded: [],
    warnings: [],
    unreviewedRelationshipCount: 0,
  };
}

function measuredProfileResponse(
  pkg: string,
  version: string,
  id: string
): CandidateProfileResponse {
  return {
    status: 200,
    body: {
      ok: true,
      receipt: receipt(pkg, {
        id,
        resolvedVersion: version,
        diskBytes: 2 * MB,
      }),
    },
  };
}

class Deferred<T> {
  promise: Promise<T>;
  resolve!: (value: T) => void;
  reject!: (reason?: unknown) => void;
  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

describe("capability fit session controller", () => {
  it("loads options and never profiles on mount, toggle, clear, filters or cache-only runs", async () => {
    const fitQueries: FitQuery[] = [];
    let profileCalls = 0;
    let currentFitBody: unknown = optionsResult();
    const fetchFit: FitFetchFn = async (query) => {
      fitQueries.push(query);
      if (query.caps) {
        currentFitBody = query.measured
          ? cachedFitResult()
          : cachedFitResult();
      } else {
        currentFitBody = optionsResult();
      }
      return { ok: true, status: 200, body: currentFitBody };
    };
    const session = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit,
      profile: async () => {
        profileCalls += 1;
        throw new Error("profile must not run");
      },
      nowMs: () => NOW,
    });

    await session.start();
    expect(profileCalls).toBe(0);
    expect(fitQueries).toEqual([{ receiptId: "axiosBase1" }]);
    expect(session.getState().optionsPhase).toBe("ready");
    expect(session.getState().fitOptions?.capabilities).toHaveLength(6);

    session.toggle("http.json");
    session.toggle("http.timeout");
    expect(profileCalls).toBe(0);
    session.clear();
    expect(session.getState().selected).toEqual([]);
    expect(profileCalls).toBe(0);

    session.toggle("http.json");
    session.toggle("http.timeout");
    await session.findMatches();
    expect(profileCalls).toBe(0);
    expect(fitQueries.at(-1)).toEqual({
      receiptId: "axiosBase1",
      caps: "http.json,http.timeout",
    });
    // Cache-only fit result: every candidate was already measured, so no
    // missing jobs are offered and the queue remains idle.
    expect(session.getState().matchResult?.state).toBe("ok");
    expect(session.getState().jobSelection).toEqual([]);
    expect(session.getState().queuePhase).toBe("idle");
    await session.startQueue();
    expect(profileCalls).toBe(0);
    session.dispose();
  });

  it("never profiles for unsupported packages or malformed/unavailable responses", async () => {
    let profileCalls = 0;
    const profile = async () => {
      profileCalls += 1;
      throw new Error("must not profile");
    };
    const unsupported = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async () => ({
        ok: true,
        status: 200,
        body: emptyPayload("unsupported"),
      }),
      profile,
      nowMs: () => NOW,
    });
    await unsupported.start();
    expect(unsupported.getState().optionsPhase).toBe("unsupported");
    unsupported.toggle("http.json");
    await unsupported.findMatches();
    await unsupported.startQueue();
    expect(profileCalls).toBe(0);
    unsupported.dispose();

    const malformed = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async () => ({ ok: true, status: 200, body: { nope: true } }),
      profile,
      nowMs: () => NOW,
    });
    await malformed.start();
    expect(malformed.getState().optionsPhase).toBe("error");
    malformed.toggle("http.json");
    await malformed.findMatches();
    expect(malformed.getState().matchPhase).toBe("error");
    expect(profileCalls).toBe(0);
    malformed.dispose();

    const unavailable = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async () => ({ ok: false, status: 503, body: { state: "unavailable" } }),
      profile,
      nowMs: () => NOW,
    });
    await unavailable.start();
    expect(unavailable.getState().optionsPhase).toBe("error");
    expect(profileCalls).toBe(0);
    unavailable.dispose();
  });

  it("discards a fit response that lands after a toggle or baseline change", async () => {
    const deferred = new Deferred<{ ok: boolean; status: number; body: unknown }>();
    let fitCalls = 0;
    const session = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        fitCalls += 1;
        if (!query.caps) {
          return { ok: true, status: 200, body: optionsResult() };
        }
        return deferred.promise;
      },
      profile: async () => {
        throw new Error("must not profile");
      },
      nowMs: () => NOW,
    });
    await session.start();
    session.toggle("http.json");
    const pending = session.findMatches();
    expect(session.getState().matchPhase).toBe("loading");
    // Toggle changes selection while the first fit request is still in flight.
    session.toggle("http.timeout");
    deferred.resolve({ ok: true, status: 200, body: missingFitResult() });
    await pending;
    expect(session.getState().matchPhase).toBe("idle");
    expect(session.getState().matchResult).toBeNull();

    const deferred2 = new Deferred<{ ok: boolean; status: number; body: unknown }>();
    const baselineSession = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        if (!query.caps) {
          return query.receiptId === "axiosBase1"
            ? { ok: true, status: 200, body: optionsResult() }
            : { ok: true, status: 200, body: optionsResult() };
        }
        return deferred2.promise;
      },
      profile: async () => {
        throw new Error("must not profile");
      },
      nowMs: () => NOW,
    });
    await baselineSession.start();
    baselineSession.toggle("http.json");
    const pendingFit = baselineSession.findMatches();
    const newReceipt = receipt("ky", {
      id: "kyNewBase1",
      resolvedVersion: "2.3.0",
    });
    const baselineChange = baselineSession.setBaseline(newReceipt, false);
    deferred2.resolve({ ok: true, status: 200, body: missingFitResult() });
    await Promise.all([pendingFit, baselineChange]);
    expect(baselineSession.getState().receiptId).toBe("kyNewBase1");
    expect(baselineSession.getState().matchResult).toBeNull();
    expect(baselineSession.getState().selected).toEqual([]);
    expect(fitCalls).toBeGreaterThan(0);
    session.dispose();
    baselineSession.dispose();
  });

  it("starts zero profile calls until confirmed, then runs sequential jobs with default one and duplicate-click guard", async () => {
    const profileCalls: string[] = [];
    const deferred = new Deferred<CandidateProfileResponse>();
    let resolveFirst = false;
    const session = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        if (!query.caps) {
          return { ok: true, status: 200, body: optionsResult() };
        }
        if (query.measured) {
          return { ok: true, status: 200, body: cachedFitResult() };
        }
        return { ok: true, status: 200, body: missingFitResult() };
      },
      profile: async (job) => {
        profileCalls.push(job.pkg);
        if (job.pkg === "ky" && !resolveFirst) {
          resolveFirst = true;
          return deferred.promise;
        }
        return measuredProfileResponse(
          job.pkg,
          job.reviewedVersion ?? "1.0.0",
          `fit${job.pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8).padEnd(8, "0")}`
        );
      },
      nowMs: () => NOW,
    });
    await session.start();
    session.toggle("http.json");
    await session.findMatches();
    expect(profileCalls).toEqual([]);
    expect(session.getState().jobSelection).toHaveLength(1);
    expect(session.getState().jobSelection[0]).toBe("npm:ky");
    expect(session.getState().queuePhase).toBe("ready");

    const firstRun = session.startQueue();
    const duplicateClick = session.startQueue();
    expect(profileCalls).toEqual(["ky"]);
    deferred.resolve(
      measuredProfileResponse("ky", "2.3.0", "kyDone12345")
    );
    await Promise.all([firstRun, duplicateClick]);
    expect(profileCalls).toEqual(["ky"]);
    expect(
      session
        .getState()
        .queueResults.map((result) => [result.job.pkg, result.status])
    ).toEqual([["ky", "success"]]);
    expect(session.getState().queuePhase).toBe("done");
    expect(session.getState().measuredEntries).toEqual([
      { ecosystem: "npm", pkg: "ky", receiptId: "kyDone12345" },
    ]);
    session.dispose();
  });

  it("stops queued work without claiming an already-started VM stopped and preserves successes on later failure", async () => {
    const profileCalls: string[] = [];
    let profileStarted: (() => void) | null = null;
    const started = new Promise<void>((resolve) => {
      profileStarted = resolve;
    });
    const session = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        if (!query.caps) return { ok: true, status: 200, body: optionsResult() };
        if (query.measured) return { ok: true, status: 200, body: cachedFitResult() };
        return { ok: true, status: 200, body: missingFitResult() };
      },
      profile: async (job, signal) => {
        profileCalls.push(job.pkg);
        profileStarted?.();
        await new Promise<void>((resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return measuredProfileResponse(
          job.pkg,
          job.reviewedVersion ?? "1.0.0",
          `fit${job.pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8).padEnd(8, "0")}`
        );
      },
      nowMs: () => NOW,
    });
    await session.start();
    session.toggle("http.json");
    await session.findMatches();
    // Select ky (default) + ofetch.
    session.toggleJob("npm:ofetch");
    expect(session.getState().jobSelection).toEqual(["npm:ky", "npm:ofetch"]);
    const run = session.startQueue();
    await started;
    session.stop();
    await run;
    expect(profileCalls).toEqual(["ky"]);
    expect(
      session.getState().queueResults.map((result) => result.status)
    ).toEqual(["stopped", "stopped"]);
    expect(session.getState().queueMessage).toContain("already-started remote VM");
    session.dispose();

    // Success survives a later failure; only successful exact receipts are forwarded.
    const refreshQueries: FitQuery[] = [];
    const calls2: string[] = [];
    const session2 = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        refreshQueries.push(query);
        if (!query.caps) return { ok: true, status: 200, body: optionsResult() };
        if (query.measured) return { ok: true, status: 200, body: cachedFitResult() };
        return { ok: true, status: 200, body: missingFitResult() };
      },
      profile: async (job) => {
        calls2.push(job.pkg);
        if (job.pkg === "ofetch") {
          return {
            status: 500,
            body: { ok: false, error: { code: "INTERNAL_ERROR", message: "Install failed." } },
          };
        }
        return measuredProfileResponse(
          job.pkg,
          job.reviewedVersion ?? "1.0.0",
          `fit${job.pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8).padEnd(8, "0")}`
        );
      },
      nowMs: () => NOW,
    });
    await session2.start();
    session2.toggle("http.json");
    await session2.findMatches();
    session2.toggleJob("npm:ofetch");
    await session2.startQueue();
    expect(calls2).toEqual(["ky", "ofetch"]);
    expect(
      session2.getState().queueResults.map((result) => [result.job.pkg, result.status])
    ).toEqual([
      ["ky", "success"],
      ["ofetch", "failed"],
    ]);
    expect(session2.getState().measuredEntries).toEqual([
      { ecosystem: "npm", pkg: "ky", receiptId: "fitky000000" },
    ]);
    const refresh = refreshQueries.find((query) => query.measured);
    expect(refresh?.measured).toBe("npm:ky:fitky000000");
    session2.dispose();
  });

  it("stops on 429 with retry-after and never auto-retries", async () => {
    let now = NOW;
    const calls: string[] = [];
    const session = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        if (!query.caps) return { ok: true, status: 200, body: optionsResult() };
        if (query.measured) return { ok: true, status: 200, body: cachedFitResult() };
        return { ok: true, status: 200, body: missingFitResult() };
      },
      profile: async (job) => {
        calls.push(job.pkg);
        return {
          status: 429,
          retryAfterSeconds: 41,
          body: {
            ok: false,
            error: { code: "RATE_LIMITED", message: "Too many runs.", retryAfterSeconds: 41 },
          },
        };
      },
      nowMs: () => now,
    });
    await session.start();
    session.toggle("http.json");
    await session.findMatches();
    session.toggleJob("npm:ofetch");
    await session.startQueue();
    expect(calls).toEqual(["ky"]);
    expect(session.getState().queueResults[0]?.retryAfterSeconds).toBe(41);
    expect(session.getState().queueMessage).toContain("rate limit");
    expect(session.getState().queuePhase).toBe("done");
    expect(session.getState().retryAfterUntilMs).toBe(NOW + 41_000);

    // A second batch is blocked until the Retry-After deadline passes.
    await session.startQueue();
    expect(calls).toEqual(["ky"]);
    expect(session.getState().queueMessage).toContain("Retry in 41s");
    now = NOW + 41_000;
    await session.startQueue();
    expect(calls).toEqual(["ky", "ky"]);
    session.dispose();
  });

  it("preserves measured overrides from an earlier batch when measuring another candidate", async () => {
    const fitWith = (measured: Record<string, Receipt>) =>
      matchCapabilities({
        base: baseReceipt,
        selectedCapabilities: ["http.json"],
        catalog: CAPABILITY_CATALOG,
        relationships: links(),
        candidateReceipts: measured,
        nowMs: NOW,
      });
    const measuredKy = receipt("ky", {
      id: "fitky00001",
      resolvedVersion: "2.3.0",
      diskBytes: 2 * MB,
    });
    const measuredOfetch = receipt("ofetch", {
      id: "fitofetch1",
      resolvedVersion: "1.5.1",
      diskBytes: 2 * MB,
    });
    const measuredQueries: string[] = [];
    const session = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        if (!query.caps) return { ok: true, status: 200, body: optionsResult() };
        if (query.measured) measuredQueries.push(query.measured);
        const hasKy = query.measured?.includes("npm:ky") ?? false;
        const hasOfetch = query.measured?.includes("npm:ofetch") ?? false;
        return {
          ok: true,
          status: 200,
          body: fitWith({
            ...(hasKy ? { "npm:ky": measuredKy } : {}),
            ...(hasOfetch ? { "npm:ofetch": measuredOfetch } : {}),
          }),
        };
      },
      profile: async (job) => {
        if (job.pkg === "ky") {
          return measuredProfileResponse("ky", "2.3.0", "fitky00001");
        }
        return measuredProfileResponse("ofetch", "1.5.1", "fitofetch1");
      },
      nowMs: () => NOW,
    });
    await session.start();
    session.toggle("http.json");
    await session.findMatches();
    expect(session.getState().jobSelection).toEqual(["npm:ky"]);
    await session.startQueue();
    expect(session.getState().measuredEntries).toEqual([
      { ecosystem: "npm", pkg: "ky", receiptId: "fitky00001" },
    ]);
    session.toggleJob("npm:ofetch");
    expect(session.getState().jobSelection).toEqual(["npm:ofetch"]);
    await session.startQueue();
    expect(session.getState().measuredEntries).toEqual([
      { ecosystem: "npm", pkg: "ky", receiptId: "fitky00001" },
      { ecosystem: "npm", pkg: "ofetch", receiptId: "fitofetch1" },
    ]);
    expect(measuredQueries.at(-1)).toBe(
      "npm:ky:fitky00001,npm:ofetch:fitofetch1"
    );
    session.dispose();
  });

  it("resets all selection, result and progress state when the receipt changes", async () => {
    const session = new CapabilityFitSession({
      receipt: baseReceipt,
      enablePypi: false,
      fetchFit: async (query) => {
        if (!query.caps) return { ok: true, status: 200, body: optionsResult() };
        return { ok: true, status: 200, body: missingFitResult() };
      },
      profile: async () => {
        throw new Error("must not profile");
      },
      nowMs: () => NOW,
    });
    await session.start();
    session.toggle("http.json");
    await session.findMatches();
    expect(session.getState().matchResult?.state).toBe("ok");
    session.toggleJob("npm:ky");
    const next = receipt("ky", { id: "kyBase1234", resolvedVersion: "2.3.0" });
    await session.setBaseline(next, false);
    const state = session.getState();
    expect(state.receiptId).toBe("kyBase1234");
    expect(state.selected).toEqual([]);
    expect(state.matchResult).toBeNull();
    expect(state.jobSelection).toEqual([]);
    expect(state.queueResults).toEqual([]);
    expect(state.queueProgress).toEqual({});
    expect(state.measuredEntries).toEqual([]);
    expect(state.optionsPhase).toBe("ready");
    session.dispose();
  });
});
