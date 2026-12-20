// lib/advice.server.ts
// Server-only read model for /api/advice. Never calls /api/profile, Luxor or
// an LLM. Candidate discovery comes from the server-side normalized dataset;
// requests are bounded to one baseline plus at most three alternatives.
import {
  getAllDiscoveredAlternatives,
  getAlternativesDatasetAttribution,
  getDiscoveredNativeSuggestions,
  type DiscoveredAlternative,
  type DiscoveredNativeSuggestion,
} from "./alternatives.server";
import type {
  AdviceAlternative,
  AdviceAttribution,
  AdviceBudgetResult,
  AdviceNativeSuggestion,
  AdviceResponse,
} from "./advice-contract";
import { normalizePackageName } from "./alternatives";
import { buildAdviceDelta } from "./advice-local";
import {
  mbToBytesNormalized,
  toCompactEvidence,
  type CompactEvidence,
} from "./decision";
import { getLatestCachedReceipt, getReceiptById } from "./redis";
import type { Ecosystem, Receipt } from "./types";
import { isValidEcosystem, isValidReceiptId, validatePackageSpec } from "./validate";

export interface AdviceDeps {
  getReceiptById: (id: string) => Promise<Receipt | null>;
  getLatestCachedReceipt: (
    ecosystem: Ecosystem,
    pkg: string
  ) => Promise<Receipt | null>;
}

export const defaultAdviceDeps: AdviceDeps = {
  getReceiptById,
  getLatestCachedReceipt,
};

export interface AdviceHttpOutcome {
  status: number;
  body: AdviceResponse;
}

const INVALID: AdviceHttpOutcome = { status: 400, body: { state: "invalid" } };
const UNAVAILABLE: AdviceHttpOutcome = {
  status: 503,
  body: { state: "unavailable" },
};
const MANUAL_ATTRIBUTION: AdviceAttribution = {
  project: "BootTax reviewed mapping",
  license: "Project review",
};

function parseUnpinnedName(raw: string, ecosystem: Ecosystem): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const validated = validatePackageSpec(trimmed, ecosystem);
  if (!validated.ok || validated.version !== "latest") return null;
  // Reject explicit tags/pins: the raw parameter must be the package name only.
  if (normalizePackageName(ecosystem, trimmed) !== validated.pkg) return null;
  return validated.pkg;
}

function parseUnderMb(raw: string): number | null {
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return null;
  const numeric = Number(raw);
  const bytes = mbToBytesNormalized(numeric);
  return bytes.ok ? bytes.value : null;
}

function queryCounts(params: URLSearchParams): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of params.keys()) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function toAdviceNativeSuggestion(
  suggestion: DiscoveredNativeSuggestion
): AdviceNativeSuggestion {
  const out: AdviceNativeSuggestion = {
    name: suggestion.name,
    kind: suggestion.kind,
    caveat: suggestion.caveat,
    attribution: suggestion.attribution,
  };
  if (suggestion.description) out.description = suggestion.description;
  if (suggestion.docsUrl !== undefined) out.docsUrl = suggestion.docsUrl;
  return out;
}

function responseAttribution(
  candidates: readonly DiscoveredAlternative[],
  nativeSuggestions: readonly AdviceNativeSuggestion[]
): AdviceAttribution {
  const usesDataset =
    candidates.some((candidate) => candidate.source === "module-replacements") ||
    nativeSuggestions.some(
      (suggestion) =>
        suggestion.attribution.project === "e18e/module-replacements"
    );
  if (usesDataset) return getAlternativesDatasetAttribution();
  const usesV7Overlay =
    candidates.some((candidate) => candidate.source === "v7-reviewed") ||
    nativeSuggestions.some(
      (suggestion) =>
        suggestion.attribution.project ===
        "BootTax V7 reviewed alternatives overlay"
    );
  if (usesV7Overlay) {
    return {
      project: "BootTax V7 reviewed alternatives overlay",
      license: "Project review",
    };
  }
  return { ...MANUAL_ATTRIBUTION };
}

