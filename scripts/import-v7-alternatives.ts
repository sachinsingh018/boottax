#!/usr/bin/env tsx
// Offline review/import pipeline for research/v7/alternative-research.json.
//
// Inputs are untrusted leads. This script validates every row, normalizes names
// with the same ecosystem helpers used at runtime, deduplicates directional
// source -> target edges against every existing catalog, verifies registry
// exact versions with bounded concurrency/retry/timeout, and writes both:
//   - research/v7/alternative-review-ledger.json (all 84 rows)
//   - lib/v7-alternatives.reviewed.json (accepted reviewed overlay only)
//
// Online mode fails closed: transient/unknown registry responses throw before
// either output is replaced. --offline deterministically regenerates outputs
// from the decisions + previously recorded complete registry evidence.
import { readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import datasetJson from "../lib/alternatives.dataset.json";
import { CURATED_PAIRS, normalizePackageName } from "../lib/alternatives";
import { REVIEWED_CATALOG } from "../lib/reviewed-catalog";
import { validatePackageSpec } from "../lib/validate";
import type { Ecosystem } from "../lib/types";

export const RESEARCH_PATH = "research/v7/alternative-research.json";
export const DECISIONS_PATH = "research/v7/review-decisions.json";
export const LEDGER_PATH = "research/v7/alternative-review-ledger.json";
export const OVERLAY_PATH = "lib/v7-alternatives.reviewed.json";
export const OVERLAY_VERSION = "v7.0.0";
export const CHECKED_DATE = "2026-12-19";
export const REGISTRY_CONCURRENCY = 8;
export const REGISTRY_TIMEOUT_MS = 10_000;
export const REGISTRY_ATTEMPTS = 3;
export const REGISTRY_RETRY_BASE_MS = 400;

const NPM_REGISTRY = "https://registry.npmjs.org/";
const PYPI_REGISTRY = "https://pypi.org/pypi/";

/** Standard-library modules accepted as native (non-installable) substitutions. */
export const NATIVE_STDLIB_ALLOWLIST = new Set([
  "argparse",
  "array",
  "json",
  "datetime",
  "zoneinfo",
  "logging",
]);

export type Disposition = "accepted" | "duplicate" | "rejected" | "pending";

interface LeadParty {
  name: string;
  version?: string;
  source?: string;
  docs?: string | null;
  rootUnpackedBytes?: number;
  directDependencies?: number;
  deprecated?: boolean;
}

export interface ResearchLead {
  ecosystem: string;
  kind: string;
  base: LeadParty;
  candidate: LeadParty;
  migrationReview?: string;
  installedSavings?: null | number;
  existingNpmAlternatives?: string[];
}

export interface ResearchFile {
  fetched?: string;
  note?: string;
  results: ResearchLead[];
}

export interface DecisionRecord {
  disposition: "accept" | "reject";
  category?: string;
  sharedUseCase?: string;
  caveat?: string;
  reason: string;
  sourceRange?: string;
  targetRange?: string;
  maintenance?: string;
  evidence?: string[];
  native?: { kind?: string; minRuntime?: string; setup?: string };
}

export interface DecisionsFile {
  schemaVersion: number;
  reviewedOn: string;
  reviewer?: string;
  note?: string;
  decisions: Record<string, DecisionRecord>;
}

export interface RegistryEvidence {
  registry: "npm" | "pypi" | "native";
  normalizedName: string;
  version: string | null;
  status: "present" | "missing" | "deprecated" | "native" | "not-checked";
  httpStatus: number | null;
  registryUrl: string | null;
  deprecated: boolean | null;
  checkedOn: string;
  note?: string;
}

export interface CatalogIndex {
  packageEdges: Map<string, string>;
  nativeEdges: Map<string, string>;
  coveredSources: Set<string>;
}

export interface LedgerRow {
  index: number;
  leadKey: string;
  ecosystem: "npm" | "pypi";
  kind: "package" | "native";
  base: {
    name: string;
    normalized: string;
    version: string | null;
    source: string | null;
    docs: string | null;
  };
  candidate: {
    name: string;
    normalized: string | null;
    version: string | null;
    source: string | null;
    docs: string | null;
  };
  normalizedTarget: { kind: "package" | "native"; ecosystem: "npm" | "pypi" | null; name: string };
  disposition: Disposition;
  reason: string;
  dispositionReason: string;
  category: string | null;
  sharedUseCase: string | null;
  caveat: string | null;
  evidenceUrls: string[];
  checkedDate: string;
  sourceRange: string | null;
  targetRange: string | null;
  maintenance: string | null;
  duplicateOf: string | null;
  registry: { base: RegistryEvidence; candidate: RegistryEvidence };
}

export interface Ledger {
  schemaVersion: number;
  kind: "boottax-v7-alternative-review-ledger";
  reviewedOn: string;
  source: { path: string; fetched: string | null; rowCount: number };
  totals: {
    rows: number;
    accepted: number;
    duplicate: number;
    rejected: number;
    pending: number;
    acceptedPackageEdges: number;
    acceptedNativeSubstitutions: number;
    newlyCoveredSourcePackages: {
      npm: string[];
      pypi: string[];
      total: number;
    };
  };
  rows: LedgerRow[];
}

export interface OverlayPackageAlternative {
  id: string;
  source: { ecosystem: "npm" | "pypi"; pkg: string; normalizedPkg: string; reviewedVersion: string | null; supportedRange: string };
  target: { ecosystem: "npm" | "pypi"; pkg: string; normalizedPkg: string; reviewedVersion: string | null; supportedRange: string };
  category: string;
  sharedUseCase: string;
  migrationCaveat: string;
  notDropIn: true;
  maintenance: string | null;
  sourceUrls: string[];
  checkedDate: string;
  registryVerified: true;
  registryUrls: { source: string | null; target: string | null };
}

export interface OverlayNativeSubstitution {
  id: string;
  ecosystem: "npm" | "pypi";
  source: { pkg: string; normalizedPkg: string; reviewedVersion: string | null; supportedRange: string };
  name: string;
  kind: "native";
  category: string;
  sharedUseCase: string;
  caveat: string;
  minRuntime: string;
  setup: string;
  sourceUrls: string[];
  checkedDate: string;
}

export interface Overlay {
  schemaVersion: number;
  overlayVersion: string;
  kind: "boottax-v7-reviewed-alternatives-overlay";
  reviewedOn: string;
  attribution: {
    project: string;
    license: string;
    sourceUrl: string;
  };
  counts: {
    packageAlternatives: number;
    nativeSubstitutions: number;
  };
  packageAlternatives: OverlayPackageAlternative[];
  nativeSubstitutions: OverlayNativeSubstitution[];
}

export function leadKey(row: ResearchLead): string {
  return `${row.ecosystem}|${row.kind}|${row.base.name}@${row.base.version ?? ""}->${row.candidate.name}@${row.candidate.version ?? ""}`;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function normalizeEcosystem(value: unknown): Ecosystem | null {
  if (value === "npm" || value === "pypi") return value;
  return null;
}

function validParty(value: unknown, label: string): LeadParty {
  if (!isPlainObject(value)) {
    throw new Error(`${label} must be an object`);
  }
  if (typeof value.name !== "string" || value.name.length === 0 || value.name.length > 214) {
    throw new Error(`${label}.name must be a non-empty string`);
  }
  const out: LeadParty = { name: value.name };
  if (value.version !== undefined && value.version !== null) {
    if (typeof value.version !== "string" || value.version.length === 0 || value.version.length > 100) {
      throw new Error(`${label}.version must be a string when present`);
    }
    out.version = value.version;
  }
  for (const key of ["source", "docs"] as const) {
    if (value[key] !== undefined && value[key] !== null) {
      if (typeof value[key] !== "string") throw new Error(`${label}.${key} must be a string or null`);
      out[key] = value[key] as string;
    }
  }
  return out;
}

export function validateResearchFile(value: unknown): ResearchFile {
  if (!isPlainObject(value)) throw new Error("Research file must be an object");
  if (!Array.isArray(value.results)) throw new Error("Research file missing results[]");
  const results = value.results.map((item, index) => {
    if (!isPlainObject(item)) throw new Error(`Row ${index} must be an object`);
    if (item.ecosystem !== "npm" && item.ecosystem !== "pypi") {
      throw new Error(`Row ${index} has unsupported ecosystem`);
    }
    if (item.kind !== "package" && item.kind !== "stdlib") {
      throw new Error(`Row ${index} has unsupported kind`);
    }
    return {
      ...item,
      ecosystem: item.ecosystem as string,
      kind: item.kind as string,
      base: validParty(item.base, `Row ${index} base`),
      candidate: validParty(item.candidate, `Row ${index} candidate`),
    } as ResearchLead;
  });
  return {
    ...(typeof value.fetched === "string" ? { fetched: value.fetched } : {}),
    ...(typeof value.note === "string" ? { note: value.note } : {}),
    results,
  };
}

export function validateDecisionsFile(value: unknown): DecisionsFile {
  if (!isPlainObject(value) || !isPlainObject(value.decisions)) {
    throw new Error("Decisions file must contain decisions{}");
  }
  if (value.schemaVersion !== 1) throw new Error("Unsupported decisions schemaVersion");
  if (typeof value.reviewedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.reviewedOn)) {
    throw new Error("Decisions reviewedOn must be YYYY-MM-DD");
  }
  const decisions: Record<string, DecisionRecord> = {};
  for (const [key, raw] of Object.entries(value.decisions)) {
    if (!isPlainObject(raw)) throw new Error(`Decision ${key} must be an object`);
    if (raw.disposition !== "accept" && raw.disposition !== "reject") {
      throw new Error(`Decision ${key} disposition must be accept or reject`);
    }
    if (typeof raw.reason !== "string" || raw.reason.trim().length < 10) {
      throw new Error(`Decision ${key} requires a reason`);
    }
    const record: DecisionRecord = {
      disposition: raw.disposition,
      reason: raw.reason.trim(),
    };
    for (const field of ["category", "sharedUseCase", "caveat", "sourceRange", "targetRange", "maintenance"] as const) {
      if (raw[field] !== undefined && raw[field] !== null) {
        if (typeof raw[field] !== "string") throw new Error(`Decision ${key} ${field} must be a string`);
        record[field] = raw[field] as string;
      }
    }
    if (raw.evidence !== undefined) {
      if (!Array.isArray(raw.evidence) || !raw.evidence.every((u) => typeof u === "string")) {
        throw new Error(`Decision ${key} evidence must be a string array`);
      }
      record.evidence = raw.evidence as string[];
    }
    if (raw.native !== undefined) {
      if (!isPlainObject(raw.native)) throw new Error(`Decision ${key} native must be an object`);
      record.native = {
        ...(typeof raw.native.kind === "string" ? { kind: raw.native.kind } : {}),
        ...(typeof raw.native.minRuntime === "string" ? { minRuntime: raw.native.minRuntime } : {}),
        ...(typeof raw.native.setup === "string" ? { setup: raw.native.setup } : {}),
      };
    }
    decisions[key] = record;
  }
  return {
    schemaVersion: 1,
    reviewedOn: value.reviewedOn,
    ...(typeof value.reviewer === "string" ? { reviewer: value.reviewer } : {}),
    ...(typeof value.note === "string" ? { note: value.note } : {}),
    decisions,
  };
}

export function isValidHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 500) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function validateEvidenceUrls(urls: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const raw of urls) {
    if (!isValidHttpUrl(raw)) {
      throw new Error(`Invalid evidence URL: ${String(raw).slice(0, 80)}`);
    }
    if (!out.includes(raw)) out.push(raw);
  }
  if (out.length < 2) {
    throw new Error("Accepted records require at least two primary/evidence URLs");
  }
  return out;
}

