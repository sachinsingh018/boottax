// lib/optimization.server.ts
// Server-only opt-in npm omit-optional experiment. Completely isolated from
// normal receipts, cache/latest aliases, badges, rankings and inflight keys.
import { randomUUID } from "node:crypto";
import { isExactResolvedVersion, toCompactEvidence } from "./decision";
import {
  LuxorTimeoutError,
  runScriptInLuxorSandbox,
  type RunProbeOptions,
  type SandboxExecResult,
} from "./luxor";
import {
  canBuildOptimizedSetup,
  classifyOptimizeResult,
  evaluateOptimizeBaseline,
  getOptimizationPrescription,
  OPT_BASELINE_MAX_AGE_MS,
} from "./optimization-eligibility";
import {
  buildEvidenceLabels,
  buildOpportunitySummary,
  canPrescribeWithOpportunity,
} from "./optimization-opportunity";
import type {
  OptimizeDelta,
  OptimizeImportCheck,
  OptimizeResponse,
  OptimizeVariant,
  ReviewedOptimizationResponse,
} from "./optimization-contract";
import { OPT_DEDUPE_POLICY, OPT_POLICY } from "./optimization-contract";
import {
  buildOptimizationReportJson,
  buildOptimizedSetupArchive,
  type OptimizationReportJson,
  type OptimizedSetupArchive,
} from "./optimization-report";
import { buildNpmProbeScript, parseProbeOutput } from "./probes";
import {
  checkUncachedRateLimit,
  extractClientIp,
  getReceiptById,
  getRedis,
  type RateLimitCheck,
} from "./redis";
import type { Receipt } from "./types";
import { isValidReceiptId, validatePackageSpec } from "./validate";

export const OPT_CACHE_TTL_SECONDS = OPT_BASELINE_MAX_AGE_MS / 1000;
export const OPT_LOCK_TTL_SECONDS = 90;
export const OPT_GUEST_TIMEOUT_SEC = 10;
export const OPT_HOST_TIMEOUT_MS = 12_000;
export const MAX_OPTIMIZE_BODY_BYTES = 1024;

const BUSY_RETRY_AFTER_SECONDS = 5;
const MAX_SANE_DISK_BYTES = 1024 * 1024 * 1024 * 1024;
const MAX_SANE_DEPS = 1_000_000;
const MAX_SANE_INSTALL_MS = 60_000;
const MAX_SANE_IMPORT_MS = 60_000;

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export interface OptimizeStore {
  get(key: string): Promise<unknown>;
  set(
    key: string,
    value: unknown,
    options: { ex: number; nx?: boolean }
  ): Promise<"OK" | null>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

export interface OptimizationDeps {
  getReceiptById: (id: string) => Promise<Receipt | null>;
  checkRateLimit: (ip: string) => Promise<RateLimitCheck>;
  getStore: () => OptimizeStore;
  runScript: (options: RunProbeOptions) => Promise<SandboxExecResult>;
  now?: () => number;
  randomToken?: () => string;
}

export interface OptimizeOutcome {
  status: number;
  body: OptimizeResponse;
  headers?: Record<string, string>;
}

export interface OptimizeDownloadOutcome {
  status: number;
  body: OptimizeResponse | Uint8Array;
  headers?: Record<string, string>;
}

function defaultOptimizeStore(): OptimizeStore {
  const redis = getRedis();
  return {
    get: (key) => redis.get(key),
    set: (key, value, options) =>
      options.nx
        ? (redis.set(key, value, {
            ex: options.ex,
            nx: true,
          }) as Promise<"OK" | null>)
        : (redis.set(key, value, {
            ex: options.ex,
          }) as Promise<"OK" | null>),
    eval: (script, keys, args) => redis.eval(script, keys, args),
  };
}

export const defaultOptimizationDeps: OptimizationDeps = {
  getReceiptById,
  checkRateLimit: checkUncachedRateLimit,
  getStore: defaultOptimizeStore,
  runScript: runScriptInLuxorSandbox,
};

/**
 * Wrap the shared npm probe without rewriting any npm commands: preserve the
 * shebang and prepend a constant npm_config_omit setting before the body.
 */
export function buildOmitOptionalProbeScript(
  exactSpec: string,
  pkg: string
): string {
  const base = buildNpmProbeScript(exactSpec, pkg, false);
  const newline = base.indexOf("\n");
  if (newline < 0 || !base.startsWith("#!")) {
    throw new Error("Probe script is missing its shebang.");
  }
  const shebang = base.slice(0, newline);
  const body = base.slice(newline + 1);
  return `${shebang}\nexport npm_config_omit=optional\n${body}`;
}

function outcome(
  status: number,
  body: OptimizeResponse,
  headers?: Record<string, string>
): OptimizeOutcome {
  return headers ? { status, body, headers } : { status, body };
}

function isTimeoutError(err: unknown): boolean {
  if (err instanceof LuxorTimeoutError) return true;
  if (!err || typeof err !== "object") return false;
  return "name" in err && err.name === "LuxorTimeoutError";
}


function parseVariant(
  value: unknown,
  expectedVersion: string
): OptimizeVariant | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.resolvedVersion !== "string") return null;
  if (v.resolvedVersion !== expectedVersion) return null;
  if (!isExactResolvedVersion("npm", v.resolvedVersion)) return null;
  if (
    typeof v.diskBytes !== "number" ||
    !Number.isSafeInteger(v.diskBytes) ||
    v.diskBytes <= 0 ||
    v.diskBytes > MAX_SANE_DISK_BYTES
  ) {
    return null;
  }
  if (
    typeof v.depCount !== "number" ||
    !Number.isSafeInteger(v.depCount) ||
    v.depCount < 0 ||
    v.depCount > MAX_SANE_DEPS
  ) {
    return null;
  }
  if (
    typeof v.installMs !== "number" ||
    !Number.isSafeInteger(v.installMs) ||
    v.installMs < 0 ||
    v.installMs > MAX_SANE_INSTALL_MS
  ) {
    return null;
  }
  if (
    v.importMs !== null &&
    !(
      typeof v.importMs === "number" &&
      Number.isFinite(v.importMs) &&
      Number.isSafeInteger(v.importMs) &&
      v.importMs >= 0 &&
      v.importMs <= MAX_SANE_IMPORT_MS
    )
  ) {
    return null;
  }
  if (typeof v.hasInstallScripts !== "boolean") return null;
  return {
    resolvedVersion: v.resolvedVersion,
    diskBytes: v.diskBytes,
    depCount: v.depCount,
    installMs: v.installMs,
    importMs: v.importMs,
    hasInstallScripts: v.hasInstallScripts,
  };
}

