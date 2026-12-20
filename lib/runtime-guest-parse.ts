// lib/runtime-guest-parse.ts
// Strict, bounded validation for untrusted guest runtime output. Unknown or
// malformed fields become explicit nulls; only fixed codes and bounded data
// can reach storage, API responses or UI.
import {
  RUNTIME_MAX_PAGINATION_REQUESTS,
  RUNTIME_MAX_SCHEMA_DEPTH,
  RUNTIME_MAX_TOOLS,
  RUNTIME_REQUESTED_PROTOCOL_VERSION,
  RUNTIME_SUPPORTED_PROTOCOL_VERSIONS,
  buildRuntimeContextTax,
  type RuntimeContextTax,
  type RuntimeFilesystemEvidence,
  type RuntimeHomeDirectoryGrowth,
  type RuntimeMcpEvidence,
  type RuntimeNetworkEvidence,
  type RuntimeRootDelta,
  type RuntimeServerInfo,
  type RuntimeToolMetric,
} from "./runtime-contract";

export const RUNTIME_JSON_SENTINEL = "__BOOTTAX_RUNTIME_JSON__:";
export const RUNTIME_ERROR_SENTINEL = "__BOOTTAX_RUNTIME_ERR__:";

const MAX_SAFE_RUNTIME_BYTES = 1024 * 1024 * 1024 * 1024;
const MAX_RUNTIME_TIME_MS = 3_600_000;
const MAX_DESCRIPTION_LENGTH = 1_000_000;
const MAX_STORED_STRING = 300;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
const ERROR_CODE_RE = /^[a-z][a-zA-Z0-9-]{0,60}$/;

export type RuntimeProbeErrorCode =
  | "NOT_FOUND"
  | "INSTALL_FAILED"
  | "INVALID_OUTPUT"
  | "MISSING_OUTPUT"
  | "GUEST_ERROR";

export class RuntimeProbeError extends Error {
  readonly code: RuntimeProbeErrorCode;
  constructor(code: RuntimeProbeErrorCode, message: string) {
    super(message);
    this.name = "RuntimeProbeError";
    this.code = code;
  }
}

export interface ParsedRuntimeFindings {
  resolvedVersion: string;
  filesystem: RuntimeFilesystemEvidence;
  network: RuntimeNetworkEvidence;
  mcp: RuntimeMcpEvidence;
  context: RuntimeContextTax | null;
  status: "complete" | "partial";
  reason: string | null;
}

function nonNegInt(value: unknown, max = MAX_SAFE_RUNTIME_BYTES): number | null {
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= max
  ) {
    return value;
  }
  return null;
}

function signedInt(value: unknown): number | null {
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    Math.abs(value) <= MAX_SAFE_RUNTIME_BYTES
  ) {
    return value;
  }
  return null;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARS_RE, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, max);
}

function cleanPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARS_RE, "?").trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, MAX_STORED_STRING);
}

function cleanErrorCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return ERROR_CODE_RE.test(value) ? value : "mcpError";
}

function cleanNotes(raw: unknown, maxItems = 12): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const text = cleanText(item, MAX_STORED_STRING);
    if (!text) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function cleanStringList(
  raw: unknown,
  maxItems: number,
  maxLen: number
): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const text = cleanText(item, maxLen);
    if (!text) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseRootDelta(raw: unknown): RuntimeRootDelta {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { apparentBeforeBytes: null, apparentAfterBytes: null, deltaBytes: null };
  }
  const obj = raw as Record<string, unknown>;
  const before = nonNegInt(obj.apparentBeforeBytes);
  const after = nonNegInt(obj.apparentAfterBytes);
  return {
    apparentBeforeBytes: before,
    apparentAfterBytes: after,
    deltaBytes: before !== null && after !== null ? after - before : null,
  };
}

