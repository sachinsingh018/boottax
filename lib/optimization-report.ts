// lib/optimization-report.ts
// Builders for the truthful optimization measurement report and the downloadable
// optimized starter archive. Pure and deterministic; no VM, Redis or network IO.
//
// The archive is a starter project (package.json + .npmrc + report + README),
// never a redistributed npm package and never a lockfile.
import { isExactResolvedVersion } from "./decision";
import {
  canBuildOptimizedSetup,
  classifyOptimizeResult,
  getOptimizationPrescription,
  type OptimizeResultClassification,
} from "./optimization-eligibility";
import {
  buildEvidenceLabels,
  buildOpportunitySummary,
  canPrescribeWithOpportunity,
} from "./optimization-opportunity";
import {
  buildOptimizedZipFilename,
  buildSafePackageSlug,
  buildStoredZip,
  MAX_ZIP_TOTAL_BYTES,
} from "./zip";
import type {
  OptimizeDelta,
  OptimizeResponse,
  OptimizeVariant,
} from "./optimization-contract";
import { OPT_POLICY } from "./optimization-contract";
import type { Receipt } from "./types";
import { isValidReceiptId, validatePackageSpec } from "./validate";

export const OPTIMIZATION_REPORT_SCHEMA_VERSION = 1;
export const STARTER_NPMRC = "omit=optional\n";
export const OPTIMIZATION_ARCHIVE_FILE_NAMES = [
  "package.json",
  ".npmrc",
  "optimization-report.json",
  "README.md",
] as const;

const MAX_SANE_DISK_BYTES = 1024 * 1024 * 1024 * 1024;
const MAX_SANE_DEPS = 1_000_000;
const MAX_SANE_MS = 60_000;

export interface ValidatedOptimization {
  ok: true;
  pkg: string;
  version: string;
  variant: OptimizeVariant;
  delta: OptimizeDelta;
  importCheck: NonNullable<OptimizeResponse["importCheck"]>;
  measuredAt: string;
}
export interface InvalidOptimization {
  ok: false;
  error: string;
}
export type OptimizationValidation = ValidatedOptimization | InvalidOptimization;

export function computeOptimizationSavings(
  baselineDiskBytes: number,
  optimizedDiskBytes: number
): { savedBytes: number; savedPct: number } {
  const savedBytes = baselineDiskBytes - optimizedDiskBytes;
  const savedPct = (100 * savedBytes) / baselineDiskBytes;
  return { savedBytes, savedPct };
}

/**
 * Independently validate receipt + optimizer result arithmetic and identity
 * before exporting anything. Never trusts stored deltas or import flags.
 */