function parseStrictProbeVariant(
  stdout: string,
  expectedVersion: string
): OptimizeVariant | null {
  const sentinel = "__BOOTTAX_JSON__:";
  const jsonLine = stdout
    .split("\n")
    .map((line) => line.trim())
    .reverse()
    .find((line) => line.startsWith(sentinel));
  if (!jsonLine) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonLine.slice(sentinel.length));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const required = [
    "resolvedVersion",
    "diskBytes",
    "depCount",
    "installMs",
    "importMs",
    "installHooks",
  ];
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) return null;
  }
  if (!("resolvedVersion" in parsed)) return null;
  const resolvedVersion = parsed.resolvedVersion;
  if (typeof resolvedVersion !== "string") return null;
  if (resolvedVersion !== expectedVersion) return null;
  if (!isExactResolvedVersion("npm", resolvedVersion)) return null;
  if (!("diskBytes" in parsed)) return null;
  const diskBytes = parsed.diskBytes;
  if (
    typeof diskBytes !== "number" ||
    !Number.isFinite(diskBytes) ||
    !Number.isSafeInteger(diskBytes) ||
    diskBytes <= 0 ||
    diskBytes > MAX_SANE_DISK_BYTES
  ) {
    return null;
  }
  if (!("depCount" in parsed)) return null;
  const depCount = parsed.depCount;
  if (
    typeof depCount !== "number" ||
    !Number.isFinite(depCount) ||
    !Number.isSafeInteger(depCount) ||
    depCount < 0 ||
    depCount > MAX_SANE_DEPS
  ) {
    return null;
  }
  if (!("installMs" in parsed)) return null;
  const installMs = parsed.installMs;
  if (
    typeof installMs !== "number" ||
    !Number.isFinite(installMs) ||
    !Number.isSafeInteger(installMs) ||
    installMs < 0 ||
    installMs > MAX_SANE_INSTALL_MS
  ) {
    return null;
  }
  if (!("importMs" in parsed)) return null;
  const importMs = parsed.importMs;
  if (
    importMs !== null &&
    !(
      typeof importMs === "number" &&
      Number.isFinite(importMs) &&
      Number.isSafeInteger(importMs) &&
      importMs >= 0 &&
      importMs <= MAX_SANE_IMPORT_MS
    )
  ) {
    return null;
  }
  if (!("installHooks" in parsed)) return null;
  const installHooks = parsed.installHooks;
  if (!Array.isArray(installHooks)) return null;
  return {
    resolvedVersion,
    diskBytes,
    depCount,
    installMs,
    importMs,
    hasInstallScripts: installHooks.length > 0,
  };
}

