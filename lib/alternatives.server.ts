// lib/alternatives.server.ts
// Server-only access to the normalized e18e/module-replacements dataset.
// Never import this module from client components: the imported JSON stays in
// the server bundle and API responses only expose bounded, sanitized slices.
import { REVIEWED_CATALOG } from "./reviewed-catalog";
import datasetJson from "./alternatives.dataset.json";
import v7OverlayJson from "./v7-alternatives.reviewed.json";
import type {
  AdviceAttribution,
  AdviceNativeKind,
} from "./advice-contract";
import {
  getCuratedAlternatives,
  normalizePackageName,
} from "./alternatives";
import { validatePackageSpec } from "./validate";

interface DatasetUrl {
  type: string;
  id: string;
}

interface DatasetEntry {
  pkg?: unknown;
  registryVerified?: unknown;
  registryStatus?: unknown;
  registryUrl?: unknown;
  caveat?: unknown;
  source?: {
    manifest?: unknown;
    sourceUrl?: unknown;
    replacementId?: unknown;
    docsUrl?: unknown;
  };
  attribution?: {
    sourceUrl?: unknown;
  };
}

interface DatasetSuggestionEntry {
  name?: unknown;
  kind?: unknown;
  description?: unknown;
  docsUrl?: unknown;
  caveat?: unknown;
  source?: { sourceUrl?: unknown; manifest?: unknown; docsUrl?: unknown };
  attribution?: { sourceUrl?: unknown };
}

interface DatasetPackageEntry {
  sources?: unknown;
  mappings?: unknown;
  alternatives?: DatasetEntry[];
  nativeApis?: DatasetSuggestionEntry[];
  removals?: DatasetSuggestionEntry[];
  otherSuggestions?: DatasetSuggestionEntry[];
}

interface DatasetAttributionShape {
  project?: unknown;
  repositoryUrl?: unknown;
  license?: unknown;
  copyright?: unknown;
  licenseUrl?: unknown;
  upstreamRevision?: unknown;
  sourceUrls?: Record<string, unknown>;
  rawSourceUrls?: Record<string, unknown>;
  registryVerification?: { registry?: unknown };
}

interface DatasetShape {
  schemaVersion?: unknown;
  attribution?: DatasetAttributionShape;
  counts?: Record<string, unknown>;
  packages?: Record<string, DatasetPackageEntry>;
}

export interface DiscoveredAlternative {
  ecosystem: "npm" | "pypi";
  pkg: string;
  caveat: string;
  source: "manual-reviewed" | "module-replacements" | "v7-reviewed";
  manifest?: string;
  replacementId?: string;
  docsUrl?: unknown;
  attribution: AdviceAttribution;
}

export interface DiscoveredNativeSuggestion {
  name: string;
  kind: AdviceNativeKind;
  description?: string;
  docsUrl?: unknown;
  caveat: string;
  attribution: AdviceAttribution;
}

interface V7OverlayShape {
  attribution?: { project?: unknown; license?: unknown; sourceUrl?: unknown };
  packageAlternatives?: Array<{
    source?: { ecosystem?: unknown; normalizedPkg?: unknown };
    target?: { ecosystem?: unknown; pkg?: unknown; normalizedPkg?: unknown };
    category?: unknown;
    migrationCaveat?: unknown;
    sourceUrls?: unknown;
  }>;
  nativeSubstitutions?: Array<{
    ecosystem?: unknown;
    source?: { normalizedPkg?: unknown };
    name?: unknown;
    caveat?: unknown;
    minRuntime?: unknown;
    setup?: unknown;
    sourceUrls?: unknown;
  }>;
}

const dataset = datasetJson as unknown as DatasetShape;
const datasetPackages = dataset.packages ?? {};
const v7Overlay = v7OverlayJson as unknown as V7OverlayShape;

const MANUAL_ATTRIBUTION: AdviceAttribution = {
  project: "BootTax reviewed mapping",
  license: "Project review",
};

const NATIVE_KINDS: Record<string, AdviceNativeKind> = {
  native: "native",
  removal: "removal",
  "documented-non-package": "documented-non-package",
  "unverified-registry": "unverified-registry",
  "feature-of-package": "feature-of-package",
};

/**
 * Runtime defense-in-depth allowlist for candidate npm package names. Manifest
 * strings are never trusted directly as install targets.
 */
export function sanitizeAlternativePackageName(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw !== raw.trim()) {
    return null;
  }
  if (raw.endsWith(".")) return null;
  const parsed = validatePackageSpec(raw, "npm");
  if (!parsed.ok || parsed.version !== "latest" || parsed.pkg !== raw) {
    return null;
  }
  return parsed.pkg;
}

