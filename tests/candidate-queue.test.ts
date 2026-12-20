import { describe, expect, it } from "vitest";
import {
  runCandidateQueue,
  selectMeasuredOverrides,
  validateCandidateJob,
  type CandidateProfileResponse,
  type CandidateQueueJob,
} from "@/lib/candidate-queue";
import { BYTES_PER_MB } from "@/lib/decision";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const NOW = Date.parse("2026-12-19T12:00:00.000Z");
const FRESH = "2026-12-19T11:00:00.000Z";

function job(pkg: string, version: string, ecosystem: "npm" | "pypi" = "npm"): CandidateQueueJob {
  const join = ecosystem === "npm" ? "@" : "==";
  return {
    identity: `${ecosystem}:${pkg}`,
    ecosystem,
    pkg,
    pinnedSpec: `${pkg}${join}${version}`,
    label: `${pkg}${join}${version}`,
    reviewedVersion: version,
  };
}

function receipt(overrides: Partial<Receipt> = {}): Receipt {
  const pkg = overrides.pkg ?? "ky";
  const ecosystem = overrides.ecosystem ?? "npm";
  return {
    id:
      overrides.id ??
      `queue${pkg.replace(/[^a-z0-9]/gi, "").slice(0, 6).padEnd(6, "0")}`,
    ecosystem,
    pkg,
    requestedSpec: pkg,
    resolvedVersion: overrides.resolvedVersion ?? "2.3.0",
    status: "MEASURED",
    verdict: "FEATHERWEIGHT",
    diskBytes: 2 * MB,
    depCount: 0,
    fileCount: 20,
    installMs: 1000,
    importMs: 20,
    coldBootMs: 1020,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 200,
    fallbackReason: null,
    createdAt: FRESH,
    ...overrides,
  };
}

function okResponse(pkg: string, overrides: Partial<Receipt> = {}): CandidateProfileResponse {
  const version = overrides.resolvedVersion ?? "2.3.0";
  const safePkg = pkg.replace(/[^a-z0-9]/gi, "").slice(0, 6).padEnd(6, "0");
  return {
    status: 200,
    body: {
      ok: true,
      receipt: receipt({
        id: overrides.id ?? `queue${safePkg}`,
        pkg,
        resolvedVersion: version,
        ...overrides,
      }),
    },
  };
}

