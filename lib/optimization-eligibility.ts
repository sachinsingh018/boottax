// lib/optimization-eligibility.ts
// Client-safe eligibility rules for the opt-in npm omit-optional experiment.
//
// Two separate questions live here:
// 1. Is a receipt baseline eligible to be *measured* (fresh, complete, measured
//    npm receipt with an exact resolved version)?
// 2. Does a package/version have a *reviewed prescription* (copyable command or
//    downloadable optimized starter archive)? Reviewed prescriptions are
//    explicitly listed with their live verification evidence and caveats; an
//    alternative-package mapping never implies optimization eligibility.
import {
  isExactResolvedVersion,
  toCompactEvidence,
} from "./decision";
import type { OptimizeResponse } from "./optimization-contract";
import { OPT_POLICY } from "./optimization-contract";
import type { Receipt } from "./types";
import { isValidReceiptId, validatePackageSpec } from "./validate";
import { normalizePackageName } from "./alternatives";

export const OPT_BASELINE_MAX_AGE_MS = 60 * 60 * 24 * 1000;

export interface ReviewedOptimization {
  readonly ecosystem: "npm";
  readonly pkg: string;
  readonly policy: "omit-optional";
  /**
   * Exact package versions that were verified in a real isolated sandbox run.
   * Other versions may still be measured, but no prescription is authorized.
   */
  readonly verifiedVersions: readonly string[];
  readonly verifiedOn: string;
  readonly evidenceSummary: string;
  readonly caveats: readonly string[];
}

/**
 * Explicitly reviewed optimization prescriptions. Keep this list tiny and
 * evidence-based. A package is added only after a real controlled measurement
 * demonstrated the optional-dependency omission and module-load checks passed,
 * and its compatibility risks are documented.
 */
export const REVIEWED_OPTIMIZATIONS: readonly ReviewedOptimization[] = [
  {
    ecosystem: "npm",
    pkg: "pg",
    policy: OPT_POLICY,
    verifiedVersions: ["8.23.1"],
    verifiedOn: "2026-12-19",
    evidenceSummary:
      "Isolated sandbox verification on 2026-12-19: pg@8.23.1 declared pg-cloudflare (^1.4.1) as an optional dependency; the normal install contained node_modules/pg-cloudflare and the npm_config_omit=optional install omitted it. Baseline and variant module import checks both succeeded. No reusable measurement artifact is stored; disk bytes are re-measured per optimization run.",
    caveats: [
      "pg's optional dependency pg-cloudflare supports Cloudflare Workers and similar edge runtimes. Omitting optional dependencies removes that support; standard Node TCP use may be unaffected, but nonstandard runtimes can break.",
      "Other packages may use optional dependencies for platform-specific native bindings, performance features or nonstandard runtime support. Review what your application uses.",
    ],
  },
] as const;

export const GENERAL_OPTIMIZATION_CAVEATS: readonly string[] = [
  "Omitting optional dependencies can affect functionality, especially platform-specific native modules, nonstandard runtimes and optional performance features.",
  "A successful module import in the probe is not complete compatibility testing. Test the CLI, server or features your application actually uses.",
  "Each measurement is a separate cold install; transitive dependencies can resolve differently across environments and over time, so measured savings may vary.",
];

export function getReviewedOptimization(
  ecosystem: string,
  pkg: string
): ReviewedOptimization | null {
  if (ecosystem !== "npm" || typeof pkg !== "string") return null;
  const normalized = normalizePackageName("npm", pkg);
  return (
    REVIEWED_OPTIMIZATIONS.find(
      (entry) =>
        entry.ecosystem === "npm" && entry.pkg === normalized
    ) ?? null
  );
}

export interface ReviewedOptimizationStatus {
  packageReviewed: boolean;
  versionReviewed: boolean;
  eligible: boolean;
  caveats: string[];
}

export function getOptimizationPrescription(params: {
  ecosystem: string;
  pkg: string;
  resolvedVersion: string;
}): ReviewedOptimizationStatus {
  const review = getReviewedOptimization(params.ecosystem, params.pkg);
  const packageReviewed = review !== null;
  const versionReviewed =
    review !== null &&
    typeof params.resolvedVersion === "string" &&
    review.verifiedVersions.includes(params.resolvedVersion);
  const caveats = [
    ...(review?.caveats ?? []),
    ...GENERAL_OPTIMIZATION_CAVEATS,
  ];
  if (!packageReviewed) {
    caveats.push(
      "This package has not been reviewed for an optimized install prescription; measurement and a JSON report are available, but no optimized starter archive or copyable command is offered."
    );
  } else if (!versionReviewed) {
    caveats.push(
      `Version ${params.resolvedVersion} of ${review.pkg} has not been verified for an optimized prescription (verified: ${review.verifiedVersions.join(", ")}). Measurement and a JSON report are available, but no optimized starter archive or copyable command is offered.`
    );
  }
  return {
    packageReviewed,
    versionReviewed,
    eligible: packageReviewed && versionReviewed,
    caveats,
  };
}

export type OptimizeBaselineStatus =
  | "eligible"
  | "unsupported"
  | "partial"
  | "expired"
  | "invalid";

export interface OptimizeBaselineEligibility {
  status: OptimizeBaselineStatus;
  reason:
    | "ok"
    | "unsupported-ecosystem"
    | "not-measured"
    | "invalid-identity"
    | "invalid-metrics"
    | "invalid-version"
    | "expired";
  message: string;
}