function normalizeDocsUrl(value: unknown): unknown {
  if (typeof value === "string") return value.slice(0, 500);
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "type" in value &&
    "id" in value
  ) {
    const type = value.type;
    const id = value.id;
    if (typeof type === "string" && typeof id === "string") {
      return { type: type.slice(0, 40), id: id.slice(0, 300) };
    }
  }
  return undefined;
}

export function getAlternativesDatasetAttribution(): AdviceAttribution {
  const attr = dataset.attribution ?? {};
  const sourceUrls: Record<string, string> = {};
  if (attr.sourceUrls && typeof attr.sourceUrls === "object") {
    for (const [key, value] of Object.entries(attr.sourceUrls)) {
      if (typeof value === "string") sourceUrls[key] = value;
    }
  }
  const attribution: AdviceAttribution = {
    project:
      typeof attr.project === "string"
        ? attr.project
        : "e18e/module-replacements",
    license: typeof attr.license === "string" ? attr.license : "MIT",
  };
  if (typeof attr.repositoryUrl === "string") {
    attribution.repositoryUrl = attr.repositoryUrl;
  }
  if (typeof attr.upstreamRevision === "string") {
    attribution.upstreamRevision = attr.upstreamRevision;
  }
  if (typeof attr.licenseUrl === "string") {
    attribution.licenseUrl = attr.licenseUrl;
  }
  if (Object.keys(sourceUrls).length > 0) {
    attribution.sourceUrls = sourceUrls;
  }
  if (typeof attr.registryVerification?.registry === "string") {
    attribution.registryUrl = attr.registryVerification.registry;
  }
  return attribution;
}

export function getAlternativesDatasetCounts(): Record<string, unknown> {
  return { ...(dataset.counts ?? {}) };
}

function sanitizeUrlList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (url): url is string => typeof url === "string" && /^https?:\/\//i.test(url)
  );
}

export function getV7OverlayAttribution(): AdviceAttribution {
  const attr = v7Overlay.attribution ?? {};
  const attribution: AdviceAttribution = {
    project:
      typeof attr.project === "string"
        ? attr.project
        : "BootTax V7 reviewed alternatives overlay",
    license: typeof attr.license === "string" ? attr.license : "Project review",
  };
  if (typeof attr.sourceUrl === "string") {
    attribution.sourceUrl = attr.sourceUrl;
  }
  return attribution;
}

function v7SourceUrls(raw: unknown): Record<string, string> | undefined {
  const urls = sanitizeUrlList(raw);
  if (urls.length === 0) return undefined;
  return Object.fromEntries(urls.map((url, index) => [`Doc ${index + 1}`, url]));
}

function appendV7PackageAlternatives(
  ecosystem: "npm" | "pypi",
  normalizedSource: string,
  out: DiscoveredAlternative[],
  seen: Set<string>
): void {
  const attribution = getV7OverlayAttribution();
  for (const row of v7Overlay.packageAlternatives ?? []) {
    if (row.source?.ecosystem !== ecosystem || row.source?.normalizedPkg !== normalizedSource) continue;
    const targetEco = row.target?.ecosystem;
    if (targetEco !== "npm" && targetEco !== "pypi") continue;
    const rawTarget = row.target?.pkg;
    if (typeof rawTarget !== "string") continue;
    const partner = validatePackageSpec(rawTarget, targetEco);
    if (
      !partner.ok ||
      partner.version !== "latest" ||
      partner.pkg !== normalizePackageName(targetEco, rawTarget) ||
      partner.pkg === normalizedSource ||
      seen.has(partner.pkg)
    ) {
      continue;
    }
    seen.add(partner.pkg);
    const urls = v7SourceUrls(row.sourceUrls);
    out.push({
      ecosystem: targetEco,
      pkg: partner.pkg,
      caveat:
        typeof row.migrationCaveat === "string" && row.migrationCaveat.trim().length > 0
          ? row.migrationCaveat.trim().slice(0, 900)
          : "Reviewed alternative with migration caveats. Not drop-in.",
      source: "v7-reviewed",
      docsUrl: Array.isArray(row.sourceUrls) && typeof row.sourceUrls[0] === "string" ? row.sourceUrls[0] : undefined,
      attribution: {
        ...attribution,
        ...(urls ? { sourceUrls: urls } : {}),
      },
    });
  }
}