export function validateOptimizationArtifacts(
  receipt: Receipt,
  result: OptimizeResponse
): OptimizationValidation {
  if (!receipt || typeof receipt !== "object" || !result || typeof result !== "object") {
    return { ok: false, error: "Receipt or result is malformed." };
  }
  if (
    receipt.ecosystem !== "npm" ||
    receipt.status !== "MEASURED" ||
    !isValidReceiptId(receipt.id)
  ) {
    return { ok: false, error: "Baseline receipt is not an eligible measured npm receipt." };
  }
  const parsedPkg = validatePackageSpec(receipt.pkg, "npm");
  if (
    !parsedPkg.ok ||
    parsedPkg.version !== "latest" ||
    parsedPkg.pkg !== receipt.pkg
  ) {
    return { ok: false, error: "Baseline package identity is invalid." };
  }
  if (!isExactResolvedVersion("npm", receipt.resolvedVersion)) {
    return { ok: false, error: "Baseline resolved version is not exact." };
  }
  if (
    typeof receipt.diskBytes !== "number" ||
    !Number.isSafeInteger(receipt.diskBytes) ||
    receipt.diskBytes <= 0 ||
    receipt.diskBytes > MAX_SANE_DISK_BYTES
  ) {
    return { ok: false, error: "Baseline disk measurement is invalid." };
  }
  if (
    typeof receipt.depCount !== "number" ||
    !Number.isSafeInteger(receipt.depCount) ||
    receipt.depCount < 0 ||
    receipt.depCount > MAX_SANE_DEPS
  ) {
    return { ok: false, error: "Baseline dependency count is invalid." };
  }
  if (
    typeof receipt.installMs !== "number" ||
    !Number.isSafeInteger(receipt.installMs) ||
    receipt.installMs < 0 ||
    receipt.installMs > MAX_SANE_MS
  ) {
    return { ok: false, error: "Baseline cold install timing is invalid." };
  }
  if (
    receipt.importMs !== null &&
    (typeof receipt.importMs !== "number" ||
      !Number.isSafeInteger(receipt.importMs) ||
      receipt.importMs < 0 ||
      receipt.importMs > MAX_SANE_MS)
  ) {
    return { ok: false, error: "Baseline import timing is invalid." };
  }
  if (
    typeof receipt.createdAt !== "string" ||
    !Number.isFinite(Date.parse(receipt.createdAt))
  ) {
    return { ok: false, error: "Baseline measurement timestamp is invalid." };
  }

  if (
    result.state !== "measured" ||
    result.baselineId !== receipt.id ||
    result.policy !== OPT_POLICY
  ) {
    return { ok: false, error: "Optimization result identity or policy does not match the baseline." };
  }
  if (
    typeof result.measuredAt !== "string" ||
    !Number.isFinite(Date.parse(result.measuredAt))
  ) {
    return { ok: false, error: "Optimization measurement timestamp is invalid." };
  }
  const v = result.variant;
  if (!v || typeof v !== "object") {
    return { ok: false, error: "Optimization variant is missing." };
  }
  if (
    v.resolvedVersion !== receipt.resolvedVersion ||
    !isExactResolvedVersion("npm", v.resolvedVersion)
  ) {
    return { ok: false, error: "Optimization variant version does not match the baseline." };
  }
  if (
    !Number.isSafeInteger(v.diskBytes) ||
    v.diskBytes <= 0 ||
    v.diskBytes > MAX_SANE_DISK_BYTES
  ) {
    return { ok: false, error: "Optimization variant disk measurement is invalid." };
  }
  if (
    !Number.isSafeInteger(v.depCount) ||
    v.depCount < 0 ||
    v.depCount > MAX_SANE_DEPS
  ) {
    return { ok: false, error: "Optimization variant dependency count is invalid." };
  }
  if (
    !Number.isSafeInteger(v.installMs) ||
    v.installMs < 0 ||
    v.installMs > MAX_SANE_MS
  ) {
    return { ok: false, error: "Optimization variant cold install timing is invalid." };
  }
  if (
    v.importMs !== null &&
    (!Number.isSafeInteger(v.importMs) ||
      v.importMs < 0 ||
      v.importMs > MAX_SANE_MS)
  ) {
    return { ok: false, error: "Optimization variant import timing is invalid." };
  }
  if (typeof v.hasInstallScripts !== "boolean") {
    return { ok: false, error: "Optimization variant hook flag is invalid." };
  }

  const savings = computeOptimizationSavings(receipt.diskBytes, v.diskBytes);
  const expectedDelta: OptimizeDelta = {
    savedBytes: savings.savedBytes,
    savedPct: savings.savedPct,
    depDelta: v.depCount - receipt.depCount,
    installDeltaMs: v.installMs - receipt.installMs,
  };
  if (
    !result.delta ||
    result.delta.savedBytes !== expectedDelta.savedBytes ||
    result.delta.savedPct !== expectedDelta.savedPct ||
    result.delta.depDelta !== expectedDelta.depDelta ||
    result.delta.installDeltaMs !== expectedDelta.installDeltaMs
  ) {
    return { ok: false, error: "Optimization savings arithmetic does not match measurements." };
  }

  const baselineLoaded = receipt.importMs !== null ? true : null;
  const variantLoaded = v.importMs !== null ? true : null;
  const regression = baselineLoaded === true && variantLoaded !== true;
  const verified = baselineLoaded === true && variantLoaded === true;
  const ic = result.importCheck;
  if (
    !ic ||
    ic.baselineLoaded !== baselineLoaded ||
    ic.variantLoaded !== variantLoaded ||
    ic.regression !== regression ||
    ic.verified !== verified
  ) {
    return { ok: false, error: "Optimization import verification does not match probe timings." };
  }

  return {
    ok: true,
    pkg: receipt.pkg,
    version: receipt.resolvedVersion,
    variant: {
      resolvedVersion: v.resolvedVersion,
      diskBytes: v.diskBytes,
      depCount: v.depCount,
      installMs: v.installMs,
      importMs: v.importMs,
      hasInstallScripts: v.hasInstallScripts,
    },
    delta: expectedDelta,
    importCheck: {
      baselineLoaded,
      variantLoaded,
      regression,
      verified,
    },
    measuredAt: result.measuredAt,
  };
}