/** Parse numeric dotted versions loosely enough for npm/PyPI reviewed ranges. */
export function parseVersionParts(version: string): number[] | null {
  const cleaned = version.trim().replace(/^v/i, "");
  const match = cleaned.match(/^(\d+(?:\.\d+)*)/);
  if (!match) return null;
  return match[1].split(".").map((part) => Number(part));
}

function compareVersionParts(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

export function versionSatisfiesRange(version: string, range: string): boolean {
  const parsedVersion = parseVersionParts(version);
  if (!parsedVersion) return false;
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  for (const part of parts) {
    const match = part.match(/^(>=|>|<=|<)?(\d+(?:\.\d+){0,3})$/);
    if (!match) return false;
    const op = match[1] ?? "";
    const target = parseVersionParts(match[2]);
    if (!target) return false;
    const cmp = compareVersionParts(parsedVersion, target);
    if (op === ">=" && cmp < 0) return false;
    if (op === ">" && cmp <= 0) return false;
    if (op === "<=" && cmp > 0) return false;
    if (op === "<" && cmp >= 0) return false;
    if (op === "" && cmp !== 0) return false;
  }
  return true;
}

export function buildCatalogIndex(params: {
  dataset?: unknown;
  reviewedCatalog?: readonly {
    ecosystem: string;
    partnerEcosystem: string;
    pkg: string;
    partnerPkg: string;
  }[];
  curatedPairs?: readonly { ecosystem: string; members: readonly [string, string] }[];
} = {}): CatalogIndex {
  const dataset = (params.dataset ?? datasetJson) as {
    packages?: Record<
      string,
      {
        alternatives?: Array<{ pkg?: unknown; registryVerified?: unknown; registryStatus?: unknown }>;
        nativeApis?: Array<{ name?: unknown }>;
        removals?: Array<{ name?: unknown }>;
        otherSuggestions?: Array<{ name?: unknown; kind?: unknown }>;
      }
    >;
  };
  const reviewed = params.reviewedCatalog ?? REVIEWED_CATALOG;
  const curated = params.curatedPairs ?? CURATED_PAIRS;

  const packageEdges = new Map<string, string>();
  const nativeEdges = new Map<string, string>();
  const coveredSources = new Set<string>();

  const addPackageEdge = (eco: string, fromRaw: string, targetEco: string, toRaw: string, label: string) => {
    const ecoValid = normalizeEcosystem(eco);
    const targetEcoValid = normalizeEcosystem(targetEco);
    if (!ecoValid || !targetEcoValid) return;
    const from = normalizePackageName(ecoValid, fromRaw);
    const to = normalizePackageName(targetEcoValid, toRaw);
    if (from === to && ecoValid === targetEcoValid) return;
    const key = `${ecoValid}:${from}->${targetEcoValid}:${to}`;
    if (!packageEdges.has(key)) packageEdges.set(key, label);
    coveredSources.add(`${ecoValid}:${from}`);
  };
  const addNativeEdge = (eco: string, fromRaw: string, nameRaw: string, label: string) => {
    const ecoValid = normalizeEcosystem(eco);
    if (!ecoValid || typeof nameRaw !== "string" || !nameRaw.trim()) return;
    const from = normalizePackageName(ecoValid, fromRaw);
    const name = nameRaw.trim();
    const key = `${ecoValid}:${from}->native:${name}`;
    if (!nativeEdges.has(key)) nativeEdges.set(key, label);
    coveredSources.add(`${ecoValid}:${from}`);
  };

  for (const pair of curated) {
    const [a, b] = pair.members;
    addPackageEdge(pair.ecosystem, a, pair.ecosystem, b, `curated-pair:${pair.ecosystem}`);
    addPackageEdge(pair.ecosystem, b, pair.ecosystem, a, `curated-pair:${pair.ecosystem}`);
  }
  for (const record of reviewed) {
    addPackageEdge(record.ecosystem, record.pkg, record.partnerEcosystem, record.partnerPkg, "reviewed-catalog");
  }
  for (const [sourcePkg, entry] of Object.entries(dataset.packages ?? {})) {
    for (const alt of entry.alternatives ?? []) {
      if (typeof alt.pkg !== "string") continue;
      // Runtime only trusts registryVerified alternatives; include all 494
      // directional catalog entries to avoid duplicating known suggestions.
      addPackageEdge("npm", sourcePkg, "npm", alt.pkg, "e18e-dataset");
    }
    for (const list of [entry.nativeApis, entry.removals, entry.otherSuggestions]) {
      for (const item of list ?? []) {
        if (typeof item.name === "string") {
          addNativeEdge("npm", sourcePkg, item.name, "e18e-dataset-native");
        }
      }
    }
  }
  return { packageEdges, nativeEdges, coveredSources };
}

export interface NormalizedLead {
  ecosystem: Ecosystem;
  kind: "package" | "native";
  sourcePkg: string;
  sourceVersion: string | null;
  targetKind: "package" | "native";
  targetEcosystem: Ecosystem | null;
  targetPkg: string;
  targetVersion: string | null;
  error?: string;
}

export function normalizeLead(row: ResearchLead): NormalizedLead {
  const ecosystem = normalizeEcosystem(row.ecosystem);
  if (!ecosystem) {
    return {
      ecosystem: "npm",
      kind: "package",
      sourcePkg: "",
      sourceVersion: null,
      targetKind: "package",
      targetEcosystem: null,
      targetPkg: "",
      targetVersion: null,
      error: `Unsupported ecosystem "${String(row.ecosystem).slice(0, 32)}"`,
    };
  }
  const sourceValid = validatePackageSpec(row.base.name, ecosystem);
  if (!sourceValid.ok || sourceValid.version !== "latest" || sourceValid.pkg !== normalizePackageName(ecosystem, row.base.name)) {
    return {
      ecosystem,
      kind: row.kind === "stdlib" ? "native" : "package",
      sourcePkg: "",
      sourceVersion: null,
      targetKind: row.kind === "stdlib" ? "native" : "package",
      targetEcosystem: null,
      targetPkg: "",
      targetVersion: null,
      error: `Invalid source package name "${row.base.name.slice(0, 80)}"`,
    };
  }

  if (row.kind === "stdlib") {
    const nativeName = typeof row.candidate.name === "string" ? row.candidate.name.trim() : "";
    if (!NATIVE_STDLIB_ALLOWLIST.has(nativeName)) {
      return {
        ecosystem,
        kind: "native",
        sourcePkg: sourceValid.pkg,
        sourceVersion: row.base.version ?? null,
        targetKind: "native",
        targetEcosystem: null,
        targetPkg: nativeName,
        targetVersion: null,
        error: `Native target "${nativeName.slice(0, 80)}" is not in the reviewed standard-library allowlist`,
      };
    }
    return {
      ecosystem,
      kind: "native",
      sourcePkg: sourceValid.pkg,
      sourceVersion: row.base.version ?? null,
      targetKind: "native",
      targetEcosystem: null,
      targetPkg: nativeName,
      targetVersion: null,
    };
  }

  const targetValid = validatePackageSpec(row.candidate.name, ecosystem);
  if (
    !targetValid.ok ||
    targetValid.version !== "latest" ||
    targetValid.pkg !== normalizePackageName(ecosystem, row.candidate.name)
  ) {
    return {
      ecosystem,
      kind: "package",
      sourcePkg: sourceValid.pkg,
      sourceVersion: row.base.version ?? null,
      targetKind: "package",
      targetEcosystem: null,
      targetPkg: "",
      targetVersion: null,
      error: `Invalid target package name "${String(row.candidate.name).slice(0, 80)}"`,
    };
  }
  if (targetValid.pkg === sourceValid.pkg) {
    return {
      ecosystem,
      kind: "package",
      sourcePkg: sourceValid.pkg,
      sourceVersion: row.base.version ?? null,
      targetKind: "package",
      targetEcosystem: ecosystem,
      targetPkg: targetValid.pkg,
      targetVersion: row.candidate.version ?? null,
      error: "Self-alternative is not eligible",
    };
  }
  return {
    ecosystem,
    kind: "package",
    sourcePkg: sourceValid.pkg,
    sourceVersion: row.base.version ?? null,
    targetKind: "package",
    targetEcosystem: ecosystem,
    targetPkg: targetValid.pkg,
    targetVersion: row.candidate.version ?? null,
  };
}

export function packageEdgeKey(ecosystem: Ecosystem, sourcePkg: string, targetEcosystem: Ecosystem, targetPkg: string): string {
  return `${ecosystem}:${normalizePackageName(ecosystem, sourcePkg)}->${targetEcosystem}:${normalizePackageName(targetEcosystem, targetPkg)}`;
}

export function nativeEdgeKey(ecosystem: Ecosystem, sourcePkg: string, nativeName: string): string {
  return `${ecosystem}:${normalizePackageName(ecosystem, sourcePkg)}->native:${nativeName.trim()}`;
}

export function dedupeAgainstCatalogs(
  row: ResearchLead,
  normalized: NormalizedLead,
  index: CatalogIndex
): { duplicate: boolean; duplicateOf: string | null } {
  if (normalized.targetKind === "native") {
    const key = nativeEdgeKey(normalized.ecosystem, normalized.sourcePkg, normalized.targetPkg);
    const label = index.nativeEdges.get(key);
    return { duplicate: Boolean(label), duplicateOf: label ?? null };
  }
  if (!normalized.targetEcosystem) return { duplicate: false, duplicateOf: null };
  const key = packageEdgeKey(
    normalized.ecosystem,
    normalized.sourcePkg,
    normalized.targetEcosystem,
    normalized.targetPkg
  );
  const label = index.packageEdges.get(key);
  return { duplicate: Boolean(label), duplicateOf: label ?? null };
}

export function collectEvidenceUrls(row: ResearchLead, decision: DecisionRecord | undefined): string[] {
  const urls: unknown[] = [];
  if (decision?.evidence) urls.push(...decision.evidence);
  for (const party of [row.candidate, row.base]) {
    if (party.source) urls.push(party.source);
    if (party.docs) urls.push(party.docs);
  }
  const valid: string[] = [];
  for (const url of urls) {
    if (isValidHttpUrl(url) && !valid.includes(url)) valid.push(url);
  }
  return valid;
}

function retryDelay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // ignore cancellation failures
  }
}

