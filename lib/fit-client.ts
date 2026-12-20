// lib/fit-client.ts
// Pure client-safe helpers for the capability fit UI. No network or profiling.
import { normalizePackageName } from "./alternatives";
import { validateCandidateJob, type CandidateQueueJob } from "./candidate-queue";
import type { FitResult } from "./capabilities";
import { formatPkgWithVersion } from "./decision";
import { isValidReceiptId, validatePackageSpec } from "./validate";

const FIT_STATES = new Set([
  "ok",
  "no-selection",
  "unsupported",
  "partial",
  "invalid",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Fail closed on malformed or unexpected fit payloads. */
export function isFitResultPayload(value: unknown): value is FitResult {
  if (!isRecord(value)) return false;
  if (typeof value.state !== "string" || !FIT_STATES.has(value.state)) {
    return false;
  }
  for (const key of [
    "ranked",
    "unmeasured",
    "shortlist",
    "conditional",
    "excluded",
    "incomparable",
    "nativeOptions",
    "nativeExcluded",
    "warnings",
  ] as const) {
    if (!Array.isArray(value[key])) return false;
  }
  if (!isRecord(value.comparison)) return false;
  if (typeof value.runtime !== "object" || value.runtime === null) return false;
  return true;
}

export interface MeasuredOverrideEntry {
  ecosystem: "npm" | "pypi";
  pkg: string;
  receiptId: string;
}

/** Build the exact-receipt override query value, capped at three valid entries. */
export function buildMeasuredOverridesParam(
  entries: readonly MeasuredOverrideEntry[]
): string {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.ecosystem !== "npm" && entry.ecosystem !== "pypi") continue;
    if (!isValidReceiptId(entry.receiptId)) continue;
    const validated = validatePackageSpec(entry.pkg, entry.ecosystem);
    if (!validated.ok || validated.version !== "latest") continue;
    const identity = `${entry.ecosystem}:${validated.pkg}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    out.push(`${entry.ecosystem}:${validated.pkg}:${entry.receiptId}`);
    if (out.length >= 3) break;
  }
  return out.join(",");
}

/** Missing/stale/partial qualified candidates eligible for explicit measurement. */
export function buildMeasurableJobs(
  result: FitResult,
  enablePypi: boolean
): CandidateQueueJob[] {
  const jobs: CandidateQueueJob[] = [];
  const seen = new Set<string>();
  for (const candidate of result.unmeasured) {
    if (!candidate.qualified) continue;
    if (!["missing", "stale", "partial"].includes(candidate.receiptStatus)) continue;
    if (candidate.ecosystem === "pypi" && !enablePypi) continue;
    if (seen.has(candidate.id)) continue;
    const version = candidate.reviewedVersion ?? candidate.evidence?.resolvedVersion ?? null;
    if (!version) continue;
    const pinnedSpec = formatPkgWithVersion(candidate.ecosystem, candidate.pkg, version);
    const job: CandidateQueueJob = {
      identity: candidate.id,
      ecosystem: candidate.ecosystem,
      pkg: candidate.pkg,
      pinnedSpec,
      label: pinnedSpec,
      reviewedVersion: candidate.reviewedVersion,
    };
    if (validateCandidateJob(job) !== null) continue;
    seen.add(candidate.id);
    jobs.push(job);
    if (jobs.length >= 3) break;
  }
  return jobs;
}

/** Default one candidate selected for confirmation; never starts work. */
export function defaultJobSelection(jobs: readonly CandidateQueueJob[]): string[] {
  return jobs.length > 0 ? [jobs[0].identity] : [];
}

export function normalizedIdentityFor(ecosystem: "npm" | "pypi", pkg: string): string {
  return `${ecosystem}:${normalizePackageName(ecosystem, pkg)}`;
}
