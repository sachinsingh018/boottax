// lib/runtime.server.ts
// Server-only experimental Runtime Tax and MCP Context Tax service. Uses a
// separate disposable Luxor sandbox, dedicated Redis keys/locks/rate limiter
// and strict output validation. Never touches normal profiling caches or
// invalidates the original receipt on failure.
import { randomUUID } from "node:crypto";
import {
  LuxorTimeoutError,
  runScriptInLuxorSandbox,
  type RunProbeOptions,
  type SandboxExecResult,
} from "./luxor";
import {
  buildRuntimeExperimentInfo,
  evaluateRuntimeEligibility,
  type RuntimeProfile,
} from "./runtime-allowlist";
import {
  RUNTIME_BASELINE_MAX_AGE_MS,
  RUNTIME_BOOT_TIMEOUT_MS,
  RUNTIME_CACHE_TTL_SECONDS,
  RUNTIME_GUEST_TIMEOUT_SEC,
  RUNTIME_HOST_TIMEOUT_MS,
  RUNTIME_LOCK_TTL_SECONDS,
  RUNTIME_MAX_BODY_BYTES,
  RUNTIME_SCHEMA_VERSION,
  buildRuntimeContextTax,
  type RuntimeResponse,
  type RuntimeReport,
} from "./runtime-contract";
import {
  RuntimeProbeError,
  parseRuntimeGuestOutput,
  sanitizeRuntimeFilesystemEvidence,
  sanitizeRuntimeMcpEvidence,
  sanitizeRuntimeNetworkEvidence,
} from "./runtime-guest-parse";
import { buildRuntimeProbeScript } from "./runtime-probe";
import {
  checkRuntimeRateLimit,
  extractClientIp,
  getReceiptById,
  getRedis,
  type RateLimitCheck,
} from "./redis";
import type { Receipt } from "./types";
import { isValidReceiptId, validatePackageSpec } from "./validate";

const BUSY_RETRY_AFTER_SECONDS = 5;
const RUNTIME_RESULT_PREFIX = "runtime:v1:";
const RUNTIME_LOCK_PREFIX = "runtimelock:v1:";

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export interface RuntimeStore {
  get(key: string): Promise<unknown>;
  set(
    key: string,
    value: unknown,
    options: { ex: number; nx?: boolean }
  ): Promise<"OK" | null>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

export interface RuntimeDeps {
  getReceiptById: (id: string) => Promise<Receipt | null>;
  checkRateLimit: (ip: string) => Promise<RateLimitCheck>;
  getStore: () => RuntimeStore;
  runScript: (options: RunProbeOptions) => Promise<SandboxExecResult>;
  now?: () => number;
  randomToken?: () => string;
}

export interface RuntimeOutcome {
  status: number;
  body: RuntimeResponse;
  headers?: Record<string, string>;
}

function defaultRuntimeStore(): RuntimeStore {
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

export const defaultRuntimeDeps: RuntimeDeps = {
  getReceiptById,
  checkRateLimit: checkRuntimeRateLimit,
  getStore: defaultRuntimeStore,
  runScript: runScriptInLuxorSandbox,
};

function outcome(
  status: number,
  body: RuntimeResponse,
  headers?: Record<string, string>
): RuntimeOutcome {
  return headers ? { status, body, headers } : { status, body };
}

function isTimeoutError(err: unknown): boolean {
  if (err instanceof LuxorTimeoutError) return true;
  if (!err || typeof err !== "object") return false;
  return "name" in err && err.name === "LuxorTimeoutError";
}

function sameStringArray(value: unknown, expected: readonly string[]): boolean {
  if (!Array.isArray(value) || value.length !== expected.length) return false;
  return expected.every((item, index) => value[index] === item);
}

function cleanStoredNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item
      .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);
    if (!text) continue;
    if (!out.includes(text)) out.push(text);
    if (out.length >= 8) break;
  }
  return out;
}

