// lib/decision.ts
// Pure, client-safe decision rules shared by UI, advice API and optimization.
import { formatBytes, formatDuration } from "./format";
import type { Ecosystem, Receipt } from "./types";
import { isValidEcosystem, isValidReceiptId, validatePackageSpec } from "./validate";
import {
  getSupportedPairByMembers,
  identityKey,
  normalizePackageName,
  type CuratedPair,
} from "./alternatives";

export const BYTES_PER_MB = 1024 * 1024;
/** 1 TiB: anything above this is treated as an absurd malformed budget. */
export const MAX_BUDGET_BYTES = 1024 * 1024 * 1024 * 1024;

export type Validation<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export interface CompactEvidence {
  id: string;
  ecosystem: Ecosystem;
  /** Canonical normalized package name. */
  pkg: string;
  /** Exact resolved version, never a dist-tag such as "latest". */
  resolvedVersion: string;
  createdAt: string;
  /** Positive finite safe-integer apparent bytes. */
  diskBytes: number;
  depCount: number;
  /** Omitted when unknown/unavailable (null, non-finite, negative). */
  installMs?: number;
  /** Omitted when unknown/unavailable. */
  hasInstallScripts?: boolean;
  status: "MEASURED";
}

export type CompactOutcome = Validation<CompactEvidence>;

// Strict SemVer 2.0.0 (no leading zeroes, no empty prerelease/build identifiers).
const NPM_EXACT_VERSION_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const PYPI_EXACT_VERSION_RE =
  /^\d+(?:\.\d+){0,3}(?:(?:a|b|rc|post|dev)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/i;
const ISO_UTC_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

export function isExactResolvedVersion(
  ecosystem: Ecosystem,
  version: unknown
): version is string {
  if (typeof version !== "string") return false;
  if (ecosystem === "npm") return NPM_EXACT_VERSION_RE.test(version);
  return PYPI_EXACT_VERSION_RE.test(version);
}

function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = ISO_UTC_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return false;
  const d = new Date(parsed);
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day &&
    d.getUTCHours() === hour &&
    d.getUTCMinutes() === minute &&
    d.getUTCSeconds() === second
  );
}

function isPositiveSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value > 0
  );
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

/**
 * Convert a raw Receipt into compact rankable evidence. Rejects failed,
 * timed-out, malformed, non-measured and version-inconsistent receipts.
 * Never mutates the input Receipt.
 */