function buildMeasuredBody(
  receipt: Receipt,
  variant: OptimizeVariant,
  measuredAt: string
): OptimizeResponse | null {
  if (
    typeof receipt.id !== "string" ||
    typeof receipt.pkg !== "string" ||
    typeof receipt.resolvedVersion !== "string"
  ) {
    return null;
  }
  if (
    typeof receipt.diskBytes !== "number" ||
    !Number.isSafeInteger(receipt.diskBytes) ||
    receipt.diskBytes <= 0
  ) {
    return null;
  }
  if (
    typeof receipt.depCount !== "number" ||
    !Number.isSafeInteger(receipt.depCount) ||
    receipt.depCount < 0
  ) {
    return null;
  }
  if (
    typeof receipt.installMs !== "number" ||
    !Number.isSafeInteger(receipt.installMs) ||
    receipt.installMs < 0
  ) {
    return null;
  }

  const baselineImportMs =
    typeof receipt.importMs === "number" &&
    Number.isFinite(receipt.importMs) &&
    receipt.importMs >= 0
      ? receipt.importMs
      : null;
  const baselineLoaded = baselineImportMs !== null ? true : null;
  const variantLoaded = variant.importMs !== null ? true : null;
  const regression = baselineLoaded === true && variantLoaded !== true;
  const verified = baselineLoaded === true && variantLoaded === true;
  const importCheck: OptimizeImportCheck = {
    baselineLoaded,
    variantLoaded,
    regression,
    verified,
  };

  const savedBytes = receipt.diskBytes - variant.diskBytes;
  const savedPct = (100 * savedBytes) / receipt.diskBytes;
  const depDelta = variant.depCount - receipt.depCount;
  const installDeltaMs = variant.installMs - receipt.installMs;
  const delta: OptimizeDelta = {
    savedBytes,
    savedPct,
    depDelta,
    installDeltaMs,
  };

  const prescription = getOptimizationPrescription({
    ecosystem: receipt.ecosystem,
    pkg: receipt.pkg,
    resolvedVersion: receipt.resolvedVersion,
  });
  const opportunity = buildOpportunitySummary(receipt.opportunityMetadata);
  const evidence = buildEvidenceLabels({ measured: true, importCheck });
  const reviewedOptimization: ReviewedOptimizationResponse = {
    packageReviewed: prescription.packageReviewed,
    versionReviewed: prescription.versionReviewed,
    eligible: prescription.eligible,
    caveats: prescription.caveats,
  };
  const body: OptimizeResponse = {
    state: "measured",
    baselineId: receipt.id,
    policy: OPT_POLICY,
    measuredAt,
    variant,
    delta,
    importCheck,
    reviewedOptimization,
    opportunity,
    evidence,
  };

  if (
    savedBytes > 0 &&
    verified &&
    prescription.eligible &&
    canPrescribeWithOpportunity(opportunity)
  ) {
    const exactSpec = `${receipt.pkg}@${receipt.resolvedVersion}`;
    const validated = validatePackageSpec(exactSpec, "npm");
    if (
      validated.ok &&
      validated.pkg === receipt.pkg &&
      validated.version === receipt.resolvedVersion &&
      validated.installSpec === exactSpec
    ) {
      body.command = `npm install --omit=optional -- ${exactSpec}`;
    }
  }
  return body;
}

function sameDelta(value: unknown, expected: OptimizeDelta): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  return (
    d.savedBytes === expected.savedBytes &&
    d.savedPct === expected.savedPct &&
    d.depDelta === expected.depDelta &&
    d.installDeltaMs === expected.installDeltaMs
  );
}

function sameImportCheck(
  value: unknown,
  expected: OptimizeImportCheck
): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const c = value as Record<string, unknown>;
  return (
    c.baselineLoaded === expected.baselineLoaded &&
    c.variantLoaded === expected.variantLoaded &&
    c.regression === expected.regression &&
    c.verified === expected.verified
  );
}

