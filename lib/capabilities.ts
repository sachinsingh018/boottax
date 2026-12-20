// lib/capabilities.ts
// Pure, deterministic capability matching. No network, storage, VM or AI calls.
// Catalog data is server-side (lib/capability-catalog.server.ts) and passed in.
import { normalizePackageName } from "./alternatives";
import {
  formatPkgWithVersion,
  toCompactEvidence,
  type CompactEvidence,
} from "./decision";
import type { Ecosystem, Receipt } from "./types";

export type CapabilitySupport = "supported" | "conditional" | "unsupported" | "unknown";
export type MigrationCost = "low" | "medium" | "high";

export interface RuntimeTarget {
  node?: string;
  python?: string;
}

export interface CapabilityRuntimeRequirement {
  runtime: "node" | "python";
  range: string;
}

export interface CapabilityDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly runtimeRequirement?: CapabilityRuntimeRequirement;
}

export interface CapabilityAssertion {
  readonly support: CapabilitySupport;
  readonly source: string;
  readonly applicableVersions: string;
  readonly condition?: string;
  readonly note?: string;
}

export interface CapabilityNativeDetails {
  readonly minRuntime: string;
  readonly setup: string;
  readonly noPackageRequired: true;
}

export interface CapabilityPackage {
  /** Stable identity: `${ecosystem}:${normalizedPkg}` or `native:${family}:${name}`. */
  readonly id: string;
  readonly kind: "package" | "native";
  readonly ecosystem?: Ecosystem;
  readonly pkg?: string;
  readonly name: string;
  readonly family: string;
  readonly reviewedVersion: string | null;
  readonly runtime?: RuntimeTarget;
  readonly migrationCost: MigrationCost;
  readonly summary: string;
  readonly docsUrl: string;
  readonly capabilities: Readonly<Record<string, CapabilityAssertion>>;
  readonly native?: CapabilityNativeDetails;
}

export interface CapabilityFamily {
  readonly id: string;
  readonly label: string;
  readonly capabilities: readonly CapabilityDefinition[];
}

export interface CapabilityCatalog {
  readonly version: string;
  readonly families: readonly CapabilityFamily[];
  readonly packages: Readonly<Record<string, CapabilityPackage>>;
}

export const CAPABILITY_SUPPORT_LABELS: Readonly<Record<CapabilitySupport, string>> = {
  supported: "Supported",
  conditional: "Conditional",
  unsupported: "Unsupported",
  unknown: "Unknown",
};

export const MIGRATION_COST_RANK: Readonly<Record<MigrationCost, number>> = {
  low: 0,
  medium: 1,
  high: 2,
};

export const MIGRATION_COST_LABELS: Readonly<Record<MigrationCost, string>> = {
  low: "Low migration cost",
  medium: "Medium migration cost",
  high: "High migration cost",
};

/** Reviewed runtime baseline for matching (Node 24 / Python 3.13). */
export const DEFAULT_RUNTIME: Readonly<Required<RuntimeTarget>> = {
  node: "24.0.0",
  python: "3.13.0",
};

export const DEFAULT_MAX_CANDIDATE_AGE_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_CANDIDATES = 3;

export interface CapabilityEvaluation {
  capabilityId: string;
  label: string;
  status: CapabilitySupport;
  condition: string | null;
  source: string | null;
  applicableVersions: string | null;
  reason: string;
}

export interface PackageFitEvaluation {
  runtimeCompatible: boolean;
  runtimeReason: string | null;
  results: CapabilityEvaluation[];
  supportedAll: boolean;
  conditional: boolean;
  conditions: string[];
  failureReasons: string[];
}

export type CandidateReceiptStatus =
  | "measured"
  | "missing"
  | "partial"
  | "stale"
  | "invalid";

export interface CandidateReceiptClassification {
  status: CandidateReceiptStatus;
  evidence: CompactEvidence | null;
  receiptId: string | null;
  hasInstallScripts: boolean | null;
  hookCount: number | null;
  reason: string | null;
}

export interface FitCandidateLink {
  ecosystem: Ecosystem;
  pkg: string;
  caveat?: string;
  source?: string;
}

export interface FitCandidate {
  id: string;
  kind: "package";
  ecosystem: Ecosystem;
  pkg: string;
  name: string;
  reviewedVersion: string | null;
  pinnedSpec: string;
  migrationCost: MigrationCost;
  docsUrl: string;
  summary: string;
  receiptStatus: CandidateReceiptStatus;
  receiptStatusReason: string | null;
  evidence: CompactEvidence | null;
  hasInstallScripts: boolean | null;
  hookCount: number | null;
  receiptId: string | null;
  capabilityResults: CapabilityEvaluation[];
  qualified: boolean;
  conditional: boolean;
  conditions: string[];
  reasons: string[];
  runtimeCompatible: boolean;
  byteComparisonComparable: boolean;
  savedBytes: number | null;
  savedPct: number | null;
  rank: number | null;
  tiedOnBytes: boolean;
  caveat: string | null;
  source: string | null;
}

