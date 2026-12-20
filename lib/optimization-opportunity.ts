// lib/optimization-opportunity.ts
// Pure, client-safe opportunity summary and plain evidence labels derived from
// verified receipt/probe metadata. Missing data stays null/unknown, never zero.
import type {
  OptimizeEvidenceLabels,
  OptimizeImportCheck,
  OptimizeOpportunitySummary,
} from "./optimization-contract";
import type { OpportunityMetadata } from "./types";

export const GENERAL_OPPORTUNITY_NOTES: readonly string[] = [
  "Optional dependencies can provide platform-specific native bindings, nonstandard runtime support or optional features; they are not automatically dispensable.",
  "Duplicate package versions are potential deduplication targets only; they do not prove npm dedupe will reduce disk usage.",
];

function uniqueBoundedStrings(
  values: readonly string[] | null,
  max: number
): string[] | null {
  if (values === null) return null;
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 214) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

export function buildOpportunitySummary(
  metadata: OpportunityMetadata | null | undefined
): OptimizeOpportunitySummary {
  if (!metadata || typeof metadata !== "object") {
    return {
      metadataPresent: false,
      declaredOptionalDependencies: null,
      observedInstalledOptionalDependencies: null,
      duplicateVersions: null,
      nativeRisks: null,
      optionalOpportunity: "unknown",
      nativeRiskDetected: null,
      safeToPrescribe: true,
      notes: [
        "No optional-dependency metadata was recorded for this baseline (legacy receipt or partial probe output). Missing data is not absence.",
        ...GENERAL_OPPORTUNITY_NOTES,
      ],
    };
  }

  const scanComplete = metadata.scanComplete === true;
  const declared = scanComplete
    ? uniqueBoundedStrings(metadata.declaredOptionalDependencies, 50)
    : null;
  const observed =
    scanComplete && declared !== null
      ? uniqueBoundedStrings(metadata.observedOptionalDependencies, 50)
      : null;
  const duplicates =
    scanComplete && Array.isArray(metadata.duplicateVersions)
      ? metadata.duplicateVersions.slice(0, 10).map((group) => ({
          name: String(group.name).slice(0, 214),
          versions: Array.isArray(group.versions)
            ? group.versions.slice(0, 8).map((version) => String(version).slice(0, 80))
            : [],
        }))
      : null;
  const parsedNativeRisks =
    Array.isArray(metadata.nativeRisks)
      ? metadata.nativeRisks.slice(0, 10).map((risk) => ({
          name: String(risk.name).slice(0, 214),
          reason: String(risk.reason).slice(0, 200),
        }))
      : null;
  // On an incomplete scan an empty list is still unknown; positive findings are preserved.
  const nativeRisks =
    parsedNativeRisks === null
      ? null
      : !scanComplete && parsedNativeRisks.length === 0
        ? null
        : parsedNativeRisks;

  const notes: string[] = [];
  if (!scanComplete) {
    notes.push(
      "Installed-tree metadata scan was incomplete; missing lists below are unknown, not zero."
    );
  } else if (declared === null) {
    notes.push(
      "Declared optional-dependency metadata could not be read; optional opportunity is unknown."
    );
  } else if (declared.length === 0) {
    notes.push(
      "Installed metadata declares no optional dependencies for this version; omitting optional dependencies may have no effect on the package itself (transitive packages may still declare them)."
    );
  } else if (observed === null) {
    notes.push(
      `Metadata declares optional dependencies (${declared.join(", ")}), but installed optional packages could not be confirmed.`
    );
  } else if (observed.length === 0) {
    notes.push(
      `Metadata declares optional dependencies (${declared.join(", ")}), but none were observed in the installed tree.`
    );
  } else {
    notes.push(
      `Declared optional dependencies: ${declared.join(", ")}. Observed installed: ${observed.join(", ")}.`
    );
  }
  if (duplicates && duplicates.length > 0) {
    notes.push(
      `Potential duplicate versions detected: ${duplicates
        .map((group) => `${group.name} (${group.versions.join(", ")})`)
        .join("; ")}. This does not guarantee deduplication savings.`
    );
  }
  if (nativeRisks && nativeRisks.length > 0) {
    notes.push(
      `Platform/native-sensitive packages detected: ${nativeRisks
        .map((risk) => `${risk.name} (${risk.reason})`)
        .join("; ")}. Omitting optional dependencies can remove platform bindings, so command and starter archive are suppressed.`
    );
  }
  notes.push(...GENERAL_OPPORTUNITY_NOTES);

  const optionalOpportunity =
    declared === null
      ? "unknown"
      : declared.length === 0
        ? "not-declared"
        : observed === null || observed.length === 0
          ? "unknown"
          : "possible";
  const nativeRiskDetected =
    nativeRisks === null ? null : nativeRisks.length > 0;
  const safeToPrescribe = nativeRiskDetected !== true;

  return {
    metadataPresent: true,
    declaredOptionalDependencies: declared,
    observedInstalledOptionalDependencies: observed,
    duplicateVersions: duplicates,
    nativeRisks,
    optionalOpportunity,
    nativeRiskDetected,
    safeToPrescribe,
    notes,
  };
}

export function buildEvidenceLabels(params: {
  measured: boolean;
  importCheck?: Pick<OptimizeImportCheck, "verified" | "regression"> | null;
  selectedBehaviorTested?: boolean | null;
  applicationTested?: boolean | null;
}): OptimizeEvidenceLabels {
  const importCheck = params.importCheck ?? null;
  return {
    proposed: true,
    measured: params.measured === true,
    bothImportsPassed:
      importCheck === null
        ? null
        : importCheck.verified === true
          ? true
          : importCheck.regression === true
            ? false
            : null,
    selectedBehaviorTested:
      typeof params.selectedBehaviorTested === "boolean"
        ? params.selectedBehaviorTested
        : null,
    applicationTested:
      typeof params.applicationTested === "boolean"
        ? params.applicationTested
        : null,
  };
}

export function canPrescribeWithOpportunity(
  opportunity: OptimizeOpportunitySummary | null | undefined
): boolean {
  return opportunity?.safeToPrescribe !== false;
}
