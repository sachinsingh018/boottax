// lib/candidate-queue.ts
// Client-safe sequential queue for explicit candidate profiling. Each job is a
// normal POST /api/profile request using an exact reviewed pin. No automatic
// retries, no background work, stop on rate limit, and no VM call on mount.
import { isExactResolvedVersion } from "./decision";
import { normalizePackageName } from "./alternatives";
import type { Ecosystem, Receipt } from "./types";
import {
  isValidEcosystem,
  isValidReceiptId,
  validatePackageSpec,
} from "./validate";

export const MAX_CANDIDATE_JOBS = 3;
export const CANDIDATE_RECEIPT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface CandidateQueueJob {
  /** `${ecosystem}:${normalizedPkg}` */
  identity: string;
  ecosystem: Ecosystem;
  pkg: string;
  pinnedSpec: string;
  label: string;
  reviewedVersion: string | null;
}

export interface CandidateProfileResponse {
  status: number;
  body: unknown;
  retryAfterSeconds?: number | null;
}

export type CandidateProfileFn = (
  job: CandidateQueueJob,
  signal: AbortSignal | undefined
) => Promise<CandidateProfileResponse> | CandidateProfileResponse;

export type CandidateJobStatus =
  | "pending"
  | "running"
  | "success"
  | "partial"
  | "failed"
  | "rate-limited"
  | "stopped"
  | "skipped";

export interface CandidateQueueResult {
  baselineReceiptId: string;
  selectionRevision: number;
  job: CandidateQueueJob;
  status: Exclude<CandidateJobStatus, "pending" | "running">;
  receipt?: Receipt;
  receiptId?: string;
  error?: string;
  retryAfterSeconds?: number;
}

export interface CandidateQueueProgress {
  job: CandidateQueueJob;
  status: CandidateJobStatus;
  message: string;
  result?: CandidateQueueResult;
}

export interface CandidateQueueOptions {
  baselineReceiptId: string;
  selectionRevision: number;
  jobs: readonly CandidateQueueJob[];
  profile: CandidateProfileFn;
  nowMs?: () => number;
  shouldStop?: () => boolean;
  isCurrent?: () => boolean;
  signal?: AbortSignal;
  onProgress?: (progress: CandidateQueueProgress) => void;
}

export interface CandidateQueueSummary {
  results: CandidateQueueResult[];
  profileCalls: number;
  stoppedReason: "none" | "user-stop" | "rate-limit" | "stale-context" | "abort";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readErrorMessage(body: unknown, status: number): string {
  if (isObject(body) && isObject(body.error)) {
    const message = body.error.message;
    if (typeof message === "string" && message.trim().length > 0) {
      return message.trim().slice(0, 240);
    }
  }
  if (status === 429) return "Profiler rate limit reached.";
  if (status === 504) return "Profiler timed out before returning a receipt.";
  if (status === 503) return "Profiler storage or sandbox is temporarily unavailable.";
  return `Profiler request failed (HTTP ${status}).`;
}

function retryAfterFromResponse(
  response: CandidateProfileResponse
): number {
  const candidates = [
    response.retryAfterSeconds,
    isObject(response.body) && isObject(response.body.error)
      ? response.body.error.retryAfterSeconds
      : null,
  ];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return Math.max(1, Math.ceil(value));
    }
  }
  return 1;
}

function isRateLimited(response: CandidateProfileResponse): boolean {
  if (response.status === 429) return true;
  if (!isObject(response.body)) return false;
  return (
    isObject(response.body.error) &&
    response.body.error.code === "RATE_LIMITED"
  );
}

