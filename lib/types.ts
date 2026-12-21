// lib/types.ts

export type Ecosystem = "npm" | "pypi";

export type ReceiptStatus = "MEASURED" | "TIMED_OUT_HEAVY" | "FAILED";

export type InstallHookName =
  | "preinstall"
  | "install"
  | "postinstall"
  | "setup_py";

export type VerdictTier =
  | "FEATHERWEIGHT"
  | "MODERATE"
  | "HEAVYWEIGHT"
  | "CHONKY"
  | "EXTREME";

export interface InstallHook {
  /** Full package name declaring the hook (preserves @scope/pkg). */
  pkg: string;
  hook: InstallHookName;
  /** Command string truncated to 160 chars for safe storage and display. */
  command: string;
}

export interface HeavyDep {
  /** Full package name, preserving @scope/pkg for scoped npm packages (Fix 2). */
  name: string;
  /** Unpacked directory size in bytes via du -sb (or PyPI RECORD sum). */
  bytes: number;
  /** Percentage of total installed diskBytes, rounded to 1 decimal place (0..100). */
  sharePct: number;
}

export interface NativeRisk {
  name: string;
  reason: string;
}

export interface DuplicateVersionGroup {
  name: string;
  versions: string[];
}

/**
 * Verified metadata collected inside the clean-room probe. Null fields mean
 * unknown/unavailable, never absence. Legacy receipts omit this entirely.
 */
export interface OpportunityMetadata {
  declaredOptionalDependencies: string[] | null;
  observedOptionalDependencies: string[] | null;
  duplicateVersions: DuplicateVersionGroup[] | null;
  nativeRisks: NativeRisk[] | null;
  scanComplete: boolean;
}

export interface DiskCacheAccounting {
  apparentBytes: number | null;
  allocatedBytes: number | null;
  basis: "ephemeral-fresh-install-cache";
}

export interface DiskAccounting {
  /** Same primary footprint as receipt.diskBytes. */
  apparentBytes: number;
  /** Allocated bytes on the measured tree, or null when unavailable. */
  allocatedBytes: number | null;
  /** GNU du -B1 reports 1-byte units; Python st_blocks uses 512-byte units. */
  allocationUnitBytes: 1 | 512 | null;
  allocationMethod: "gnu-du-B1" | "st_blocks-512" | null;
  /** Fresh npm cache measured separately; never added into diskBytes. */
  npmCache: DiskCacheAccounting | null;
  python: { cacheDisabled: boolean; hardlinksCountedOnce: boolean } | null;
  notes: string[];
}

/** Best-effort observations only, never a security verdict. */
export interface HookNetwork {
  method: "node-tcp";
  hooks: {
    pkg: string;
    hook: Exclude<InstallHookName, "setup_py">;
    endpoints: string[];
  }[];
}

export interface CaBundleEntry {
  path: string;
  sha256: string;
}

export interface FileTypeBreakdown {
  runtimeBytes: number;
  sourceAndTestsBytes: number;
  typesBytes: number;
  otherBytes: number;
}

export interface SandboxEnvironment {
  os: string;
  arch: string;
  runtime: string;
  installer: string;
}