export function sanitizeRuntimeFilesystemEvidence(
  raw: unknown
): RuntimeFilesystemEvidence {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RuntimeProbeError(
      "INVALID_OUTPUT",
      "Runtime probe output did not contain filesystem evidence."
    );
  }
  const obj = raw as Record<string, unknown>;
  const postInstall = nonNegInt(obj.postInstallApparentBytes);
  const postStartup = nonNegInt(obj.postStartupApparentBytes);
  const postInstallAllocated = nonNegInt(obj.postInstallAllocatedBytes);
  const postStartupAllocated = nonNegInt(obj.postStartupAllocatedBytes);
  const homeDirs: RuntimeHomeDirectoryGrowth[] = [];
  if (Array.isArray(obj.homeCacheDirectories)) {
    for (const item of obj.homeCacheDirectories.slice(0, 10)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = cleanText(entry.name, 50);
      if (!name) continue;
      const before = nonNegInt(entry.apparentBeforeBytes);
      const after = nonNegInt(entry.apparentAfterBytes);
      homeDirs.push({
        name,
        apparentBeforeBytes: before,
        apparentAfterBytes: after,
        deltaBytes: before !== null && after !== null ? after - before : null,
      });
    }
  }
  const allocatedAvailable =
    postInstallAllocated !== null && postStartupAllocated !== null;
  return {
    basis: "apparent-bytes-excluding-directories",
    measuredRoots: ["project", "home", "workspace"],
    excludedFromMeasurement: [
      "instrumentation logs and runtime client script",
      "npm install cache directory",
      "guest probe script",
    ],
    postInstallApparentBytes: postInstall,
    postStartupApparentBytes: postStartup,
    additionalRetainedApparentBytes:
      postInstall !== null && postStartup !== null
        ? postStartup - postInstall
        : null,
    postInstallAllocatedBytes: postInstallAllocated,
    postStartupAllocatedBytes: postStartupAllocated,
    additionalRetainedAllocatedBytes: allocatedAvailable
      ? postStartupAllocated - postInstallAllocated
      : null,
    allocationMethod: allocatedAvailable ? "stat-blocks-512" : null,
    nodeModules: parseRootDelta(obj.nodeModules),
    homeDirectory: parseRootDelta(obj.homeDirectory),
    workspace: parseRootDelta(obj.workspace),
    homeCacheDirectories: homeDirs,
    filesCreated: nonNegInt(obj.filesCreated, 10_000_000),
    filesRemoved: nonNegInt(obj.filesRemoved, 10_000_000),
    filesChanged: nonNegInt(obj.filesChanged, 10_000_000),
    createdPaths: Array.isArray(obj.createdPaths)
      ? obj.createdPaths
          .slice(0, 20)
          .map(cleanPath)
          .filter((path): path is string => path !== null)
      : [],
    removedPaths: Array.isArray(obj.removedPaths)
      ? obj.removedPaths
          .slice(0, 20)
          .map(cleanPath)
          .filter((path): path is string => path !== null)
      : [],
    notes: cleanNotes(obj.notes, 10),
  };
}

function unavailableNetwork(notes?: unknown): RuntimeNetworkEvidence {
  const cleaned = cleanNotes(notes, 6);
  return {
    available: false,
    method: "none",
    observedOutboundDestinations: [],
    dnsQueries: [],
    dnsQueryAttempts: null,
    connectionAttempts: null,
    successfulTcpConnections: null,
    networkTransferBytes: null,
    notes:
      cleaned.length > 0
        ? cleaned
        : [
            "Network observations were unavailable in this run rather than measured as zero.",
            "Network transfer bytes are not directly measured and are never inferred from disk growth.",
          ],
  };
}

export function sanitizeRuntimeNetworkEvidence(
  raw: unknown
): RuntimeNetworkEvidence {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return unavailableNetwork();
  }
  const obj = raw as Record<string, unknown>;
  if (obj.available !== true || obj.method !== "strace-connect-sendto") {
    return unavailableNetwork(obj.notes);
  }
  const notes = cleanNotes(obj.notes, 8);
  notes.push(
    "Network transfer bytes are not directly measured and are never inferred from disk growth."
  );
  return {
    available: true,
    method: "strace-connect-sendto",
    observedOutboundDestinations: cleanStringList(
      obj.observedOutboundDestinations,
      20,
      120
    ),
    dnsQueries: cleanStringList(obj.dnsQueries, 20, 255),
    dnsQueryAttempts: nonNegInt(obj.dnsQueryAttempts, 1_000_000),
    connectionAttempts: nonNegInt(obj.connectionAttempts, 1_000_000),
    successfulTcpConnections: nonNegInt(
      obj.successfulTcpConnections,
      1_000_000
    ),
    networkTransferBytes: null,
    notes: Array.from(new Set(notes)).slice(0, 10),
  };
}

function parseServerInfo(raw: unknown): RuntimeServerInfo {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { name: null, version: null, title: null };
  }
  const obj = raw as Record<string, unknown>;
  return {
    name: cleanText(obj.name, 200),
    version: cleanText(obj.version, 100),
    title: cleanText(obj.title, 200),
  };
}