function validateCachedResult(
  raw: unknown,
  receipt: Receipt
): OptimizeResponse | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.state !== "measured" ||
    obj.baselineId !== receipt.id ||
    obj.policy !== OPT_POLICY
  ) {
    return null;
  }
  if (
    typeof obj.measuredAt !== "string" ||
    !Number.isFinite(Date.parse(obj.measuredAt))
  ) {
    return null;
  }
  const variant = parseVariant(obj.variant, receipt.resolvedVersion);
  if (!variant) return null;
  const expected = buildMeasuredBody(receipt, variant, obj.measuredAt);
  if (!expected || !expected.delta || !expected.importCheck) return null;
  if (!sameDelta(obj.delta, expected.delta)) return null;
  if (!sameImportCheck(obj.importCheck, expected.importCheck)) return null;
  // reviewedOptimization and command are derived from the current eligibility
  // rules and the receipt (already recomputed in `expected`). Never require
  // stale stored copies to match, or a caveat edit would invalidate every
  // cached result and trigger a new VM run / break exports.
  return expected;
}

async function runOptimization(
  receiptId: string,
  clientIp: string,
  deps: OptimizationDeps,
  policy: string = OPT_POLICY
): Promise<OptimizeOutcome> {
  if (!isValidReceiptId(receiptId)) {
    return outcome(400, { state: "invalid", message: "Invalid receipt ID." });
  }
  if (policy === OPT_DEDUPE_POLICY) {
    // Disabled by default in V7: no live isolated run verified install +
    // npm dedupe + dependency consistency + the same import check within the
    // current optimizer time ceiling. Never read/write opt-omit keys or run a VM.
    return outcome(409, {
      state: "unavailable",
      policy: OPT_DEDUPE_POLICY,
      reason: "dedupe-disabled",
      message:
        "Experimental deduplication is disabled in V7: no live isolated validation of install + npm dedupe + consistency/import checks was run, and the current optimizer time ceiling may not fit it. No starter ZIP is offered for dedupe.",
    });
  }
  if (policy !== OPT_POLICY) {
    return outcome(400, { state: "invalid", message: "Unsupported optimization policy." });
  }
  const nowFn = deps.now ?? Date.now;
  const nowMs = nowFn();

  let receipt: Receipt | null;
  try {
    receipt = await deps.getReceiptById(receiptId);
  } catch {
    return outcome(503, {
      state: "unavailable",
      message: "Receipt storage is unavailable. Retry in a moment.",
    });
  }
  if (!receipt) {
    return outcome(404, {
      state: "absent",
      message: "Receipt not found. Re-profile the package first.",
    });
  }
  if (receipt.ecosystem !== "npm") {
    return outcome(409, {
      state: "ineligible",
      reason: "unsupported",
      message: "Unsupported package: optimization supports measured npm receipts only. Re-profile the package first.",
    });
  }
  if (receipt.status !== "MEASURED") {
    return outcome(409, {
      state: "ineligible",
      reason: "partial",
      message: "Partial measurement: optimization requires a complete measured receipt. Re-profile the package first.",
    });
  }
  if (receipt.id !== receiptId) {
    return outcome(409, {
      state: "ineligible",
      reason: "invalid",
      message: "Receipt identity does not match. Re-profile the package first.",
    });
  }

  const compactOutcome = toCompactEvidence(receipt);
  if (!compactOutcome.ok) {
    return outcome(409, {
      state: "ineligible",
      reason: "partial",
      message: "Receipt is missing required measured fields. Re-profile the package first.",
    });
  }
  const compact = compactOutcome.value;

  const createdMs = Date.parse(compact.createdAt);
  const ageMs = nowMs - createdMs;
  if (
    !Number.isFinite(ageMs) ||
    ageMs < 0 ||
    ageMs >= OPT_CACHE_TTL_SECONDS * 1000
  ) {
    return outcome(409, {
      state: "ineligible",
      reason: "expired",
      message: "Expired baseline: receipts older than 24h must be re-profiled before optimizing.",
    });
  }
  const remainingAtStartMs =
    createdMs + OPT_CACHE_TTL_SECONDS * 1000 - nowMs;
  if (Math.floor(remainingAtStartMs / 1000) <= 0) {
    return outcome(409, {
      state: "ineligible",
      reason: "expired",
      message: "Expired baseline: receipts older than 24h must be re-profiled before optimizing.",
    });
  }

  if (
    typeof receipt.installMs !== "number" ||
    !Number.isFinite(receipt.installMs) ||
    !Number.isSafeInteger(receipt.installMs) ||
    receipt.installMs < 0
  ) {
    return outcome(409, {
      state: "ineligible",
      reason: "partial",
      message: "Receipt cold install time is invalid. Re-profile the package first.",
    });
  }

  if (!isExactResolvedVersion("npm", compact.resolvedVersion)) {
    return outcome(409, {
      state: "ineligible",
      reason: "unsupported",
      message: "Receipt is missing an exact resolved version. Re-profile the package first.",
    });
  }
  const exactSpec = `${compact.pkg}@${compact.resolvedVersion}`;
  const reconstructed = validatePackageSpec(exactSpec, "npm");
  if (
    !reconstructed.ok ||
    reconstructed.pkg !== compact.pkg ||
    reconstructed.version !== compact.resolvedVersion ||
    reconstructed.installSpec !== exactSpec
  ) {
    return outcome(409, {
      state: "ineligible",
      reason: "unsupported",
      message: "Package version cannot be reconstructed safely. Re-profile the package first.",
    });
  }

  let store: OptimizeStore;
  try {
    store = deps.getStore();
  } catch {
    return outcome(503, {
      state: "unavailable",
      message: "Optimizer storage is unavailable. Retry in a moment.",
    });
  }

  const resultKey = `opt:v1:${OPT_POLICY}:${receiptId}`;
  const lockKey = `optlock:v1:${receiptId}`;

  const readCache = async (): Promise<
    { ok: true; body: OptimizeResponse | null } | { ok: false }
  > => {
    try {
      const raw = await store.get(resultKey);
      return { ok: true, body: validateCachedResult(raw, receipt) };
    } catch {
      return { ok: false };
    }
  };

  const preLock = await readCache();
  if (!preLock.ok) {
    return outcome(503, {
      state: "unavailable",
      message: "Optimizer storage is unavailable. Retry in a moment.",
    });
  }
  if (preLock.body) return outcome(200, preLock.body);

  const token = deps.randomToken
    ? deps.randomToken()
    : randomUUID();
  let lockResult: "OK" | null;
  try {
    lockResult = await store.set(lockKey, token, {
      nx: true,
      ex: OPT_LOCK_TTL_SECONDS,
    });
  } catch {
    return outcome(503, {
      state: "unavailable",
      message: "Optimizer storage is unavailable. Retry in a moment.",
    });
  }
  if (lockResult !== "OK") {
    const raced = await readCache();
    if (!raced.ok) {
      return outcome(503, {
        state: "unavailable",
        message: "Optimizer storage is unavailable. Retry in a moment.",
      });
    }
    if (raced.body) return outcome(200, raced.body);
    return outcome(
      202,
      {
        state: "busy",
        baselineId: receiptId,
        policy: OPT_POLICY,
        retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS,
        message: "An experimental run for this receipt is already in progress. Retry shortly.",
      },
      { "Retry-After": String(BUSY_RETRY_AFTER_SECONDS) }
    );
  }

  try {
    // Recheck cache after acquiring the lock.
    const postLock = await readCache();
    if (!postLock.ok) {
      return outcome(503, {
        state: "unavailable",
        message: "Optimizer storage is unavailable. Retry in a moment.",
      });
    }
    if (postLock.body) return outcome(200, postLock.body);

    let rateLimit: RateLimitCheck;
    try {
      rateLimit = await deps.checkRateLimit(clientIp);
    } catch {
      return outcome(503, {
        state: "unavailable",
        message: "Rate limiter is unavailable. Retry in a moment.",
      });
    }
    // Upstash's limiter returns success:true with limit:0, reset:0 on timeout;
    // treat that as an outage rather than allowing a VM run.
    if (
      typeof rateLimit.limit !== "number" ||
      typeof rateLimit.remaining !== "number" ||
      typeof rateLimit.resetMs !== "number" ||
      !(rateLimit.limit > 0) ||
      !(rateLimit.remaining >= 0) ||
      !(rateLimit.resetMs > 0)
    ) {
      return outcome(503, {
        state: "unavailable",
        message: "Rate limiter is unavailable. Retry in a moment.",
      });
    }
    if (!rateLimit.allowed) {
      const retryAfter = Math.max(1, Math.ceil(rateLimit.retryAfterSeconds));
      return outcome(
        429,
        {
          state: "limited",
          baselineId: receiptId,
          policy: OPT_POLICY,
          retryAfterSeconds: retryAfter,
          message: `Experimental optimizer limit reached. Retry in ${retryAfter}s.`,
        },
        { "Retry-After": String(retryAfter) }
      );
    }

    let script: string;
    try {
      script = buildOmitOptionalProbeScript(exactSpec, compact.pkg);
    } catch {
      return outcome(503, {
        state: "unavailable",
        message: "Experimental probe could not be prepared; no savings claim.",
      });
    }

    let execResult: SandboxExecResult;
    try {
      execResult = await deps.runScript({
        script,
        guestTimeoutSec: OPT_GUEST_TIMEOUT_SEC,
        hostTimeoutMs: OPT_HOST_TIMEOUT_MS,
        namePrefix: "bt-opt",
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        return outcome(504, {
          state: "timeout",
          baselineId: receiptId,
          policy: OPT_POLICY,
          message: "Experimental install timed out; no savings claim.",
        });
      }
      return outcome(503, {
        state: "unavailable",
        baselineId: receiptId,
        policy: OPT_POLICY,
        message: "Experimental install could not run; no savings claim.",
      });
    }

    if (execResult.exitCode !== 0) {
      if (execResult.exitCode === 124 || execResult.exitCode === 137) {
        return outcome(504, {
          state: "timeout",
          baselineId: receiptId,
          policy: OPT_POLICY,
          message: "Experimental install timed out; no savings claim.",
        });
      }
      return outcome(503, {
        state: "unavailable",
        baselineId: receiptId,
        policy: OPT_POLICY,
        message: "Experimental install did not complete cleanly; no savings claim.",
      });
    }

    try {
      parseProbeOutput(execResult.stdout, execResult.stderr);
    } catch {
      return outcome(503, {
        state: "unavailable",
        baselineId: receiptId,
        policy: OPT_POLICY,
        message: "Experimental install output was invalid; no savings claim.",
      });
    }

    // Validate the original sentinel payload before parseProbeOutput's lossy
    // normalization can turn missing/negative metrics into zeros.
    const variant = parseStrictProbeVariant(
      execResult.stdout,
      compact.resolvedVersion
    );
    if (!variant) {
      return outcome(503, {
        state: "unavailable",
        baselineId: receiptId,
        policy: OPT_POLICY,
        message: "Experimental install did not match the expected version or produced invalid measurements; no savings claim.",
      });
    }

    const measuredAtMs = nowFn();
    if (!Number.isFinite(measuredAtMs)) {
      return outcome(503, {
        state: "unavailable",
        baselineId: receiptId,
        policy: OPT_POLICY,
        message: "Experimental measurement clock is invalid; no savings claim.",
      });
    }
    const measuredAt = new Date(measuredAtMs).toISOString();
    const body = buildMeasuredBody(receipt, variant, measuredAt);
    if (!body) {
      return outcome(503, {
        state: "unavailable",
        baselineId: receiptId,
        policy: OPT_POLICY,
        message: "Experimental measurement could not be compared safely; no savings claim.",
      });
    }

    const remainingAtWriteMs =
      createdMs + OPT_CACHE_TTL_SECONDS * 1000 - measuredAtMs;
    const ttlSeconds = Math.floor(remainingAtWriteMs / 1000);
    if (ttlSeconds > 0) {
      try {
        await store.set(resultKey, JSON.stringify(body), {
          ex: Math.min(OPT_CACHE_TTL_SECONDS, ttlSeconds),
        });
      } catch {
        return outcome(503, {
          state: "unavailable",
          baselineId: receiptId,
          policy: OPT_POLICY,
          message: "Optimizer result could not be stored; no savings claim.",
        });
      }
    }
    return outcome(200, body);
  } finally {
    try {
      await store.eval(RELEASE_LOCK_LUA, [lockKey], [token]);
    } catch {
      // 90s lease TTL guarantees expiry even if the release call fails.
    }
  }
}

function isSameOriginRequest(request: Request): boolean {
  let requestOrigin: string;
  try {
    const url = new URL(request.url);
    // Next start can rebuild a loopback URL with localhost even when the
    // browser used 127.0.0.1. Match the actual Host, keeping scheme and port.
    const host = request.headers.get("host");
    if (host && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
      const port = url.port ? ":" + url.port : "";
      if (host !== "localhost" + port && host !== "127.0.0.1" + port) return false;
      url.hostname = host.split(":")[0];
    }
    requestOrigin = url.origin;
  } catch {
    return false;
  }
  const origin = request.headers.get("origin");
  if (origin) return origin === requestOrigin;
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === requestOrigin;
    } catch {
      return false;
    }
  }
  return request.headers.get("sec-fetch-site") === "same-origin";
}

