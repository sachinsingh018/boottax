// lib/runtime-contract.ts
// Client-safe contract for the experimental Runtime Tax and MCP Context Tax
// measurement. All numbers are measurements or bounded observations; token
// counts are explicitly labelled estimates.

export const RUNTIME_SCHEMA_VERSION = 1 as const;
export const RUNTIME_SERIALIZATION_CONVENTION =
  "compact-json-utf8-tool-object" as const;
export const RUNTIME_TOKEN_ESTIMATE_METHOD =
  "utf8-bytes-divided-by-4-ceil" as const;
export const RUNTIME_TOKEN_ESTIMATE_LABEL = "ESTIMATED" as const;

export const RUNTIME_REQUESTED_PROTOCOL_VERSION = "2025-06-18" as const;
export const RUNTIME_SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const RUNTIME_MAX_TOOLS = 200;
export const RUNTIME_MAX_PAGINATION_REQUESTS = 10;
export const RUNTIME_MAX_SCHEMA_DEPTH = 12;
export const RUNTIME_MAX_MESSAGE_BYTES = 256 * 1024;
export const RUNTIME_MAX_TOTAL_OUTPUT_BYTES = 2 * 1024 * 1024;
export const RUNTIME_MAX_TOTAL_TOOL_BYTES = 512 * 1024;
export const RUNTIME_MAX_DESCRIPTION_CHARS = 1_000_000;

export const RUNTIME_MCP_STARTUP_TIMEOUT_MS = 6_000;
export const RUNTIME_MCP_REQUEST_TIMEOUT_MS = 4_000;
export const RUNTIME_MCP_TOTAL_TIMEOUT_MS = 12_000;

export const RUNTIME_GUEST_TIMEOUT_SEC = 32;
export const RUNTIME_HOST_TIMEOUT_MS = 36_000;
export const RUNTIME_BOOT_TIMEOUT_MS = 12_000;
export const RUNTIME_CACHE_TTL_SECONDS = 24 * 60 * 60;
export const RUNTIME_LOCK_TTL_SECONDS = 90;
export const RUNTIME_MAX_BODY_BYTES = 1024;

export const RUNTIME_BASELINE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const RUNTIME_MAX_SANE_BYTES = 1024 * 1024 * 1024 * 1024;

export const RUNTIME_GENERAL_LIMITATIONS: readonly string[] = [
  "Only package installation, post-install baseline measurement, MCP initialization and tools/list discovery are exercised. No MCP tool is invoked.",
  "MCP servers may download browsers, models or other assets on the first tool invocation; this startup measurement does not cover first-use tool behavior.",
  "Startup measurements describe observed behavior in one disposable VM and do not prove a package is safe.",
  "Network transfer bytes are not directly measurable from the available syscall summary and are never inferred from disk growth.",
  "Context cost is the serialized tool-definition payload only; model-specific tokenizers, system prompts, client wrappers and conversation context may differ.",
  "Protocol coverage uses the handshake-based MCP revisions 2024-11-05 through 2025-11-25; the 2026-07-28 per-request-metadata revision is not probed by this experimental client.",
];

export type RuntimeState =
  | "disabled"
  | "unsupported"
  | "eligible"
  | "measuring"
  | "complete"
  | "partial"
  | "timeout"
  | "invalid"
  | "unavailable"
  | "error";

export interface RuntimeServerInfo {
  name: string | null;
  version: string | null;
  title: string | null;
}

export interface RuntimeToolMetric {
  name: string;
  descriptionLength: number;
  descriptionTruncated: boolean;
  inputSchemaBytes: number;
  serializedBytes: number;
  schemaDepth: number;
  schemaTruncated: boolean;
}

