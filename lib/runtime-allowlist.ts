// lib/runtime-allowlist.ts
// Reviewed runtime profiles. The server chooses every package identity,
// version, entrypoint bin and fixed argument; clients can never supply them.
import {
  RUNTIME_GENERAL_LIMITATIONS,
  RUNTIME_GUEST_TIMEOUT_SEC,
  RUNTIME_HOST_TIMEOUT_MS,
  RUNTIME_MAX_MESSAGE_BYTES,
  RUNTIME_MAX_PAGINATION_REQUESTS,
  RUNTIME_MAX_SCHEMA_DEPTH,
  RUNTIME_MAX_TOOLS,
  RUNTIME_MCP_REQUEST_TIMEOUT_MS,
  RUNTIME_MCP_STARTUP_TIMEOUT_MS,
  RUNTIME_MCP_TOTAL_TIMEOUT_MS,
  type RuntimeExperimentInfo,
} from "./runtime-contract";
import { evaluateOptimizeBaseline } from "./optimization-eligibility";
import type { Receipt } from "./types";

export interface RuntimeProfile {
  readonly pkg: string;
  readonly ecosystem: "npm";
  /** Documented bin key in the package's package.json. */
  readonly binName: string;
  /** Fixed, documented, credential-free arguments selected by the server. */
  readonly fixedArgs: readonly string[];
  /** Filesystem MCP servers receive one new empty sandbox directory only. */
  readonly requiresSandboxDirectoryArg: boolean;
  readonly documentation: string;
  readonly limitations: readonly string[];
}

export const RUNTIME_PROFILES: readonly RuntimeProfile[] = [
  {
    pkg: "@modelcontextprotocol/server-filesystem",
    ecosystem: "npm",
    binName: "mcp-server-filesystem",
    fixedArgs: [],
    requiresSandboxDirectoryArg: true,
    documentation:
      "Official MCP filesystem server; dist/index.js bin mcp-server-filesystem with allowed directory arguments.",
    limitations: [
      "Only a new empty sandbox-owned directory is passed to the filesystem server. No host directories, user files or credentials are available.",
      "Read, write, search and delete tools are discovered from schemas only; no MCP tool is invoked.",
    ],
  },
  {
    pkg: "@playwright/mcp",
    ecosystem: "npm",
    binName: "playwright-mcp",
    fixedArgs: ["--headless", "--isolated"],
    requiresSandboxDirectoryArg: false,
    documentation:
      "Official Playwright MCP server; cli.js bin playwright-mcp started with --headless --isolated.",
    limitations: [
      "No browser tool is invoked; whether startup alone launches a browser or fetches assets is reflected only in the measured disk/network deltas. Playwright browser binaries or assets may be downloaded when startup or a first browser tool use launches a browser.",
      "No browser profile, external account or stored credentials are provided; only MCP initialization and tools/list discovery run.",
    ],
  },
] as const;

export function getRuntimeProfile(pkg: string): RuntimeProfile | null {
  if (typeof pkg !== "string") return null;
  return RUNTIME_PROFILES.find((profile) => profile.pkg === pkg) ?? null;
}

export type RuntimeEligibilityStatus =
  | "eligible"
  | "unsupported"
  | "invalid";

export interface RuntimeEligibility {
  status: RuntimeEligibilityStatus;
  reason: string;
  message: string;
  profile: RuntimeProfile | null;
}

/**
 * Server-authoritative eligibility for runtime measurement. Requires a fresh,
 * complete, measured npm receipt with an exact version and a reviewed profile.
 * Expired/partial/unsupported baselines never reach the VM pipeline.
 */
export function evaluateRuntimeEligibility(
  receipt: Receipt | null | undefined,
  nowMs: number = Date.now(),
  expectedId?: string
): RuntimeEligibility {
  const baseline = evaluateOptimizeBaseline(receipt, nowMs, expectedId);
  if (baseline.status === "invalid") {
    return {
      status: "invalid",
      reason: "invalid-baseline",
      message: baseline.message,
      profile: null,
    };
  }
  if (baseline.status === "partial") {
    return {
      status: "unsupported",
      reason: "partial-receipt",
      message:
        "Runtime measurement requires a complete MEASURED receipt. Re-profile the package first.",
      profile: null,
    };
  }
  if (baseline.status === "unsupported") {
    const unsupportedEcosystem =
      receipt?.ecosystem !== "npm" || baseline.reason === "unsupported-ecosystem";
    return {
      status: "unsupported",
      reason: unsupportedEcosystem
        ? "unsupported-ecosystem"
        : "invalid-version",
      message: baseline.message,
      profile: null,
    };
  }
  if (baseline.status === "expired") {
    return {
      status: "unsupported",
      reason: "expired-baseline",
      message:
        "Expired baseline: receipts older than 24h must be re-profiled before measuring runtime tax.",
      profile: null,
    };
  }
  const profile = getRuntimeProfile(receipt?.pkg ?? "");
  if (!profile) {
    return {
      status: "unsupported",
      reason: "unreviewed-runtime-package",
      message:
        "Runtime tax measurement is only available for reviewed, credential-free stdio MCP packages on the allowlist.",
      profile: null,
    };
  }
  return {
    status: "eligible",
    reason: "ok",
    message: "Eligible for explicit runtime measurement.",
    profile,
  };
}

export function buildRuntimeExperimentInfo(
  profile: RuntimeProfile,
  resolvedVersion: string
): RuntimeExperimentInfo {
  return {
    packageName: profile.pkg,
    resolvedVersion,
    strategy: "npm-install-then-stdio-mcp",
    entrypointBin: profile.binName,
    fixedArgs: [...profile.fixedArgs],
    requiresSandboxDirectoryArg: profile.requiresSandboxDirectoryArg,
    guestTimeoutSec: RUNTIME_GUEST_TIMEOUT_SEC,
    hostTimeoutMs: RUNTIME_HOST_TIMEOUT_MS,
    mcpStartupTimeoutMs: RUNTIME_MCP_STARTUP_TIMEOUT_MS,
    mcpRequestTimeoutMs: RUNTIME_MCP_REQUEST_TIMEOUT_MS,
    mcpTotalTimeoutMs: RUNTIME_MCP_TOTAL_TIMEOUT_MS,
    maxTools: RUNTIME_MAX_TOOLS,
    maxPaginationRequests: RUNTIME_MAX_PAGINATION_REQUESTS,
    maxSchemaDepth: RUNTIME_MAX_SCHEMA_DEPTH,
    maxMessageBytes: RUNTIME_MAX_MESSAGE_BYTES,
    limitations: [...profile.limitations, ...RUNTIME_GENERAL_LIMITATIONS],
  };
}