function validateReturnedReceipt(
  raw: unknown,
  job: CandidateQueueJob,
  nowMs: number
):
  | { ok: true; receipt: Receipt; partial: boolean }
  | { ok: false; error: string } {
  if (!isObject(raw)) {
    return { ok: false, error: "Profiler response did not include a receipt object." };
  }
  const id = raw.id;
  if (typeof id !== "string" || !isValidReceiptId(id)) {
    return { ok: false, error: "Profiler returned an invalid receipt ID." };
  }
  const ecosystem = raw.ecosystem;
  if (typeof ecosystem !== "string" || !isValidEcosystem(ecosystem)) {
    return { ok: false, error: "Profiler returned an invalid ecosystem." };
  }
  if (ecosystem !== job.ecosystem) {
    return { ok: false, error: "Profiler receipt ecosystem did not match the requested candidate." };
  }
  const pkg = raw.pkg;
  if (
    typeof pkg !== "string" ||
    normalizePackageName(ecosystem, pkg) !== job.pkg
  ) {
    return { ok: false, error: "Profiler receipt package did not match the requested candidate." };
  }
  const status = raw.status;
  if (status !== "MEASURED" && status !== "TIMED_OUT_HEAVY" && status !== "FAILED") {
    return { ok: false, error: "Profiler receipt has an invalid status." };
  }
  const version = raw.resolvedVersion;
  if (status === "MEASURED") {
    if (typeof version !== "string" || !isExactResolvedVersion(ecosystem, version)) {
      return { ok: false, error: "Profiler receipt has an invalid resolved version." };
    }
    if (
      job.reviewedVersion &&
      version.toLowerCase() !== job.reviewedVersion.toLowerCase()
    ) {
      return {
        ok: false,
        error: `Profiler returned version ${version}, but the reviewed exact pin was ${job.reviewedVersion}.`,
      };
    }
  } else if (typeof version === "string" && isExactResolvedVersion(ecosystem, version)) {
    if (
      job.reviewedVersion &&
      version.toLowerCase() !== job.reviewedVersion.toLowerCase()
    ) {
      return {
        ok: false,
        error: `Profiler returned version ${version}, but the reviewed exact pin was ${job.reviewedVersion}.`,
      };
    }
  } else if (version === "latest") {
    // A timeout fallback can lack registry metadata (notably PyPI) and record
    // "latest" while requestedSpec still carries the exact requested pin.
    const requested = raw.requestedSpec;
    const validatedRequested =
      typeof requested === "string"
        ? validatePackageSpec(requested, ecosystem)
        : null;
    if (
      !validatedRequested ||
      !validatedRequested.ok ||
      validatedRequested.version === "latest" ||
      validatedRequested.installSpec !== job.pinnedSpec
    ) {
      return {
        ok: false,
        error:
          "Profiler returned a partial receipt without an exact resolved version or matching requested pin.",
      };
    }
  } else {
    return { ok: false, error: "Profiler receipt has an invalid resolved version." };
  }
  const createdAt = raw.createdAt;
  if (
    typeof createdAt !== "string" ||
    !Number.isFinite(Date.parse(createdAt))
  ) {
    return { ok: false, error: "Profiler receipt timestamp is invalid." };
  }
  const ageMs = nowMs - Date.parse(createdAt);
  if (!Number.isFinite(ageMs) || ageMs < -5 * 60 * 1000 || ageMs >= CANDIDATE_RECEIPT_MAX_AGE_MS) {
    return { ok: false, error: "Profiler receipt is stale or has an invalid timestamp." };
  }
  if (status === "MEASURED") {
    if (
      typeof raw.diskBytes !== "number" ||
      !Number.isSafeInteger(raw.diskBytes) ||
      raw.diskBytes <= 0
    ) {
      return { ok: false, error: "Profiler receipt disk measurement is invalid." };
    }
    if (
      typeof raw.depCount !== "number" ||
      !Number.isSafeInteger(raw.depCount) ||
      raw.depCount < 0
    ) {
      return { ok: false, error: "Profiler receipt dependency count is invalid." };
    }
  }
  return { ok: true, receipt: raw as unknown as Receipt, partial: status !== "MEASURED" };
}

export function validateCandidateJob(job: CandidateQueueJob): string | null {
  if (!job || typeof job !== "object") return "Job is malformed.";
  if (job.ecosystem !== "npm" && job.ecosystem !== "pypi") return "Job ecosystem is invalid.";
  const validated = validatePackageSpec(job.pinnedSpec, job.ecosystem);
  if (!validated.ok || validated.version === "latest") {
    return "Candidate spec must be an exact reviewed pin.";
  }
  if (normalizePackageName(job.ecosystem, validated.pkg) !== job.pkg) {
    return "Candidate pin identity does not match the job package.";
  }
  if (
    job.reviewedVersion &&
    validated.version.toLowerCase() !== job.reviewedVersion.toLowerCase()
  ) {
    return "Candidate pin version does not match the reviewed version.";
  }
  return null;
}

/**
 * Run selected candidate jobs sequentially. Callers must only pass explicit
 * user-selected jobs; nothing runs on mount or automatically.
 */