export interface Receipt {
  /** 10-char URL-safe permanent receipt identifier. */
  id: string;
  ecosystem: Ecosystem;
  /** Canonical normalized package name (e.g. "@modelcontextprotocol/server-filesystem"). */
  pkg: string;
  /** Original validated package spec (e.g. "@playwright/mcp@0.0.87" or "zod"). */
  requestedSpec: string;
  /** Exact installed version or registry-resolved dist-tag version. */
  resolvedVersion: string;
  status: ReceiptStatus;
  verdict: VerdictTier;
  /** Total unpacked disk footprint in bytes (node_modules or venv site-packages). */
  diskBytes: number;
  /** Transitive dependency count excluding the target package itself (direct dep count on fallback). */
  depCount: number;
  /** Total regular files written to disk during install (null if unavailable on fallback). */
  fileCount: number | null;
  /** Clean-room package install wall-clock duration in milliseconds. */
  installMs: number;
  /** Cold require/import check in milliseconds (null if CLI stdio server or fallback). */
  importMs: number | null;
  /** Total perceived cold-boot tax: installMs + (importMs ?? 0). */
  coldBootMs: number;
  /** Top 5 heaviest dependencies sorted descending by bytes. */
  topHeavyDeps: HeavyDep[];
  /** Lifecycle scripts detected across the installed dependency tree. */
  installHooks: InstallHook[];
  /** True if installHooks is non-empty OR registry metadata sets hasInstallScript=true. */
  hasInstallScripts: boolean;
  /** v2: Unique remote hosts or IP:port targets contacted during install under strace/tcpdump. */
  egressHosts: string[];
  hookNetwork?: HookNetwork;
  /** Bundled CA certificate trust stores detected inside the installed tree. */
  caBundles?: string[];
  /** Bundled CA certificate trust stores with SHA-256 digests. */
  caBundleEntries?: CaBundleEntry[];
  /** File-type byte breakdown inside the installed tree. */
  fileTypeBreakdown?: FileTypeBreakdown;
  /** Clean-room VM OS/arch/runtime/installer metadata. */
  sandboxEnv?: SandboxEnvironment;
  /** Optional verified metadata for the same-package optimizer opportunity summary. */
  opportunityMetadata?: OpportunityMetadata;
  /** Optional disk accounting breakdown; primary diskBytes remains unchanged. */
  diskAccounting?: DiskAccounting;
  /** Luxor microVM boot overhead in ms (reported separately; excluded from installMs). */
  sandboxBootMs: number | null;
  /** Human-readable explanation when status === "TIMED_OUT_HEAVY". */
  fallbackReason: string | null;
  /** ISO-8601 UTC timestamp of measurement. */
  createdAt: string;
  /** Transient API response hint indicating a 24h Redis cache hit. */
  cached?: boolean;
}

export type SseStage =
  | "validating"
  | "cache_hit"
  | "waiting_inflight"
  | "booting_vm"
  | "installing"
  | "measuring"
  | "complete"
  | "fallback"
  | "error";

export type ProfileErrorCode =
  | "INVALID_PACKAGE"
  | "NOT_FOUND"
  | "INSTALL_FAILED"
  | "RATE_LIMITED"
  | "UNSUPPORTED_ECOSYSTEM"
  | "INTERNAL_ERROR";

export interface SseProgressEvent {
  stage: SseStage;
  message: string;
  elapsedMs: number;
  receipt?: Receipt;
  error?: {
    code: ProfileErrorCode;
    message: string;
    retryAfterSeconds?: number;
  };
}

export interface ToolReview {
  receiptId: string;
  status: "review_required" | "incomplete";
  footprintVerdict: VerdictTier | null;
  pinnedSpec: string | null;
  installCommand: string | null;
  installScriptsFlagged: boolean;
  securityClearance: false;
}

export interface ProfileJsonResponse {
  toolReview?: ToolReview;
  ok: boolean;
  receipt?: Receipt;
  error?: {
    code: ProfileErrorCode;
    message: string;
    retryAfterSeconds?: number;
  };
}

export interface DemoPackagePill {
  ecosystem: Ecosystem;
  pkg: string;
  label: string;
  hint: string;
}

export const DEMO_PACKAGES: readonly DemoPackagePill[] = [
  {
    ecosystem: "npm",
    pkg: "@modelcontextprotocol/server-filesystem",
    label: "@modelcontextprotocol/server-filesystem",
    hint: "Official MCP server",
  },
  {
    ecosystem: "npm",
    pkg: "@playwright/mcp",
    label: "@playwright/mcp",
    hint: "Browser MCP server",
  },
  {
    ecosystem: "npm",
    pkg: "zod",
    label: "zod",
    hint: "Schema validator",
  },
  {
    ecosystem: "npm",
    pkg: "valibot",
    label: "valibot",
    hint: "Lean validator",
  },
  {
    ecosystem: "npm",
    pkg: "express",
    label: "express",
    hint: "Web framework",
  },
  {
    ecosystem: "npm",
    pkg: "lodash",
    label: "lodash",
    hint: "Zero-dep utility",
  },
  {
    ecosystem: "pypi",
    pkg: "mcp-server-git",
    label: "pypi:mcp-server-git",
    hint: "Official Python MCP",
  },
  {
    ecosystem: "pypi",
    pkg: "mcp-server-fetch",
    label: "pypi:mcp-server-fetch",
    hint: "Fetch MCP server",
  },
] as const;