export interface RegistryFetchOptions {
  attempts?: number;
  retryBaseMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function verifyNpmExactVersion(
  name: string,
  version: string,
  options: RegistryFetchOptions = {}
): Promise<RegistryEvidence> {
  const attempts = options.attempts ?? REGISTRY_ATTEMPTS;
  const retryBaseMs = options.retryBaseMs ?? REGISTRY_RETRY_BASE_MS;
  const timeoutMs = options.timeoutMs ?? REGISTRY_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const normalizedName = normalizePackageName("npm", name);
  const url = `${NPM_REGISTRY}${encodeURIComponent(normalizedName)}/${encodeURIComponent(version)}`;

  let lastFailure = "unknown error";
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "boottax-v7-alternatives-importer",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastFailure = `network error: ${error instanceof Error ? error.message : String(error)}`;
      if (attempt < attempts - 1) {
        await retryDelay(retryBaseMs * (attempt + 1));
        continue;
      }
      throw new Error(`Registry verification failed for npm ${normalizedName}@${version}: ${lastFailure}`);
    }

    if (response.status === 200) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        await cancelBody(response);
        throw new Error(`Malformed npm registry JSON for ${normalizedName}@${version}`);
      }
      if (!isPlainObject(body)) {
        throw new Error(`Malformed npm registry response for ${normalizedName}@${version}`);
      }
      const returnedName = typeof body.name === "string" ? normalizePackageName("npm", body.name) : "";
      const returnedVersion = typeof body.version === "string" ? body.version : "";
      if (returnedName !== normalizedName || returnedVersion.toLowerCase() !== version.toLowerCase()) {
        throw new Error(`npm registry identity mismatch for ${normalizedName}@${version}`);
      }
      const deprecated = Boolean(body.deprecated);
      return {
        registry: "npm",
        normalizedName,
        version,
        status: deprecated ? "deprecated" : "present",
        httpStatus: 200,
        registryUrl: url,
        deprecated,
        checkedOn: CHECKED_DATE,
        ...(typeof body.deprecated === "string" ? { note: `Deprecated: ${body.deprecated.slice(0, 200)}` } : {}),
      };
    }
    await cancelBody(response);
    if (response.status === 404 || response.status === 410) {
      return {
        registry: "npm",
        normalizedName,
        version,
        status: "missing",
        httpStatus: response.status,
        registryUrl: url,
        deprecated: null,
        checkedOn: CHECKED_DATE,
      };
    }
    if (response.status === 429 || response.status >= 500) {
      lastFailure = `HTTP ${response.status}`;
      if (attempt < attempts - 1) {
        await retryDelay(retryBaseMs * (attempt + 1));
        continue;
      }
      throw new Error(`Registry verification failed for npm ${normalizedName}@${version}: transient ${lastFailure}`);
    }
    throw new Error(`Unexpected npm registry status ${response.status} for ${normalizedName}@${version}`);
  }
  throw new Error(`Registry verification failed for npm ${normalizedName}@${version}: ${lastFailure}`);
}

