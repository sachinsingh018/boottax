// lib/fit.server.ts
// Read-only capability matching service for GET /api/fit. Never boots a VM,
// never writes storage, and never accepts arbitrary commands or candidate URLs.
import { getAllDiscoveredAlternatives } from "./alternatives.server";
import {
  matchCapabilities,
  getCapabilityOptions,
  type FitCandidateLink,
  type FitResult,
  type RuntimeTarget,
} from "./capabilities";
import { getCapabilityCatalog } from "./capability-catalog.server";
import { toCompactEvidence } from "./decision";
import {
  getCachedReceipt,
  getLatestCachedReceipt,
  getReceiptById,
} from "./redis";
import { normalizePackageName } from "./alternatives";
import type { Ecosystem, Receipt } from "./types";
import {
  isValidEcosystem,
  isValidReceiptId,
  validatePackageSpec,
} from "./validate";

export interface FitDeps {
  getReceiptById: (id: string) => Promise<Receipt | null>;
  getCachedReceipt: (
    ecosystem: Ecosystem,
    pkg: string,
    version: string
  ) => Promise<Receipt | null>;
  getLatestCachedReceipt: (
    ecosystem: Ecosystem,
    pkg: string
  ) => Promise<Receipt | null>;
  nowMs?: () => number;
}

export const defaultFitDeps: FitDeps = {
  getReceiptById,
  getCachedReceipt,
  getLatestCachedReceipt,
};

export interface FitHttpOutcome {
  status: number;
  body: FitResult | { state: "missing" } | { state: "unavailable" };
}

export const MAX_MEASURED_OVERRIDES = 3;
export const MAX_SELECTED_CAPABILITIES = 8;

const ALLOWED_QUERY_KEYS: Record<string, true> = {
  receiptId: true,
  caps: true,
  measured: true,
  node: true,
  python: true,
};

const CAPABILITY_ID_RE = /^[A-Za-z][A-Za-z0-9.-]{0,79}$/;
const RUNTIME_VERSION_RE = /^\d+(?:\.\d+){0,3}$/;

const INVALID = (reason: string): FitHttpOutcome => ({
  status: 400,
  body: {
    state: "invalid",
    reason,
    runtime: {},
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
  },
});

function parseCapabilities(raw: string): string[] | null {
  if (raw.length === 0) return [];
  if (raw.length > 400) return null;
  const ids = raw.split(",").map((part) => part.trim());
  if (ids.length > MAX_SELECTED_CAPABILITIES) return null;
  const unique: string[] = [];
  for (const id of ids) {
    if (!CAPABILITY_ID_RE.test(id)) return null;
    if (!unique.includes(id)) unique.push(id);
  }
  return unique;
}

interface MeasuredOverride {
  ecosystem: Ecosystem;
  pkg: string;
  receiptId: string;
}

function parseMeasuredOverrides(raw: string): MeasuredOverride[] | null {
  if (raw.length === 0) return [];
  if (raw.length > 500) return null;
  const entries = raw.split(",").map((part) => part.trim());
  if (entries.length > MAX_MEASURED_OVERRIDES) return null;
  const out: MeasuredOverride[] = [];
  for (const entry of entries) {
    const parts = entry.split(":");
    if (parts.length !== 3) return null;
    const [ecosystem, pkgRaw, receiptId] = parts;
    if (!isValidEcosystem(ecosystem)) return null;
    if (!isValidReceiptId(receiptId)) return null;
    const validated = validatePackageSpec(pkgRaw, ecosystem);
    if (!validated.ok || validated.version !== "latest") return null;
    if (
      out.some(
        (item) => item.ecosystem === ecosystem && item.pkg === validated.pkg
      )
    ) {
      return null;
    }
    out.push({ ecosystem, pkg: validated.pkg, receiptId });
  }
  return out;
}

function parseRuntime(params: URLSearchParams): RuntimeTarget | null {
  const runtime: RuntimeTarget = {};
  for (const key of ["node", "python"] as const) {
    const raw = params.get(key);
    if (raw === null) continue;
    if (!RUNTIME_VERSION_RE.test(raw)) return null;
    runtime[key] = raw;
  }
  return runtime;
}

/**
 * Handle GET /api/fit query parameters with injected read-only dependencies.
 * Storage failures propagate as 503 unavailable; never triggers profiling.
 */