async function parseOptimizeBody(
  request: Request
): Promise<{ ok: true; receiptId: string; policy: string } | { ok: false }> {
  const contentType = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (contentType !== "application/json") return { ok: false };
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (
      !Number.isFinite(parsedLength) ||
      parsedLength < 0 ||
      parsedLength > MAX_OPTIMIZE_BODY_BYTES
    ) {
      return { ok: false };
    }
  }
  let text: string;
  try {
    if (!request.body) return { ok: false };
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let exceeded = false;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_OPTIMIZE_BODY_BYTES) {
        exceeded = true;
        try {
          await reader.cancel();
        } catch {
          // Invalid body is rejected regardless of cancel result.
        }
        break;
      }
      chunks.push(value);
    }
    if (exceeded) return { ok: false };
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    text = new TextDecoder("utf-8", { fatal: true }).decode(combined);
  } catch {
    return { ok: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false };
  }
  const keys = Object.keys(parsed);
  const allowed =
    keys.length === 1 && keys[0] === "receiptId"
      ? true
      : keys.length === 2 && keys.includes("receiptId") && keys.includes("policy");
  if (!allowed) return { ok: false };
  if (!("receiptId" in parsed)) return { ok: false };
  const receiptId = parsed.receiptId;
  if (typeof receiptId !== "string" || !isValidReceiptId(receiptId)) {
    return { ok: false };
  }
  let policy: string = OPT_POLICY;
  if ("policy" in parsed) {
    if (parsed.policy !== OPT_POLICY && parsed.policy !== OPT_DEDUPE_POLICY) {
      return { ok: false };
    }
    policy = parsed.policy;
  }
  return { ok: true, receiptId, policy };
}

