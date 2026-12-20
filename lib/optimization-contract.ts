// lib/optimization-contract.ts
// Client-safe JSON contract for the opt-in npm omit-optional experiment.

export const OPT_POLICY = "omit-optional" as const;
export const OPT_DEDUPE_POLICY = "dedupe" as const;

export type OptimizeState =
  | "measured"
  | "busy"
  | "invalid"
  | "absent"
  | "ineligible"
  | "limited"
  | "unavailable"
  | "timeout"
  | "disabled";

export interface OptimizeVariant {
  resolvedVersion: string;
  diskBytes: number;
  depCount: number;
  installMs: number;
  importMs: number | null;
  hasInstallScripts: boolean;
}

export interface OptimizeDelta {
  /** baseline.diskBytes - variant.diskBytes. Positive means variant is smaller. */
  savedBytes: number;
  savedPct: number;
  /** variant.depCount - baseline.depCount. */
  depDelta: number;
  /** variant.installMs - baseline.installMs. */
  installDeltaMs: number;
}

export interface OptimizeImportCheck {
  baselineLoaded: boolean | null;
  variantLoaded: boolean | null;
  /** Baseline imported in its probe but the variant did not. */
  regression: boolean;
  /** Both module loads verified (still not proof a CLI/MCP server works). */
  verified: boolean;
}

export interface ReviewedOptimizationResponse {
  packageReviewed: boolean;
  versionReviewed: boolean;
  /** Both package and exact resolved version passed review. */
  eligible: boolean;
  caveats: string[];
}

export interface OptimizeOpportunitySummary {
  metadataPresent: boolean;
  declaredOptionalDependencies: string[] | null;
  observedInstalledOptionalDependencies: string[] | null;
  duplicateVersions: { name: string; versions: string[] }[] | null;
  nativeRisks: { name: string; reason: string }[] | null;
  optionalOpportunity: "possible" | "not-declared" | "unknown";
  nativeRiskDetected: boolean | null;
  /** False when platform/native-sensitive packages make omitting optionals unsafe. */
  safeToPrescribe: boolean;
  notes: string[];
}

export interface OptimizeEvidenceLabels {
  proposed: boolean;
  measured: boolean;
  bothImportsPassed: boolean | null;
  /** No behavior/application checks are recorded in V7; null means not tested. */
  selectedBehaviorTested: boolean | null;
  applicationTested: boolean | null;
}

export type OptimizeIneligibleReason =
  | "expired"
  | "partial"
  | "unsupported"
  | "invalid"
  | "not-verified-reduction"
  | "unreviewed-package"
  | "version-not-reviewed"
  | "native-risk"
  | "dedupe-disabled";

export interface OptimizeResponse {
  state: OptimizeState;
  baselineId?: string;
  policy?: string;
  measuredAt?: string;
  variant?: OptimizeVariant;
  delta?: OptimizeDelta;
  importCheck?: OptimizeImportCheck;
  command?: string;
  reviewedOptimization?: ReviewedOptimizationResponse;
  opportunity?: OptimizeOpportunitySummary;
  evidence?: OptimizeEvidenceLabels;
  /** Distinguishes stale, partial, unsupported and invalid ineligible receipts. */
  reason?: OptimizeIneligibleReason;
  retryAfterSeconds?: number;
  message?: string;
}
