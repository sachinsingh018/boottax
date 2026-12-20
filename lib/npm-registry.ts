// lib/npm-registry.ts
import { randomBytes } from "node:crypto";
import { computeVerdict } from "./format";
import type { Ecosystem, Receipt } from "./types";

export interface NpmAbbreviatedVersion {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  hasInstallScript?: boolean;
  dist?: {
    tarball?: string;
    shasum?: string;
    unpackedSize?: number;
    fileCount?: number;
  };
}

export interface NpmAbbreviatedPackument {
  name: string;
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, NpmAbbreviatedVersion>;
}

export interface ResolvedNpmMetadata {
  exists: true;
  pkg: string;
  resolvedVersion: string;
  unpackedSize: number;
  fileCount: number | null;
  directDepCount: number;
  hasInstallScript: boolean;
}

export type NpmLookupResult =
  | ResolvedNpmMetadata
  | { exists: false; reason: "NOT_FOUND" | "UNAVAILABLE" };

const NPM_REGISTRY_ORIGIN = "https://registry.npmjs.org";
const NPM_INSTALL_ACCEPT = "application/vnd.npm.install-v1+json";
const REGISTRY_USER_AGENT = "BootTax/1.0 (+https://merryshipmas.com)";

/**
 * Memory guard for a single registry document. Oversized responses are never
 * discarded: the exact version/tag endpoint is queried instead so metadata is
 * preserved and a real 404 is still reported as NOT_FOUND.
 */
const MAX_PACKUMENT_BYTES = 2 * 1024 * 1024;

interface RegistryDocument {
  /** HTTP status, or 0 when the body was rejected before it could be parsed. */
  status: number;
  /** True when the response was refused for exceeding MAX_PACKUMENT_BYTES. */
  oversized: boolean;
  doc: Record<string, unknown> | null;
}

function toSafeCount(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Encodes a package name into a single registry path segment, keeping the
 * scope `@` literal: `@modelcontextprotocol/server-filesystem` ->
 * `@modelcontextprotocol%2Fserver-filesystem`.
 */
export function encodeNpmRegistryPath(pkg: string): string {
  const encoded = encodeURIComponent(pkg);
  return encoded.startsWith("%40") ? `@${encoded.slice(3)}` : encoded;
}

export async function fetchAbbreviatedPackument(
  pkg: string,
  requestedVersion: string = "latest",
  timeoutMs = 3500
): Promise<NpmLookupResult> {
  const pkgPath = encodeNpmRegistryPath(pkg);

  // 1. Compact abbreviated install packument: resolves tags and exact versions.
  const packument = await fetchRegistryDocument(
    `${NPM_REGISTRY_ORIGIN}/${pkgPath}`,
    timeoutMs
  );
  if (packument.status === 404) {
    return { exists: false, reason: "NOT_FOUND" };
  }
  if (packument.doc) {
    const fromPackument = selectFromPackument(
      packument.doc,
      pkg,
      requestedVersion
    );
    if (fromPackument) return fromPackument;
    if (!packument.oversized) {
      return { exists: false, reason: "NOT_FOUND" };
    }
  } else if (!packument.oversized) {
    return { exists: false, reason: "UNAVAILABLE" };
  }

  // 2. Oversized packument: ask the registry for the single version/tag document
  // so metadata is never lost and a genuine 404 stays a NOT_FOUND.
  const pinned = await fetchRegistryDocument(
    `${NPM_REGISTRY_ORIGIN}/${pkgPath}/${encodeURIComponent(requestedVersion)}`,
    timeoutMs
  );
  if (pinned.status === 404) {
    return { exists: false, reason: "NOT_FOUND" };
  }
  if (!pinned.doc) {
    return { exists: false, reason: "UNAVAILABLE" };
  }
  return selectFromVersionDocument(pinned.doc, pkg, requestedVersion);
}

async function fetchRegistryDocument(
  url: string,
  timeoutMs: number
): Promise<RegistryDocument> {
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Accept: NPM_INSTALL_ACCEPT,
        "User-Agent": REGISTRY_USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });

    if (res.status === 404) {
      return { status: 404, oversized: false, doc: null };
    }
    if (!res.ok) {
      return { status: res.status, oversized: false, doc: null };
    }

    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_PACKUMENT_BYTES) {
      await res.body?.cancel();
      return { status: 0, oversized: true, doc: null };
    }

    const text = await res.text();
    if (text.length > MAX_PACKUMENT_BYTES) {
      return { status: 0, oversized: true, doc: null };
    }

    const parsed: unknown = JSON.parse(text);
    return {
      status: res.status,
      oversized: false,
      doc: isPlainObject(parsed) ? parsed : null,
    };
  } catch {
    return { status: 0, oversized: false, doc: null };
  }
}