export interface OptimizationReportOptions {
  /** True when this report is embedded inside the optimized starter archive. */
  forSetupArchive?: boolean;
}

export function buildOptimizationReport(
  receipt: Receipt,
  result: OptimizeResponse,
  options: OptimizationReportOptions = {}
): Record<string, unknown> {
  const validated = validateOptimizationArtifacts(receipt, result);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const prescription = getOptimizationPrescription({
    ecosystem: receipt.ecosystem,
    pkg: receipt.pkg,
    resolvedVersion: receipt.resolvedVersion,
  });
  const classification: OptimizeResultClassification = classifyOptimizeResult(result);
  const opportunity =
    result.opportunity ?? buildOpportunitySummary(receipt.opportunityMetadata);
  const evidenceLabels =
    result.evidence ??
    buildEvidenceLabels({
      measured: true,
      importCheck: validated.importCheck,
    });
  const review = prescription.eligible
    ? {
        packageReviewed: prescription.packageReviewed,
        versionReviewed: prescription.versionReviewed,
        eligible: true,
        caveats: prescription.caveats,
      }
    : null;

  return {
    schemaVersion: OPTIMIZATION_REPORT_SCHEMA_VERSION,
    kind: "boottax-optimization-report",
    reportOnly: true,
    optimizedSetupIncluded: options.forSetupArchive === true,
    usableOptimizedInstallation: false,
    generatedFrom: "verified-store-measurement",
    package: {
      ecosystem: "npm",
      name: validated.pkg,
      version: validated.version,
    },
    boottaxReceipt: {
      id: receipt.id,
      path: `/r/${receipt.id}`,
    },
    method: {
      id: OPT_POLICY,
      description:
        "Separate isolated cold npm install with npm_config_omit=optional; project .npmrc sets omit=optional.",
    },
    baseline: {
      receiptId: receipt.id,
      measuredAt: receipt.createdAt,
      installedBytes: receipt.diskBytes,
      dependencyCount: receipt.depCount,
      coldInstallMs: receipt.installMs,
      importCheckMs: receipt.importMs,
      hasInstallScripts: receipt.hasInstallScripts === true,
    },
    optimized: {
      measuredAt: validated.measuredAt,
      installedBytes: validated.variant.diskBytes,
      dependencyCount: validated.variant.depCount,
      coldInstallMs: validated.variant.installMs,
      importCheckMs: validated.variant.importMs,
      hasInstallScripts: validated.variant.hasInstallScripts,
    },
    savings: {
      absoluteBytes: validated.delta.savedBytes,
      percentageOfBaseline: validated.delta.savedPct,
      dependencyDelta: validated.delta.depDelta,
      coldInstallDeltaMs: validated.delta.installDeltaMs,
    },
    importVerification: {
      baselineLoaded: validated.importCheck.baselineLoaded,
      variantLoaded: validated.importCheck.variantLoaded,
      regression: validated.importCheck.regression,
      verified: validated.importCheck.verified,
      note: "Module load in this probe only. A successful import is not complete compatibility testing.",
    },
    classification,
    reviewedOptimization: review ?? {
      packageReviewed: prescription.packageReviewed,
      versionReviewed: prescription.versionReviewed,
      eligible: false,
    },
    compatibilityCaveats: prescription.caveats,
    opportunitySummary: opportunity,
    evidenceLabels,
    evidence: {
      receiptReference: {
        id: receipt.id,
        path: `/r/${receipt.id}`,
      },
      baselineMeasuredAt: receipt.createdAt,
      optimizedMeasuredAt: validated.measuredAt,
      evidenceIdentifiers: [
        `receipt:${receipt.id}`,
        `method:${OPT_POLICY}`,
      ],
    },
  };
}

