// lib/runtime-report.ts
// Client-safe builder for the local runtime analysis JSON download. Uses only
// already measured evidence and local tool selection; never starts a sandbox.
import type { Receipt } from "./types";
import {
  RUNTIME_SCHEMA_VERSION,
  computeRuntimeSelection,
  type RuntimeReport,
  type RuntimeSelectionSummary,
} from "./runtime-contract";

export interface RuntimeAnalysisReportOptions {
  origin?: string | null;
}

function safeText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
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

function selectionPayload(
  report: RuntimeReport,
  selectedIndices: readonly number[]
): (RuntimeSelectionSummary & {
  selectedTools: Array<{
    index: number;
    name: string;
    serializedBytes: number;
    estimatedTokens: number;
  }>;
}) | null {
  if (!report.context) return null;
  const summary = computeRuntimeSelection(report.context, selectedIndices);
  const valid = Array.from(new Set(selectedIndices))
    .filter(
      (index) =>
        Number.isInteger(index) &&
        index >= 0 &&
        index < report.context!.tools.length
    )
    .sort((a, b) => a - b);
  return {
    ...summary,
    selectedTools: valid.map((index) => {
      const tool = report.context!.tools[index];
      return {
        index,
        name: tool.name,
        serializedBytes: tool.serializedBytes,
        estimatedTokens: Math.ceil(tool.serializedBytes / 4),
      };
    }),
  };
}

export function buildRuntimeAnalysisReport(
  receipt: Receipt,
  report: RuntimeReport,
  selectedIndices: readonly number[],
  options: RuntimeAnalysisReportOptions = {}
): Record<string, unknown> {
  const id = safeText(receipt.id, 64) ?? "unknown";
  const origin = safeOrigin(options.origin);
  const path = `/r/${id}`;
  const selection = selectionPayload(report, selectedIndices);
  return {
    schemaVersion: RUNTIME_SCHEMA_VERSION,
    kind: "boottax-runtime-analysis-export",
    exportOnly: true,
    originalReceipt: {
      id,
      path,
      url: origin ? `${origin}${path}` : path,
      package: {
        name: safeText(receipt.pkg, 214) ?? "unknown",
        resolvedVersion: safeText(receipt.resolvedVersion, 100) ?? "unknown",
        ecosystem: receipt.ecosystem,
      },
      measuredAt: safeText(receipt.createdAt, 40),
      installTax: {
        diskBytes: receipt.status === "MEASURED" ? receipt.diskBytes : null,
        dependencyCount:
          receipt.status === "MEASURED" ? receipt.depCount : null,
        installMs: receipt.status === "MEASURED" ? receipt.installMs : null,
        status: receipt.status,
      },
    },
    package: {
      name: report.package.name,
      resolvedVersion: report.package.resolvedVersion,
      ecosystem: report.package.ecosystem,
    },
    measuredAt: report.measuredAt,
    runtimeMeasurement: {
      status: report.status,
      reason: report.reason,
      experiment: report.experiment,
      filesystem: report.filesystem,
      network: report.network,
      mcp: report.mcp,
      context: report.context,
      limitations: report.limitations,
      notes: report.notes,
    },
    toolSelection: selection
      ? {
          ...selection,
          note: "Simulation of client-side tool selection context savings only. No install disk savings or proxy enforcement is implied, and no MCP tool is invoked.",
          originalMeasurementPreserved: true,
        }
      : {
          available: false,
          note: "Tool discovery did not complete, so no context selection or reduction is reported.",
        },
    limitations: report.limitations,
    notes: [
      "Generated locally from already measured runtime evidence. No new sandbox, MCP call or network request was made for this export.",
      "Token counts are ESTIMATED from UTF-8 schema bytes and are not exact billed tokens across models or MCP clients.",
      "Unavailable values are preserved as null rather than zero.",
    ],
  };
}

export function buildRuntimeAnalysisFilename(
  pkg: string,
  version: string
): string {
  const safePkg = String(pkg ?? "")
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 90);
  const safeVer = String(version ?? "")
    .replace(/[^0-9A-Za-z.+-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 50);
  const slug = safePkg.length > 0 ? safePkg : "package";
  const ver = safeVer.length > 0 ? safeVer : "unknown";
  const filename = `boottax-runtime-${slug}-${ver}.json`;
  if (filename.length > 180 || filename.includes("..")) {
    return "boottax-runtime-analysis.json";
  }
  return filename;
}