function selectFromPackument(
  doc: Record<string, unknown>,
  pkg: string,
  requestedVersion: string
): ResolvedNpmMetadata | null {
  const distTags = isPlainObject(doc["dist-tags"])
    ? (doc["dist-tags"] as Record<string, string>)
    : {};
  const versions = isPlainObject(doc.versions)
    ? (doc.versions as Record<string, NpmAbbreviatedVersion>)
    : {};

  // Dist-tags first; otherwise the requested string must be an exact version key.
  const tagTarget = distTags[requestedVersion];
  const resolvedVersion =
    typeof tagTarget === "string" && tagTarget
      ? tagTarget
      : Object.hasOwn(versions, requestedVersion)
        ? requestedVersion
        : undefined;
  if (!resolvedVersion) return null;

  const meta = versions[resolvedVersion];
  if (!isPlainObject(meta)) return null;

  return toResolvedMetadata(doc, meta, pkg, resolvedVersion);
}

function selectFromVersionDocument(
  doc: Record<string, unknown>,
  pkg: string,
  requestedVersion: string
): NpmLookupResult {
  const version = typeof doc.version === "string" ? doc.version : "";
  if (!version) return { exists: false, reason: "UNAVAILABLE" };
  // A tag request must resolve to the version it points at, never to itself.
  if (requestedVersion === version || isDistTag(requestedVersion)) {
    return toResolvedMetadata(doc, doc, pkg, version);
  }
  return { exists: false, reason: "NOT_FOUND" };
}

function isDistTag(value: string): boolean {
  return !/^\d+\.\d+\.\d+/.test(value);
}

function toResolvedMetadata(
  doc: Record<string, unknown>,
  meta: Record<string, unknown>,
  pkg: string,
  resolvedVersion: string
): ResolvedNpmMetadata {
  const dist = isPlainObject(meta.dist) ? meta.dist : {};
  const registryName =
    typeof doc.name === "string" && doc.name.toLowerCase() === pkg.toLowerCase()
      ? doc.name
      : pkg;

  return {
    exists: true,
    pkg: registryName,
    resolvedVersion,
    unpackedSize: toSafeCount(dist.unpackedSize),
    fileCount:
      typeof dist.fileCount === "number" && Number.isFinite(dist.fileCount)
        ? Math.max(0, Math.floor(dist.fileCount))
        : null,
    directDepCount: isPlainObject(meta.dependencies)
      ? Object.keys(meta.dependencies).length
      : 0,
    hasInstallScript: meta.hasInstallScript === true,
  };
}

export function generateReceiptId(): string {
  // 10-character URL-safe base64url ID (~60 bits of entropy)
  return randomBytes(8).toString("base64url").slice(0, 10);
}

export function buildTimedOutHeavyReceipt(params: {
  ecosystem: Ecosystem;
  pkg: string;
  requestedSpec: string;
  fallbackMeta: ResolvedNpmMetadata | null;
  /** Exact validated pin for timeout fallbacks without registry metadata. */
  fallbackVersion?: string | null;
  elapsedMs: number;
  sandboxBootMs: number | null;
}): Receipt {
  const {
    ecosystem,
    pkg,
    requestedSpec,
    fallbackMeta,
    fallbackVersion,
    elapsedMs,
    sandboxBootMs,
  } = params;

  const unpackedSize = toSafeCount(fallbackMeta?.unpackedSize);
  const directDeps = toSafeCount(fallbackMeta?.directDepCount);
  const installMs = Math.max(10_000, Math.round(Number(elapsedMs) || 0));

  return {
    id: generateReceiptId(),
    ecosystem,
    pkg,
    requestedSpec,
    resolvedVersion: fallbackMeta?.resolvedVersion ?? fallbackVersion ?? "latest",
    status: "TIMED_OUT_HEAVY",
    // Never hardcoded: EXTREME today, but stays consistent if thresholds change.
    verdict: computeVerdict(unpackedSize, directDeps, "TIMED_OUT_HEAVY"),
    diskBytes: unpackedSize,
    depCount: directDeps,
    fileCount: fallbackMeta?.fileCount ?? null,
    installMs,
    importMs: null,
    coldBootMs: installMs,
    topHeavyDeps:
      unpackedSize > 0
        ? [
            {
              name: `${pkg} (root tarball unpacked)`,
              bytes: unpackedSize,
              sharePct: 100,
            },
          ]
        : [],
    installHooks: fallbackMeta?.hasInstallScript
      ? [
          {
            pkg,
            hook: "install",
            command: "Declared hasInstallScript=true in npm registry packument",
          },
        ]
      : [],
    hasInstallScripts: Boolean(fallbackMeta?.hasInstallScript),
    egressHosts: [],
    sandboxBootMs,
    fallbackReason:
      ecosystem === "npm"
        ? "Clean-room install exceeded the 10s sandbox ceiling. Displaying npm abbreviated packument baseline (root unpacked size + direct dependencies)."
        : "Clean-room Python install exceeded the 10s sandbox ceiling (likely large wheels or native sdist compilation).",
    createdAt: new Date().toISOString(),
    cached: false,
  };
}