export async function handleOptimizeRequest(
  request: Request,
  deps: OptimizationDeps = defaultOptimizationDeps
): Promise<OptimizeOutcome> {
  if (!isSameOriginRequest(request)) {
    return outcome(400, {
      state: "invalid",
      message: "A same-origin browser request is required.",
    });
  }
  const parsedBody = await parseOptimizeBody(request);
  if (!parsedBody.ok) {
    return outcome(400, {
      state: "invalid",
      message: "Body must be JSON containing only a valid receiptId.",
    });
  }
  const clientIp = extractClientIp(request.headers);
  return runOptimization(parsedBody.receiptId, clientIp, deps, parsedBody.policy);
}

function parseReceiptIdQuery(
  request: Request
): { ok: true; receiptId: string } | { ok: false } {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { ok: false };
  }
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== "receiptId") return { ok: false };
  const values = url.searchParams.getAll("receiptId");
  if (values.length !== 1) return { ok: false };
  const receiptId = values[0];
  if (!isValidReceiptId(receiptId)) return { ok: false };
  return { ok: true, receiptId };
}

function downloadError(
  status: number,
  body: OptimizeResponse,
  headers?: Record<string, string>
): OptimizeDownloadOutcome {
  return headers ? { status, body, headers } : { status, body };
}