function parseToolMetric(
  raw: unknown
): { tool: RuntimeToolMetric | null; truncated: boolean; skipped: boolean } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { tool: null, truncated: false, skipped: true };
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.name !== "string" ||
    obj.name.trim().length === 0 ||
    obj.name.length > 200 ||
    /[\u0000-\u001F\u007F-\u009F]/.test(obj.name)
  ) {
    return { tool: null, truncated: false, skipped: true };
  }
  const serializedBytes = nonNegInt(obj.serializedBytes, MAX_SAFE_RUNTIME_BYTES);
  const inputSchemaBytes = nonNegInt(obj.inputSchemaBytes, MAX_SAFE_RUNTIME_BYTES);
  const descriptionLength = nonNegInt(obj.descriptionLength, MAX_DESCRIPTION_LENGTH);
  const schemaDepth = nonNegInt(obj.schemaDepth, 1000);
  if (
    serializedBytes === null ||
    inputSchemaBytes === null ||
    descriptionLength === null ||
    schemaDepth === null
  ) {
    return { tool: null, truncated: false, skipped: true };
  }
  const schemaTruncated = obj.schemaTruncated === true;
  const descriptionTruncated = obj.descriptionTruncated === true;
  return {
    tool: {
      name: obj.name,
      descriptionLength,
      descriptionTruncated,
      inputSchemaBytes,
      serializedBytes,
      schemaDepth,
      schemaTruncated,
    },
    truncated: schemaTruncated || descriptionTruncated,
    skipped: false,
  };
}

export function sanitizeRuntimeMcpEvidence(
  raw: unknown
): RuntimeMcpEvidence {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RuntimeProbeError(
      "INVALID_OUTPUT",
      "Runtime probe output did not contain MCP evidence."
    );
  }
  const obj = raw as Record<string, unknown>;
  const toolsFieldPresent = Array.isArray(obj.tools);
  const rawTools: unknown[] = toolsFieldPresent ? (obj.tools as unknown[]) : [];
  const toolsArrayCapped = rawTools.length > RUNTIME_MAX_TOOLS;
  const tools: RuntimeToolMetric[] = [];
  let totalSerializedBytes = 0;
  let skipped = 0;
  let truncationSeen = toolsArrayCapped || obj.truncated === true;
  for (const item of rawTools.slice(0, RUNTIME_MAX_TOOLS)) {
    const parsed = parseToolMetric(item);
    if (!parsed.tool) {
      skipped += 1;
      continue;
    }
    if (totalSerializedBytes + parsed.tool.serializedBytes > 512 * 1024) {
      truncationSeen = true;
      break;
    }
    totalSerializedBytes += parsed.tool.serializedBytes;
    if (parsed.truncated) truncationSeen = true;
    tools.push(parsed.tool);
  }
  const negotiated = cleanText(obj.negotiatedProtocolVersion, 40);
  const serverSupportedProtocolVersions: string[] = [];
  if (Array.isArray(obj.serverSupportedProtocolVersions)) {
    for (const item of obj.serverSupportedProtocolVersions) {
      if (typeof item !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item)) continue;
      if (!serverSupportedProtocolVersions.includes(item)) {
        serverSupportedProtocolVersions.push(item);
      }
      if (serverSupportedProtocolVersions.length >= 5) break;
    }
  }
  const protocolSupported =
    negotiated === null
      ? null
      : (RUNTIME_SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(
          negotiated
        );
  let error = cleanErrorCode(obj.error);
  let status: RuntimeMcpEvidence["status"] =
    obj.status === "complete" ||
    obj.status === "partial" ||
    obj.status === "timeout" ||
    obj.status === "error"
      ? obj.status
      : "error";
  if (negotiated !== null && protocolSupported === false) {
    error = "unsupportedProtocolVersion";
    status = "error";
  }
  if (!toolsFieldPresent) {
    error = error ?? "invalidToolInventory";
    status = "error";
  }
  if (negotiated === null && obj.complete === true) {
    error = error ?? "protocolNotNegotiated";
    status = "error";
  }
  const toolsListCaptured = toolsFieldPresent && obj.toolsListCaptured === true;
  const paginationRequests = nonNegInt(obj.paginationRequests, 1000);
  let complete =
    toolsFieldPresent &&
    protocolSupported === true &&
    negotiated !== null &&
    obj.complete === true &&
    !truncationSeen &&
    error === null &&
    status === "complete" &&
    toolsListCaptured &&
    (paginationRequests ?? 0) >= 1;
  if (status === "complete" && !complete) status = "partial";
  const notes = cleanNotes(obj.notes, 12);
  if (!toolsFieldPresent) {
    notes.push("Tool inventory field was missing or not an array.");
  }
  if (truncationSeen && !notes.some((note) => /limit|truncat/i.test(note))) {
    notes.push("Tool inventory was truncated by a bound or safety limit.");
  }
  if (skipped > 0) notes.push("One or more malformed tool entries were skipped.");
  const serverInfo = parseServerInfo(obj.serverInfo);
  const mcp: RuntimeMcpEvidence = {
    attempted: obj.attempted === true,
    status,
    serverInfo,
    requestedProtocolVersion: RUNTIME_REQUESTED_PROTOCOL_VERSION,
    negotiatedProtocolVersion: negotiated,
    protocolSupported,
    serverSupportedProtocolVersions,
    toolCount: tools.length,
    tools,
    toolsListCaptured,
    totalSerializedBytes,
    complete,
    truncated: truncationSeen,
    paginationRequests: paginationRequests ?? 0,
    nextCursorPresent: obj.nextCursorPresent === true,
    serverRequestsObserved: nonNegInt(obj.serverRequestsObserved, 1000) ?? 0,
    stdoutNonJsonLines: nonNegInt(obj.stdoutNonJsonLines, 10_000) ?? 0,
    malformedJsonRpcMessages:
      nonNegInt(obj.malformedJsonRpcMessages, 10_000) ?? 0,
    invalidToolsSkipped:
      Math.min(1000, skipped + (nonNegInt(obj.invalidToolsSkipped, 1000) ?? 0)),
    error,
    notes: Array.from(new Set(notes)).slice(0, 12),
    startupMs: nonNegInt(obj.startupMs, MAX_RUNTIME_TIME_MS),
    initializationMs: nonNegInt(obj.initializationMs, MAX_RUNTIME_TIME_MS),
  };
  if (mcp.invalidToolsSkipped > 0) {
    mcp.complete = false;
    if (mcp.status === "complete") mcp.status = "partial";
  }
  if (mcp.toolsListCaptured && mcp.paginationRequests < 1) {
    mcp.complete = false;
    if (mcp.status === "complete") mcp.status = "partial";
  }
  if (mcp.paginationRequests > RUNTIME_MAX_PAGINATION_REQUESTS) {
    mcp.truncated = true;
    mcp.complete = false;
    if (mcp.status === "complete") mcp.status = "partial";
  }
  if (
    mcp.tools.some(
      (tool) => tool.schemaDepth > RUNTIME_MAX_SCHEMA_DEPTH || tool.schemaTruncated
    )
  ) {
    mcp.truncated = true;
    mcp.complete = false;
    if (mcp.status === "complete") mcp.status = "partial";
  }
  return mcp;
}