export interface FitNativeOption {
  id: string;
  name: string;
  family: string;
  minRuntime: string;
  setup: string;
  migrationCost: MigrationCost;
  docsUrl: string;
  summary: string;
  noPackageRequired: true;
  runtimeCompatible: boolean;
  capabilityResults: CapabilityEvaluation[];
  qualified: boolean;
  conditional: boolean;
  conditions: string[];
  reasons: string[];
}

export interface FitComparison {
  outcome:
    | "original-smallest"
    | "candidate-smaller"
    | "tie"
    | "no-measured-candidates"
    | "incomparable";
  winner: "original" | "candidate" | "tie" | "none";
  winnerIds: string[];
  originalBytes: number;
  smallestCandidateBytes: number | null;
  tiedCandidateIds: string[];
  savingsBytes: number | null;
  savingsPct: number | null;
  noBenefit: boolean;
}

export interface FitResult {
  state: "ok" | "no-selection" | "unsupported" | "partial" | "invalid";
  reason?: string;
  base?: CompactEvidence;
  baseFresh?: boolean;
  family?: { id: string; label: string };
  capabilities?: readonly CapabilityDefinition[];
  selectedCapabilities?: string[];
  runtime: RuntimeTarget;
  original?: {
    receiptId: string;
    pkg: string;
    ecosystem: Ecosystem;
    resolvedVersion: string;
    bytes: number;
    depCount: number;
    capabilityResults: CapabilityEvaluation[];
    allSelectedSupported: boolean;
    conditions: string[];
  };
  ranked: FitCandidate[];
  unmeasured: FitCandidate[];
  shortlist: FitCandidate[];
  conditional: FitCandidate[];
  excluded: FitCandidate[];
  incomparable: FitCandidate[];
  nativeOptions: FitNativeOption[];
  nativeExcluded: FitNativeOption[];
  comparison: FitComparison;
  warnings: string[];
  unreviewedRelationshipCount: number;
}

export interface MatchCapabilitiesInput {
  base: unknown;
  selectedCapabilities: readonly string[];
  catalog: CapabilityCatalog;
  relationships?: readonly FitCandidateLink[];
  /** Keyed by `${ecosystem}:${normalizedPkg}`. Values may be raw Receipts or CompactEvidence. */
  candidateReceipts?: Readonly<Record<string, unknown>>;
  runtime?: RuntimeTarget;
  nowMs?: number;
  maxCandidateAgeMs?: number;
  maxCandidates?: number;
}

export function capabilityPackageIdentity(ecosystem: Ecosystem, pkg: string): string {
  return `${ecosystem}:${normalizePackageName(ecosystem, pkg)}`;
}

export function parseVersionParts(version: string): number[] | null {
  // Fail closed on prerelease/build suffixes: a numeric prefix must not satisfy a stable range.
  const match = version
    .trim()
    .replace(/^v/i, "")
    .match(/^(\d+(?:\.\d+)*)$/);
  if (!match) return null;
  return match[1].split(".").map((part) => Number(part));
}