export async function verifyPypiExactVersion(
  name: string,
  version: string,
  options: RegistryFetchOptions = {}
): Promise<RegistryEvidence> {
  const attempts = options.attempts ?? REGISTRY_ATTEMPTS;
  const retryBaseMs = options.retryBaseMs ?? REGISTRY_RETRY_BASE_MS;
  const timeoutMs = options.timeoutMs ?? REGISTRY_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const normalizedName = normalizePackageName("pypi", name);
  const url = `${PYPI_REGISTRY}${encodeURIComponent(normalizedName)}/${encodeURIComponent(version)}/json`;

  let lastFailure = "unknown error";
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "boottax-v7-alternatives-importer",
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastFailure = `network error: ${error instanceof Error ? error.message : String(error)}`;
      if (attempt < attempts - 1) {
        await retryDelay(retryBaseMs * (attempt + 1));
        continue;
      }
      throw new Error(`Registry verification failed for pypi ${normalizedName}==${version}: ${lastFailure}`);
    }

    if (response.status === 200) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        await cancelBody(response);
        throw new Error(`Malformed PyPI registry JSON for ${normalizedName}==${version}`);
      }
      if (!isPlainObject(body) || !isPlainObject(body.info)) {
        throw new Error(`Malformed PyPI registry response for ${normalizedName}==${version}`);
      }
      const info = body.info;
      const returnedName = typeof info.name === "string" ? normalizePackageName("pypi", info.name) : "";
      const returnedVersion = typeof info.version === "string" ? info.version : "";
      if (returnedName !== normalizedName || returnedVersion.toLowerCase() !== version.toLowerCase()) {
        throw new Error(`PyPI registry identity mismatch for ${normalizedName}==${version}`);
      }
      if (!Array.isArray(body.urls) || body.urls.length === 0) {
        throw new Error(`PyPI response lists no release files for ${normalizedName}==${version}`);
      }
      const files = body.urls;
      const allYanked = files.every((file) => isPlainObject(file) && file.yanked === true);
      return {
        registry: "pypi",
        normalizedName,
        version,
        status: allYanked ? "deprecated" : "present",
        httpStatus: 200,
        registryUrl: url,
        deprecated: allYanked,
        checkedOn: CHECKED_DATE,
        ...(allYanked ? { note: "All files for this release are yanked." } : {}),
      };
    }
    await cancelBody(response);
    if (response.status === 404 || response.status === 410) {
      return {
        registry: "pypi",
        normalizedName,
        version,
        status: "missing",
        httpStatus: response.status,
        registryUrl: url,
        deprecated: null,
        checkedOn: CHECKED_DATE,
      };
    }
    if (response.status === 429 || response.status >= 500) {
      lastFailure = `HTTP ${response.status}`;
      if (attempt < attempts - 1) {
        await retryDelay(retryBaseMs * (attempt + 1));
        continue;
      }
      throw new Error(`Registry verification failed for pypi ${normalizedName}==${version}: transient ${lastFailure}`);
    }
    throw new Error(`Unexpected PyPI registry status ${response.status} for ${normalizedName}==${version}`);
  }
  throw new Error(`Registry verification failed for pypi ${normalizedName}==${version}: ${lastFailure}`);
}

