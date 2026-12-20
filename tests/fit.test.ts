import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/fit/route";
import {
  handleFitRequest,
  type FitDeps,
  type FitHttpOutcome,
} from "@/lib/fit.server";
import { capabilityPackageIdentity, type FitResult } from "@/lib/capabilities";
import { BYTES_PER_MB } from "@/lib/decision";
import type { Ecosystem, Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const FRESH = "2026-12-19T10:00:00.000Z";

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  const pkg = overrides.pkg ?? "axios";
  const ecosystem = overrides.ecosystem ?? "npm";
  const defaultId = `fit${pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8).padEnd(8, "0")}`;
  return {
    id: overrides.id ?? defaultId,
    ecosystem,
    pkg,
    requestedSpec: pkg,
    resolvedVersion: overrides.resolvedVersion ?? "1.22.0",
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

function makeDeps(options: {
  byId?: Record<string, Receipt | null>;
  exact?: Record<string, Receipt | null>;
  latest?: Record<string, Receipt | null>;
  receiptError?: Error;
  cacheError?: Error;
}) {
  const receiptCalls: string[] = [];
  const exactCalls: Array<{ ecosystem: Ecosystem; pkg: string; version: string }> = [];
  const latestCalls: Array<{ ecosystem: Ecosystem; pkg: string }> = [];
  const deps: FitDeps = {
    async getReceiptById(id) {
      receiptCalls.push(id);
      if (options.receiptError) throw options.receiptError;
      return options.byId?.[id] ?? null;
    },
    async getCachedReceipt(ecosystem, pkg, version) {
      exactCalls.push({ ecosystem, pkg, version });
      if (options.cacheError) throw options.cacheError;
      return options.exact?.[`${ecosystem}:${pkg}:${version}`] ?? null;
    },
    async getLatestCachedReceipt(ecosystem, pkg) {
      latestCalls.push({ ecosystem, pkg });
      if (options.cacheError) throw options.cacheError;
      return options.latest?.[`${ecosystem}:${pkg}`] ?? null;
    },
    nowMs: () => NOW,
  };
  return { deps, receiptCalls, exactCalls, latestCalls };
}

function fitBody(result: FitHttpOutcome): FitResult {
  return result.body as FitResult;
}

describe("read-only capability fit endpoint", () => {
  it("returns capability options with no selection and never reads candidate caches", async () => {
    const base = makeReceipt({ id: "axiosBase1", pkg: "axios" });
    const { deps, latestCalls } = makeDeps({
      byId: { axiosBase1: base },
    });
    const outcome = await handleFitRequest(
      new URLSearchParams("receiptId=axiosBase1"),
      deps
    );
    expect(outcome.status).toBe(200);
    const body = fitBody(outcome);
    expect(body.state).toBe("no-selection");
    expect(body.capabilities?.map((item) => item.id)).toEqual([
      "http.json",
      "http.timeout",
      "http.interceptors",
      "http.uploadProgress",
      "http.retries",
      "http.cancel",
    ]);
    expect(latestCalls).toEqual([]);
  });

  it("resolves a reviewed shortlist from cached evidence without any profile call", async () => {
    const base = makeReceipt({ id: "axiosBase1", pkg: "axios", diskBytes: 5 * MB });
    const ky = makeReceipt({
      id: "kyCached12",
      pkg: "ky",
      resolvedVersion: "2.3.0",
      diskBytes: 2 * MB,
      depCount: 0,
    });
    const partialRedaxios = makeReceipt({
      id: "redPartial1",
      pkg: "redaxios",
      resolvedVersion: "0.5.1",
      status: "TIMED_OUT_HEAVY",
    });
    const { deps, latestCalls } = makeDeps({
      byId: { axiosBase1: base },
      latest: {
        "npm:ky": ky,
        "npm:redaxios": partialRedaxios,
        "npm:ofetch": null,
      },
    });
    const outcome = await handleFitRequest(
      new URLSearchParams("receiptId=axiosBase1&caps=http.json"),
      deps
    );
    expect(outcome.status).toBe(200);
    const body = fitBody(outcome);
    expect(body.state).toBe("ok");
    expect(body.ranked.map((item) => item.pkg)).toEqual(["ky"]);
    expect(body.ranked[0]?.evidence?.resolvedVersion).toBe("2.3.0");
    expect(body.ranked[0]?.receiptId).toBe("kyCached12");
    expect(body.unmeasured.map((item) => [item.pkg, item.receiptStatus])).toEqual([
      ["ofetch", "missing"],
      ["redaxios", "partial"],
    ]);
    expect(body.shortlist.map((item) => item.pkg)).toEqual(["ky", "ofetch", "redaxios"]);
    expect(body.comparison.outcome).toBe("candidate-smaller");
    expect(body.comparison.winner).toBe("candidate");
    expect(body.comparison.winnerIds).toEqual(["npm:ky"]);
    expect(body.comparison.savingsBytes).toBe(3 * MB);
    expect(body.original?.receiptId).toBe("axiosBase1");
    expect(latestCalls).toEqual([
      { ecosystem: "npm", pkg: "ofetch" },
      { ecosystem: "npm", pkg: "ky" },
      { ecosystem: "npm", pkg: "redaxios" },
    ]);
  });

  it("uses exact measured receipt overrides rather than a newer latest alias", async () => {
    const base = makeReceipt({ id: "axiosBase1", pkg: "axios", diskBytes: 5 * MB });
    const exactOfetch = makeReceipt({
      id: "exactOfet1",
      pkg: "ofetch",
      resolvedVersion: "1.5.1",
      diskBytes: 1 * MB,
    });
    const newerLatestAlias = makeReceipt({
      id: "newerAlias",
      pkg: "ofetch",
      resolvedVersion: "1.5.1",
      diskBytes: 4 * MB,
    });
    const { deps } = makeDeps({
      byId: { axiosBase1: base, exactOfet1: exactOfetch },
      latest: { "npm:ofetch": newerLatestAlias },
    });
    const outcome = await handleFitRequest(
      new URLSearchParams(
        "receiptId=axiosBase1&caps=http.json&measured=npm:ofetch:exactOfet1"
      ),
      deps
    );
    expect(outcome.status).toBe(200);
    const body = fitBody(outcome);
    const ofetch = body.ranked.find((item) => item.pkg === "ofetch");
    expect(ofetch?.receiptId).toBe("exactOfet1");
    expect(ofetch?.evidence?.diskBytes).toBe(1 * MB);
    expect(ofetch?.evidence?.id).toBe("exactOfet1");
  });

  it("validates query parameters and measured overrides strictly", async () => {
    const base = makeReceipt({ id: "axiosBase1", pkg: "axios" });
    const { deps, latestCalls } = makeDeps({ byId: { axiosBase1: base } });
    const badQueries = [
      "",
      "receiptId=bad",
      "receiptId=axiosBase1&caps=http.json&extra=1",
      "receiptId=axiosBase1&caps=http.json&caps=http.json",
      "receiptId=axiosBase1&caps=http.json,unknown%20id",
      "receiptId=axiosBase1&caps=http.json&measured=npm:ky",
      "receiptId=axiosBase1&caps=http.json&measured=npm:ky:bad",
      "receiptId=axiosBase1&caps=http.json&measured=https://evil.example/pkg:1",
      "receiptId=axiosBase1&caps=http.json&node=not-a-version",
    ];
    for (const query of badQueries) {
      const outcome = await handleFitRequest(new URLSearchParams(query), deps);
      expect(outcome.status, query).toBe(400);
      expect(outcome.body.state, query).toBe("invalid");
    }
    expect(latestCalls).toEqual([]);

    const missingOverride = await handleFitRequest(
      new URLSearchParams(
        "receiptId=axiosBase1&caps=http.json&measured=npm:ofetch:missingReceipt"
      ),
      { ...deps, getReceiptById: async (id) => (id === "axiosBase1" ? base : null) }
    );
    expect(missingOverride.status).toBe(400);
    expect(fitBody(missingOverride).state).toBe("invalid");
    expect(latestCalls).toEqual([]);

    const unrelatedReceipt = makeReceipt({
      id: "zodExact123",
      pkg: "zod",
      resolvedVersion: "4.6.7",
    });
    const unrelatedDeps = makeDeps({
      byId: { axiosBase1: base, zodExact123: unrelatedReceipt },
    });
    const unrelatedOverride = await handleFitRequest(
      new URLSearchParams(
        "receiptId=axiosBase1&caps=http.json&measured=npm:zod:zodExact123"
      ),
      unrelatedDeps.deps
    );
    expect(unrelatedOverride.status).toBe(400);
    expect(fitBody(unrelatedOverride).state).toBe("invalid");
    expect(unrelatedDeps.receiptCalls).toEqual(["axiosBase1"]);
    expect(unrelatedDeps.exactCalls).toEqual([]);
    expect(unrelatedDeps.latestCalls).toEqual([]);
  });

  it("prefers the exact reviewed-version cache and falls back to latest only on miss", async () => {
    const base = makeReceipt({ id: "axiosBase1", pkg: "axios", diskBytes: 5 * MB });
    const exactKy = makeReceipt({
      id: "kyExact123",
      pkg: "ky",
      resolvedVersion: "2.3.0",
      diskBytes: 1 * MB,
    });
    const newerLatestKy = makeReceipt({
      id: "kyLatest12",
      pkg: "ky",
      resolvedVersion: "2.3.0",
      diskBytes: 3 * MB,
    });
    const { deps, exactCalls, latestCalls } = makeDeps({
      byId: { axiosBase1: base },
      exact: { "npm:ky:2.3.0": exactKy },
      latest: { "npm:ky": newerLatestKy },
    });
    const outcome = await handleFitRequest(
      new URLSearchParams("receiptId=axiosBase1&caps=http.json"),
      deps
    );
    expect(outcome.status).toBe(200);
    const ky = fitBody(outcome).ranked.find((item) => item.pkg === "ky");
    expect(ky?.receiptId).toBe("kyExact123");
    expect(ky?.evidence?.diskBytes).toBe(1 * MB);
    expect(exactCalls).toContainEqual({
      ecosystem: "npm",
      pkg: "ky",
      version: "2.3.0",
    });
    expect(latestCalls.some((call) => call.pkg === "ky")).toBe(false);
    expect(latestCalls.some((call) => call.pkg === "ofetch")).toBe(true);
  });

  it("handles partial/unsupported bases, storage outages and missing receipts", async () => {
    const partialBase = makeReceipt({
      id: "axiosPart1",
      pkg: "axios",
      status: "TIMED_OUT_HEAVY",
    });
    const partial = await handleFitRequest(
      new URLSearchParams("receiptId=axiosPart1&caps=http.json"),
      makeDeps({ byId: { axiosPart1: partialBase } }).deps
    );
    expect(partial.status).toBe(200);
    expect(partial.body.state).toBe("partial");

    const unsupportedBase = makeReceipt({
      id: "unknownPkg1",
      pkg: "zzz-unreviewed-pkg",
      requestedSpec: "zzz-unreviewed-pkg",
      resolvedVersion: "1.0.0",
    });
    const unsupported = await handleFitRequest(
      new URLSearchParams("receiptId=unknownPkg1&caps=http.json"),
      makeDeps({ byId: { unknownPkg1: unsupportedBase } }).deps
    );
    expect(unsupported.status).toBe(200);
    expect(unsupported.body.state).toBe("unsupported");

    const missing = await handleFitRequest(
      new URLSearchParams("receiptId=missing12345&caps=http.json"),
      makeDeps({ byId: {} }).deps
    );
    expect(missing.status).toBe(404);
    expect(missing.body.state).toBe("missing");

    const baseError = await handleFitRequest(
      new URLSearchParams("receiptId=axiosBase1&caps=http.json"),
      makeDeps({ receiptError: new Error("storage down") }).deps
    );
    expect(baseError.status).toBe(503);
    expect(baseError.body).toEqual({ state: "unavailable" });

    const cacheError = await handleFitRequest(
      new URLSearchParams("receiptId=axiosBase1&caps=http.json"),
      makeDeps({
        byId: { axiosBase1: makeReceipt({ id: "axiosBase1", pkg: "axios" }) },
        cacheError: new Error("storage down"),
      }).deps
    );
    expect(cacheError.status).toBe(503);
    expect(cacheError.body).toEqual({ state: "unavailable" });
  });

  it("honors runtime query overrides and returns no-store from the route", async () => {
    const base = makeReceipt({ id: "axiosBase1", pkg: "axios" });
    const ky = makeReceipt({
      id: "kyCached12",
      pkg: "ky",
      resolvedVersion: "2.3.0",
      diskBytes: 2 * MB,
    });
    const { deps } = makeDeps({
      byId: { axiosBase1: base },
      latest: { "npm:ky": ky },
    });
    const outcome = await handleFitRequest(
      new URLSearchParams("receiptId=axiosBase1&caps=http.json&node=18.0.0"),
      deps
    );
    expect(outcome.status).toBe(200);
    const body = fitBody(outcome);
    expect(body.ranked).toEqual([]);
    expect(body.excluded.find((item) => item.pkg === "ky")?.runtimeCompatible).toBe(false);

    const response = await GET(
      new Request("https://boottax.example/api/fit?receiptId=bad")
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const json = (await response.json()) as { state: string };
    expect(json.state).toBe("invalid");
  });

  it("keys candidate receipts by normalized identity", () => {
    expect(capabilityPackageIdentity("npm", "@Scope/Pkg")).toBe("npm:@scope/pkg");
    expect(capabilityPackageIdentity("pypi", "Python_DotEnv")).toBe("pypi:python-dotenv");
  });
});
