// lib/receipt-report.ts
// Client-safe builder for the portable JSON receipt report (Packet N). Reuses
// existing receipt data only; no network, profiling or optimization request is
// made to build or download it.
import type { Receipt } from "./types";

export const RECEIPT_REPORT_SCHEMA_VERSION = 1;

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function safeText(value: unknown, maxLen = 300): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.length > maxLen ? value.slice(0, maxLen) : value;
  return trimmed.length > 0 ? trimmed : null;
}

function safeOrigin(origin: string | null | undefined): string | null {
  if (typeof origin !== "string" || origin.length === 0) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export interface ReceiptReportOptions {
  /** Live page origin (or configured public origin) for a full receipt URL. */
  origin?: string | null;
  /** ThermalReceipt provenance label supplied by the current view. */
  provenance?: string | null;
}

export function buildReceiptReport(
  receipt: Receipt,
  options: ReceiptReportOptions = {}
): Record<string, unknown> {
  const id = safeText(receipt.id, 64) ?? "unknown";
  const origin = safeOrigin(options.origin);
  const receiptPath = `/r/${id}`;
  const provenance = safeText(options.provenance, 40);

  const isMeasured = receipt.status === "MEASURED";
  const topHeavyDeps = Array.isArray(receipt.topHeavyDeps)
    ? receipt.topHeavyDeps.slice(0, 5).map((dep) => ({
        name: safeText(dep?.name, 214) ?? "unknown",
        bytes: finiteNumberOrNull(dep?.bytes),
        sharePct: finiteNumberOrNull(dep?.sharePct),
      }))
    : [];
  // TIMED_OUT_HEAVY and FAILED receipts contain fallback metadata, not a
  // completed clean-room tree: never present synthetic hooks or estimates as
  // measured declarations or completed measurements.
  const hooks =
    isMeasured && Array.isArray(receipt.installHooks)
      ? receipt.installHooks.slice(0, 25).map((hook) => ({
          package: safeText(hook?.pkg, 214) ?? "unknown",
          hook: safeText(hook?.hook, 40) ?? "install",
          command: safeText(hook?.command, 160) ?? "",
        }))
      : [];
  const egressHosts = Array.isArray(receipt.egressHosts)
    ? receipt.egressHosts
        .slice(0, 20)
        .map((host) => safeText(host, 255))
        .filter((host): host is string => host !== null)
    : [];
  const fallbackReason = safeText(receipt.fallbackReason, 300);
  const rawDisk = finiteNumberOrNull(receipt.diskBytes);
  const hasRegistryBaseline = rawDisk !== null && rawDisk > 0;

  return {
    schemaVersion: RECEIPT_REPORT_SCHEMA_VERSION,
    kind: "boottax-receipt-report",
    reportOnly: true,
    package: {
      ecosystem: receipt.ecosystem,
      name: safeText(receipt.pkg, 214) ?? "unknown",
      requestedSpec: safeText(receipt.requestedSpec, 214),
      resolvedVersion: safeText(receipt.resolvedVersion, 100) ?? "unknown",
    },
    receipt: {
      id,
      path: receiptPath,
      url: origin ? `${origin}${receiptPath}` : receiptPath,
      measuredAt: safeText(receipt.createdAt, 40),
      status: receipt.status,
      verdict: receipt.verdict,
      provenance,
    },
    measurement: {
      status: receipt.status,
      measured: {
        installedBytes: isMeasured ? rawDisk : null,
        dependencyCount: isMeasured ? finiteNumberOrNull(receipt.depCount) : null,
        fileCount:
          isMeasured && receipt.fileCount !== null
            ? finiteNumberOrNull(receipt.fileCount)
            : null,
        coldInstallMs: isMeasured ? finiteNumberOrNull(receipt.installMs) : null,
        importCheckMs:
          isMeasured && receipt.importMs !== null
            ? finiteNumberOrNull(receipt.importMs)
            : null,
        coldBootMs: isMeasured ? finiteNumberOrNull(receipt.coldBootMs) : null,
      },
      sandboxBootMs:
        receipt.sandboxBootMs === null
          ? null
          : finiteNumberOrNull(receipt.sandboxBootMs),
      fallback: isMeasured
        ? null
        : {
            isMeasured: false,
            reason:
              fallbackReason ??
              "No completed clean-room measurement is available for this receipt.",
            registryBaseline: {
              installedBytesEstimate: hasRegistryBaseline ? rawDisk : null,
              dependencyCountEstimate: hasRegistryBaseline
                ? finiteNumberOrNull(receipt.depCount)
                : null,
              fileCountEstimate:
                receipt.fileCount === null
                  ? null
                  : finiteNumberOrNull(receipt.fileCount),
              entries: topHeavyDeps,
              note: "Fallback estimates come from registry metadata or may be unavailable. They are not a completed clean-room install measurement.",
            },
            timeoutCeilingMs: finiteNumberOrNull(receipt.installMs),
            timeoutCeilingNote:
              "For TIMED_OUT_HEAVY receipts this is the sandbox timeout ceiling reached, not completed cold-install latency.",
          },
    },
    heaviestDependencies: isMeasured ? topHeavyDeps : [],
    lifecycleHooks: {
      declarations: hooks,
      declarationsObserved: isMeasured,
      hasInstallScriptsFlag: receipt.hasInstallScripts === true,
      flagSource: isMeasured
        ? "measured_tree_and_registry_metadata"
        : "registry_metadata_fallback_only",
      note: isMeasured
        ? "Hook declarations are detected from installed metadata/files. Declarations are not proof that a lifecycle command executed."
        : "No completed install tree was measured. Only the hasInstallScripts metadata flag is preserved; no hook declarations were observed and no command execution is implied.",
    },
    egressHosts,
    hookNetwork: isMeasured ? receipt.hookNetwork ?? null : null,
    notes: [
      "Generated from the existing BootTax receipt data. No new profiling or optimization request was made.",
      "Unavailable values are preserved as null rather than zero.",
    ],
  };
}

export function buildReceiptReportFilename(
  pkg: string,
  version: string
): string {
  const safePkg = String(pkg ?? "")
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 100);
  const safeVer = String(version ?? "")
    .replace(/[^0-9A-Za-z.+-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 60);
  const slug = safePkg.length > 0 ? safePkg : "package";
  const ver = safeVer.length > 0 ? safeVer : "unknown";
  const filename = `boottax-receipt-${slug}-${ver}.json`;
  if (filename.length > 180 || filename.includes("..")) {
    return "boottax-receipt.json";
  }
  return filename;
}