export interface RuntimeMcpEvidence {
  attempted: boolean;
  status: "complete" | "partial" | "timeout" | "error";
  serverInfo: RuntimeServerInfo;
  requestedProtocolVersion: string;
  negotiatedProtocolVersion: string | null;
  protocolSupported: boolean | null;
  /** Protocol versions listed by a server in a JSON-RPC initialize error. */
  serverSupportedProtocolVersions: string[];
  toolCount: number;
  tools: RuntimeToolMetric[];
  toolsListCaptured: boolean;
  totalSerializedBytes: number;
  complete: boolean;
  truncated: boolean;
  paginationRequests: number;
  nextCursorPresent: boolean;
  serverRequestsObserved: number;
  stdoutNonJsonLines: number;
  malformedJsonRpcMessages: number;
  invalidToolsSkipped: number;
  error: string | null;
  notes: string[];
  startupMs: number | null;
  initializationMs: number | null;
}

export interface RuntimeContextTax {
  serialization: typeof RUNTIME_SERIALIZATION_CONVENTION;
  toolCount: number;
  totalSchemaBytes: number;
  estimatedTokens: number;
  tokenEstimationMethod: typeof RUNTIME_TOKEN_ESTIMATE_METHOD;
  tokenEstimationLabel: typeof RUNTIME_TOKEN_ESTIMATE_LABEL;
  complete: boolean;
  incompleteReason: string | null;
  tools: RuntimeToolMetric[];
}

export interface RuntimeRootDelta {
  apparentBeforeBytes: number | null;
  apparentAfterBytes: number | null;
  deltaBytes: number | null;
}

export interface RuntimeHomeDirectoryGrowth extends RuntimeRootDelta {
  name: string;
}

export interface RuntimeFilesystemEvidence {
  basis: "apparent-bytes-excluding-directories";
  measuredRoots: string[];
  excludedFromMeasurement: string[];
  postInstallApparentBytes: number | null;
  postStartupApparentBytes: number | null;
  additionalRetainedApparentBytes: number | null;
  postInstallAllocatedBytes: number | null;
  postStartupAllocatedBytes: number | null;
  additionalRetainedAllocatedBytes: number | null;
  allocationMethod: "stat-blocks-512" | null;
  nodeModules: RuntimeRootDelta;
  homeDirectory: RuntimeRootDelta;
  workspace: RuntimeRootDelta;
  homeCacheDirectories: RuntimeHomeDirectoryGrowth[];
  filesCreated: number | null;
  filesRemoved: number | null;
  filesChanged: number | null;
  createdPaths: string[];
  removedPaths: string[];
  notes: string[];
}

export interface RuntimeNetworkEvidence {
  available: boolean;
  method: "strace-connect-sendto" | "none";
  observedOutboundDestinations: string[];
  dnsQueries: string[];
  dnsQueryAttempts: number | null;
  connectionAttempts: number | null;
  successfulTcpConnections: number | null;
  networkTransferBytes: number | null;
  notes: string[];
}

export interface RuntimeExperimentInfo {
  packageName: string;
  resolvedVersion: string;
  strategy: "npm-install-then-stdio-mcp";
  entrypointBin: string;
  fixedArgs: string[];
  requiresSandboxDirectoryArg: boolean;
  guestTimeoutSec: number;
  hostTimeoutMs: number;
  mcpStartupTimeoutMs: number;
  mcpRequestTimeoutMs: number;
  mcpTotalTimeoutMs: number;
  maxTools: number;
  maxPaginationRequests: number;
  maxSchemaDepth: number;
  maxMessageBytes: number;
  limitations: string[];
}

export interface RuntimeReport {
  schemaVersion: typeof RUNTIME_SCHEMA_VERSION;
  kind: "boottax-runtime-report";
  receiptId: string;
  package: {
    name: string;
    resolvedVersion: string;
    ecosystem: "npm";
  };
  measuredAt: string;
  status: "complete" | "partial";
  reason: string | null;
  experiment: RuntimeExperimentInfo;
  filesystem: RuntimeFilesystemEvidence;
  network: RuntimeNetworkEvidence;
  mcp: RuntimeMcpEvidence;
  context: RuntimeContextTax | null;
  limitations: string[];
  notes: string[];
  cached?: boolean;
}

