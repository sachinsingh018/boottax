// lib/advice-contract.ts
// Client-safe JSON contract shared by /api/advice and UI consumers.
import type { CompactEvidence, EvidenceLink, PairDecisionCode } from "./decision";

export type AdviceState =
  | "ready"
  | "native"
  | "unsupported"
  | "missing"
  | "partial"
  | "unavailable"
  | "invalid";

export interface AdviceDelta {
  savedBytes: number;
  savedPct: number;
  depDelta: number;
  installDeltaMs: number | null;
  smaller: "base" | "candidate" | "tie";
  winner: "base" | "candidate" | "tie" | "none";
  code: PairDecisionCode;
  baseFits: boolean | null;
  candidateFits: boolean | null;
  budgetBytes: number | null;
  evidenceLinks: {
    base: EvidenceLink;
    candidate: EvidenceLink;
  };
}

export interface AdviceBudgetResult {
  underBytes: number;
  baseFits: boolean;
  candidateFits: boolean;
  winner: "base" | "candidate" | "tie" | "none";
}

export interface AdviceAttribution {
  project: string;
  license: string;
  repositoryUrl?: string;
  upstreamRevision?: string;
  sourceUrl?: string;
  licenseUrl?: string;
  sourceUrls?: Record<string, string>;
  registryUrl?: string;
}

export type AdviceAlternativeStatus = "measured" | "missing" | "partial";

export interface AdviceAlternative {
  pkg: string;
  ecosystem: "npm" | "pypi";
  status: AdviceAlternativeStatus;
  candidate?: CompactEvidence;
  delta?: AdviceDelta;
  caveat: string;
  attribution: AdviceAttribution;
}

export type AdviceNativeKind =
  | "native"
  | "removal"
  | "documented-non-package"
  | "unverified-registry"
  | "feature-of-package";

export interface AdviceNativeSuggestion {
  name: string;
  kind: AdviceNativeKind;
  description?: string;
  docsUrl?: unknown;
  caveat: string;
  attribution: AdviceAttribution;
}

export interface AdviceResponse {
  state: AdviceState;
  base?: CompactEvidence;
  candidate?: CompactEvidence;
  delta?: AdviceDelta;
  budget?: AdviceBudgetResult;
  caveat?: string;
  missingPkg?: string;
  alternatives?: AdviceAlternative[];
  nativeApis?: AdviceNativeSuggestion[];
  attribution?: AdviceAttribution;
}
