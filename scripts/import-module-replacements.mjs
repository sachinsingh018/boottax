#!/usr/bin/env node
// Reproducible import of e18e/module-replacements manifests into a normalized,
// server-side local dataset. No third-party dependencies (Node >=22 fetch).
//
// Exact regeneration of the committed dataset requires the pinned revision:
//   node scripts/import-module-replacements.mjs --revision 1793bb9423b600c6dfed41a1dbed35eac41e9544
// Omitting --revision (and --offline-dir) resolves GitHub commits/main at run
// time, so upstream may have moved since the committed dataset was generated.
// Registry verification is fail-closed: only HTTP 404/410 demotes a candidate to
// unverified; network errors, HTTP 429 and HTTP 5xx retry and then abort the
// import without writing output. Other unexpected statuses also abort.
// Classification note: "zod/mini" -> "zod" is treated as a feature-of-package
// suggestion, so yup (mapped upstream to zod/mini) has no zod package
// alternative in the imported dataset.
//
// Usage:
//   node scripts/import-module-replacements.mjs --revision 1793bb9423b600c6dfed41a1dbed35eac41e9544
//   node scripts/import-module-replacements.mjs [--revision <sha>] [--out <path>]
//   node scripts/import-module-replacements.mjs --offline-dir tmp/module-replacements
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PROJECT = "e18e/module-replacements";
const REPO_URL = `https://github.com/${PROJECT}`;
const RAW_BASE = `https://raw.githubusercontent.com/${PROJECT}`;
const API_COMMIT_URL = `https://api.github.com/repos/${PROJECT}/commits/main`;
const REGISTRY_URL = "https://registry.npmjs.org/";
const DEFAULT_OUT = "lib/alternatives.dataset.json";
const MANIFEST_FILES = ["preferred.json", "native.json"];

// Strict npm package-name allowlist (unpinned, canonical lowercase). This is
// intentionally narrower than the repository's arbitrary replacement strings:
// native APIs and non-package identifiers must never become npm install targets.
const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]{0,99}\/)?[a-z0-9][a-z0-9._-]{0,213}$/;

function parseArgs(argv) {
  const args = {
    revision: null,
    out: DEFAULT_OUT,
    offlineDir: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--revision") args.revision = argv[++i] ?? null;
    else if (arg === "--out") args.out = argv[++i] ?? DEFAULT_OUT;
    else if (arg === "--offline-dir") args.offlineDir = argv[++i] ?? null;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "boottax-module-replacements-importer",
      Accept: "application/vnd.github+json, text/plain;q=0.9, */*;q=0.5",
    },
  });
  if (!response.ok) {
    throw new Error(`Download failed (${response.status}) for ${url}`);
  }
  const text = await response.text();
  if (!text.trim()) throw new Error(`Downloaded empty content for ${url}`);
  return text;
}

async function resolveRevision(requested) {
  if (requested) {
    if (!/^[0-9a-f]{40}$/i.test(requested)) {
      throw new Error("--revision must be a full 40-character commit SHA");
    }
    return requested.toLowerCase();
  }
  const body = JSON.parse(await fetchText(API_COMMIT_URL));
  if (typeof body?.sha !== "string" || !/^[0-9a-f]{40}$/i.test(body.sha)) {
    throw new Error("GitHub API did not return a commit SHA");
  }
  return body.sha.toLowerCase();
}

function isValidNpmPackageName(value) {
  return (
    typeof value === "string" &&
    value === value.trim() &&
    value === value.toLowerCase() &&
    NPM_NAME_RE.test(value) &&
    !value.endsWith(".")
  );
}

function isFeatureOfPackageReplacement(token, replacementModule) {
  if (token === replacementModule) return false;
  return (
    token.startsWith(`${replacementModule}:`) ||
    token.startsWith(`${replacementModule}.`) ||
    token.startsWith(`${replacementModule}/`)
  );
}

async function cancelResponseBody(response) {
  try {
    await response.body?.cancel();
  } catch {
    // ignore cancel errors
  }
}

function retryDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function verifyNpmRegistry(name, options = {}) {
  const attempts =
    Number.isInteger(options.attempts) && options.attempts > 0
      ? options.attempts
      : 3;
  const retryBaseMs =
    Number.isFinite(options.retryBaseMs) && options.retryBaseMs >= 0
      ? options.retryBaseMs
      : 400;
  const registryUrl = `${REGISTRY_URL}${encodeURIComponent(name)}`;
  let lastFailure = "unknown error";

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let response;
    try {
      response = await fetch(registryUrl, {
        method: "GET",
        headers: {
          Accept: "application/vnd.npm.install-v1+json",
          "User-Agent": "boottax-module-replacements-importer",
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      lastFailure = `network error: ${error instanceof Error ? error.message : String(error)}`;
      if (attempt < attempts - 1) {
        await retryDelay(retryBaseMs * (attempt + 1));
        continue;
      }
      throw new Error(
        `Registry verification failed for ${name} after ${attempts} attempt(s): ${lastFailure}`
      );
    }

    await cancelResponseBody(response);
    const status = response.status;
    if (status === 200) {
      return { verified: true, status: 200, registryUrl };
    }
    if (status === 404 || status === 410) {
      return { verified: false, status, registryUrl };
    }
    if (status === 429 || status >= 500) {
      lastFailure = `HTTP ${status}`;
      if (attempt < attempts - 1) {
        await retryDelay(retryBaseMs * (attempt + 1));
        continue;
      }
      throw new Error(
        `Registry verification failed for ${name} after ${attempts} attempt(s): transient ${lastFailure} (${registryUrl})`
      );
    }
    throw new Error(
      `Unexpected npm registry status ${status} for ${name} (${registryUrl})`
    );
  }
  throw new Error(
    `Registry verification failed for ${name} after ${attempts} attempt(s): ${lastFailure}`
  );
}

function assertRegistryResultsComplete(registryResults) {
  const problems = [];
  for (const [name, result] of registryResults) {
    const status = result?.status;
    if (
      typeof status !== "number" ||
      status === 0 ||
      status === 429 ||
      status >= 500
    ) {
      problems.push(`${name}: status ${status ?? "missing"}`);
      continue;
    }
    if (status !== 200 && status !== 404 && status !== 410) {
      problems.push(`${name}: unexpected status ${status}`);
      continue;
    }
    const expectedVerified = status === 200;
    if (result.verified !== expectedVerified) {
      problems.push(`${name}: verified=${String(result.verified)} for status ${status}`);
    }
  }
  if (problems.length > 0) {
    const preview = problems.slice(0, 5).join("; ");
    const more = problems.length > 5 ? `; +${problems.length - 5} more` : "";
    throw new Error(
      `Refusing to write dataset: incomplete registry verification (${preview}${more})`
    );
  }
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
  return results;
}

function collectReplacementModules(manifests) {
  const names = new Set();
  for (const { manifest } of manifests) {
    for (const replacement of Object.values(manifest.replacements)) {
      if (
        isPlainObject(replacement) &&
        replacement.type === "documented" &&
        isValidNpmPackageName(replacement.replacementModule)
      ) {
        names.add(replacement.replacementModule);
      }
    }
  }
  return [...names].sort();
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertManifestShape(file, manifest) {
  if (!isPlainObject(manifest) || !isPlainObject(manifest.mappings) || !isPlainObject(manifest.replacements)) {
    throw new Error(`${file}: expected { mappings: object, replacements: object }`);
  }
  for (const [source, mapping] of Object.entries(manifest.mappings)) {
    if (
      !isPlainObject(mapping) ||
      mapping.type !== "module" ||
      typeof mapping.moduleName !== "string" ||
      !Array.isArray(mapping.replacements) ||
      !mapping.replacements.every((item) => typeof item === "string")
    ) {
      throw new Error(`${file}: invalid mapping entry for ${source}`);
    }
  }
  for (const [id, replacement] of Object.entries(manifest.replacements)) {
    if (!isPlainObject(replacement) || typeof replacement.type !== "string") {
      throw new Error(`${file}: invalid replacement entry for ${id}`);
    }
  }
}

function normalizeUrl(url) {
  if (typeof url === "string") return url;
  if (!isPlainObject(url)) return undefined;
  if (typeof url.type !== "string" || typeof url.id !== "string") return undefined;
  if (!["mdn", "node", "e18e"].includes(url.type)) return undefined;
  return { type: url.type, id: url.id };
}

function emptyPackageEntry() {
  return {
    sources: [],
    mappings: [],
    alternatives: [],
    nativeApis: [],
    removals: [],
    otherSuggestions: [],
  };
}

function normalizeManifests(manifests, attribution, registryResults) {
  const packages = new Map();
  const counts = {
    preferredMappings: manifests[0].manifest ? Object.keys(manifests[0].manifest.mappings).length : 0,
    nativeMappings: manifests[1].manifest ? Object.keys(manifests[1].manifest.mappings).length : 0,
    preferredReplacements: manifests[0].manifest ? Object.keys(manifests[0].manifest.replacements).length : 0,
    nativeReplacements: manifests[1].manifest ? Object.keys(manifests[1].manifest.replacements).length : 0,
    uniquePackages: 0,
    packageAlternatives: 0,
    nativeApis: 0,
    removals: 0,
    otherSuggestions: 0,
    registryChecked: registryResults.size,
    registryVerifiedCandidates: 0,
    registryRejectedCandidates: 0,
    featureOfPackageSuggestions: 0,
    skippedInvalidSourceMappings: 0,
    skippedInvalidReferences: 0,
    skippedSelfAlternatives: 0,
  };
  for (const result of registryResults.values()) {
    if (result.verified) counts.registryVerifiedCandidates += 1;
    else counts.registryRejectedCandidates += 1;
  }

  for (const { file, manifest } of manifests) {
    assertManifestShape(file, manifest);
    const sourceName = file.replace(/\.json$/, "");
    const mappingSourceUrl = `${REPO_URL}/blob/${attribution.upstreamRevision}/manifests/${file}`;

    for (const sourcePkg of Object.keys(manifest.mappings).sort()) {
      const mapping = manifest.mappings[sourcePkg];
      if (!isValidNpmPackageName(sourcePkg) || mapping.moduleName !== sourcePkg) {
        counts.skippedInvalidSourceMappings += 1;
        continue;
      }
      let entry = packages.get(sourcePkg);
      if (!entry) {
        entry = emptyPackageEntry();
        packages.set(sourcePkg, entry);
      }
      if (!entry.sources.includes(sourceName)) entry.sources.push(sourceName);
      entry.mappings.push({
        manifest: file,
        moduleName: mapping.moduleName,
        url: normalizeUrl(mapping.url) ?? null,
        sourceUrl: mappingSourceUrl,
      });

      for (const token of mapping.replacements) {
        const replacement = manifest.replacements[token];
        if (!isPlainObject(replacement)) {
          counts.skippedInvalidReferences += 1;
          continue;
        }
        const sourceRef = {
          manifest: file,
          sourceUrl: mappingSourceUrl,
          replacementId: token,
          docsUrl: normalizeUrl(replacement.url) ?? null,
        };

        if (replacement.type === "documented") {
          const candidate = replacement.replacementModule;
          if (!isValidNpmPackageName(candidate)) {
            // Documented replacements can still be non-package identifiers
            // (e.g. "Teleport" or "node:fs"): never offer these for install.
            const suggestion = {
              name: typeof candidate === "string" ? candidate : token,
              replacementId: token,
              kind: "documented-non-package",
              docsUrl: sourceRef.docsUrl,
              source: sourceRef,
              registryVerified: false,
              registryStatus: null,
              caveat:
                "Upstream lists this as a documented replacement, but it is not a validated npm package name. BootTax never installs it; review upstream documentation manually.",
            };
            if (!entry.otherSuggestions.some((item) => item.name === suggestion.name)) {
              entry.otherSuggestions.push(suggestion);
            }
            continue;
          }
          if (isFeatureOfPackageReplacement(token, candidate)) {
            // Feature/config entries (e.g. webpack.output.clean -> webpack,
            // react:metadata -> react, zod/mini -> zod) are not size alternatives.
            const featureSuggestion = {
              name: candidate,
              replacementId: token,
              kind: "feature-of-package",
              docsUrl: sourceRef.docsUrl,
              source: sourceRef,
              registryVerified: registryResults.get(candidate)?.verified ?? false,
              registryStatus: registryResults.get(candidate)?.status ?? null,
              caveat:
                "Upstream refers to a feature or entry point of this package, not a separate replacement package. It is not offered as a size alternative.",
            };
            if (!entry.otherSuggestions.some((item) => item.name === featureSuggestion.name && item.kind === "feature-of-package")) {
              entry.otherSuggestions.push(featureSuggestion);
              counts.featureOfPackageSuggestions += 1;
            }
            continue;
          }
          if (candidate === sourcePkg) {
            counts.skippedSelfAlternatives += 1;
            continue;
          }
          const registry = registryResults.get(candidate);
          if (!registry?.verified) {
            const unverified = {
              name: candidate,
              replacementId: token,
              kind: "unverified-registry",
              docsUrl: sourceRef.docsUrl,
              source: sourceRef,
              registryVerified: false,
              registryStatus: registry?.status ?? 0,
              registryUrl: registry?.registryUrl ?? `${REGISTRY_URL}${encodeURIComponent(candidate)}`,
              caveat:
                "Upstream lists this name, but it did not return HTTP 200 from the npm registry. BootTax never installs or measures unverified names.",
            };
            if (!entry.otherSuggestions.some((item) => item.name === unverified.name && item.kind === "unverified-registry")) {
              entry.otherSuggestions.push(unverified);
            }
            continue;
          }
          if (!entry.alternatives.some((item) => item.pkg === candidate)) {
            entry.alternatives.push({
              pkg: candidate,
              replacementId: token,
              registryVerified: true,
              registryStatus: 200,
              registryUrl: registry.registryUrl,
              caveat:
                "Suggested by the module-replacements manifest and verified in the npm registry. APIs and feature parity may differ — review migration effort before switching.",
              source: sourceRef,
              attribution: {
                project: attribution.project,
                license: attribution.license,
                repositoryUrl: attribution.repositoryUrl,
                upstreamRevision: attribution.upstreamRevision,
                sourceUrl: mappingSourceUrl,
              },
            });
          }
          continue;
        }

        if (replacement.type === "native") {
          if (!entry.nativeApis.some((item) => item.name === token)) {
            entry.nativeApis.push({
              name: token,
              kind: "native",
              description: typeof replacement.description === "string" ? replacement.description : undefined,
              docsUrl: sourceRef.docsUrl,
              source: sourceRef,
              caveat:
                "Native API suggestion from the module-replacements manifest. No npm package is installed and no disk savings are calculated.",
              attribution: {
                project: attribution.project,
                license: attribution.license,
                repositoryUrl: attribution.repositoryUrl,
                upstreamRevision: attribution.upstreamRevision,
                sourceUrl: mappingSourceUrl,
              },
            });
          }
          continue;
        }

        if (replacement.type === "removal") {
          if (!entry.removals.some((item) => item.name === token)) {
            entry.removals.push({
              name: token,
              kind: "removal",
              description: typeof replacement.description === "string" ? replacement.description : undefined,
              docsUrl: sourceRef.docsUrl,
              source: sourceRef,
              caveat:
                "Upstream suggests removing this dependency in favor of built-in functionality. No package is installed and no disk savings are calculated.",
              attribution: {
                project: attribution.project,
                license: attribution.license,
                repositoryUrl: attribution.repositoryUrl,
                upstreamRevision: attribution.upstreamRevision,
                sourceUrl: mappingSourceUrl,
              },
            });
          }
        }
      }
    }
  }

  const sortedPackages = {};
  let packageAlternatives = 0;
  let nativeApis = 0;
  let removals = 0;
  let otherSuggestions = 0;
  for (const pkg of [...packages.keys()].sort()) {
    const entry = packages.get(pkg);
    if (
      entry.sources.length === 0 ||
      (entry.alternatives.length === 0 &&
        entry.nativeApis.length === 0 &&
        entry.removals.length === 0 &&
        entry.otherSuggestions.length === 0)
    ) {
      continue;
    }
    sortedPackages[pkg] = entry;
    packageAlternatives += entry.alternatives.length;
    nativeApis += entry.nativeApis.length;
    removals += entry.removals.length;
    otherSuggestions += entry.otherSuggestions.length;
  }
  counts.uniquePackages = Object.keys(sortedPackages).length;
  counts.packageAlternatives = packageAlternatives;
  counts.nativeApis = nativeApis;
  counts.removals = removals;
  counts.otherSuggestions = otherSuggestions;
  return { packages: sortedPackages, counts };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let revision;
  let preferredText;
  let nativeText;
  let licenseText;

  if (args.offlineDir) {
    const dir = resolve(args.offlineDir);
    revision = (args.revision ?? readFileSync(join(dir, "commit.txt"), "utf8")).trim();
    if (!/^[0-9a-f]{40}$/i.test(revision)) {
      throw new Error(`Invalid revision in ${join(dir, "commit.txt")}`);
    }
    preferredText = readFileSync(join(dir, "preferred.json"), "utf8");
    nativeText = readFileSync(join(dir, "native.json"), "utf8");
    licenseText = readFileSync(join(dir, "LICENSE"), "utf8");
  } else {
    revision = await resolveRevision(args.revision);
    [preferredText, nativeText, licenseText] = await Promise.all([
      fetchText(`${RAW_BASE}/${revision}/manifests/preferred.json`),
      fetchText(`${RAW_BASE}/${revision}/manifests/native.json`),
      fetchText(`${RAW_BASE}/${revision}/LICENSE`),
    ]);
  }

  const preferred = JSON.parse(preferredText);
  const native = JSON.parse(nativeText);
  assertManifestShape("preferred.json", preferred);
  assertManifestShape("native.json", native);

  const copyrightMatch = licenseText.match(/^Copyright[^\n]*/m);
  if (!copyrightMatch || !/MIT License/i.test(licenseText)) {
    throw new Error("Upstream LICENSE was not recognized as MIT");
  }

  const attribution = {
    project: PROJECT,
    repositoryUrl: REPO_URL,
    license: "MIT",
    copyright: copyrightMatch[0].trim(),
    licenseUrl: `${REPO_URL}/blob/${revision}/LICENSE`,
    licenseText: licenseText.trim(),
    upstreamRevision: revision,
    sourceUrls: {
      preferred: `${REPO_URL}/blob/${revision}/manifests/preferred.json`,
      native: `${REPO_URL}/blob/${revision}/manifests/native.json`,
    },
    rawSourceUrls: {
      preferred: `${RAW_BASE}/${revision}/manifests/preferred.json`,
      native: `${RAW_BASE}/${revision}/manifests/native.json`,
    },
    registryVerification: {
      registry: "https://registry.npmjs.org/",
      method: "GET",
      verifiedStatus: 200,
    },
  };

  const manifests = [
    { file: "preferred.json", manifest: preferred },
    { file: "native.json", manifest: native },
  ];
  const candidateNames = collectReplacementModules(manifests);
  console.error(`Verifying ${candidateNames.length} unique replacement modules against registry.npmjs.org...`);
  const registryEntries = await mapLimit(candidateNames, 12, async (name) => [
    name,
    await verifyNpmRegistry(name),
  ]);
  const registryResults = new Map(registryEntries);
  assertRegistryResultsComplete(registryResults);
  const { packages, counts } = normalizeManifests(
    manifests,
    attribution,
    registryResults
  );

  const dataset = {
    schemaVersion: 1,
    attribution,
    counts,
    packages,
  };

  const outPath = resolve(args.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(dataset, null, 2)}\n`, "utf8");

  console.log(
    JSON.stringify(
      {
        output: outPath,
        upstreamRevision: revision,
        license: attribution.license,
        counts,
      },
      null,
      2
    )
  );
}

const isMain =
  Boolean(process.argv[1]) &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  main().catch((error) => {
    console.error(`Import failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}

export {
  assertRegistryResultsComplete,
  isFeatureOfPackageReplacement,
  verifyNpmRegistry,
};