function compareVersionParts(a: readonly number[], b: readonly number[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

export function versionInRange(version: string, range: string): boolean {
  const parsed = parseVersionParts(version);
  if (!parsed) return false;
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  for (const part of parts) {
    const match = part.match(/^(>=|>|<=|<)?(\d+(?:\.\d+){0,3})$/);
    if (!match) return false;
    const operator = match[1] ?? "";
    const target = parseVersionParts(match[2]);
    if (!target) return false;
    const cmp = compareVersionParts(parsed, target);
    if (operator === ">=" && cmp < 0) return false;
    if (operator === ">" && cmp <= 0) return false;
    if (operator === "<=" && cmp > 0) return false;
    if (operator === "<" && cmp >= 0) return false;
    if (operator === "" && cmp !== 0) return false;
  }
  return true;
}

function resolveRuntime(input: RuntimeTarget | undefined): Required<RuntimeTarget> {
  return {
    node: typeof input?.node === "string" && input.node.trim() ? input.node.trim() : DEFAULT_RUNTIME.node,
    python:
      typeof input?.python === "string" && input.python.trim()
        ? input.python.trim()
        : DEFAULT_RUNTIME.python,
  };
}

function checkRuntimeConstraint(
  constraints: RuntimeTarget | undefined,
  runtime: Required<RuntimeTarget>,
  label: string
): { ok: boolean; reason: string | null } {
  if (!constraints) return { ok: true, reason: null };
  for (const runtimeKey of ["node", "python"] as const) {
    const range = constraints[runtimeKey];
    if (!range) continue;
    const actual = runtime[runtimeKey];
    if (!actual || !versionInRange(actual, range)) {
      return {
        ok: false,
        reason: `${label} requires ${runtimeKey === "node" ? "Node" : "Python"} ${range}; target runtime is ${actual || "unspecified"}.`,
      };
    }
  }
  return { ok: true, reason: null };
}

export function getCapabilityOptions(
  catalog: CapabilityCatalog,
  ecosystem: Ecosystem,
  pkg: string
):
  | {
      supported: true;
      family: CapabilityFamily;
      package: CapabilityPackage;
      capabilities: readonly CapabilityDefinition[];
      nativeOptions: CapabilityPackage[];
    }
  | { supported: false; reason: string } {
  const pkgRecord = catalog.packages[capabilityPackageIdentity(ecosystem, pkg)];
  if (!pkgRecord || pkgRecord.kind !== "package") {
    return {
      supported: false,
      reason: `No reviewed capability catalog entry exists for ${ecosystem}:${normalizePackageName(ecosystem, pkg)}. Standard advice remains available.`,
    };
  }
  const family = catalog.families.find((item) => item.id === pkgRecord.family);
  if (!family) {
    return {
      supported: false,
      reason: `Capability family for ${pkgRecord.name} is unavailable.`,
    };
  }
  const nativeOptions = Object.values(catalog.packages).filter(
    (entry) => entry.kind === "native" && entry.family === family.id
  );
  return {
    supported: true,
    family,
    package: pkgRecord,
    capabilities: family.capabilities,
    nativeOptions,
  };
}

function evaluateCapabilityAssertion(
  definition: CapabilityDefinition,
  assertion: CapabilityAssertion | undefined,
  targetVersion: string | null
): CapabilityEvaluation {
  if (!assertion) {
    return {
      capabilityId: definition.id,
      label: definition.label,
      status: "unknown",
      condition: null,
      source: null,
      applicableVersions: null,
      reason: `No reviewed evidence for "${definition.label}".`,
    };
  }
  const source = typeof assertion.source === "string" && assertion.source.trim() ? assertion.source : null;
  const applicableVersions =
    typeof assertion.applicableVersions === "string" && assertion.applicableVersions.trim()
      ? assertion.applicableVersions
      : null;
  const base = {
    capabilityId: definition.id,
    label: definition.label,
    source,
    applicableVersions,
  };
  if (!source || !applicableVersions) {
    return {
      ...base,
      status: "unknown",
      condition: null,
      reason: `Evidence for "${definition.label}" lacks a source or applicable version range.`,
    };
  }
  const validSupport =
    assertion.support === "supported" ||
    assertion.support === "conditional" ||
    assertion.support === "unsupported" ||
    assertion.support === "unknown";
  if (!validSupport) {
    return {
      ...base,
      status: "unknown",
      condition: null,
      reason: `Evidence for "${definition.label}" has an unrecognized support state.`,
    };
  }
  if (targetVersion && !versionInRange(targetVersion, applicableVersions)) {
    return {
      ...base,
      status: "unknown",
      condition: null,
      reason: `Version ${targetVersion} is outside the reviewed evidence range (${applicableVersions}) for "${definition.label}".`,
    };
  }
  if (assertion.support === "conditional") {
    const condition = typeof assertion.condition === "string" && assertion.condition.trim()
      ? assertion.condition.trim()
      : null;
    if (!condition) {
      return {
        ...base,
        status: "unknown",
        condition: null,
        reason: `Conditional support for "${definition.label}" is missing its condition.`,
      };
    }
    return {
      ...base,
      status: "conditional",
      condition,
      reason: `Conditional: ${condition}`,
    };
  }
  if (assertion.support === "supported") {
    return {
      ...base,
      status: "supported",
      condition: null,
      reason: assertion.note?.trim() || `Documented support for "${definition.label}".`,
    };
  }
  if (assertion.support === "unsupported") {
    return {
      ...base,
      status: "unsupported",
      condition: null,
      reason: assertion.note?.trim() || `Documented as unsupported for "${definition.label}".`,
    };
  }
  return {
    ...base,
    status: "unknown",
    condition: null,
    reason: `Unknown support: ${assertion.note?.trim() || `no reviewed evidence for "${definition.label}".`}`,
  };
}

export function evaluatePackageFit(
  catalog: CapabilityCatalog,
  pkg: CapabilityPackage,
  selectedCapabilityIds: readonly string[],
  runtimeInput: RuntimeTarget | undefined,
  targetVersion: string | null
): PackageFitEvaluation {
  const runtime = resolveRuntime(runtimeInput);
  const family = catalog.families.find((item) => item.id === pkg.family);
  const definitions = family?.capabilities ?? [];
  const definitionById = new Map(definitions.map((definition) => [definition.id, definition]));
  const runtimeCheck = checkRuntimeConstraint(pkg.runtime, runtime, pkg.name);
  const results: CapabilityEvaluation[] = [];
  const conditions: string[] = [];
  const failureReasons: string[] = [];

  for (const capabilityId of selectedCapabilityIds) {
    const definition = definitionById.get(capabilityId);
    if (!definition) {
      const evaluation: CapabilityEvaluation = {
        capabilityId,
        label: capabilityId,
        status: "unknown",
        condition: null,
        source: null,
        applicableVersions: null,
        reason: `Capability "${capabilityId}" is not defined for this package family.`,
      };
      results.push(evaluation);
      failureReasons.push(evaluation.reason);
      continue;
    }
    const assertion = pkg.capabilities[capabilityId];
    let evaluation = evaluateCapabilityAssertion(definition, assertion, targetVersion);
    if (definition.runtimeRequirement) {
      const requirement = definition.runtimeRequirement;
      const check = checkRuntimeConstraint(
        { [requirement.runtime]: requirement.range },
        runtime,
        `Capability "${definition.label}"`
      );
      if (!check.ok) {
        evaluation = {
          ...evaluation,
          status: "unsupported",
          condition: null,
          reason: check.reason ?? `Runtime mismatch for "${definition.label}".`,
        };
      }
    }
    results.push(evaluation);
    if (evaluation.status === "conditional" && evaluation.condition) {
      conditions.push(`${definition.label}: ${evaluation.condition}`);
    }
    if (evaluation.status === "unsupported" || evaluation.status === "unknown") {
      failureReasons.push(`${definition.label}: ${evaluation.reason}`);
    }
  }
  if (!runtimeCheck.ok && runtimeCheck.reason) {
    failureReasons.unshift(runtimeCheck.reason);
  }

  const supportedAll =
    runtimeCheck.ok &&
    results.length > 0 &&
    results.every((result) => result.status === "supported");
  const hasConditional = results.some((result) => result.status === "conditional");
  const conditional =
    runtimeCheck.ok &&
    results.length > 0 &&
    hasConditional &&
    results.every(
      (result) => result.status === "supported" || result.status === "conditional"
    );

  return {
    runtimeCompatible: runtimeCheck.ok,
    runtimeReason: runtimeCheck.reason,
    results,
    supportedAll,
    conditional,
    conditions,
    failureReasons,
  };
}

export function classifyCandidateReceipt(
  raw: unknown,
  expectedEcosystem: Ecosystem,
  expectedPkg: string,
  nowMs: number,
  maxAgeMs: number
): CandidateReceiptClassification {
  if (raw === undefined || raw === null) {
    return {
      status: "missing",
      evidence: null,
      receiptId: null,
      hasInstallScripts: null,
      hookCount: null,
      reason: "No saved measured receipt is cached for this candidate.",
    };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return {
      status: "invalid",
      evidence: null,
      receiptId: null,
      hasInstallScripts: null,
      hookCount: null,
      reason: "Candidate receipt payload is malformed.",
    };
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.status === "string" && record.status !== "MEASURED") {
    return {
      status: "partial",
      evidence: null,
      receiptId: typeof record.id === "string" ? record.id : null,
      hasInstallScripts: typeof record.hasInstallScripts === "boolean" ? record.hasInstallScripts : null,
      hookCount: Array.isArray(record.installHooks) ? record.installHooks.length : null,
      reason: `Cached candidate is a ${record.status} partial estimate, not a complete measurement.`,
    };
  }
  const compact = toCompactEvidence(raw as Receipt);
  if (!compact.ok) {
    return {
      status: "invalid",
      evidence: null,
      receiptId: typeof record.id === "string" ? record.id : null,
      hasInstallScripts: typeof record.hasInstallScripts === "boolean" ? record.hasInstallScripts : null,
      hookCount: Array.isArray(record.installHooks) ? record.installHooks.length : null,
      reason: `Candidate receipt is invalid: ${compact.error}`,
    };
  }
  const normalizedExpected = normalizePackageName(expectedEcosystem, expectedPkg);
  if (
    compact.value.ecosystem !== expectedEcosystem ||
    compact.value.pkg !== normalizedExpected
  ) {
    return {
      status: "invalid",
      evidence: null,
      receiptId: compact.value.id,
      hasInstallScripts: null,
      hookCount: null,
      reason: "Candidate receipt identity does not match the reviewed candidate.",
    };
  }
  const createdMs = Date.parse(compact.value.createdAt);
  const ageMs = nowMs - createdMs;
  if (!Number.isFinite(ageMs)) {
    return {
      status: "invalid",
      evidence: null,
      receiptId: compact.value.id,
      hasInstallScripts: typeof record.hasInstallScripts === "boolean" ? record.hasInstallScripts : null,
      hookCount: Array.isArray(record.installHooks) ? record.installHooks.length : null,
      reason: "Candidate receipt timestamp is invalid.",
    };
  }
  if (ageMs < -5 * 60 * 1000) {
    return {
      status: "invalid",
      evidence: null,
      receiptId: compact.value.id,
      hasInstallScripts: typeof record.hasInstallScripts === "boolean" ? record.hasInstallScripts : null,
      hookCount: Array.isArray(record.installHooks) ? record.installHooks.length : null,
      reason: "Candidate receipt timestamp is in the future.",
    };
  }
  if (ageMs >= maxAgeMs) {
    return {
      status: "stale",
      evidence: compact.value,
      receiptId: compact.value.id,
      hasInstallScripts: typeof record.hasInstallScripts === "boolean" ? record.hasInstallScripts : null,
      hookCount: Array.isArray(record.installHooks) ? record.installHooks.length : null,
      reason: "Cached candidate receipt is older than 24 hours and needs a fresh run.",
    };
  }
  return {
    status: "measured",
    evidence: compact.value,
    receiptId: compact.value.id,
    hasInstallScripts: typeof record.hasInstallScripts === "boolean" ? record.hasInstallScripts : null,
    hookCount: Array.isArray(record.installHooks) ? record.installHooks.length : null,
    reason: null,
  };
}

function emptyComparison(originalBytes: number): FitComparison {
  return {
    outcome: "no-measured-candidates",
    winner: "none",
    winnerIds: [],
    originalBytes,
    smallestCandidateBytes: null,
    tiedCandidateIds: [],
    savingsBytes: null,
    savingsPct: null,
    noBenefit: true,
  };
}

function emptyFitBase(
  state: FitResult["state"],
  runtime: RuntimeTarget,
  reason: string,
  extra: Partial<FitResult> = {}
): FitResult {
  return {
    state,
    reason,
    runtime,
    ranked: [],
    unmeasured: [],
    shortlist: [],
    conditional: [],
    excluded: [],
    incomparable: [],
    nativeOptions: [],
    nativeExcluded: [],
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
    warnings: [],
    unreviewedRelationshipCount: 0,
    ...extra,
  };
}

function candidateSortKey(candidate: {
  diskBytes?: number;
  migrationCost: MigrationCost;
  depCount?: number;
  id: string;
}): [number, number, number, string] {
  return [
    candidate.diskBytes ?? Number.POSITIVE_INFINITY,
    MIGRATION_COST_RANK[candidate.migrationCost],
    candidate.depCount ?? Number.POSITIVE_INFINITY,
    candidate.id,
  ];
}

function compareCandidates(a: FitCandidate, b: FitCandidate): number {
  const [abytes, acost, adeps, aid] = candidateSortKey({
    diskBytes: a.evidence?.diskBytes,
    migrationCost: a.migrationCost,
    depCount: a.evidence?.depCount,
    id: a.id,
  });
  const [bbytes, bcost, bdeps, bid] = candidateSortKey({
    diskBytes: b.evidence?.diskBytes,
    migrationCost: b.migrationCost,
    depCount: b.evidence?.depCount,
    id: b.id,
  });
  if (abytes !== bbytes) return abytes < bbytes ? -1 : 1;
  if (acost !== bcost) return acost < bcost ? -1 : 1;
  if (adeps !== bdeps) return adeps < bdeps ? -1 : 1;
  return aid.localeCompare(bid);
}

function candidatePinnedSpec(
  ecosystem: Ecosystem,
  pkg: string,
  version: string | null
): string {
  if (version) return formatPkgWithVersion(ecosystem, pkg, version);
  return pkg;
}

/**
 * Evaluate capability matching deterministically.
 * - No selection -> state "no-selection" (ordinary advice flow remains).
 * - Only affirmative evidence for every selected feature + compatible runtime qualifies.
 * - Conditional matches stay separate with explicit conditions.
 * - Candidate must come from a reviewed relationship or reviewed shared catalog use case.
 */
export function matchCapabilities(input: MatchCapabilitiesInput): FitResult {
  const runtime = resolveRuntime(input.runtime);
  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const maxAgeMs =
    typeof input.maxCandidateAgeMs === "number" &&
    Number.isFinite(input.maxCandidateAgeMs) &&
    input.maxCandidateAgeMs > 0
      ? input.maxCandidateAgeMs
      : DEFAULT_MAX_CANDIDATE_AGE_MS;
  const maxCandidates =
    typeof input.maxCandidates === "number" &&
    Number.isSafeInteger(input.maxCandidates) &&
    input.maxCandidates > 0
      ? input.maxCandidates
      : DEFAULT_MAX_CANDIDATES;

  const baseCompact = toCompactEvidence(input.base as Receipt);
  if (!baseCompact.ok) {
    const rawStatus =
      input.base && typeof input.base === "object" && "status" in (input.base as Record<string, unknown>)
        ? (input.base as Record<string, unknown>).status
        : null;
    const partial = typeof rawStatus === "string" && rawStatus !== "MEASURED";
    return emptyFitBase(
      partial ? "partial" : "invalid",
      runtime,
      partial
        ? `Receipt status ${String(rawStatus)} is a partial estimate; capability matching requires a complete measurement.`
        : `Receipt is not eligible for capability matching: ${baseCompact.error}`
    );
  }
  const base = baseCompact.value;
  const options = getCapabilityOptions(input.catalog, base.ecosystem, base.pkg);
  if (!options.supported) {
    return emptyFitBase("unsupported", runtime, options.reason, { base });
  }
  const { family, package: basePackage } = options;
  const allCapabilityIds = new Set(family.capabilities.map((capability) => capability.id));
  const selected = [
    ...new Set(
      (input.selectedCapabilities ?? []).filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0
      )
    ),
  ];
  const unknownSelected = selected.filter((id) => !allCapabilityIds.has(id));
  if (unknownSelected.length > 0) {
    return emptyFitBase(
      "invalid",
      runtime,
      `Unknown capability ID(s) for ${family.label}: ${unknownSelected.slice(0, 3).join(", ")}.`,
      { base, family: { id: family.id, label: family.label }, capabilities: family.capabilities }
    );
  }
  if (selected.length === 0) {
    return emptyFitBase("no-selection", runtime, "Select one or more capabilities to find matches.", {
      base,
      family: { id: family.id, label: family.label },
      capabilities: family.capabilities,
    });
  }

  const baseAgeMs = nowMs - Date.parse(base.createdAt);
  const baseFresh = Number.isFinite(baseAgeMs) && baseAgeMs < maxAgeMs;
  const warnings: string[] = [];
  if (!baseFresh) {
    warnings.push(
      "Baseline receipt is older than 24 hours. Its measurements are still real, but re-profile for a current comparison."
    );
  }
  const baseEvaluation = evaluatePackageFit(
    input.catalog,
    basePackage,
    selected,
    runtime,
    base.resolvedVersion
  );

  const candidateReceipts = input.candidateReceipts ?? {};
  const relationships = input.relationships ?? [];
  const seenCandidates = new Set<string>([
    capabilityPackageIdentity(base.ecosystem, base.pkg),
  ]);
  const candidateRecords: CapabilityPackage[] = [];
  let unreviewedRelationshipCount = 0;

  for (const link of relationships) {
    if (link.ecosystem !== "npm" && link.ecosystem !== "pypi") continue;
    const normalized = normalizePackageName(link.ecosystem, link.pkg);
    const identity = `${link.ecosystem}:${normalized}`;
    if (identity === capabilityPackageIdentity(base.ecosystem, base.pkg)) continue;
    if (seenCandidates.has(identity)) continue;
    const catalogRecord = input.catalog.packages[identity];
    if (!catalogRecord || catalogRecord.kind !== "package") {
      unreviewedRelationshipCount += 1;
      continue;
    }
    seenCandidates.add(identity);
    candidateRecords.push(catalogRecord);
  }

  const evaluateCandidate = (pkgRecord: CapabilityPackage): FitCandidate => {
    const ecosystem = pkgRecord.ecosystem as Ecosystem;
    const pkg = pkgRecord.pkg as string;
    const identity = capabilityPackageIdentity(ecosystem, pkg);
    const classification = classifyCandidateReceipt(
      candidateReceipts[identity],
      ecosystem,
      pkg,
      nowMs,
      maxAgeMs
    );
    const targetVersion =
      classification.status === "measured" && classification.evidence
        ? classification.evidence.resolvedVersion
        : pkgRecord.reviewedVersion;
    const evaluation = evaluatePackageFit(
      input.catalog,
      pkgRecord,
      selected,
      runtime,
      targetVersion
    );
    const measured = classification.status === "measured" ? classification.evidence : null;
    const sameEcosystem = measured !== null && measured.ecosystem === base.ecosystem;
    const byteComparisonComparable = sameEcosystem;
    const savedBytes =
      byteComparisonComparable && measured
        ? base.diskBytes - measured.diskBytes
        : null;
    const savedPct =
      savedBytes !== null && base.diskBytes > 0
        ? (100 * savedBytes) / base.diskBytes
        : null;
    const reasons = [...evaluation.failureReasons];
    if (classification.reason && classification.status !== "measured") {
      reasons.unshift(classification.reason);
    }
    if (measured && measured.ecosystem !== base.ecosystem) {
      reasons.push(
        "Measured on a different ecosystem basis; sizes are not ranked or compared as savings."
      );
    }
    const pinnedVersion =
      classification.status === "measured" && measured
        ? measured.resolvedVersion
        : pkgRecord.reviewedVersion ?? measured?.resolvedVersion ?? null;
    return {
      id: identity,
      kind: "package",
      ecosystem,
      pkg,
      name: pkgRecord.name,
      reviewedVersion: pkgRecord.reviewedVersion,
      pinnedSpec: candidatePinnedSpec(ecosystem, pkg, pinnedVersion),
      migrationCost: pkgRecord.migrationCost,
      docsUrl: pkgRecord.docsUrl,
      summary: pkgRecord.summary,
      receiptStatus: classification.status,
      receiptStatusReason: classification.reason,
      evidence: measured,
      hasInstallScripts: classification.hasInstallScripts,
      hookCount: classification.hookCount,
      receiptId: classification.receiptId,
      capabilityResults: evaluation.results,
      qualified: evaluation.supportedAll,
      conditional: evaluation.conditional,
      conditions: evaluation.conditions,
      reasons: [...new Set(reasons)],
      runtimeCompatible: evaluation.runtimeCompatible,
      byteComparisonComparable,
      savedBytes,
      savedPct,
      rank: null,
      tiedOnBytes: false,
      caveat: null,
      source: null,
    };
  };

  const candidates = candidateRecords.map(evaluateCandidate);
  // Attach reviewer caveat/source from the reviewed relationship link when present.
  const linkByIdentity = new Map<string, FitCandidateLink>();
  for (const link of relationships) {
    if (link.ecosystem !== "npm" && link.ecosystem !== "pypi") continue;
    const identity = capabilityPackageIdentity(link.ecosystem, link.pkg);
    if (!linkByIdentity.has(identity)) linkByIdentity.set(identity, link);
  }
  for (const candidate of candidates) {
    const link = linkByIdentity.get(candidate.id);
    if (link) {
      candidate.caveat = link.caveat ?? null;
      candidate.source = link.source ?? null;
    }
  }

  const qualified = candidates.filter((candidate) => candidate.qualified);
  const ranked = qualified
    .filter(
      (candidate) =>
        candidate.receiptStatus === "measured" &&
        candidate.evidence !== null &&
        candidate.ecosystem === base.ecosystem
    )
    .sort(compareCandidates);
  const incomparable = qualified
    .filter(
      (candidate) =>
        candidate.receiptStatus === "measured" &&
        candidate.evidence !== null &&
        candidate.ecosystem !== base.ecosystem
    )
    .sort(compareCandidates);
  const unmeasured = qualified
    .filter(
      (candidate) =>
        candidate.receiptStatus !== "measured" &&
        candidate.ecosystem === base.ecosystem
    )
    .sort(
      (a, b) =>
        MIGRATION_COST_RANK[a.migrationCost] - MIGRATION_COST_RANK[b.migrationCost] ||
        a.id.localeCompare(b.id)
    );
  const conditional = candidates
    .filter((candidate) => candidate.conditional)
    .sort((a, b) => {
      const aMeasured = a.receiptStatus === "measured" ? 0 : 1;
      const bMeasured = b.receiptStatus === "measured" ? 0 : 1;
      if (aMeasured !== bMeasured) return aMeasured - bMeasured;
      if (a.receiptStatus === "measured" && b.receiptStatus === "measured") {
        return compareCandidates(a, b);
      }
      return MIGRATION_COST_RANK[a.migrationCost] - MIGRATION_COST_RANK[b.migrationCost] || a.id.localeCompare(b.id);
    });
  const excluded = candidates
    .filter((candidate) => !candidate.qualified && !candidate.conditional)
    .sort((a, b) => a.id.localeCompare(b.id));

  ranked.forEach((candidate, index) => {
    candidate.rank = index + 1;
  });
  if (ranked.length > 1) {
    const minBytes = ranked[0].evidence?.diskBytes;
    for (const candidate of ranked) {
      candidate.tiedOnBytes =
        minBytes !== undefined && candidate.evidence?.diskBytes === minBytes;
    }
  }

  const shortlist = [...ranked, ...unmeasured]
    .sort((a, b) => {
      const aRank = a.rank ?? Number.POSITIVE_INFINITY;
      const bRank = b.rank ?? Number.POSITIVE_INFINITY;
      if (aRank !== bRank) return aRank - bRank;
      return (
        MIGRATION_COST_RANK[a.migrationCost] - MIGRATION_COST_RANK[b.migrationCost] ||
        a.id.localeCompare(b.id)
      );
    })
    .slice(0, maxCandidates);

  let comparison: FitComparison = emptyComparison(base.diskBytes);
  if (ranked.length > 0) {
    const minBytes = Math.min(
      ...ranked.map((candidate) => candidate.evidence?.diskBytes ?? Number.MAX_SAFE_INTEGER)
    );
    const tiedIds = ranked
      .filter((candidate) => candidate.evidence?.diskBytes === minBytes)
      .map((candidate) => candidate.id);
    const saving = base.diskBytes - minBytes;
    if (saving < 0) {
      comparison = {
        outcome: "original-smallest",
        winner: "original",
        winnerIds: [capabilityPackageIdentity(base.ecosystem, base.pkg)],
        originalBytes: base.diskBytes,
        smallestCandidateBytes: minBytes,
        tiedCandidateIds: tiedIds,
        savingsBytes: 0,
        savingsPct: 0,
        noBenefit: true,
      };
    } else if (saving === 0) {
      comparison = {
        outcome: "tie",
        winner: "tie",
        winnerIds: [
          capabilityPackageIdentity(base.ecosystem, base.pkg),
          ...tiedIds,
        ],
        originalBytes: base.diskBytes,
        smallestCandidateBytes: minBytes,
        tiedCandidateIds: tiedIds,
        savingsBytes: 0,
        savingsPct: 0,
        noBenefit: true,
      };
    } else {
      comparison = {
        outcome: "candidate-smaller",
        winner: tiedIds.length > 1 ? "tie" : "candidate",
        winnerIds: tiedIds,
        originalBytes: base.diskBytes,
        smallestCandidateBytes: minBytes,
        tiedCandidateIds: tiedIds,
        savingsBytes: saving,
        savingsPct: (100 * saving) / base.diskBytes,
        noBenefit: false,
      };
    }
  }

  const evaluateNative = (pkgRecord: CapabilityPackage): FitNativeOption => {
    const evaluation = evaluatePackageFit(
      input.catalog,
      pkgRecord,
      selected,
      runtime,
      null
    );
    return {
      id: pkgRecord.id,
      name: pkgRecord.name,
      family: pkgRecord.family,
      minRuntime: pkgRecord.native?.minRuntime ?? "",
      setup: pkgRecord.native?.setup ?? "",
      migrationCost: pkgRecord.migrationCost,
      docsUrl: pkgRecord.docsUrl,
      summary: pkgRecord.summary,
      noPackageRequired: true,
      runtimeCompatible: evaluation.runtimeCompatible,
      capabilityResults: evaluation.results,
      qualified: evaluation.supportedAll,
      conditional: evaluation.conditional,
      conditions: evaluation.conditions,
      reasons: evaluation.failureReasons,
    };
  };
  const nativeEvaluated = options.nativeOptions.map(evaluateNative);
  const nativeOptions = nativeEvaluated.filter((option) => option.qualified || option.conditional);
  const nativeExcluded = nativeEvaluated.filter((option) => !option.qualified && !option.conditional);

  return {
    state: "ok",
    base,
    baseFresh,
    family: { id: family.id, label: family.label },
    capabilities: family.capabilities,
    selectedCapabilities: selected,
    runtime,
    original: {
      receiptId: base.id,
      pkg: base.pkg,
      ecosystem: base.ecosystem,
      resolvedVersion: base.resolvedVersion,
      bytes: base.diskBytes,
      depCount: base.depCount,
      capabilityResults: baseEvaluation.results,
      allSelectedSupported: baseEvaluation.supportedAll,
      conditions: baseEvaluation.conditions,
    },
    ranked,
    unmeasured,
    shortlist,
    conditional,
    excluded,
    incomparable,
    nativeOptions,
    nativeExcluded,
    comparison,
    warnings,
    unreviewedRelationshipCount,
  };
}