export function toCompactEvidence(receipt: Receipt): CompactOutcome {
  if (!receipt || typeof receipt !== "object") {
    return { ok: false, error: "Receipt is malformed." };
  }
  if (receipt.status !== "MEASURED") {
    return {
      ok: false,
      error: `Receipt status ${String(receipt.status)} is not eligible.`,
    };
  }
  if (!isValidEcosystem(receipt.ecosystem)) {
    return { ok: false, error: "Receipt ecosystem is invalid." };
  }
  if (typeof receipt.id !== "string" || !isValidReceiptId(receipt.id)) {
    return { ok: false, error: "Receipt ID is invalid." };
  }
  if (typeof receipt.pkg !== "string" || receipt.pkg.trim().length === 0) {
    return { ok: false, error: "Receipt package name is invalid." };
  }

  const ecosystem = receipt.ecosystem;
  const normalizedPkg = normalizePackageName(ecosystem, receipt.pkg);
  const parsedPkg = validatePackageSpec(receipt.pkg, ecosystem);
  if (
    !parsedPkg.ok ||
    parsedPkg.version !== "latest" ||
    parsedPkg.pkg !== normalizedPkg
  ) {
    return { ok: false, error: "Receipt package identity is invalid." };
  }

  if (!isExactResolvedVersion(ecosystem, receipt.resolvedVersion)) {
    return {
      ok: false,
      error: "Receipt resolved version is not an exact version.",
    };
  }

  // When a requested spec is present, enforce identity and exact-pin match.
  if (receipt.requestedSpec !== undefined && receipt.requestedSpec !== null) {
    if (typeof receipt.requestedSpec !== "string") {
      return { ok: false, error: "Receipt requested spec is invalid." };
    }
    if (receipt.requestedSpec.length > 0) {
      const parsedSpec = validatePackageSpec(receipt.requestedSpec, ecosystem);
      if (!parsedSpec.ok || parsedSpec.pkg !== normalizedPkg) {
        return { ok: false, error: "Receipt requested spec identity mismatch." };
      }
      const isPinned = isExactResolvedVersion(ecosystem, parsedSpec.version);
      // validatePackageSpec normalizes version case (npm lowercases versions),
      // so compare normalized pins against the stored resolved version.
      const pinnedMatches =
        parsedSpec.version.toLowerCase() ===
        receipt.resolvedVersion.toLowerCase();
      if (isPinned && !pinnedMatches) {
        return {
          ok: false,
          error: "Receipt requested version does not match resolved version.",
        };
      }
    } else {
      return { ok: false, error: "Receipt requested spec is invalid." };
    }
  }

  if (!isPositiveSafeInteger(receipt.diskBytes)) {
    return {
      ok: false,
      error: "Receipt diskBytes must be a positive finite safe integer.",
    };
  }
  if (!isNonNegativeSafeInteger(receipt.depCount)) {
    return {
      ok: false,
      error: "Receipt depCount must be a non-negative finite safe integer.",
    };
  }
  if (!isValidIsoDate(receipt.createdAt)) {
    return { ok: false, error: "Receipt createdAt is invalid." };
  }

  const evidence: CompactEvidence = {
    id: receipt.id,
    ecosystem,
    pkg: normalizedPkg,
    resolvedVersion: receipt.resolvedVersion,
    createdAt: receipt.createdAt,
    diskBytes: receipt.diskBytes,
    depCount: receipt.depCount,
    status: "MEASURED",
  };

  if (
    typeof receipt.installMs === "number" &&
    Number.isFinite(receipt.installMs) &&
    receipt.installMs >= 0
  ) {
    evidence.installMs = receipt.installMs;
  }
  if (typeof receipt.hasInstallScripts === "boolean") {
    evidence.hasInstallScripts = receipt.hasInstallScripts;
  }

  return { ok: true, value: evidence };
}

/**
 * Runtime validation for compact evidence arriving from storage or a client.
 * Returns a fresh normalized copy; never mutates the input.
 */
export function validateCompactEvidence(value: unknown): CompactOutcome {
  if (!value || typeof value !== "object") {
    return { ok: false, error: "Evidence is malformed." };
  }
  const v = value as Record<string, unknown>;
  if (v.status !== "MEASURED") {
    return { ok: false, error: "Evidence status is not MEASURED." };
  }
  if (typeof v.ecosystem !== "string" || !isValidEcosystem(v.ecosystem)) {
    return { ok: false, error: "Evidence ecosystem is invalid." };
  }
  const ecosystem = v.ecosystem;
  if (typeof v.id !== "string" || !isValidReceiptId(v.id)) {
    return { ok: false, error: "Evidence receipt ID is invalid." };
  }
  if (typeof v.pkg !== "string" || v.pkg.trim().length === 0) {
    return { ok: false, error: "Evidence package name is invalid." };
  }
  const normalizedPkg = normalizePackageName(ecosystem, v.pkg);
  const parsedPkg = validatePackageSpec(v.pkg, ecosystem);
  if (
    !parsedPkg.ok ||
    parsedPkg.version !== "latest" ||
    parsedPkg.pkg !== normalizedPkg ||
    v.pkg !== normalizedPkg
  ) {
    return { ok: false, error: "Evidence package identity is invalid." };
  }
  if (!isExactResolvedVersion(ecosystem, v.resolvedVersion)) {
    return {
      ok: false,
      error: "Evidence resolved version is not an exact version.",
    };
  }
  if (!isValidIsoDate(v.createdAt)) {
    return { ok: false, error: "Evidence createdAt is invalid." };
  }
  if (!isPositiveSafeInteger(v.diskBytes)) {
    return {
      ok: false,
      error: "Evidence diskBytes must be a positive finite safe integer.",
    };
  }
  if (!isNonNegativeSafeInteger(v.depCount)) {
    return {
      ok: false,
      error: "Evidence depCount must be a non-negative finite safe integer.",
    };
  }

  const evidence: CompactEvidence = {
    id: v.id,
    ecosystem,
    pkg: normalizedPkg,
    resolvedVersion: v.resolvedVersion,
    createdAt: v.createdAt,
    diskBytes: v.diskBytes,
    depCount: v.depCount,
    status: "MEASURED",
  };
  if (
    typeof v.installMs === "number" &&
    Number.isFinite(v.installMs) &&
    v.installMs >= 0
  ) {
    evidence.installMs = v.installMs;
  }
  if (typeof v.hasInstallScripts === "boolean") {
    evidence.hasInstallScripts = v.hasInstallScripts;
  }
  return { ok: true, value: evidence };
}