function getV7NativeSuggestions(
  ecosystem: "npm" | "pypi",
  normalizedSource: string
): DiscoveredNativeSuggestion[] {
  const attribution = getV7OverlayAttribution();
  const out: DiscoveredNativeSuggestion[] = [];
  for (const row of v7Overlay.nativeSubstitutions ?? []) {
    if (row.ecosystem !== ecosystem || row.source?.normalizedPkg !== normalizedSource) continue;
    if (typeof row.name !== "string" || row.name.trim().length === 0) continue;
    const urls = v7SourceUrls(row.sourceUrls);
    const runtime = typeof row.minRuntime === "string" ? row.minRuntime : "";
    const setup = typeof row.setup === "string" ? row.setup : "";
    out.push({
      name: row.name.trim().slice(0, 200),
      kind: "native",
      description: [runtime, setup].filter(Boolean).join(" · ").slice(0, 300) || undefined,
      caveat:
        typeof row.caveat === "string" && row.caveat.trim().length > 0
          ? row.caveat.trim().slice(0, 600)
          : "Standard-library/native option. No package is installed and no disk savings are calculated.",
      attribution: {
        ...attribution,
        ...(urls ? { sourceUrls: urls } : {}),
      },
    });
  }
  return out;
}

function datasetEntryFor(pkg: string): DatasetPackageEntry | null {
  const normalized = normalizePackageName("npm", pkg);
  if (!Object.prototype.hasOwnProperty.call(datasetPackages, normalized)) {
    return null;
  }
  return datasetPackages[normalized] ?? null;
}

function entryAttribution(
  entry: DatasetEntry | DatasetSuggestionEntry,
  global: AdviceAttribution
): AdviceAttribution {
  const sourceUrl =
    typeof entry.attribution?.sourceUrl === "string"
      ? entry.attribution.sourceUrl
      : typeof entry.source?.sourceUrl === "string"
        ? entry.source.sourceUrl
        : undefined;
  const attribution: AdviceAttribution = { ...global };
  if (sourceUrl) attribution.sourceUrl = sourceUrl;
  if ("registryUrl" in entry && typeof entry.registryUrl === "string") {
    attribution.registryUrl = entry.registryUrl;
  }
  return attribution;
}

/**
 * Full directional candidate list (manual reviewed first, then verified
 * manifest candidates in upstream order). Dataset mappings are directional:
 * A -> B does not imply B -> A.
 */