async function loadStoredOptimization(
  request: Request,
  deps: OptimizationDeps
): Promise<
  | { ok: true; receipt: Receipt; result: OptimizeResponse }
  | { ok: false; outcome: OptimizeDownloadOutcome }
> {
  const parsedQuery = parseReceiptIdQuery(request);
  if (!parsedQuery.ok) {
    return {
      ok: false,
      outcome: downloadError(400, {
        state: "invalid",
        message: "Query must contain only one valid receiptId.",
      }),
    };
  }
  const receiptId = parsedQuery.receiptId;

  let receipt: Receipt | null;
  try {
    receipt = await deps.getReceiptById(receiptId);
  } catch {
    return {
      ok: false,
      outcome: downloadError(503, {
        state: "unavailable",
        message: "Receipt storage is unavailable. Retry in a moment.",
      }),
    };
  }
  if (!receipt) {
    return {
      ok: false,
      outcome: downloadError(404, {
        state: "absent",
        message: "Receipt not found.",
      }),
    };
  }

  const nowFn = deps.now ?? Date.now;
  const eligibility = evaluateOptimizeBaseline(receipt, nowFn(), receiptId);
  if (eligibility.status !== "eligible") {
    const reason =
      eligibility.status === "expired"
        ? "expired"
        : eligibility.status === "partial"
          ? "partial"
          : eligibility.status === "unsupported"
            ? "unsupported"
            : "invalid";
    return {
      ok: false,
      outcome: downloadError(409, {
        state: "ineligible",
        reason,
        baselineId: receipt.id,
        policy: OPT_POLICY,
        message: eligibility.message,
      }),
    };
  }

  let store: OptimizeStore;
  try {
    store = deps.getStore();
  } catch {
    return {
      ok: false,
      outcome: downloadError(503, {
        state: "unavailable",
        message: "Optimizer storage is unavailable. Retry in a moment.",
      }),
    };
  }
  const resultKey = `opt:v1:${OPT_POLICY}:${receiptId}`;
  let raw: unknown;
  try {
    raw = await store.get(resultKey);
  } catch {
    return {
      ok: false,
      outcome: downloadError(503, {
        state: "unavailable",
        message: "Optimizer storage is unavailable. Retry in a moment.",
      }),
    };
  }
  const result = validateCachedResult(raw, receipt);
  if (!result) {
    return {
      ok: false,
      outcome: downloadError(404, {
        state: "absent",
        baselineId: receipt.id,
        policy: OPT_POLICY,
        message:
          "No completed optimization measurement is stored for this receipt. Run the explicit optimization action first.",
      }),
    };
  }
  return { ok: true, receipt, result };
}