export function parseRuntimeGuestPayload(
  raw: unknown,
  expectedVersion: string
): ParsedRuntimeFindings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RuntimeProbeError("INVALID_OUTPUT", "Malformed runtime payload.");
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.resolvedVersion !== "string" ||
    obj.resolvedVersion !== expectedVersion
  ) {
    throw new RuntimeProbeError(
      "INVALID_OUTPUT",
      "Runtime probe package version did not match the receipt."
    );
  }
  const filesystem = sanitizeRuntimeFilesystemEvidence(obj.filesystem);
  const network = sanitizeRuntimeNetworkEvidence(obj.network);
  const mcp = sanitizeRuntimeMcpEvidence(obj.mcp);
  const context = buildRuntimeContextTax(mcp, mcp.toolsListCaptured);
  const complete =
    mcp.status === "complete" &&
    mcp.complete &&
    context !== null &&
    context.complete &&
    filesystem.postInstallApparentBytes !== null &&
    filesystem.postStartupApparentBytes !== null;
  const reason = complete
    ? null
    : mcp.error ??
      (!mcp.complete
        ? "incomplete-tool-discovery"
        : filesystem.postInstallApparentBytes === null ||
            filesystem.postStartupApparentBytes === null
          ? "filesystem-metrics-unavailable"
          : "partial-measurement");
  return {
    resolvedVersion: obj.resolvedVersion,
    filesystem,
    network,
    mcp,
    context,
    status: complete ? "complete" : "partial",
    reason,
  };
}

export function parseRuntimeGuestOutput(
  stdout: string,
  stderr: string,
  expectedVersion: string
): ParsedRuntimeFindings {
  const combined = `${stdout}\n${stderr}`;
  for (const line of combined.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(RUNTIME_ERROR_SENTINEL)) continue;
    const code = trimmed.slice(RUNTIME_ERROR_SENTINEL.length).trim();
    if (code === "NOT_FOUND") {
      throw new RuntimeProbeError(
        "NOT_FOUND",
        "Package or version was not found in the registry."
      );
    }
    if (code === "INSTALL_FAILED") {
      throw new RuntimeProbeError(
        "INSTALL_FAILED",
        "Runtime package installation failed inside the disposable sandbox."
      );
    }
    throw new RuntimeProbeError(
      "GUEST_ERROR",
      "Runtime probe exited with an internal guest error."
    );
  }
  const jsonLine = stdout
    .split("\n")
    .map((line) => line.trim())
    .reverse()
    .find((line) => line.startsWith(RUNTIME_JSON_SENTINEL));
  if (!jsonLine) {
    throw new RuntimeProbeError(
      "MISSING_OUTPUT",
      "Runtime probe finished without a measurement payload."
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonLine.slice(RUNTIME_JSON_SENTINEL.length));
  } catch {
    throw new RuntimeProbeError(
      "INVALID_OUTPUT",
      "Runtime probe emitted malformed JSON."
    );
  }
  return parseRuntimeGuestPayload(parsed, expectedVersion);
}