export interface RuntimeResponse {
  state: RuntimeState;
  receiptId?: string;
  package?: { name: string; resolvedVersion: string };
  measuredAt?: string;
  report?: RuntimeReport;
  cached?: boolean;
  reason?: string;
  message?: string;
  retryAfterSeconds?: number;
  limitations?: string[];
  experiment?: RuntimeExperimentInfo;
}

export interface RuntimeSelectionSummary {
  completed: boolean;
  totalToolCount: number;
  selectedToolCount: number;
  totalSchemaBytes: number;
  selectedSchemaBytes: number;
  totalEstimatedTokens: number;
  selectedEstimatedTokens: number;
  potentialReductionBytes: number;
  potentialReductionEstimatedTokens: number;
  potentialReductionPct: number | null;
  tokenEstimationMethod: typeof RUNTIME_TOKEN_ESTIMATE_METHOD;
  tokenEstimationLabel: typeof RUNTIME_TOKEN_ESTIMATE_LABEL;
  serialization: typeof RUNTIME_SERIALIZATION_CONVENTION;
}

export function estimateTokensFromBytes(bytes: number): number {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    return 0;
  }
  return Math.ceil(bytes / 4);
}

export function buildRuntimeContextTax(
  mcp: Pick<
    RuntimeMcpEvidence,
    | "toolCount"
    | "tools"
    | "totalSerializedBytes"
    | "complete"
    | "error"
  >,
  toolsListCaptured: boolean
): RuntimeContextTax | null {
  if (!toolsListCaptured) return null;
  const tools = mcp.tools.slice();
  const totalSchemaBytes = tools.reduce(
    (sum, tool) => sum + tool.serializedBytes,
    0
  );
  return {
    serialization: RUNTIME_SERIALIZATION_CONVENTION,
    toolCount: tools.length,
    totalSchemaBytes,
    estimatedTokens: estimateTokensFromBytes(totalSchemaBytes),
    tokenEstimationMethod: RUNTIME_TOKEN_ESTIMATE_METHOD,
    tokenEstimationLabel: RUNTIME_TOKEN_ESTIMATE_LABEL,
    complete: mcp.complete,
    incompleteReason: mcp.complete ? null : mcp.error ?? "incomplete-tool-discovery",
    tools,
  };
}

export function computeRuntimeSelection(
  context: RuntimeContextTax,
  selectedIndices: readonly number[]
): RuntimeSelectionSummary {
  const count = context.tools.length;
  const valid = new Set<number>();
  for (const index of selectedIndices) {
    if (Number.isInteger(index) && index >= 0 && index < count) {
      valid.add(index);
    }
  }
  let selectedSchemaBytes = 0;
  for (const index of valid) {
    selectedSchemaBytes += context.tools[index].serializedBytes;
  }
  const totalSchemaBytes = context.totalSchemaBytes;
  const reductionBytes = Math.max(0, totalSchemaBytes - selectedSchemaBytes);
  const totalEstimatedTokens = estimateTokensFromBytes(totalSchemaBytes);
  const selectedEstimatedTokens = estimateTokensFromBytes(selectedSchemaBytes);
  const reductionTokens = Math.max(
    0,
    totalEstimatedTokens - selectedEstimatedTokens
  );
  return {
    completed: false,
    totalToolCount: count,
    selectedToolCount: valid.size,
    totalSchemaBytes,
    selectedSchemaBytes,
    totalEstimatedTokens,
    selectedEstimatedTokens,
    potentialReductionBytes: reductionBytes,
    potentialReductionEstimatedTokens: reductionTokens,
    potentialReductionPct:
      totalSchemaBytes > 0 ? (100 * reductionBytes) / totalSchemaBytes : null,
    tokenEstimationMethod: context.tokenEstimationMethod,
    tokenEstimationLabel: context.tokenEstimationLabel,
    serialization: context.serialization,
  };
}