/**
 * Read-only export of the optimized starter archive. Never runs a sandbox,
 * never acquires a lock and never writes Redis. Requires an existing verified
 * measured reduction for a reviewed package/version.
 */
export async function handleOptimizeExportRequest(
  request: Request,
  deps: OptimizationDeps = defaultOptimizationDeps
): Promise<OptimizeDownloadOutcome> {
  const loaded = await loadStoredOptimization(request, deps);
  if (!loaded.ok) return loaded.outcome;
  const { receipt, result } = loaded;
  const prescription = getOptimizationPrescription({
    ecosystem: receipt.ecosystem,
    pkg: receipt.pkg,
    resolvedVersion: receipt.resolvedVersion,
  });
  const classification = classifyOptimizeResult(result);
  const opportunity =
    result.opportunity ?? buildOpportunitySummary(receipt.opportunityMetadata);
  if (
    !canBuildOptimizedSetup({
      result: {
        delta: result.delta,
        importCheck: result.importCheck,
        policy: result.policy,
      },
      prescription,
    }) ||
    !canPrescribeWithOpportunity(opportunity)
  ) {
    const reason =
      !canPrescribeWithOpportunity(opportunity)
        ? "native-risk"
        : classification.kind !== "verified-reduction"
          ? "not-verified-reduction"
          : !prescription.packageReviewed
            ? "unreviewed-package"
            : "version-not-reviewed";
    const message =
      !canPrescribeWithOpportunity(opportunity)
        ? "Platform/native-sensitive packages were detected in the installed tree. Omitting optional dependencies can remove platform bindings, so the optimized command and starter archive are suppressed. Download the JSON measurement report instead."
        : classification.kind !== "verified-reduction"
          ? `An optimized setup archive is only available for a verified measured reduction (current: ${classification.label}).`
          : !prescription.packageReviewed
            ? "This package has not been reviewed for an optimized install prescription. Download the JSON measurement report instead."
            : "This package version has not been reviewed for an optimized install prescription. Download the JSON measurement report instead.";
    return downloadError(409, {
      state: "ineligible",
      reason,
      baselineId: receipt.id,
      policy: OPT_POLICY,
      message,
    });
  }
  let archive: OptimizedSetupArchive;
  try {
    archive = buildOptimizedSetupArchive(receipt, result);
  } catch {
    return downloadError(503, {
      state: "unavailable",
      baselineId: receipt.id,
      policy: OPT_POLICY,
      message: "Optimized setup archive could not be built safely.",
    });
  }
  return {
    status: 200,
    body: archive.zip,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${archive.filename}"`,
      "content-length": String(archive.zip.byteLength),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  };
}

/**
 * Read-only truthful JSON report for any completed optimization measurement,
 * including no-benefit, regression, import failure and unreviewed packages.
 * Never runs a sandbox and never writes Redis.
 */
export async function handleOptimizeReportRequest(
  request: Request,
  deps: OptimizationDeps = defaultOptimizationDeps
): Promise<OptimizeDownloadOutcome> {
  const loaded = await loadStoredOptimization(request, deps);
  if (!loaded.ok) return loaded.outcome;
  const { receipt, result } = loaded;
  let report: OptimizationReportJson;
  try {
    report = buildOptimizationReportJson(receipt, result);
  } catch {
    return downloadError(503, {
      state: "unavailable",
      baselineId: receipt.id,
      policy: OPT_POLICY,
      message: "Optimization report could not be built safely.",
    });
  }
  const bytes = new TextEncoder().encode(report.json);
  return {
    status: 200,
    body: bytes,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${report.filename}"`,
      "content-length": String(bytes.byteLength),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  };
}