/**
 * Pure baseline eligibility mirroring the server-side freshness and measurement
 * requirements. The server remains authoritative; the UI uses this to avoid
 * misleading CTAs and to distinguish disabled/expired/partial/unsupported.
 */
export function evaluateOptimizeBaseline(
  receipt: Receipt | null | undefined,
  nowMs: number = Date.now(),
  expectedId?: string
): OptimizeBaselineEligibility {
  if (!receipt || typeof receipt !== "object") {
    return {
      status: "invalid",
      reason: "invalid-identity",
      message: "Receipt is missing or malformed.",
    };
  }
  if (expectedId !== undefined && receipt.id !== expectedId) {
    return {
      status: "invalid",
      reason: "invalid-identity",
      message: "Receipt identity does not match.",
    };
  }
  if (receipt.ecosystem !== "npm") {
    return {
      status: "unsupported",
      reason: "unsupported-ecosystem",
      message:
        "Unsupported package: optimization supports measured npm receipts only.",
    };
  }
  if (receipt.status !== "MEASURED") {
    return {
      status: "partial",
      reason: "not-measured",
      message:
        "Partial measurement: optimization requires a complete measured receipt.",
    };
  }
  if (typeof receipt.id !== "string" || !isValidReceiptId(receipt.id)) {
    return {
      status: "invalid",
      reason: "invalid-identity",
      message: "Receipt ID is invalid.",
    };
  }

  const compact = toCompactEvidence(receipt);
  if (!compact.ok) {
    const versionRelated =
      compact.error.includes("version") ||
      compact.error.includes("identity");
    return {
      status: versionRelated ? "unsupported" : "partial",
      reason: versionRelated ? "invalid-version" : "invalid-metrics",
      message: versionRelated
        ? "Unsupported package identity or version; re-profile the package first."
        : "Partial measurement: receipt is missing required measured fields.",
    };
  }

  if (
    typeof receipt.installMs !== "number" ||
    !Number.isFinite(receipt.installMs) ||
    !Number.isSafeInteger(receipt.installMs) ||
    receipt.installMs < 0
  ) {
    return {
      status: "partial",
      reason: "invalid-metrics",
      message:
        "Partial measurement: receipt cold install timing is invalid.",
    };
  }

  if (!isExactResolvedVersion("npm", compact.value.resolvedVersion)) {
    return {
      status: "unsupported",
      reason: "invalid-version",
      message:
        "Unsupported package version: an exact resolved version is required.",
    };
  }

  const exactSpec = `${compact.value.pkg}@${compact.value.resolvedVersion}`;
  const reconstructed = validatePackageSpec(exactSpec, "npm");
  if (
    !reconstructed.ok ||
    reconstructed.pkg !== compact.value.pkg ||
    reconstructed.version !== compact.value.resolvedVersion ||
    reconstructed.installSpec !== exactSpec
  ) {
    return {
      status: "unsupported",
      reason: "invalid-version",
      message:
        "Unsupported package version: the exact spec could not be reconstructed safely.",
    };
  }

  const createdMs = Date.parse(compact.value.createdAt);
  const ageMs = nowMs - createdMs;
  if (
    !Number.isFinite(ageMs) ||
    ageMs < 0 ||
    ageMs >= OPT_BASELINE_MAX_AGE_MS ||
    Math.floor((OPT_BASELINE_MAX_AGE_MS - ageMs) / 1000) <= 0
  ) {
    return {
      status: "expired",
      reason: "expired",
      message:
        "Expired baseline: receipts older than 24h must be re-profiled before optimizing.",
    };
  }

  return {
    status: "eligible",
    reason: "ok",
    message: "Eligible for measurement.",
  };
}

export type OptimizeResultKind =
  | "verified-reduction"
  | "no-benefit"
  | "regression"
  | "import-failure"
  | "unverified";

export interface OptimizeResultClassification {
  kind: OptimizeResultKind;
  label: string;
}

export function classifyOptimizeResult(
  result: Pick<OptimizeResponse, "delta" | "importCheck">
): OptimizeResultClassification {
  const delta = result.delta;
  const importCheck = result.importCheck;
  if (
    !delta ||
    !Number.isFinite(delta.savedBytes) ||
    !importCheck
  ) {
    return { kind: "unverified", label: "Compatibility unverified" };
  }
  if (importCheck.regression) {
    return { kind: "import-failure", label: "Import check failure" };
  }
  if (delta.savedBytes < 0) {
    return { kind: "regression", label: "Regression — larger install" };
  }
  if (delta.savedBytes === 0) {
    return { kind: "no-benefit", label: "No measurable benefit" };
  }
  if (importCheck.verified) {
    return { kind: "verified-reduction", label: "Verified measured reduction" };
  }
  return { kind: "unverified", label: "Compatibility unverified" };
}

export function canBuildOptimizedSetup(params: {
  result: Pick<OptimizeResponse, "delta" | "importCheck" | "policy">;
  prescription: Pick<ReviewedOptimizationStatus, "eligible">;
}): boolean {
  const classification = classifyOptimizeResult(params.result);
  return (
    classification.kind === "verified-reduction" &&
    params.prescription.eligible &&
    (params.result.policy ?? OPT_POLICY) === OPT_POLICY
  );
}