export function buildStarterPackageJson(
  receipt: Receipt,
  result: OptimizeResponse
): string {
  const validated = validateOptimizationArtifacts(receipt, result);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const slug = buildSafePackageSlug(validated.pkg, validated.version);
  const name = `boottax-optimized-${slug}`.slice(0, 214).replace(/[.-]+$/, "");
  if (name.length === 0) {
    throw new Error("Starter package name could not be built safely.");
  }
  const pkgJson = {
    name,
    version: "0.0.0",
    private: true,
    description: `BootTax optimized starter for ${validated.pkg}@${validated.version} (npm omit=optional).`,
    dependencies: {
      [validated.pkg]: validated.version,
    },
  };
  return `${JSON.stringify(pkgJson, null, 2)}\n`;
}

export function buildOptimizationReadme(
  receipt: Receipt,
  result: OptimizeResponse
): string {
  const validated = validateOptimizationArtifacts(receipt, result);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const prescription = getOptimizationPrescription({
    ecosystem: receipt.ecosystem,
    pkg: receipt.pkg,
    resolvedVersion: receipt.resolvedVersion,
  });
  const savedPct = validated.delta.savedPct;
  const pctText =
    savedPct > 0 && savedPct < 0.05 ? "<0.1" : savedPct.toFixed(1);
  const spec = `${validated.pkg}@${validated.version}`;
  const caveatLines = prescription.caveats.map((caveat) => `- ${caveat}`);
  return [
    `# BootTax optimized starter — ${validated.pkg}@${validated.version}`,
    "",
    "This is an optimized starter project generated by BootTax. It is not a",
    "redistributed npm package and contains no third-party package files or",
    "`node_modules`.",
    "",
    "## What was optimized",
    "",
    `- Same package and exact version as the measured baseline: \`${spec}\``,
    "- Same-package experiment: optional dependencies are omitted with npm's",
    "  `omit=optional` setting (`.npmrc` in this directory).",
    "- This is not a package replacement or migration; the package itself is unchanged.",
    "",
    "Measured in separate isolated BootTax clean-room runs:",
    "",
    `- Baseline installed size: ${receipt.diskBytes} bytes (${receipt.pkg}@${receipt.resolvedVersion})`,
    `- Optimized installed size: ${validated.variant.diskBytes} bytes`,
    `- Measured difference: ${validated.delta.savedBytes} bytes (${pctText}% of baseline)`,
    `- Baseline dependencies: ${receipt.depCount}; optimized dependencies: ${validated.variant.depCount}`,
    `- Module import check: baseline ${validated.importCheck.baselineLoaded === true ? "loaded" : "unverified"}, optimized ${validated.importCheck.variantLoaded === true ? "loaded" : "unverified"}`,
    "",
    "## Install in a fresh directory",
    "",
    "Extract this archive into an empty directory, then run:",
    "",
    "```sh",
    "npm install",
    "```",
    "",
    "Installation still requires access to the npm registry. This archive does",
    "not bundle dependencies and does not include a `package-lock.json`.",
    "",
    "## Lockfile behavior",
    "",
    "The BootTax measurement pipeline does not capture a `package-lock.json`.",
    "Running `npm install` here will resolve dependencies from the registry and",
    "generate a new lockfile on your machine. Because no measured lockfile is",
    "included, do not assume `npm ci` will work before you generate and commit",
    "your own lockfile, and do not treat transitive dependencies as fully",
    "reproducible from this archive alone.",
    "",
    "## Omitted optional dependencies",
    "",
    "The project-local `.npmrc` contains `omit=optional`. npm therefore skips",
    "packages declared as optional dependencies (both direct and transitive).",
    "Some packages rely on optional dependencies for platform-specific native",
    "bindings, nonstandard runtimes or extra features.",
    "",
    "## Potential runtime incompatibilities",
    "",
    ...caveatLines,
    "",
    "A successful module import check in the probe is not proof that a CLI, MCP",
    "server or the specific features your application uses will work. Test your",
    "actual workload before relying on this setup.",
    "",
    "## Restore standard installation behavior",
    "",
    "To restore a normal npm install (including optional dependencies): remove",
    "`omit=optional` from `.npmrc`, or run:",
    "",
    "```sh",
    "npm install --include=optional",
    "```",
    "",
    "For a clean restore, remove `omit=optional` or reinstall with",
    "`--include=optional` against a fresh `node_modules` directory. The lockfile",
    "does not need to be regenerated just because optional dependencies were",
    "omitted: npm still records optional dependency metadata in",
    "`package-lock.json` even when those packages are skipped on disk.",
    "",
    "## Measurement variability",
    "",
    "Measured savings come from separate clean-room installs and may vary across",
    "environments, platforms, npm cache state and time as transitive dependency",
    "versions resolve differently. The numbers above are observations from the",
    "BootTax measurement, not a guarantee of future install sizes.",
    "",
    "## Evidence",
    "",
    `- BootTax receipt: /r/${receipt.id} (receipt #${receipt.id})`,
    `- Optimization policy: \`${OPT_POLICY}\``,
    `- Baseline measured: ${receipt.createdAt}`,
    `- Optimized measured: ${validated.measuredAt}`,
    "- Full structured evidence is in `optimization-report.json`.",
    "",
  ].join("\n");
}