export type BudgetInput = { bytes: number } | { mb: number };

/** Convert decimal MB to integer bytes using the 1 MB = 1,048,576 byte rule. */
export function mbToBytesNormalized(mb: unknown): Validation<number> {
  if (typeof mb !== "number" || !Number.isFinite(mb) || mb < 0) {
    return { ok: false, error: "Budget MB must be a non-negative finite number." };
  }
  const rawBytes = mb * BYTES_PER_MB;
  if (!Number.isFinite(rawBytes)) {
    return { ok: false, error: "Budget is too large." };
  }
  const bytes = Math.round(rawBytes);
  if (!Number.isSafeInteger(bytes) || bytes > MAX_BUDGET_BYTES) {
    return { ok: false, error: "Budget is absurdly large." };
  }
  return { ok: true, value: bytes };
}

/** Validate an optional budget and normalize it to integer bytes. */
export function normalizeBudget(
  input: BudgetInput | null | undefined
): Validation<number | null> {
  if (input === null || input === undefined) {
    return { ok: true, value: null };
  }
  if (typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Budget is malformed." };
  }
  const record = input as Record<string, unknown>;
  const hasBytes = Object.prototype.hasOwnProperty.call(record, "bytes");
  const hasMb = Object.prototype.hasOwnProperty.call(record, "mb");
  if (hasBytes === hasMb) {
    return { ok: false, error: "Budget must specify exactly bytes or mb." };
  }
  if (hasMb) {
    return mbToBytesNormalized(record.mb);
  }
  const bytes = record.bytes;
  if (
    typeof bytes !== "number" ||
    !Number.isFinite(bytes) ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    bytes > MAX_BUDGET_BYTES
  ) {
    return {
      ok: false,
      error: "Budget bytes must be a non-negative finite safe integer.",
    };
  }
  return { ok: true, value: bytes };
}

/** Strict "under budget" comparison: equal is NOT under. */
export function meetsBudget(diskBytes: number, budgetBytes: number): boolean {
  return diskBytes < budgetBytes;
}

export interface EvidenceLink {
  id: string;
  href: string;
  ecosystem: Ecosystem;
  pkg: string;
  version: string;
}

export function buildEvidenceLink(evidence: {
  id: string;
  ecosystem: Ecosystem;
  pkg: string;
  resolvedVersion: string;
}): EvidenceLink {
  return {
    id: evidence.id,
    href: `/r/${evidence.id}`,
    ecosystem: evidence.ecosystem,
    pkg: evidence.pkg,
    version: evidence.resolvedVersion,
  };
}

export function formatPkgWithVersion(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): string {
  return ecosystem === "pypi" ? `${pkg}==${version}` : `${pkg}@${version}`;
}

function sameEvidence(a: CompactEvidence, b: CompactEvidence): boolean {
  return (
    a.id === b.id &&
    a.ecosystem === b.ecosystem &&
    a.pkg === b.pkg &&
    a.resolvedVersion === b.resolvedVersion &&
    a.createdAt === b.createdAt &&
    a.diskBytes === b.diskBytes &&
    a.depCount === b.depCount &&
    a.installMs === b.installMs &&
    a.hasInstallScripts === b.hasInstallScripts &&
    a.status === b.status
  );
}