export async function handleFitRequest(
  params: URLSearchParams,
  deps: FitDeps = defaultFitDeps
): Promise<FitHttpOutcome> {
  const counts = new Map<string, number>();
  for (const key of params.keys()) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const [key, count] of counts) {
    if (count > 1) return INVALID(`Duplicate query parameter "${key}".`);
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_QUERY_KEYS, key)) {
      return INVALID(`Unsupported query parameter "${key}".`);
    }
  }
  const receiptId = params.get("receiptId") ?? "";
  if (!isValidReceiptId(receiptId)) {
    return INVALID("A valid receiptId is required.");
  }
  const capsParam = params.get("caps") ?? "";
  const selectedCapabilities = parseCapabilities(capsParam);
  if (selectedCapabilities === null) {
    return INVALID("caps must be a comma-separated list of up to 8 valid capability IDs.");
  }
  const measuredParam = params.get("measured") ?? "";
  const measuredOverrides = parseMeasuredOverrides(measuredParam);
  if (measuredOverrides === null) {
    return INVALID(
      "measured must be up to 3 comma-separated ecosystem:package:receiptId entries."
    );
  }
  const runtime = parseRuntime(params);
  if (runtime === null) {
    return INVALID("node/python runtime versions must be dotted numeric versions.");
  }
  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();

  let baseReceipt: Receipt | null;
  try {
    baseReceipt = await deps.getReceiptById(receiptId);
  } catch {
    return { status: 503, body: { state: "unavailable" } };
  }
  if (!baseReceipt) {
    return { status: 404, body: { state: "missing" } };
  }
  if (baseReceipt.id !== receiptId) {
    return { status: 503, body: { state: "unavailable" } };
  }
  if (baseReceipt.status !== "MEASURED") {
    return {
      status: 200,
      body: matchCapabilities({
        base: baseReceipt,
        selectedCapabilities: [],
        catalog: getCapabilityCatalog(),
        runtime,
        nowMs,
      }),
    };
  }
  const compact = toCompactEvidence(baseReceipt);
  if (!compact.ok) {
    return {
      status: 200,
      body: matchCapabilities({
        base: baseReceipt,
        selectedCapabilities: [],
        catalog: getCapabilityCatalog(),
        runtime,
        nowMs,
      }),
    };
  }
  const base = compact.value;

  const catalog = getCapabilityCatalog();
  const options = getCapabilityOptions(catalog, base.ecosystem, base.pkg);
  if (!options.supported) {
    return {
      status: 200,
      body: matchCapabilities({
        base: baseReceipt,
        selectedCapabilities: [],
        catalog,
        runtime,
        nowMs,
      }),
    };
  }

  if (selectedCapabilities.length === 0) {
    return {
      status: 200,
      body: matchCapabilities({
        base: baseReceipt,
        selectedCapabilities: [],
        catalog,
        runtime,
        nowMs,
      }),
    };
  }

  const discovered = getAllDiscoveredAlternatives(base.ecosystem, base.pkg);
  const links: FitCandidateLink[] = discovered.map((item) => ({
    ecosystem: item.ecosystem,
    pkg: item.pkg,
    caveat: item.caveat,
    source: item.source,
  }));

  const candidateReceipts: Record<string, unknown> = {};
  const overriddenKeys = new Set<string>();
  for (const override of measuredOverrides) {
    const key = `${override.ecosystem}:${override.pkg}`;
    if (!catalog.packages[key]) {
      return INVALID("measured override references an unreviewed candidate package.");
    }
    const isReviewedRelationship = links.some(
      (link) =>
        link.ecosystem === override.ecosystem &&
        normalizePackageName(link.ecosystem, link.pkg) === override.pkg
    );
    if (!isReviewedRelationship) {
      return INVALID(
        "measured override references a package that is not a reviewed alternative for this baseline."
      );
    }
    let exact: Receipt | null;
    try {
      exact = await deps.getReceiptById(override.receiptId);
    } catch {
      return { status: 503, body: { state: "unavailable" } };
    }
    if (!exact || exact.id !== override.receiptId) {
      return INVALID(
        `Exact measured receipt ${override.receiptId} was not found in storage.`
      );
    }
    overriddenKeys.add(key);
    candidateReceipts[key] = exact;
  }

  const seenKeys = new Set<string>();
  for (const link of links) {
    const validated = validatePackageSpec(link.pkg, link.ecosystem);
    if (!validated.ok || validated.version !== "latest") continue;
    const key = `${link.ecosystem}:${validated.pkg}`;
    if (seenKeys.has(key) || overriddenKeys.has(key)) continue;
    const record = catalog.packages[key];
    if (!record) continue;
    seenKeys.add(key);
    try {
      let cached: Receipt | null = null;
      if (record.reviewedVersion) {
        cached = await deps.getCachedReceipt(
          link.ecosystem,
          validated.pkg,
          record.reviewedVersion
        );
      }
      if (!cached) {
        cached = await deps.getLatestCachedReceipt(
          link.ecosystem,
          validated.pkg
        );
      }
      candidateReceipts[key] = cached;
    } catch {
      return { status: 503, body: { state: "unavailable" } };
    }
  }

  return {
    status: 200,
    body: matchCapabilities({
      base: baseReceipt,
      selectedCapabilities,
      catalog,
      relationships: links,
      candidateReceipts,
      runtime,
      nowMs,
      maxCandidates: 3,
    }),
  };
}