export async function runCandidateQueue(
  options: CandidateQueueOptions
): Promise<CandidateQueueSummary> {
  const nowMs = options.nowMs ? options.nowMs() : Date.now();
  const results: CandidateQueueResult[] = [];
  const uniqueJobs: CandidateQueueJob[] = [];
  const seenIdentities = new Set<string>();
  const duplicateJobs: CandidateQueueJob[] = [];
  for (const job of options.jobs.slice(0, MAX_CANDIDATE_JOBS)) {
    if (seenIdentities.has(job.identity)) {
      duplicateJobs.push(job);
      continue;
    }
    seenIdentities.add(job.identity);
    uniqueJobs.push(job);
  }
  for (const job of options.jobs.slice(MAX_CANDIDATE_JOBS)) {
    duplicateJobs.push(job);
  }
  for (const job of duplicateJobs) {
    const result: CandidateQueueResult = {
      baselineReceiptId: options.baselineReceiptId,
      selectionRevision: options.selectionRevision,
      job,
      status: "skipped",
      error: "Duplicate or over-cap candidate job was not run.",
    };
    results.push(result);
    options.onProgress?.({
      job,
      status: "skipped",
      message: result.error ?? "Skipped.",
      result,
    });
  }

  let profileCalls = 0;
  let stoppedReason: CandidateQueueSummary["stoppedReason"] = "none";
  let stopRemaining = false;

  const stopReasonNow = (): CandidateQueueSummary["stoppedReason"] | null => {
    if (options.isCurrent && !options.isCurrent()) return "stale-context";
    if (options.signal?.aborted) return "abort";
    if (options.shouldStop?.()) return "user-stop";
    return null;
  };

  for (let index = 0; index < uniqueJobs.length; index += 1) {
    const job = uniqueJobs[index];
    if (stopRemaining) {
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "skipped",
        error:
          stoppedReason === "rate-limit"
            ? "Not started after a rate limit; retry later."
            : "Queue stopped before this candidate started.",
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "skipped",
        message: result.error ?? "Skipped.",
        result,
      });
      continue;
    }
    const invalid = validateCandidateJob(job);
    if (invalid) {
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "failed",
        error: invalid,
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "failed",
        message: invalid,
        result,
      });
      continue;
    }
    const reasonBefore = stopReasonNow();
    if (reasonBefore) {
      stoppedReason = reasonBefore;
      stopRemaining = true;
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "stopped",
        error:
          reasonBefore === "stale-context"
            ? "Selection or baseline changed; queued measurement cancelled."
            : reasonBefore === "abort"
              ? "Measurement request was aborted."
              : "Stopped before this candidate started.",
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "stopped",
        message: result.error ?? "Stopped.",
        result,
      });
      continue;
    }

    options.onProgress?.({
      job,
      status: "running",
      message: `Profiling ${job.pinnedSpec} in a clean-room VM…`,
    });

    let response: CandidateProfileResponse;
    profileCalls += 1;
    try {
      response = await options.profile(job, options.signal);
    } catch {
      if (options.signal?.aborted || options.shouldStop?.()) {
        stoppedReason = options.signal?.aborted ? "abort" : "user-stop";
        const result: CandidateQueueResult = {
          baselineReceiptId: options.baselineReceiptId,
          selectionRevision: options.selectionRevision,
          job,
          status: "stopped",
          error: "Measurement request was stopped. An already-started remote VM may still complete.",
        };
        results.push(result);
        options.onProgress?.({
          job,
          status: "stopped",
          message: result.error ?? "Stopped.",
          result,
        });
        continue;
      }
      const error = "Could not reach the profiler. No receipt was issued for this candidate.";
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "failed",
        error,
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "failed",
        message: error,
        result,
      });
      continue;
    }

    if (options.isCurrent && !options.isCurrent()) {
      stoppedReason = "stale-context";
      stopRemaining = true;
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "stopped",
        error: "Selection or baseline changed; result discarded.",
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "stopped",
        message: result.error ?? "Stopped.",
        result,
      });
      continue;
    }

    if (isRateLimited(response)) {
      const retryAfterSeconds = retryAfterFromResponse(response);
      stoppedReason = "rate-limit";
      stopRemaining = true;
      const error = `Rate limited by the profiler. Retry after ${retryAfterSeconds}s. No automatic retry will be attempted.`;
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "rate-limited",
        error,
        retryAfterSeconds,
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "rate-limited",
        message: error,
        result,
      });
      continue;
    }

    if (response.status !== 200 || !isObject(response.body) || response.body.ok !== true) {
      const error = readErrorMessage(response.body, response.status);
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "failed",
        error,
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "failed",
        message: error,
        result,
      });
      continue;
    }

    const candidateReceipt = (response.body as Record<string, unknown>).receipt;
    const validated = validateReturnedReceipt(candidateReceipt, job, nowMs);
    if (!validated.ok) {
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "failed",
        error: validated.error,
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "failed",
        message: validated.error,
        result,
      });
      continue;
    }

    if (validated.partial) {
      const error = "Profiler returned a partial/timeout estimate; it is not a measured saving.";
      const result: CandidateQueueResult = {
        baselineReceiptId: options.baselineReceiptId,
        selectionRevision: options.selectionRevision,
        job,
        status: "partial",
        receipt: validated.receipt,
        receiptId: validated.receipt.id,
        error,
      };
      results.push(result);
      options.onProgress?.({
        job,
        status: "partial",
        message: error,
        result,
      });
      continue;
    }

    const success: CandidateQueueResult = {
      baselineReceiptId: options.baselineReceiptId,
      selectionRevision: options.selectionRevision,
      job,
      status: "success",
      receipt: validated.receipt,
      receiptId: validated.receipt.id,
    };
    results.push(success);
    options.onProgress?.({
      job,
      status: "success",
      message: `Measured ${job.label}.`,
      result: success,
    });
  }

  return { results, profileCalls, stoppedReason };
}

export function selectMeasuredOverrides(
  results: readonly CandidateQueueResult[],
  budget = MAX_CANDIDATE_JOBS
): CandidateQueueJob[] {
  const out: CandidateQueueJob[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    if (result.status !== "success" || !result.receiptId) continue;
    if (seen.has(result.job.identity)) continue;
    seen.add(result.job.identity);
    out.push(result.job);
    if (out.length >= budget) break;
  }
  return out;
}