function validateCachedReport(
  raw: unknown,
  receipt: Receipt,
  profile: RuntimeProfile
): RuntimeReport | null {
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
    obj.schemaVersion !== RUNTIME_SCHEMA_VERSION ||
    obj.kind !== "boottax-runtime-report" ||
    obj.receiptId !== receipt.id
  ) {
    return null;
  }
  const pkg = obj.package;
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) return null;
  const pkgObj = pkg as Record<string, unknown>;
  if (
    pkgObj.name !== receipt.pkg ||
    pkgObj.resolvedVersion !== receipt.resolvedVersion ||
    pkgObj.ecosystem !== "npm"
  ) {
    return null;
  }
  if (
    typeof obj.measuredAt !== "string" ||
    obj.measuredAt.length > 40 ||
    !Number.isFinite(Date.parse(obj.measuredAt))
  ) {
    return null;
  }
  const expectedExperiment = buildRuntimeExperimentInfo(
    profile,
    receipt.resolvedVersion
  );
  const exp = obj.experiment;
  if (!exp || typeof exp !== "object" || Array.isArray(exp)) return null;
  const expObj = exp as Record<string, unknown>;
  if (
    expObj.packageName !== expectedExperiment.packageName ||
    expObj.resolvedVersion !== expectedExperiment.resolvedVersion ||
    expObj.strategy !== expectedExperiment.strategy ||
    expObj.entrypointBin !== expectedExperiment.entrypointBin ||
    !sameStringArray(expObj.fixedArgs, expectedExperiment.fixedArgs) ||
    expObj.requiresSandboxDirectoryArg !==
      expectedExperiment.requiresSandboxDirectoryArg ||
    expObj.guestTimeoutSec !== expectedExperiment.guestTimeoutSec ||
    expObj.hostTimeoutMs !== expectedExperiment.hostTimeoutMs ||
    expObj.mcpStartupTimeoutMs !== expectedExperiment.mcpStartupTimeoutMs ||
    expObj.mcpRequestTimeoutMs !== expectedExperiment.mcpRequestTimeoutMs ||
    expObj.mcpTotalTimeoutMs !== expectedExperiment.mcpTotalTimeoutMs ||
    expObj.maxTools !== expectedExperiment.maxTools ||
    expObj.maxPaginationRequests !== expectedExperiment.maxPaginationRequests ||
    expObj.maxSchemaDepth !== expectedExperiment.maxSchemaDepth ||
    expObj.maxMessageBytes !== expectedExperiment.maxMessageBytes
  ) {
    return null;
  }
  let filesystem;
  let network;
  let mcp;
  try {
    filesystem = sanitizeRuntimeFilesystemEvidence(obj.filesystem);
    network = sanitizeRuntimeNetworkEvidence(obj.network);
    mcp = sanitizeRuntimeMcpEvidence(obj.mcp);
  } catch {
    return null;
  }
  const context = buildRuntimeContextTax(mcp, mcp.toolsListCaptured);
  const complete =
    obj.status === "complete" &&
    mcp.status === "complete" &&
    mcp.complete &&
    context !== null &&
    context.complete &&
    filesystem.postInstallApparentBytes !== null &&
    filesystem.postStartupApparentBytes !== null;
  const status = complete ? "complete" : "partial";
  if (obj.status !== status) return null;
  const reason = complete
    ? null
    : mcp.error ??
      (!mcp.complete
        ? "incomplete-tool-discovery"
        : filesystem.postInstallApparentBytes === null ||
            filesystem.postStartupApparentBytes === null
          ? "filesystem-metrics-unavailable"
          : "partial-measurement");
  const notes = cleanStoredNotes(obj.notes);
  return {
    schemaVersion: RUNTIME_SCHEMA_VERSION,
    kind: "boottax-runtime-report",
    receiptId: receipt.id,
    package: {
      name: receipt.pkg,
      resolvedVersion: receipt.resolvedVersion,
      ecosystem: "npm",
    },
    measuredAt: obj.measuredAt,
    status,
    reason,
    experiment: expectedExperiment,
    filesystem,
    network,
    mcp,
    context,
    limitations: [...expectedExperiment.limitations],
    notes:
      notes.length > 0
        ? notes
        : [
            "Measured in a separate disposable sandbox session. The original receipt is unchanged.",
          ],
  };
}