export interface ComparisonSuccess {
  ok: true;
  base: CompactEvidence;
  candidate: CompactEvidence;
  /** base.diskBytes - candidate.diskBytes. Positive = candidate smaller. */
  savedBytes: number;
  /** 100 * savedBytes / base.diskBytes. Signed. */
  savedPct: number;
  /** candidate.depCount - base.depCount. Negative = candidate has fewer deps. */
  depDelta: number;
  /** candidate.installMs - base.installMs. Null if either side is unknown. */
  installDeltaMs: number | null;
  /** Which side is smaller by disk (candidate role vs base role). */
  smaller: "base" | "candidate" | "tie";
  budgetBytes: number | null;
  /** True when diskBytes < budgetBytes (strict). Null when no budget. */
  baseFits: boolean | null;
  candidateFits: boolean | null;
  evidenceLinks: {
    base: EvidenceLink;
    candidate: EvidenceLink;
  };
}

export interface CompareFailure {
  ok: false;
  error: string;
}

export type CompareOutcome = ComparisonSuccess | CompareFailure;

/**
 * Compare two measured compact evidence records. Does not mutate inputs.
 * Returns signed savedBytes/savedPct and separate candidate-minus-base deltas
 * for dependencies and install time.
 */
export function compareMeasured(
  baseInput: CompactEvidence,
  candidateInput: CompactEvidence,
  budgetInput?: BudgetInput | null
): CompareOutcome {
  const baseValidated = validateCompactEvidence(baseInput);
  if (!baseValidated.ok) {
    return { ok: false, error: `Baseline: ${baseValidated.error}` };
  }
  const candidateValidated = validateCompactEvidence(candidateInput);
  if (!candidateValidated.ok) {
    return { ok: false, error: `Candidate: ${candidateValidated.error}` };
  }
  const budget = normalizeBudget(budgetInput);
  if (!budget.ok) {
    return { ok: false, error: budget.error };
  }

  const base = baseValidated.value;
  const candidate = candidateValidated.value;
  if (base.id === candidate.id && !sameEvidence(base, candidate)) {
    return {
      ok: false,
      error: "Conflicting evidence records share the same receipt ID.",
    };
  }
  const savedBytes = base.diskBytes - candidate.diskBytes;
  const savedPct = (100 * savedBytes) / base.diskBytes;
  const depDelta = candidate.depCount - base.depCount;

  const baseInstallMs =
    typeof base.installMs === "number" ? base.installMs : null;
  const candidateInstallMs =
    typeof candidate.installMs === "number" ? candidate.installMs : null;
  const installDeltaMs =
    baseInstallMs !== null && candidateInstallMs !== null
      ? candidateInstallMs - baseInstallMs
      : null;

  const smaller: "base" | "candidate" | "tie" =
    savedBytes > 0 ? "candidate" : savedBytes < 0 ? "base" : "tie";

  const budgetBytes = budget.value;
  const baseFits =
    budgetBytes === null ? null : meetsBudget(base.diskBytes, budgetBytes);
  const candidateFits =
    budgetBytes === null ? null : meetsBudget(candidate.diskBytes, budgetBytes);

  return {
    ok: true,
    base,
    candidate,
    savedBytes,
    savedPct,
    depDelta,
    installDeltaMs,
    smaller,
    budgetBytes,
    baseFits,
    candidateFits,
    evidenceLinks: {
      base: buildEvidenceLink(base),
      candidate: buildEvidenceLink(candidate),
    },
  };
}

export type PairDecisionCode =
  | "candidate-smaller"
  | "base-smaller"
  | "tie"
  | "candidate-fits-only"
  | "base-fits-only"
  | "neither-fits"
  | "missing-evidence"
  | "unsupported-pair"
  | "invalid";

export interface PairDecision {
  ok: boolean;
  /** Role of the recommended side, or "none" when no recommendation exists. */
  winner: "base" | "candidate" | "tie" | "none";
  code: PairDecisionCode;
  pair: CuratedPair | null;
  /** Numeric comparison; present whenever both evidence records are valid. */
  comparison: ComparisonSuccess | null;
  error?: string;
}