async function buildAdviceResponse(params: {
  base: CompactEvidence;
  candidates: readonly DiscoveredAlternative[];
  deps: AdviceDeps;
  budgetBytes: number | null;
  includeNative: boolean;
}): Promise<AdviceHttpOutcome> {
  const { base, candidates, deps, budgetBytes, includeNative } = params;
  const alternatives: AdviceAlternative[] = [];

  for (const candidate of candidates) {
    let rawCandidate: Receipt | null;
    try {
      rawCandidate = await deps.getLatestCachedReceipt(candidate.ecosystem, candidate.pkg);
    } catch {
      return UNAVAILABLE;
    }
    if (!rawCandidate) {
      alternatives.push({
        pkg: candidate.pkg,
        ecosystem: candidate.ecosystem,
        status: "missing",
        caveat: candidate.caveat,
        attribution: candidate.attribution,
      });
      continue;
    }
    if (rawCandidate.ecosystem !== candidate.ecosystem || rawCandidate.pkg !== candidate.pkg) {
      return UNAVAILABLE;
    }
    if (rawCandidate.status !== "MEASURED") {
      alternatives.push({
        pkg: candidate.pkg,
        ecosystem: candidate.ecosystem,
        status: "partial",
        caveat: candidate.caveat,
        attribution: candidate.attribution,
      });
      continue;
    }
    const compactOutcome = toCompactEvidence(rawCandidate);
    if (
      !compactOutcome.ok ||
      compactOutcome.value.ecosystem !== candidate.ecosystem ||
      compactOutcome.value.pkg !== candidate.pkg
    ) {
      return UNAVAILABLE;
    }
    const built = buildAdviceDelta(
      base,
      compactOutcome.value,
      budgetBytes
    );
    if (!built) return UNAVAILABLE;
    alternatives.push({
      pkg: candidate.pkg,
      ecosystem: candidate.ecosystem,
      status: "measured",
      candidate: compactOutcome.value,
      delta: built.delta,
      caveat: candidate.caveat,
      attribution: candidate.attribution,
    });
  }

  const nativeSuggestions = includeNative
    ? getDiscoveredNativeSuggestions(base.ecosystem, base.pkg, 3).map(
        toAdviceNativeSuggestion
      )
    : [];
  const attribution = responseAttribution(candidates, nativeSuggestions);
  const measured = alternatives.filter((item) => item.status === "measured");
  const missing = alternatives.filter((item) => item.status === "missing");
  const partial = alternatives.filter((item) => item.status === "partial");

  if (measured.length > 0) {
    let primary = measured[0];
    if (budgetBytes !== null) {
      const fitting = measured.find(
        (item) => item.delta?.candidateFits === true
      );
      if (fitting) primary = fitting;
    }
    const response: AdviceResponse = {
      state: "ready",
      base,
      candidate: primary.candidate,
      delta: primary.delta,
      caveat: primary.caveat,
      attribution,
    };
    if (alternatives.length > 0) response.alternatives = alternatives;
    if (nativeSuggestions.length > 0) response.nativeApis = nativeSuggestions;
    if (
      budgetBytes !== null &&
      primary.delta &&
      primary.delta.baseFits !== null &&
      primary.delta.candidateFits !== null
    ) {
      const budget: AdviceBudgetResult = {
        underBytes: budgetBytes,
        baseFits: primary.delta.baseFits,
        candidateFits: primary.delta.candidateFits,
        winner: primary.delta.winner,
      };
      response.budget = budget;
    }
    return { status: 200, body: response };
  }

  if (alternatives.length === 0) {
    if (nativeSuggestions.length > 0) {
      return {
        status: 200,
        body: {
          state: "native",
          base,
          caveat: nativeSuggestions[0]?.caveat,
          nativeApis: nativeSuggestions,
          attribution,
        },
      };
    }
    return { status: 200, body: { state: "unsupported", base } };
  }

  const response: AdviceResponse = {
    state: "missing",
    base,
    alternatives,
    attribution,
  };
  if (nativeSuggestions.length > 0) response.nativeApis = nativeSuggestions;
  if (partial.length === alternatives.length) {
    response.state = "partial";
    response.caveat = partial[0]?.caveat;
  } else {
    const firstMissing = missing[0] ?? alternatives[0];
    response.state = "missing";
    response.missingPkg = firstMissing.pkg;
    response.caveat = firstMissing.caveat;
  }
  return { status: 200, body: response };
}