export function verifyNativeTarget(name: string): RegistryEvidence {
  if (!NATIVE_STDLIB_ALLOWLIST.has(name)) {
    throw new Error(`Unknown native target ${name}`);
  }
  return {
    registry: "native",
    normalizedName: name,
    version: null,
    status: "native",
    httpStatus: null,
    registryUrl: null,
    deprecated: false,
    checkedOn: CHECKED_DATE,
  };
}

export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

export function assertVerificationComplete(
  rows: readonly Pick<LedgerRow, "leadKey" | "disposition" | "normalizedTarget" | "registry">[]
): void {
  const problems: string[] = [];
  for (const row of rows) {
    if (
      row.registry.base.status === "not-checked" ||
      row.registry.candidate.status === "not-checked"
    ) {
      problems.push(`${row.leadKey} has incomplete registry verification`);
      continue;
    }
    if (row.disposition === "accepted" || row.disposition === "pending") {
      const base = row.registry.base;
      const cand = row.registry.candidate;
      if (base.status !== "present" && base.status !== "deprecated") {
        problems.push(`${row.leadKey} base ${base.status}`);
      }
      if (row.normalizedTarget.kind === "native") {
        if (cand.status !== "native") problems.push(`${row.leadKey} native ${cand.status}`);
      } else if (cand.status !== "present") {
        problems.push(`${row.leadKey} target ${cand.status}`);
      }
    } else if (row.disposition === "duplicate") {
      // Duplicate rows still need recorded registry evidence, but definitive
      // missing/deprecated targets are allowed to remain duplicates only if the
      // same edge is already covered; only unknown/transient statuses are fatal.
      for (const side of [row.registry.base, row.registry.candidate]) {
        if (side.status === "not-checked" || side.httpStatus === 429 || (side.httpStatus ?? 0) >= 500) {
          problems.push(`${row.leadKey} ${side.registry} ${side.status}`);
        }
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `Refusing to write outputs: incomplete registry verification (${problems.slice(0, 6).join("; ")}${problems.length > 6 ? `; +${problems.length - 6} more` : ""})`
    );
  }
}

export function buildLedgerRow(params: {
  index: number;
  row: ResearchLead;
  decision: DecisionRecord | undefined;
  normalized: NormalizedLead;
  duplicate: { duplicate: boolean; duplicateOf: string | null };
  registry: { base: RegistryEvidence; candidate: RegistryEvidence };
  reviewedOn: string;
}): LedgerRow {
  const { index, row, decision, normalized, duplicate, registry, reviewedOn } = params;
  const ecosystem = normalized.ecosystem;
  const kind: "package" | "native" = normalized.targetKind === "native" ? "native" : "package";
  const evidenceUrls = collectEvidenceUrls(row, decision);
  let disposition: Disposition;
  let dispositionReason: string;

  if (normalized.error) {
    disposition = "rejected";
    dispositionReason = normalized.error;
  } else if (!decision) {
    disposition = "pending";
    dispositionReason = "No review decision recorded; unresolved leads stay out of production.";
  } else if (decision.disposition === "reject") {
    disposition = "rejected";
    dispositionReason = decision.reason;
  } else if (duplicate.duplicate) {
    disposition = "duplicate";
    dispositionReason = `Directional edge already covered by ${duplicate.duplicateOf}.`;
  } else if (registry.base.status !== "present" && registry.base.status !== "deprecated") {
    disposition = "rejected";
    dispositionReason = `Reviewed source version is not available in the registry (${registry.base.status}).`;
  } else if (
    normalized.targetKind === "native"
      ? registry.candidate.status !== "native"
      : registry.candidate.status !== "present"
  ) {
    disposition = "rejected";
    dispositionReason =
      registry.candidate.status === "deprecated"
        ? "Reviewed target version is deprecated and dropped from eligibility."
        : `Reviewed target version is not available in the registry (${registry.candidate.status}).`;
  } else {
    disposition = "accepted";
    dispositionReason = decision.reason;
  }

  // Accepted records must satisfy the stricter content/range requirements.
  if (disposition === "accepted" && decision) {
    if (!decision.category || decision.category.trim().length < 2) {
      throw new Error(`Accepted decision ${leadKey(row)} requires a category`);
    }
    if (!decision.sharedUseCase || decision.sharedUseCase.trim().length <= 20) {
      throw new Error(`Accepted decision ${leadKey(row)} requires a shared use case`);
    }
    if (!decision.caveat || decision.caveat.trim().length <= 20 || !/not\s+(?:a\s+)?drop-?in/i.test(decision.caveat)) {
      throw new Error(`Accepted decision ${leadKey(row)} must disclose a not-drop-in caveat`);
    }
    if (!decision.sourceRange || !versionSatisfiesRange(row.base.version ?? "", decision.sourceRange)) {
      throw new Error(`Accepted decision ${leadKey(row)} requires a sourceRange covering ${row.base.version ?? "?"}`);
    }
    if (normalized.targetKind === "native") {
      if (!decision.native?.minRuntime || !decision.native.setup) {
        throw new Error(`Accepted native decision ${leadKey(row)} requires minRuntime and setup`);
      }
    } else if (
      !decision.targetRange ||
      !versionSatisfiesRange(row.candidate.version ?? "", decision.targetRange)
    ) {
      throw new Error(`Accepted decision ${leadKey(row)} requires a targetRange covering ${row.candidate.version ?? "?"}`);
    }
    validateEvidenceUrls(evidenceUrls);
  }

  return {
    index,
    leadKey: leadKey(row),
    ecosystem,
    kind,
    base: {
      name: row.base.name,
      normalized: normalized.sourcePkg || normalizePackageName(ecosystem, row.base.name),
      version: row.base.version ?? null,
      source: row.base.source ?? null,
      docs: row.base.docs ?? null,
    },
    candidate: {
      name: row.candidate.name,
      normalized: normalized.targetPkg || (normalized.targetKind === "package" ? null : normalized.targetPkg),
      version: row.candidate.version ?? null,
      source: row.candidate.source ?? null,
      docs: row.candidate.docs ?? null,
    },
    normalizedTarget: {
      kind: normalized.targetKind,
      ecosystem: normalized.targetKind === "package" ? normalized.targetEcosystem : null,
      name: normalized.targetPkg,
    },
    disposition,
    reason: decision?.reason ?? "No review decision recorded.",
    dispositionReason,
    category: decision?.category ?? null,
    sharedUseCase: decision?.sharedUseCase ?? null,
    caveat: decision?.caveat ?? null,
    evidenceUrls,
    checkedDate: reviewedOn,
    sourceRange: decision?.sourceRange ?? null,
    targetRange: normalized.targetKind === "native" ? null : decision?.targetRange ?? null,
    maintenance: decision?.maintenance ?? null,
    duplicateOf: duplicate.duplicateOf,
    registry,
  };
}

export function buildLedger(params: {
  research: ResearchFile;
  decisions: DecisionsFile;
  catalog: CatalogIndex;
  registry: RegistryEvidence[][];
  sourcePath?: string;
}): Ledger {
  const { research, decisions, catalog, registry, sourcePath = RESEARCH_PATH } = params;
  if (research.results.length !== registry.length) {
    throw new Error("Registry evidence count does not match research rows");
  }
  const rows: LedgerRow[] = [];
  const seenKeys = new Set<string>();
  research.results.forEach((row, index) => {
    const key = leadKey(row);
    if (seenKeys.has(key)) throw new Error(`Duplicate lead key ${key}`);
    seenKeys.add(key);
    const decision = decisions.decisions[key];
    const normalized = normalizeLead(row);
    const duplicate = dedupeAgainstCatalogs(row, normalized, catalog);
    const [baseEvidence, candidateEvidence] = registry[index];
    rows.push(
      buildLedgerRow({
        index,
        row,
        decision,
        normalized,
        duplicate,
        registry: { base: baseEvidence, candidate: candidateEvidence },
        reviewedOn: decisions.reviewedOn,
      })
    );
  });

  // Unknown decisions are stale review input and must fail closed.
  const rowKeys = new Set(rows.map((row) => row.leadKey));
  for (const key of Object.keys(decisions.decisions)) {
    if (!rowKeys.has(key)) throw new Error(`Decision references unknown lead: ${key}`);
  }
  assertVerificationComplete(rows);

  const totals = {
    rows: rows.length,
    accepted: rows.filter((row) => row.disposition === "accepted").length,
    duplicate: rows.filter((row) => row.disposition === "duplicate").length,
    rejected: rows.filter((row) => row.disposition === "rejected").length,
    pending: rows.filter((row) => row.disposition === "pending").length,
    acceptedPackageEdges: rows.filter((row) => row.disposition === "accepted" && row.kind === "package").length,
    acceptedNativeSubstitutions: rows.filter((row) => row.disposition === "accepted" && row.kind === "native").length,
    newlyCoveredSourcePackages: {
      npm: [] as string[],
      pypi: [] as string[],
      total: 0,
    },
  };
  const newlyCovered = new Set<string>();
  for (const row of rows) {
    if (row.disposition !== "accepted") continue;
    const sourceKey = `${row.ecosystem}:${row.base.normalized}`;
    if (!catalog.coveredSources.has(sourceKey)) {
      newlyCovered.add(sourceKey);
    }
  }
  for (const key of [...newlyCovered].sort()) {
    const [eco, pkg] = key.split(":");
    if (eco === "npm" || eco === "pypi") {
      totals.newlyCoveredSourcePackages[eco].push(pkg);
    }
  }
  totals.newlyCoveredSourcePackages.total =
    totals.newlyCoveredSourcePackages.npm.length + totals.newlyCoveredSourcePackages.pypi.length;

  return {
    schemaVersion: 1,
    kind: "boottax-v7-alternative-review-ledger",
    reviewedOn: decisions.reviewedOn,
    source: {
      path: sourcePath,
      fetched: research.fetched ?? null,
      rowCount: rows.length,
    },
    totals,
    rows,
  };
}

function recordId(prefix: string, ecosystem: string, source: string, target: string): string {
  const slug = `${source}->${target}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${prefix}-${ecosystem}-${slug}`;
}

export function buildOverlay(ledger: Ledger): Overlay {
  const packageAlternatives: OverlayPackageAlternative[] = [];
  const nativeSubstitutions: OverlayNativeSubstitution[] = [];

  for (const row of ledger.rows) {
    if (row.disposition !== "accepted") continue;
    if (row.kind === "package") {
      const targetEco = row.normalizedTarget.ecosystem;
      if (!targetEco) throw new Error(`Accepted package row ${row.leadKey} missing target ecosystem`);
      packageAlternatives.push({
        id: recordId("v7", row.ecosystem, row.base.normalized, `${targetEco}-${row.normalizedTarget.name}`),
        source: {
          ecosystem: row.ecosystem,
          pkg: row.base.normalized,
          normalizedPkg: row.base.normalized,
          reviewedVersion: row.base.version,
          supportedRange: row.sourceRange ?? "",
        },
        target: {
          ecosystem: targetEco,
          pkg: row.normalizedTarget.name,
          normalizedPkg: row.normalizedTarget.name,
          reviewedVersion: row.candidate.version,
          supportedRange: row.targetRange ?? "",
        },
        category: row.category ?? "",
        sharedUseCase: row.sharedUseCase ?? "",
        migrationCaveat: row.caveat ?? "",
        notDropIn: true,
        maintenance: row.maintenance,
        sourceUrls: row.evidenceUrls,
        checkedDate: row.checkedDate,
        registryVerified: true,
        registryUrls: {
          source: row.registry.base.registryUrl,
          target: row.registry.candidate.registryUrl,
        },
      });
    } else {
      if (!row.caveat || !row.sharedUseCase) {
        throw new Error(`Accepted native row ${row.leadKey} missing caveat/use case`);
      }
      nativeSubstitutions.push({
        id: recordId("v7-native", row.ecosystem, row.base.normalized, row.normalizedTarget.name),
        ecosystem: row.ecosystem,
        source: {
          pkg: row.base.normalized,
          normalizedPkg: row.base.normalized,
          reviewedVersion: row.base.version,
          supportedRange: row.sourceRange ?? "",
        },
        name: row.normalizedTarget.name,
        kind: "native",
        category: row.category ?? "",
        sharedUseCase: row.sharedUseCase,
        caveat: row.caveat,
        minRuntime: "",
        setup: "",
        sourceUrls: row.evidenceUrls,
        checkedDate: row.checkedDate,
      });
    }
  }

  packageAlternatives.sort((a, b) =>
    `${a.source.ecosystem}:${a.source.normalizedPkg}->${a.target.ecosystem}:${a.target.normalizedPkg}`.localeCompare(
      `${b.source.ecosystem}:${b.source.normalizedPkg}->${b.target.ecosystem}:${b.target.normalizedPkg}`
    )
  );
  nativeSubstitutions.sort((a, b) =>
    `${a.ecosystem}:${a.source.normalizedPkg}->${a.name}`.localeCompare(
      `${b.ecosystem}:${b.source.normalizedPkg}->${b.name}`
    )
  );

  return {
    schemaVersion: 1,
    overlayVersion: OVERLAY_VERSION,
    kind: "boottax-v7-reviewed-alternatives-overlay",
    reviewedOn: ledger.reviewedOn,
    attribution: {
      project: "BootTax V7 reviewed alternatives overlay",
      license: "Project review",
      sourceUrl: `https://github.com/boottax/boottax/blob/main/${LEDGER_PATH}`,
    },
    counts: {
      packageAlternatives: packageAlternatives.length,
      nativeSubstitutions: nativeSubstitutions.length,
    },
    packageAlternatives,
    nativeSubstitutions,
  };
}

/** Fill native minRuntime/setup from decisions after ledger generation. */
export function applyNativeDecisionDetails(overlay: Overlay, decisions: DecisionsFile, ledger: Ledger): Overlay {
  const byKey = new Map(ledger.rows.map((row) => [row.leadKey, row]));
  return {
    ...overlay,
    nativeSubstitutions: overlay.nativeSubstitutions.map((record) => {
      const row = ledger.rows.find(
        (candidate) =>
          candidate.disposition === "accepted" &&
          candidate.kind === "native" &&
          candidate.ecosystem === record.ecosystem &&
          candidate.base.normalized === record.source.normalizedPkg &&
          candidate.normalizedTarget.name === record.name
      );
      if (!row) return record;
      const decision = decisions.decisions[row.leadKey];
      const native = decision?.native;
      if (!native?.minRuntime || !native.setup) {
        throw new Error(`Missing native runtime/setup details for ${row.leadKey}`);
      }
      return { ...record, minRuntime: native.minRuntime, setup: native.setup };
    }),
  };
}

export function loadOfflineRegistryEvidence(
  ledgerPath: string,
  research: ResearchFile
): RegistryEvidence[][] {
  if (!existsSync(ledgerPath)) {
    throw new Error(`Offline mode requires previously recorded ledger evidence at ${ledgerPath}`);
  }
  const raw = JSON.parse(readFileSync(ledgerPath, "utf8")) as unknown;
  if (!isPlainObject(raw) || !Array.isArray(raw.rows)) {
    throw new Error("Existing ledger is malformed");
  }
  const byKey = new Map<string, LedgerRow>();
  for (const item of raw.rows) {
    if (isPlainObject(item) && typeof item.leadKey === "string") {
      byKey.set(item.leadKey, item as unknown as LedgerRow);
    }
  }
  return research.results.map((row) => {
    const key = leadKey(row);
    const existing = byKey.get(key);
    if (!existing || !existing.registry?.base || !existing.registry?.candidate) {
      throw new Error(`Offline ledger is missing registry evidence for ${key}`);
    }
    return [existing.registry.base, existing.registry.candidate];
  });
}

export async function collectRegistryEvidence(
  research: ResearchFile,
  options: RegistryFetchOptions = {}
): Promise<RegistryEvidence[][]> {
  return mapLimit(research.results, REGISTRY_CONCURRENCY, async (row) => {
    const ecosystem = normalizeEcosystem(row.ecosystem);
    const sourceName = ecosystem ? normalizePackageName(ecosystem, row.base.name) : row.base.name;
    const targetName = ecosystem ? normalizePackageName(ecosystem, row.candidate.name) : row.candidate.name;
    const basePromise = (async () => {
      if (!ecosystem || !row.base.version) {
        return {
          registry: (ecosystem ?? "npm") as "npm" | "pypi" | "native",
          normalizedName: sourceName,
          version: row.base.version ?? null,
          status: "not-checked" as const,
          httpStatus: null,
          registryUrl: null,
          deprecated: null,
          checkedOn: CHECKED_DATE,
          note: "Source exact version missing; cannot verify.",
        };
      }
      try {
        return ecosystem === "npm"
          ? await verifyNpmExactVersion(sourceName, row.base.version, options)
          : await verifyPypiExactVersion(sourceName, row.base.version, options);
      } catch (error) {
        throw error;
      }
    })();

    const candidatePromise = (async () => {
      if (!ecosystem) {
        return {
          registry: "npm" as const,
          normalizedName: targetName,
          version: row.candidate.version ?? null,
          status: "not-checked" as const,
          httpStatus: null,
          registryUrl: null,
          deprecated: null,
          checkedOn: CHECKED_DATE,
        };
      }
      if (row.kind === "stdlib") {
        try {
          return verifyNativeTarget(row.candidate.name);
        } catch {
          return {
            registry: "native" as const,
            normalizedName: targetName,
            version: null,
            status: "missing" as const,
            httpStatus: null,
            registryUrl: null,
            deprecated: null,
            checkedOn: CHECKED_DATE,
            note: "Not in reviewed standard-library allowlist.",
          };
        }
      }
      if (!row.candidate.version) {
        return {
          registry: ecosystem,
          normalizedName: targetName,
          version: null,
          status: "not-checked" as const,
          httpStatus: null,
          registryUrl: null,
          deprecated: null,
          checkedOn: CHECKED_DATE,
          note: "Target exact version missing; cannot verify.",
        };
      }
      try {
        return ecosystem === "npm"
          ? await verifyNpmExactVersion(targetName, row.candidate.version, options)
          : await verifyPypiExactVersion(targetName, row.candidate.version, options);
      } catch (error) {
        throw error;
      }
    })();

    return Promise.all([basePromise, candidatePromise]);
  });
}

export function serializeJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function writeOutputsAtomically(outputs: Array<{ path: string; content: string }>): void {
  const tempPaths = outputs.map(({ path, content }) => {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, content, "utf8");
    return { tmp, path };
  });
  for (const { tmp, path } of tempPaths) {
    try {
      renameSync(tmp, path);
    } catch {
      // Fallback for platforms where rename over an existing file fails.
      writeFileSync(path, readFileSync(tmp, "utf8"), "utf8");
    }
  }
}