export interface OptimizedSetupArchive {
  filename: string;
  zip: Uint8Array;
  files: {
    "package.json": string;
    ".npmrc": string;
    "optimization-report.json": string;
    "README.md": string;
  };
}

export function buildOptimizedSetupArchive(
  receipt: Receipt,
  result: OptimizeResponse
): OptimizedSetupArchive {
  const validated = validateOptimizationArtifacts(receipt, result);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const prescription = getOptimizationPrescription({
    ecosystem: receipt.ecosystem,
    pkg: receipt.pkg,
    resolvedVersion: receipt.resolvedVersion,
  });
  const opportunity =
    result.opportunity ?? buildOpportunitySummary(receipt.opportunityMetadata);
  if (!canPrescribeWithOpportunity(opportunity)) {
    throw new Error(
      "Platform/native-sensitive packages were detected; an optimized setup archive is unsafe and suppressed."
    );
  }
  if (
    !canBuildOptimizedSetup({
      result: {
        delta: validated.delta,
        importCheck: validated.importCheck,
        policy: result.policy,
      },
      prescription,
    })
  ) {
    throw new Error(
      "An optimized setup archive requires a verified measured reduction for a reviewed package version."
    );
  }
  const packageJson = buildStarterPackageJson(receipt, result);
  const report = buildOptimizationReport(receipt, result, {
    forSetupArchive: true,
  });
  const reportJson = `${JSON.stringify(report, null, 2)}\n`;
  const readme = buildOptimizationReadme(receipt, result);
  const files: OptimizedSetupArchive["files"] = {
    "package.json": packageJson,
    ".npmrc": STARTER_NPMRC,
    "optimization-report.json": reportJson,
    "README.md": readme,
  };
  const filename = buildOptimizedZipFilename(validated.pkg, validated.version);
  const zip = buildStoredZip(OPTIMIZATION_ARCHIVE_FILE_NAMES.map((name) => ({
    name,
    data: files[name],
  })));
  if (zip.length > MAX_ZIP_TOTAL_BYTES + 65_536) {
    throw new Error("Generated archive exceeds the export size limit.");
  }
  return { filename, zip, files };
}

export interface OptimizationReportJson {
  filename: string;
  json: string;
  report: Record<string, unknown>;
}

export function buildOptimizationReportJson(
  receipt: Receipt,
  result: OptimizeResponse
): OptimizationReportJson {
  const validated = validateOptimizationArtifacts(receipt, result);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const slug = buildSafePackageSlug(validated.pkg, validated.version);
  const report = buildOptimizationReport(receipt, result, {
    forSetupArchive: false,
  });
  return {
    filename: `boottax-optimize-${slug}-${validated.version}-report.json`,
    json: `${JSON.stringify(report, null, 2)}\n`,
    report,
  };
}