function smallerWinner(
  comparison: ComparisonSuccess
): { winner: "base" | "candidate" | "tie"; code: PairDecisionCode } {
  if (comparison.savedBytes > 0) {
    return { winner: "candidate", code: "candidate-smaller" };
  }
  if (comparison.savedBytes < 0) {
    return { winner: "base", code: "base-smaller" };
  }
  return { winner: "tie", code: "tie" };
}

/**
 * Deterministic winner rule shared by curated pairs and discovered manifest
 * alternatives:
 * - one side fits budget -> that side wins
 * - both fit / no budget -> smaller disk wins, tie on equal
 * - neither fits -> no winner
 */
export function pickComparisonWinner(
  savedBytes: number,
  baseFits: boolean | null,
  candidateFits: boolean | null
): { winner: "base" | "candidate" | "tie" | "none"; code: PairDecisionCode } {
  if (baseFits !== null && candidateFits !== null) {
    if (!baseFits && !candidateFits) {
      return { winner: "none", code: "neither-fits" };
    }
    if (baseFits && !candidateFits) {
      return { winner: "base", code: "base-fits-only" };
    }
    if (!baseFits && candidateFits) {
      return { winner: "candidate", code: "candidate-fits-only" };
    }
  }
  if (savedBytes > 0) {
    return { winner: "candidate", code: "candidate-smaller" };
  }
  if (savedBytes < 0) {
    return { winner: "base", code: "base-smaller" };
  }
  return { winner: "tie", code: "tie" };
}

/**
 * Deterministic rule for a curated supported pair:
 * - one fits budget -> that side wins
 * - both fit -> smaller disk wins, equal is a tie
 * - neither fits -> no winner ("neither-fits")
 * - missing evidence -> no winner
 * - unsupported/non-equivalent pairs -> numeric comparison only, no winner
 * Pinned/historical baselines are never swapped for a latest alias; both sides
 * keep their exact resolved versions and separate /r/<id> evidence links.
 */
export function decideSupportedPair(params: {
  base: CompactEvidence | null | undefined;
  candidate: CompactEvidence | null | undefined;
  budget?: BudgetInput | null;
}): PairDecision {
  const { base: baseInput, candidate: candidateInput } = params;
  if (!baseInput || !candidateInput) {
    return {
      ok: true,
      winner: "none",
      code: "missing-evidence",
      pair: null,
      comparison: null,
    };
  }

  const baseValidated = validateCompactEvidence(baseInput);
  if (!baseValidated.ok) {
    return {
      ok: false,
      winner: "none",
      code: "invalid",
      pair: null,
      comparison: null,
      error: baseValidated.error,
    };
  }
  const candidateValidated = validateCompactEvidence(candidateInput);
  if (!candidateValidated.ok) {
    return {
      ok: false,
      winner: "none",
      code: "invalid",
      pair: null,
      comparison: null,
      error: candidateValidated.error,
    };
  }

  const comparison = compareMeasured(
    baseValidated.value,
    candidateValidated.value,
    params.budget
  );
  if (!comparison.ok) {
    return {
      ok: false,
      winner: "none",
      code: "invalid",
      pair: null,
      comparison: null,
      error: comparison.error,
    };
  }

  const pair = getSupportedPairByMembers(
    comparison.base.ecosystem,
    comparison.base.pkg,
    comparison.candidate.ecosystem,
    comparison.candidate.pkg
  );
  if (!pair) {
    return {
      ok: true,
      winner: "none",
      code: "unsupported-pair",
      pair: null,
      comparison,
    };
  }

  if (comparison.budgetBytes !== null) {
    if (!comparison.baseFits && !comparison.candidateFits) {
      return {
        ok: true,
        winner: "none",
        code: "neither-fits",
        pair,
        comparison,
      };
    }
    if (comparison.baseFits && !comparison.candidateFits) {
      return {
        ok: true,
        winner: "base",
        code: "base-fits-only",
        pair,
        comparison,
      };
    }
    if (!comparison.baseFits && comparison.candidateFits) {
      return {
        ok: true,
        winner: "candidate",
        code: "candidate-fits-only",
        pair,
        comparison,
      };
    }
  }

  const smaller = smallerWinner(comparison);
  return {
    ok: true,
    winner: smaller.winner,
    code: smaller.code,
    pair,
    comparison,
  };
}