function parseArgs(argv: string[]) {
  const args = {
    offline: false,
    research: RESEARCH_PATH,
    decisions: DECISIONS_PATH,
    ledger: LEDGER_PATH,
    overlay: OVERLAY_PATH,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--offline") args.offline = true;
    else if (arg === "--research") args.research = argv[++i] ?? args.research;
    else if (arg === "--decisions") args.decisions = argv[++i] ?? args.decisions;
    else if (arg === "--ledger") args.ledger = argv[++i] ?? args.ledger;
    else if (arg === "--overlay") args.overlay = argv[++i] ?? args.overlay;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

export async function runImport(args: {
  offline?: boolean;
  researchPath?: string;
  decisionsPath?: string;
  ledgerPath?: string;
  overlayPath?: string;
  fetchOptions?: RegistryFetchOptions;
  write?: boolean;
} = {}) {
  const researchPath = resolve(args.researchPath ?? RESEARCH_PATH);
  const decisionsPath = resolve(args.decisionsPath ?? DECISIONS_PATH);
  const ledgerPath = resolve(args.ledgerPath ?? LEDGER_PATH);
  const overlayPath = resolve(args.overlayPath ?? OVERLAY_PATH);
  const research = validateResearchFile(JSON.parse(readFileSync(researchPath, "utf8")));
  const decisions = validateDecisionsFile(JSON.parse(readFileSync(decisionsPath, "utf8")));
  const catalog = buildCatalogIndex();
  const registry = args.offline
    ? loadOfflineRegistryEvidence(ledgerPath, research)
    : await collectRegistryEvidence(research, args.fetchOptions);
  const ledger = buildLedger({ research, decisions, catalog, registry });
  const overlay = applyNativeDecisionDetails(buildOverlay(ledger), decisions, ledger);
  if (args.write !== false) {
    const relResearch = args.researchPath ?? RESEARCH_PATH;
    const ledgerWithPath: Ledger = {
      ...ledger,
      source: { ...ledger.source, path: relResearch.replace(/\\/g, "/") },
    };
    writeOutputsAtomically([
      { path: ledgerPath, content: serializeJson(ledgerWithPath) },
      { path: overlayPath, content: serializeJson(overlay) },
    ]);
  }
  return { ledger, overlay };
}

const isMain =
  Boolean(process.argv[1]) &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  runImport({
    offline: args.offline,
    researchPath: args.research,
    decisionsPath: args.decisions,
    ledgerPath: args.ledger,
    overlayPath: args.overlay,
  })
    .then(({ ledger, overlay }) => {
      console.log(
        JSON.stringify(
          {
            ledger: resolve(args.ledger),
            overlay: resolve(args.overlay),
            counts: ledger.totals,
            overlayCounts: overlay.counts,
          },
          null,
          2
        )
      );
    })
    .catch((error) => {
      console.error(`V7 alternatives import failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