export function getAllDiscoveredAlternatives(
  ecosystem: string,
  pkg: string
): DiscoveredAlternative[] {
  if (ecosystem !== "npm" && ecosystem !== "pypi") return [];
  const normalizedSource = normalizePackageName(
    ecosystem as "npm" | "pypi",
    pkg
  );
  const out: DiscoveredAlternative[] = [];
  const seen = new Set<string>();

  // Preserve manually reviewed mappings first (zod <-> valibot).
  for (const manual of getCuratedAlternatives(
    ecosystem as "npm" | "pypi",
    pkg
  )) {
    const candidate = sanitizeAlternativePackageName(manual.partnerPkg);
    if (!candidate || candidate === normalizedSource || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    out.push({
      ecosystem,
      pkg: candidate,
      caveat: manual.caveat,
      source: "manual-reviewed",
      attribution: { ...MANUAL_ATTRIBUTION },
    });
  }

  for (const row of REVIEWED_CATALOG) {
    if (row.ecosystem !== ecosystem || normalizePackageName(ecosystem, row.pkg) !== normalizedSource) continue;
    const target = row.partnerEcosystem;
    const partner = validatePackageSpec(row.partnerPkg, target);
    if (!partner.ok || partner.version !== "latest" ||
        partner.pkg !== normalizePackageName(target, row.partnerPkg) ||
        partner.pkg === normalizedSource || seen.has(partner.pkg)) continue;
    seen.add(partner.pkg);
    out.push({
      ecosystem: target,
      pkg: partner.pkg,
      source: "manual-reviewed",
      caveat: row.migrationCaveat + (target === ecosystem ? "" :
        " Compares package files only. Python and Node runtime sizes are excluded."),
      attribution: {
        ...MANUAL_ATTRIBUTION,
        project: row.kind === "mcp" ? "MCP project documentation" : "Python project documentation",
        sourceUrls: Object.fromEntries(row.sourceUrls.map((url, i) => ["Docs " + (i+1), url])),
      },
    });
  }

  if (ecosystem !== "npm") {
    appendV7PackageAlternatives(ecosystem as "npm" | "pypi", normalizedSource, out, seen);
    return out;
  }

  const entry = datasetEntryFor(pkg);
  if (!entry) {
    appendV7PackageAlternatives("npm", normalizedSource, out, seen);
    return out;
  }
  const global = getAlternativesDatasetAttribution();

  for (const item of entry.alternatives ?? []) {
    const candidate = sanitizeAlternativePackageName(item.pkg);
    if (!candidate || candidate === normalizedSource || seen.has(candidate)) {
      continue;
    }
    // Dataset import verifies registry 200 responses; enforce the flag again
    // so an unexpected hand-edited dataset entry cannot become a candidate.
    if (item.registryVerified !== true || item.registryStatus !== 200) {
      continue;
    }
    seen.add(candidate);
    out.push({
      ecosystem,
      pkg: candidate,
      caveat:
        typeof item.caveat === "string" && item.caveat.trim().length > 0
          ? item.caveat.trim().slice(0, 300)
          : "Suggested by the module-replacements manifest. Review compatibility and migration effort before switching.",
      source: "module-replacements",
      manifest:
        typeof item.source?.manifest === "string"
          ? item.source.manifest
          : undefined,
      replacementId:
        typeof item.source?.replacementId === "string"
          ? item.source.replacementId
          : undefined,
      docsUrl: normalizeDocsUrl(item.source?.docsUrl),
      attribution: entryAttribution(item, global),
    });
  }
  appendV7PackageAlternatives("npm", normalizedSource, out, seen);
  return out;
}

/** Bounded candidate list shown to users (default cap: three). */
export function getDiscoveredAlternatives(
  ecosystem: string,
  pkg: string,
  limit = 3
): DiscoveredAlternative[] {
  const cap = Number.isSafeInteger(limit) && limit > 0 ? limit : 3;
  return getAllDiscoveredAlternatives(ecosystem, pkg).slice(0, cap);
}

export function isDiscoveredAlternative(
  ecosystem: string,
  pkg: string,
  candidate: string
): boolean {
  if (ecosystem !== "npm" && ecosystem !== "pypi") return false;
  return getAllDiscoveredAlternatives(ecosystem, pkg).some(
    (item) => item.pkg === normalizePackageName(item.ecosystem, candidate)
  );
}

export function getDiscoveredNativeSuggestions(
  ecosystem: string,
  pkg: string,
  limit = 3
): DiscoveredNativeSuggestion[] {
  if (ecosystem !== "npm" && ecosystem !== "pypi") return [];
  const normalizedSource = normalizePackageName(ecosystem as "npm" | "pypi", pkg);
  const cap = Number.isSafeInteger(limit) && limit > 0 ? limit : 3;
  const out: DiscoveredNativeSuggestion[] = [];
  const seen = new Set<string>();

  if (ecosystem === "npm") {
    const entry = datasetEntryFor(pkg);
    if (entry) {
      const global = getAlternativesDatasetAttribution();
      const groups: Array<{ list: DatasetSuggestionEntry[] | undefined; fallbackKind: AdviceNativeKind }> = [
        { list: entry.nativeApis, fallbackKind: "native" },
        { list: entry.removals, fallbackKind: "removal" },
        { list: entry.otherSuggestions, fallbackKind: "documented-non-package" },
      ];

      for (const group of groups) {
        for (const item of group.list ?? []) {
          if (typeof item.name !== "string") continue;
          const name = item.name.trim();
          if (!name || name.length > 200) continue;
          const kind =
            typeof item.kind === "string"
              ? NATIVE_KINDS[item.kind] ?? group.fallbackKind
              : group.fallbackKind;
          const key = `${kind}:${name}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const suggestion: DiscoveredNativeSuggestion = {
            name,
            kind,
            caveat:
              typeof item.caveat === "string" && item.caveat.trim().length > 0
                ? item.caveat.trim().slice(0, 300)
                : "Not an npm package candidate; no disk savings are calculated.",
            attribution: entryAttribution(item, global),
          };
          if (
            typeof item.description === "string" &&
            item.description.trim().length > 0
          ) {
            suggestion.description = item.description.trim().slice(0, 300);
          }
          const docsUrl = normalizeDocsUrl(item.docsUrl ?? item.source?.docsUrl);
          if (docsUrl !== undefined) suggestion.docsUrl = docsUrl;
          out.push(suggestion);
          if (out.length >= cap) return out;
        }
      }
    }
  }

  for (const suggestion of getV7NativeSuggestions(ecosystem as "npm" | "pypi", normalizedSource)) {
    const key = `${suggestion.kind}:${suggestion.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(suggestion);
    if (out.length >= cap) return out;
  }
  return out;
}