function parseQueryReceiptId(
  params: URLSearchParams
): { ok: true; receiptId: string } | { ok: false } {
  const keys = [...params.keys()];
  if (keys.length !== 1 || keys[0] !== "receiptId") return { ok: false };
  const values = params.getAll("receiptId");
  if (values.length !== 1) return { ok: false };
  if (!isValidReceiptId(values[0])) return { ok: false };
  return { ok: true, receiptId: values[0] };
}

async function readCached(
  store: RuntimeStore,
  receipt: Receipt,
  profile: RuntimeProfile
): Promise<
  | { ok: true; report: RuntimeReport | null }
  | { ok: false }
> {
  try {
    const raw = await store.get(`${RUNTIME_RESULT_PREFIX}${receipt.id}`);
    return { ok: true, report: validateCachedReport(raw, receipt, profile) };
  } catch {
    return { ok: false };
  }
}

export async function handleRuntimeGet(
  params: URLSearchParams,
  deps: RuntimeDeps = defaultRuntimeDeps
): Promise<RuntimeOutcome> {
  const query = parseQueryReceiptId(params);
  if (!query.ok) {
    return outcome(400, {
      state: "invalid",
      message: "Query must contain only one valid receiptId.",
    });
  }
  const receiptId = query.receiptId;
  const nowMs = (deps.now ?? Date.now)();

  let receipt: Receipt | null;
  try {
    receipt = await deps.getReceiptById(receiptId);
  } catch {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Receipt storage is unavailable. Retry in a moment.",
    });
  }
  if (!receipt || receipt.id !== receiptId) {
    return outcome(404, {
      state: "invalid",
      receiptId,
      reason: "absent",
      message: "Receipt not found. Profile the package first.",
    });
  }
  const eligibility = evaluateRuntimeEligibility(receipt, nowMs, receiptId);
  if (eligibility.status === "invalid") {
    return outcome(409, {
      state: "invalid",
      receiptId,
      reason: eligibility.reason,
      message: eligibility.message,
    });
  }
  if (eligibility.status === "unsupported" || !eligibility.profile) {
    return outcome(200, {
      state: "unsupported",
      receiptId,
      reason: eligibility.reason,
      message: eligibility.message,
    });
  }
  const profile = eligibility.profile;
  let store: RuntimeStore;
  try {
    store = deps.getStore();
  } catch {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Runtime storage is unavailable. Retry in a moment.",
    });
  }
  const cached = await readCached(store, receipt, profile);
  if (!cached.ok) {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Runtime storage is unavailable. Retry in a moment.",
    });
  }
  if (cached.report) {
    return outcome(200, {
      state: cached.report.status,
      receiptId,
      package: {
        name: receipt.pkg,
        resolvedVersion: receipt.resolvedVersion,
      },
      measuredAt: cached.report.measuredAt,
      report: { ...cached.report, cached: true },
      cached: true,
    });
  }
  const experiment = buildRuntimeExperimentInfo(
    profile,
    receipt.resolvedVersion
  );
  return outcome(200, {
    state: "eligible",
    receiptId,
    package: {
      name: receipt.pkg,
      resolvedVersion: receipt.resolvedVersion,
    },
    experiment,
    limitations: experiment.limitations,
    message: "Eligible for explicit runtime measurement.",
  });
}