export interface DeltaDescription<TDirection extends string> {
  direction: TDirection;
  text: string;
}

/**
 * Describe a signed disk saving. Positive saved bytes = candidate smaller.
 * Uses bytes/KB formatting so tiny positive differences never round to
 * "0 MB saved".
 */
export function describeDiskDelta(
  savedBytes: number
): DeltaDescription<"smaller" | "larger" | "equal" | "unknown"> {
  if (!Number.isFinite(savedBytes)) {
    return { direction: "unknown", text: "Size difference unavailable" };
  }
  if (savedBytes > 0) {
    return { direction: "smaller", text: `${formatBytes(savedBytes)} smaller` };
  }
  if (savedBytes < 0) {
    return {
      direction: "larger",
      text: `${formatBytes(Math.abs(savedBytes))} larger`,
    };
  }
  return { direction: "equal", text: "Same size" };
}

/**
 * Describe candidate-minus-base dependency delta.
 * Negative = candidate has fewer dependencies; positive = more.
 */
export function describeDepDelta(
  depDelta: number
): DeltaDescription<"fewer" | "more" | "same" | "unknown"> {
  if (!Number.isFinite(depDelta)) {
    return { direction: "unknown", text: "Dependency difference unavailable" };
  }
  const abs = Math.abs(depDelta);
  const unit = abs === 1 ? "dep" : "deps";
  if (depDelta < 0) {
    return { direction: "fewer", text: `${abs} fewer ${unit}` };
  }
  if (depDelta > 0) {
    return { direction: "more", text: `${abs} more ${unit}` };
  }
  return { direction: "same", text: "Same dependency count" };
}

/**
 * Describe candidate-minus-base cold install delta.
 * Negative = candidate faster; positive = candidate slower. Never labels a
 * time gap as an improvement without checking direction.
 */
export function describeTimeDelta(
  installDeltaMs: number | null | undefined
): DeltaDescription<"faster" | "slower" | "same" | "unknown"> {
  if (
    installDeltaMs === null ||
    installDeltaMs === undefined ||
    !Number.isFinite(installDeltaMs)
  ) {
    return { direction: "unknown", text: "Cold install time unavailable" };
  }
  if (installDeltaMs < 0) {
    return {
      direction: "faster",
      text: `${formatDuration(Math.abs(installDeltaMs))} faster`,
    };
  }
  if (installDeltaMs > 0) {
    return {
      direction: "slower",
      text: `${formatDuration(installDeltaMs)} slower`,
    };
  }
  return { direction: "same", text: "Same cold install time" };
}

/**
 * Latest measured receipt per ecosystem + package from a candidate list.
 * Excludes FAILED and TIMED_OUT_HEAVY receipts, deduplicates by
 * ecosystem + normalized package using createdAt (ties broken by id), and
 * returns newest first.
 */
export function dedupeLatestMeasured(
  receipts: readonly Receipt[]
): CompactEvidence[] {
  const byKey = new Map<
    string,
    { evidence: CompactEvidence; timestamp: number }
  >();
  for (const receipt of receipts) {
    const converted = toCompactEvidence(receipt);
    if (!converted.ok) continue;
    const evidence = converted.value;
    const key = identityKey(evidence.ecosystem, evidence.pkg);
    const timestamp = Date.parse(evidence.createdAt);
    const existing = byKey.get(key);
    if (
      !existing ||
      timestamp > existing.timestamp ||
      (timestamp === existing.timestamp && evidence.id > existing.evidence.id)
    ) {
      byKey.set(key, { evidence, timestamp });
    }
  }
  return [...byKey.values()]
    .map((entry) => entry.evidence)
    .sort(
      (a, b) =>
        Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
}