async function handleReceiptIdMode(
  receiptId: string,
  deps: AdviceDeps
): Promise<AdviceHttpOutcome> {
  if (!isValidReceiptId(receiptId)) return INVALID;

  let rawBase: Receipt | null;
  try {
    rawBase = await deps.getReceiptById(receiptId);
  } catch {
    return UNAVAILABLE;
  }
  if (!rawBase) return { status: 404, body: { state: "missing" } };
  if (rawBase.id !== receiptId) return UNAVAILABLE;
  if (rawBase.status !== "MEASURED") {
    return { status: 200, body: { state: "partial" } };
  }

  const baseOutcome = toCompactEvidence(rawBase);
  if (!baseOutcome.ok) return UNAVAILABLE;
  const base = baseOutcome.value;

  const allAlternatives = getAllDiscoveredAlternatives(
    base.ecosystem,
    base.pkg
  );
  const nativeSuggestions = getDiscoveredNativeSuggestions(
    base.ecosystem,
    base.pkg,
    3
  );
  if (allAlternatives.length === 0 && nativeSuggestions.length === 0) {
    return { status: 200, body: { state: "unsupported", base } };
  }

  return buildAdviceResponse({
    base,
    candidates: allAlternatives.slice(0, 3),
    deps,
    budgetBytes: null,
    includeNative: true,
  });
}

async function handleAgentMode(
  params: URLSearchParams,
  deps: AdviceDeps
): Promise<AdviceHttpOutcome> {
  const ecosystemRaw = params.get("ecosystem");
  const pkgRaw = params.get("pkg");
  if (!ecosystemRaw || !pkgRaw || !isValidEcosystem(ecosystemRaw)) {
    return INVALID;
  }
  const ecosystem = ecosystemRaw;
  const pkg = parseUnpinnedName(pkgRaw, ecosystem);
  if (!pkg) return INVALID;

  const allAlternatives = getAllDiscoveredAlternatives(ecosystem, pkg);
  const nativeAvailable = getDiscoveredNativeSuggestions(ecosystem, pkg, 3);

  const againstRaw = params.get("against");
  let candidates: DiscoveredAlternative[];
  if (againstRaw !== null) {
    const match = allAlternatives.find((item) =>
      item.pkg === parseUnpinnedName(againstRaw, item.ecosystem)
    );
    if (!match) return INVALID;
    candidates = [match];
  } else {
    // Domain discovery with no known candidates or native suggestions needs no storage read.
    if (allAlternatives.length === 0 && nativeAvailable.length === 0) {
      return { status: 200, body: { state: "unsupported" } };
    }
    candidates = allAlternatives.slice(0, 3);
  }

  let budgetBytes: number | null = null;
  const underRaw = params.get("underMB");
  if (underRaw !== null) {
    const parsedBudget = parseUnderMb(underRaw);
    if (parsedBudget === null) return INVALID;
    budgetBytes = parsedBudget;
  }

  let rawBase: Receipt | null;
  try {
    rawBase = await deps.getLatestCachedReceipt(ecosystem, pkg);
  } catch {
    return UNAVAILABLE;
  }
  if (!rawBase) {
    return {
      status: 200,
      body: {
        state: "missing",
        missingPkg: pkg,
        caveat: candidates[0]?.caveat ?? nativeAvailable[0]?.caveat,
      },
    };
  }
  if (rawBase.ecosystem !== ecosystem || rawBase.pkg !== pkg) {
    return UNAVAILABLE;
  }
  if (rawBase.status !== "MEASURED") {
    return {
      status: 200,
      body: {
        state: "partial",
        caveat: candidates[0]?.caveat ?? nativeAvailable[0]?.caveat,
      },
    };
  }
  const baseOutcome = toCompactEvidence(rawBase);
  if (!baseOutcome.ok) return UNAVAILABLE;
  const base = baseOutcome.value;

  // Explicit against compares only the requested baseline/candidate pair.
  return buildAdviceResponse({
    base,
    candidates,
    deps,
    budgetBytes,
    includeNative: againstRaw === null,
  });
}

/**
 * Handle an advice query. Read-only: only the two injected read functions are
 * ever called; no VM, profile route, cache write, limiter or LLM is touched.
 */
export async function handleAdviceRequest(
  params: URLSearchParams,
  deps: AdviceDeps = defaultAdviceDeps
): Promise<AdviceHttpOutcome> {
  const counts = queryCounts(params);
  for (const count of counts.values()) {
    if (count > 1) return INVALID;
  }
  const keys = [...counts.keys()];

  if (counts.has("receiptId")) {
    // Reject conflicting modes or unknown parameters.
    if (keys.some((key) => key !== "receiptId")) return INVALID;
    return handleReceiptIdMode(params.get("receiptId") ?? "", deps);
  }

  const allowedAgentKeys: Record<string, true> = {
    ecosystem: true,
    pkg: true,
    against: true,
    underMB: true,
  };
  if (
    keys.some(
      (key) => !Object.prototype.hasOwnProperty.call(allowedAgentKeys, key)
    )
  ) {
    return INVALID;
  }
  return handleAgentMode(params, deps);
}