function isSameOriginRequest(request: Request): boolean {
  let requestOrigin: string;
  try {
    const url = new URL(request.url);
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

async function parseRuntimeBody(
  request: Request
): Promise<{ ok: true; receiptId: string } | { ok: false }> {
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
      parsedLength > RUNTIME_MAX_BODY_BYTES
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
      if (total > RUNTIME_MAX_BODY_BYTES) {
        exceeded = true;
        try {
          await reader.cancel();
        } catch {
          // Invalid body is still rejected.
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
  if (keys.length !== 1 || keys[0] !== "receiptId") return { ok: false };
  const receiptId = (parsed as Record<string, unknown>).receiptId;
  if (typeof receiptId !== "string" || !isValidReceiptId(receiptId)) {
    return { ok: false };
  }
  return { ok: true, receiptId };
}

function mapProbeFailure(
  err: RuntimeProbeError,
  receiptId: string
): RuntimeOutcome {
  if (err.code === "NOT_FOUND") {
    return outcome(409, {
      state: "unsupported",
      receiptId,
      reason: "package-not-found",
      message:
        "The exact measured package version was not found in the registry for runtime measurement.",
    });
  }
  if (err.code === "INSTALL_FAILED" || err.code === "GUEST_ERROR") {
    return outcome(502, {
      state: "error",
      receiptId,
      reason:
        err.code === "INSTALL_FAILED" ? "install-failed" : "guest-error",
      message:
        "The runtime experiment could not complete inside the disposable sandbox. The original receipt is unchanged.",
    });
  }
  return outcome(502, {
    state: "invalid",
    receiptId,
    reason: err.code === "MISSING_OUTPUT" ? "missing-output" : "invalid-output",
    message:
      "Runtime experiment output could not be validated. The original receipt is unchanged.",
  });
}

async function runRuntimeMeasurement(
  receiptId: string,
  clientIp: string,
  deps: RuntimeDeps
): Promise<RuntimeOutcome> {
  const nowFn = deps.now ?? Date.now;
  const nowMs = nowFn();
  if (!Number.isFinite(nowMs)) {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Runtime measurement clock is unavailable.",
    });
  }

  let receipt: Receipt | null;
  try {
    receipt = await deps.getReceiptById(receiptId);
  } catch {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Receipt storage is unavailable. Retry in a moment.",
    });
  }
  if (!receipt || receipt.id !== receiptId) {
    return outcome(404, {
      state: "invalid",
      receiptId,
      reason: "absent",
      message: "Receipt not found. Profile the package first.",
    });
  }
  const eligibility = evaluateRuntimeEligibility(receipt, nowMs, receiptId);
  if (eligibility.status === "invalid") {
    return outcome(409, {
      state: "invalid",
      receiptId,
      reason: eligibility.reason,
      message: eligibility.message,
    });
  }
  if (eligibility.status === "unsupported" || !eligibility.profile) {
    return outcome(409, {
      state: "unsupported",
      receiptId,
      reason: eligibility.reason,
      message: eligibility.message,
    });
  }
  const profile = eligibility.profile;
  const exactSpec = `${receipt.pkg}@${receipt.resolvedVersion}`;
  const reconstructed = validatePackageSpec(exactSpec, "npm");
  if (
    !reconstructed.ok ||
    reconstructed.pkg !== receipt.pkg ||
    reconstructed.version !== receipt.resolvedVersion ||
    reconstructed.installSpec !== exactSpec
  ) {
    return outcome(409, {
      state: "unsupported",
      receiptId,
      reason: "invalid-version",
      message: "Package version cannot be reconstructed safely.",
    });
  }

  let store: RuntimeStore;
  try {
    store = deps.getStore();
  } catch {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Runtime storage is unavailable. Retry in a moment.",
    });
  }
  const preLock = await readCached(store, receipt, profile);
  if (!preLock.ok) {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Runtime storage is unavailable. Retry in a moment.",
    });
  }
  if (preLock.report) {
    return outcome(200, {
      state: preLock.report.status,
      receiptId,
      package: { name: receipt.pkg, resolvedVersion: receipt.resolvedVersion },
      measuredAt: preLock.report.measuredAt,
      report: { ...preLock.report, cached: true },
      cached: true,
    });
  }

  const lockKey = `${RUNTIME_LOCK_PREFIX}${receiptId}`;
  const token = deps.randomToken ? deps.randomToken() : randomUUID();
  let lockResult: "OK" | null;
  try {
    lockResult = await store.set(lockKey, token, {
      nx: true,
      ex: RUNTIME_LOCK_TTL_SECONDS,
    });
  } catch {
    return outcome(503, {
      state: "unavailable",
      receiptId,
      message: "Runtime storage is unavailable. Retry in a moment.",
    });
  }
  if (lockResult !== "OK") {
    const raced = await readCached(store, receipt, profile);
    if (!raced.ok) {
      return outcome(503, {
        state: "unavailable",
        receiptId,
        message: "Runtime storage is unavailable. Retry in a moment.",
      });
    }
    if (raced.report) {
      return outcome(200, {
        state: raced.report.status,
        receiptId,
        package: { name: receipt.pkg, resolvedVersion: receipt.resolvedVersion },
        measuredAt: raced.report.measuredAt,
        report: { ...raced.report, cached: true },
        cached: true,
      });
    }
    return outcome(
      202,
      {
        state: "measuring",
        receiptId,
        retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS,
        message:
          "A runtime measurement for this receipt is already in progress. Retry shortly.",
      },
      { "Retry-After": String(BUSY_RETRY_AFTER_SECONDS) }
    );
  }

  try {
    const postLock = await readCached(store, receipt, profile);
    if (!postLock.ok) {
      return outcome(503, {
        state: "unavailable",
        receiptId,
        message: "Runtime storage is unavailable. Retry in a moment.",
      });
    }
    if (postLock.report) {
      return outcome(200, {
        state: postLock.report.status,
        receiptId,
        package: { name: receipt.pkg, resolvedVersion: receipt.resolvedVersion },
        measuredAt: postLock.report.measuredAt,
        report: { ...postLock.report, cached: true },
        cached: true,
      });
    }

    let rateLimit: RateLimitCheck;
    try {
      rateLimit = await deps.checkRateLimit(clientIp);
    } catch {
      return outcome(503, {
        state: "unavailable",
        receiptId,
        reason: "rate-limiter-unavailable",
        message: "Rate limiter is unavailable. Retry in a moment.",
      });
    }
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
        receiptId,
        reason: "rate-limiter-unavailable",
        message: "Rate limiter is unavailable. Retry in a moment.",
      });
    }
    if (!rateLimit.allowed) {
      const retryAfter = Math.max(1, Math.ceil(rateLimit.retryAfterSeconds));
      return outcome(
        429,
        {
          state: "unavailable",
          receiptId,
          reason: "rate-limited",
          retryAfterSeconds: retryAfter,
          message: `Runtime measurement limit reached. Retry in ${retryAfter}s.`,
        },
        { "Retry-After": String(retryAfter) }
      );
    }

    let script: string;
    try {
      script = buildRuntimeProbeScript(exactSpec, profile);
    } catch {
      return outcome(503, {
        state: "unavailable",
        receiptId,
        message: "Runtime probe could not be prepared safely.",
      });
    }

    let execResult: SandboxExecResult;
    try {
      execResult = await deps.runScript({
        script,
        guestTimeoutSec: RUNTIME_GUEST_TIMEOUT_SEC,
        hostTimeoutMs: RUNTIME_HOST_TIMEOUT_MS,
        bootTimeoutMs: RUNTIME_BOOT_TIMEOUT_MS,
        namePrefix: "bt-runtime",
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        return outcome(504, {
          state: "timeout",
          receiptId,
          message:
            "Runtime experiment exceeded its independent budget; no measurement claim is made.",
        });
      }
      return outcome(503, {
        state: "unavailable",
        receiptId,
        message:
          "Runtime sandbox is unavailable; the original receipt is unchanged.",
      });
    }

    if (execResult.exitCode !== 0) {
      if (execResult.exitCode === 124 || execResult.exitCode === 137) {
        return outcome(504, {
          state: "timeout",
          receiptId,
          message:
            "Runtime experiment exceeded its guest ceiling; no measurement claim is made.",
        });
      }
      try {
        parseRuntimeGuestOutput(
          execResult.stdout,
          execResult.stderr,
          receipt.resolvedVersion
        );
        // Non-zero exit with a payload is still not a clean measurement.
        return outcome(502, {
          state: "error",
          receiptId,
          reason: "probe-exit",
          message:
            "Runtime probe exited with a non-zero status; no measurement claim is made.",
        });
      } catch (err) {
        if (err instanceof RuntimeProbeError) {
          return mapProbeFailure(err, receiptId);
        }
        return outcome(502, {
          state: "invalid",
          receiptId,
          reason: "invalid-output",
          message: "Runtime probe output could not be validated.",
        });
      }
    }

    let findings;
    try {
      findings = parseRuntimeGuestOutput(
        execResult.stdout,
        execResult.stderr,
        receipt.resolvedVersion
      );
    } catch (err) {
      if (err instanceof RuntimeProbeError) {
        return mapProbeFailure(err, receiptId);
      }
      return outcome(502, {
        state: "invalid",
        receiptId,
        reason: "invalid-output",
        message: "Runtime probe output could not be validated.",
      });
    }

    const measuredAtMs = nowFn();
    if (!Number.isFinite(measuredAtMs)) {
      return outcome(503, {
        state: "unavailable",
        receiptId,
        message: "Runtime measurement clock is invalid.",
      });
    }
    const experiment = buildRuntimeExperimentInfo(
      profile,
      receipt.resolvedVersion
    );
    const report: RuntimeReport = {
      schemaVersion: RUNTIME_SCHEMA_VERSION,
      kind: "boottax-runtime-report",
      receiptId: receipt.id,
      package: {
        name: receipt.pkg,
        resolvedVersion: receipt.resolvedVersion,
        ecosystem: "npm",
      },
      measuredAt: new Date(measuredAtMs).toISOString(),
      status: findings.status,
      reason: findings.reason,
      experiment,
      filesystem: findings.filesystem,
      network: findings.network,
      mcp: findings.mcp,
      context: findings.context,
      limitations: [...experiment.limitations],
      notes: [
        "Measured in a separate disposable sandbox session. The original install receipt is unchanged.",
        "Only MCP initialize, notifications/initialized and bounded tools/list requests were sent; tools/call was never invoked.",
      ],
    };

    const createdMs = Date.parse(receipt.createdAt);
    const remainingMs =
      createdMs + RUNTIME_BASELINE_MAX_AGE_MS - measuredAtMs;
    const ttlSeconds = Math.min(
      RUNTIME_CACHE_TTL_SECONDS,
      Math.floor(remainingMs / 1000)
    );
    if (ttlSeconds > 0) {
      try {
        await store.set(
          `${RUNTIME_RESULT_PREFIX}${receipt.id}`,
          JSON.stringify(report),
          { ex: ttlSeconds }
        );
      } catch {
        return outcome(503, {
          state: "unavailable",
          receiptId,
          message:
            "Runtime measurement could not be stored; no cached claim is made.",
        });
      }
    }
    return outcome(200, {
      state: report.status,
      receiptId: receipt.id,
      package: {
        name: receipt.pkg,
        resolvedVersion: receipt.resolvedVersion,
      },
      measuredAt: report.measuredAt,
      report,
      cached: false,
    });
  } finally {
    try {
      await store.eval(RELEASE_LOCK_LUA, [lockKey], [token]);
    } catch {
      // Lock TTL guarantees release even if the Lua delete call fails.
    }
  }
}

export async function handleRuntimePost(
  request: Request,
  deps: RuntimeDeps = defaultRuntimeDeps
): Promise<RuntimeOutcome> {
  if (!isSameOriginRequest(request)) {
    return outcome(400, {
      state: "invalid",
      message: "A same-origin browser request is required.",
    });
  }
  const parsedBody = await parseRuntimeBody(request);
  if (!parsedBody.ok) {
    return outcome(400, {
      state: "invalid",
      message: "Body must be JSON containing only a valid receiptId.",
    });
  }
  const clientIp = extractClientIp(request.headers);
  return runRuntimeMeasurement(parsedBody.receiptId, clientIp, deps);
}