describe("controlled candidate measurement queue", () => {
  it("runs selected jobs sequentially and keeps successful results after failures", async () => {
    const calls: string[] = [];
    const progress: string[] = [];
    const jobs = [job("ky", "2.3.0"), job("ofetch", "1.5.1"), job("redaxios", "0.5.1")];
    const summary = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 1,
      jobs,
      nowMs: () => NOW,
      onProgress: (update) => progress.push(`${update.job.pkg}:${update.status}`),
      profile: async (current) => {
        calls.push(current.pkg);
        if (current.pkg === "ofetch") {
          return {
            status: 500,
            body: { ok: false, error: { code: "INTERNAL_ERROR", message: "Install failed." } },
          };
        }
        return okResponse(current.pkg, {
          id: `queue${current.pkg.replace(/[^a-z0-9]/gi, "").slice(0, 6).padEnd(6, "0")}`,
          resolvedVersion: current.reviewedVersion ?? "2.3.0",
        });
      },
    });
    expect(calls).toEqual(["ky", "ofetch", "redaxios"]);
    expect(summary.profileCalls).toBe(3);
    expect(summary.stoppedReason).toBe("none");
    expect(summary.results.map((item) => [item.job.pkg, item.status])).toEqual([
      ["ky", "success"],
      ["ofetch", "failed"],
      ["redaxios", "success"],
    ]);
    expect(summary.results.filter((item) => item.status === "success")).toHaveLength(2);
    expect(summary.results[0]?.receipt?.id).toBeDefined();
    expect(progress).toContain("ky:running");
    expect(progress).toContain("ofetch:failed");
    expect(progress).toContain("redaxios:success");
  });

  it("stops on 429 and honors Retry-After without automatic retry", async () => {
    const calls: string[] = [];
    const summary = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 2,
      jobs: [job("ky", "2.3.0"), job("ofetch", "1.5.1"), job("redaxios", "0.5.1")],
      nowMs: () => NOW,
      profile: async (current) => {
        calls.push(current.pkg);
        if (current.pkg === "ky") {
          return {
            status: 429,
            retryAfterSeconds: 37,
            body: {
              ok: false,
              error: { code: "RATE_LIMITED", message: "Rate limited.", retryAfterSeconds: 37 },
            },
          };
        }
        return okResponse(current.pkg);
      },
    });
    expect(calls).toEqual(["ky"]);
    expect(summary.profileCalls).toBe(1);
    expect(summary.stoppedReason).toBe("rate-limit");
    expect(summary.results.map((item) => item.status)).toEqual([
      "rate-limited",
      "skipped",
      "skipped",
    ]);
    expect(summary.results[0]?.retryAfterSeconds).toBe(37);
    expect(summary.results[1]?.error).toContain("rate limit");
  });

  it("halts queued work on Stop without claiming a started VM stopped", async () => {
    let stop = false;
    const calls: string[] = [];
    const summary = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 3,
      jobs: [job("ky", "2.3.0"), job("ofetch", "1.5.1")],
      nowMs: () => NOW,
      shouldStop: () => stop,
      profile: async (current) => {
        calls.push(current.pkg);
        stop = true;
        return okResponse(current.pkg);
      },
    });
    expect(calls).toEqual(["ky"]);
    expect(summary.results.map((item) => item.status)).toEqual(["success", "stopped"]);
    expect(summary.results[1]?.error).toMatch(/stopped/i);

    const abortedController = new AbortController();
    abortedController.abort();
    const stoppedBeforeStart = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 3,
      jobs: [job("ky", "2.3.0")],
      nowMs: () => NOW,
      signal: abortedController.signal,
      profile: async () => {
        throw new Error("must not be called");
      },
    });
    expect(stoppedBeforeStart.profileCalls).toBe(0);
    expect(stoppedBeforeStart.results[0]?.status).toBe("stopped");
  });

  it("discards stale-context results and stops further jobs when baseline or selection changes", async () => {
    const calls: string[] = [];
    let current = true;
    const summary = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 4,
      jobs: [job("ky", "2.3.0"), job("ofetch", "1.5.1")],
      nowMs: () => NOW,
      isCurrent: () => current,
      profile: async (currentJob) => {
        calls.push(currentJob.pkg);
        current = false;
        return okResponse(currentJob.pkg);
      },
    });
    expect(calls).toEqual(["ky"]);
    expect(summary.stoppedReason).toBe("stale-context");
    expect(summary.results.map((item) => item.status)).toEqual(["stopped", "skipped"]);
    expect(summary.results[0]?.receipt).toBeUndefined();
  });

  it("validates identity, exact version, status and freshness of returned receipts", async () => {
    const wrongVersion = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 5,
      jobs: [job("ky", "2.3.0")],
      nowMs: () => NOW,
      profile: async () => okResponse("ky", { resolvedVersion: "2.4.0" }),
    });
    expect(wrongVersion.results[0]?.status).toBe("failed");
    expect(wrongVersion.results[0]?.error).toMatch(/version/i);

    const wrongIdentity = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 5,
      jobs: [job("ky", "2.3.0")],
      nowMs: () => NOW,
      profile: async () => ({
        status: 200,
        body: { ok: true, receipt: receipt({ id: "wrongPkg01", pkg: "ofetch" }) },
      }),
    });
    expect(wrongIdentity.results[0]?.status).toBe("failed");
    expect(wrongIdentity.results[0]?.error).toMatch(/package/i);

    const stale = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 5,
      jobs: [job("ky", "2.3.0")],
      nowMs: () => NOW,
      profile: async () =>
        okResponse("ky", { createdAt: "2026-12-16T10:00:00.000Z" }),
    });
    expect(stale.results[0]?.status).toBe("failed");
    expect(stale.results[0]?.error).toMatch(/stale/i);

    const malformed = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 5,
      jobs: [job("ky", "2.3.0")],
      nowMs: () => NOW,
      profile: async () => ({ status: 200, body: { ok: true, receipt: "nope" } }),
    });
    expect(malformed.results[0]?.status).toBe("failed");
    expect(malformed.results[0]?.error).toMatch(/receipt/i);

    const timeout = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 5,
      jobs: [job("ky", "2.3.0")],
      nowMs: () => NOW,
      profile: async () =>
        okResponse("ky", {
          id: "partialKy1",
          status: "TIMED_OUT_HEAVY",
          diskBytes: 0,
        }),
    });
    expect(timeout.results[0]?.status).toBe("partial");
    expect(timeout.results[0]?.error).toMatch(/partial/i);
    expect(timeout.results[0]?.receipt?.status).toBe("TIMED_OUT_HEAVY");

    const pypiPartial = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 5,
      jobs: [job("ky", "2.3.0", "pypi")],
      nowMs: () => NOW,
      profile: async () => ({
        status: 200,
        body: {
          ok: true,
          receipt: receipt({
            id: "partialPy1",
            ecosystem: "pypi",
            pkg: "ky",
            requestedSpec: "ky==2.3.0",
            resolvedVersion: "latest",
            status: "TIMED_OUT_HEAVY",
            diskBytes: 0,
          }),
        },
      }),
    });
    expect(pypiPartial.results[0]?.status).toBe("partial");
    expect(pypiPartial.results[0]?.error).toMatch(/partial/i);
    expect(pypiPartial.results[0]?.receipt?.resolvedVersion).toBe("latest");

    const mismatchedPartial = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 5,
      jobs: [job("ky", "2.3.0", "pypi")],
      nowMs: () => NOW,
      profile: async () => ({
        status: 200,
        body: {
          ok: true,
          receipt: receipt({
            id: "partialPy2",
            ecosystem: "pypi",
            pkg: "ky",
            requestedSpec: "other==2.3.0",
            resolvedVersion: "latest",
            status: "TIMED_OUT_HEAVY",
            diskBytes: 0,
          }),
        },
      }),
    });
    expect(mismatchedPartial.results[0]?.status).toBe("failed");
    expect(mismatchedPartial.results[0]?.error).toMatch(/partial receipt/i);
  });

  it("deduplicates duplicate jobs, skips over-cap jobs and rejects non-exact or mismatched pins", async () => {
    const calls: string[] = [];
    const duplicateJob = job("ky", "2.3.0");
    const summary = await runCandidateQueue({
      baselineReceiptId: "axiosBase1",
      selectionRevision: 6,
      jobs: [duplicateJob, duplicateJob, job("ofetch", "1.5.1"), job("redaxios", "0.5.1")],
      nowMs: () => NOW,
      profile: async (current) => {
        calls.push(current.pkg);
        return okResponse(current.pkg, { resolvedVersion: current.reviewedVersion ?? "1.0.0" });
      },
    });
    expect(calls).toEqual(["ky", "ofetch"]);
    expect(summary.profileCalls).toBe(2);
    expect(summary.results.filter((item) => item.status === "skipped")).toHaveLength(2);

    expect(validateCandidateJob(job("ky", "2.3.0"))).toBeNull();
    expect(
      validateCandidateJob({
        ...job("ky", "2.3.0"),
        pinnedSpec: "ky",
      })
    ).toMatch(/exact reviewed pin/i);
    expect(
      validateCandidateJob({
        ...job("ky", "2.3.0"),
        pinnedSpec: "ky@2.4.0",
      })
    ).toMatch(/reviewed version/i);
    expect(
      validateCandidateJob({
        ...job("ky", "2.3.0"),
        pkg: "ofetch",
      })
    ).toMatch(/identity/i);
  });

  it("selects only successful exact receipts for measured overrides", () => {
    const jobs = [job("ky", "2.3.0"), job("ofetch", "1.5.1")];
    const selected = selectMeasuredOverrides([
      {
        baselineReceiptId: "axiosBase1",
        selectionRevision: 1,
        job: jobs[0],
        status: "success",
        receiptId: "recKy12345",
      },
      {
        baselineReceiptId: "axiosBase1",
        selectionRevision: 1,
        job: jobs[1],
        status: "partial",
        receiptId: "recOf12345",
      },
    ]);
    expect(selected.map((item) => item.pkg)).toEqual(["ky"]);
  });
});
