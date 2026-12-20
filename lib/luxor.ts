// lib/luxor.ts
//
// Fix 1: every Luxor microVM session this module owns is terminated inside an
// explicit try/finally that awaits session.close(). Termination is always an
// awaited call in a finally block, never a scope-based or local-only teardown.
//
// Two failure modes the naive version gets wrong are handled explicitly:
//   1. A create() that is abandoned by the host-side boot ceiling can still
//      resolve later with a live, billing VM. `createSession()` terminates that
//      late session, and closes the handle carried by `WaitReadyFailedError` /
//      `TemplateRuntimeFailedError` when the service admitted a sandbox that
//      never became ready.
//   2. A boot timeout says nothing about package weight, so it never surfaces
//      as `LuxorTimeoutError` (the install-timeout class the profiler maps to a
//      TIMED_OUT_HEAVY fallback). It surfaces as `LuxorBootTimeoutError`.
//
// Nothing this module throws, logs, or prints carries guest output, SDK
// payloads, or credentials: the route echoes `err.message` straight into API
// responses, and every failure is reduced to a fixed, classified message.
import { randomUUID } from "node:crypto";
import {
  CapacityUnavailableError,
  CommandTimeoutError,
  InvalidAuthTokenError,
  LuxorSandbox,
  MissingAuthTokenError,
  QuotaExceededError,
  RateLimitedError,
  SessionTerminatedError,
  TemplateRuntimeFailedError,
  UnauthorizedError,
  WaitReadyFailedError,
  type CreateOptions,
  type ExecResult,
  type Session,
} from "@luxorai/sandbox";

/** Base class for every error this module raises. Messages are API-safe. */
export class LuxorError extends Error {}

export class LuxorTimeoutError extends LuxorError {
  readonly elapsedMs: number;
  constructor(message: string, elapsedMs: number) {
    super(message);
    this.name = "LuxorTimeoutError";
    this.elapsedMs = elapsedMs;
  }
}

/**
 * The VM never reached RUNNING inside the boot budget. Deliberately NOT a
 * `LuxorTimeoutError`: a slow boot is infrastructure latency, not evidence that
 * the requested package is heavy.
 */
export class LuxorBootTimeoutError extends LuxorError {
  readonly elapsedMs: number;
  constructor(message: string, elapsedMs: number) {
    super(message);
    this.name = "LuxorBootTimeoutError";
    this.elapsedMs = elapsedMs;
  }
}

export class LuxorConfigError extends LuxorError {
  constructor(message: string) {
    super(message);
    this.name = "LuxorConfigError";
  }
}

/**
 * Sanitized wrapper for SDK/service failures. The message is fixed text and
 * `cause` is deliberately not populated, so no SDK payload (which can carry
 * endpoint URLs or credentials) can reach a log or an API response.
 */
export class LuxorSandboxError extends LuxorError {
  readonly stage: "create" | "exec";
  constructor(message: string, stage: "create" | "exec") {
    super(message);
    this.name = "LuxorSandboxError";
    this.stage = stage;
  }
}

/**
 * Sandbox provisioning (create/boot) could not produce a usable VM. The route
 * answers this with a retryable 503 and never stamps a receipt from it.
 */
export class LuxorProvisionError extends LuxorSandboxError {
  constructor(message: string) {
    super(message, "create");
    this.name = "LuxorProvisionError";
  }
}

export interface SandboxExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  sandboxBootMs: number;
  execMs: number;
}

export interface RunProbeOptions {
  /** Shell script transferred via base64 into /tmp/boottax-probe.sh. */
  script: string;
  /** GNU timeout inside guest VM in seconds (default 10). */
  guestTimeoutSec?: number;
  /** Host-side ceiling for the exec RPC in milliseconds (default 12_000). */
  hostTimeoutMs?: number;
  /** Budget for the VM to reach RUNNING in milliseconds (default 15_000). */
  bootTimeoutMs?: number;
  /** Human-readable session name prefix. */
  namePrefix?: string;
  /** Optional hook fired once VM reaches RUNNING state. */
  onVmReady?: (bootMs: number) => void;
  /** Optional client abort signal to cancel boot or execution early. */
  signal?: AbortSignal;
  /** Optional hook receiving a cleanup promise when create() is abandoned. */
  onAbandon?: (cleanup: Promise<void>) => void;
}

const DEFAULT_GUEST_TIMEOUT_SEC = 10;
const DEFAULT_HOST_TIMEOUT_MS = 12_000;
const DEFAULT_BOOT_TIMEOUT_MS = 15_000;
/**
 * Grace beyond an SDK-enforced budget (create's waitTimeoutMs, exec's
 * timeoutMs) before the host stops waiting. 1s absorbs SDK teardown latency
 * while keeping a boot+exec run inside Vercel's 60s maxDuration.
 */
const HOST_GRACE_MS = 1_000;
/** Server-side lifetime backstop: an orphaned VM still dies within 60s. */
const SESSION_MAX_DURATION_MS = 60_000;

let cachedClient: { token: string; client: LuxorSandbox } | null = null;

function resolveLuxorToken(): string {
  const token = (
    process.env.LUXOR_API_KEY ||
    process.env.LUXOR_AUTH_TOKEN ||
    process.env.TENKI_API_KEY ||
    process.env.TENKI_AUTH_TOKEN ||
    ""
  ).trim();

  if (!token) {
    throw new LuxorConfigError(
      "Missing LUXOR_API_KEY. Set LUXOR_API_KEY=lx_... in .env.local or Vercel Environment Variables."
    );
  }
  if (!token.startsWith("lx_") && !token.startsWith("tk_")) {
    throw new LuxorConfigError(
      "Invalid LUXOR_API_KEY format. Luxor Sandbox keys must start with 'lx_' or 'tk_'."
    );
  }
  return token;
}

function getLuxorClient(): LuxorSandbox {
  const authToken = resolveLuxorToken();
  if (cachedClient?.token === authToken) return cachedClient.client;
  const client = new LuxorSandbox({ authToken, warningHandler: null });
  cachedClient = { token: authToken, client };
  return client;
}

function positiveInt(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.floor(value);
}

/**
 * `onTimeout` runs synchronously when the ceiling fires, before the rejection
 * propagates, so callers can latch state (e.g. "this create is abandoned")
 * before any late settlement of `promise` is observed.
 */
async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  onTimeout?: () => void,
  signal?: AbortSignal,
  onAbortError?: () => Error
): Promise<T> {
  const started = Date.now();
  if (signal?.aborted) {
    onTimeout?.();
    throw onAbortError
      ? onAbortError()
      : new LuxorSandboxError(`${label} aborted.`, "create");
  }
  // Executor form, not Promise.withResolvers: the repo pins lib es2022, which
  // has no withResolvers typings. The cancel closure keeps the timer handle out
  // of this scope's type surface, so it clears cleanly under lib.dom or node.
  let cancel = () => {};
  const timeoutPromise = new Promise<never>((_, reject) => {
    const handleAbort = () => {
      clearTimeout(timer);
      onTimeout?.();
      reject(
        onAbortError
          ? onAbortError()
          : new LuxorSandboxError(`${label} aborted.`, "create")
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", handleAbort);
      onTimeout?.();
      reject(
        new LuxorTimeoutError(
          `${label} exceeded ${timeoutMs}ms host ceiling.`,
          Date.now() - started
        )
      );
    }, timeoutMs);
    signal?.addEventListener("abort", handleAbort, { once: true });
    cancel = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", handleAbort);
    };
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    cancel();
  }
}

/** Handle carried by create() failures where the sandbox was already admitted. */
function admittedSession(err: unknown): Session | null {
  if (
    err instanceof WaitReadyFailedError ||
    err instanceof TemplateRuntimeFailedError
  ) {
    return err.session ?? null;
  }
  return null;
}

/**
 * Closes a session this module still owns outside the main runner's finally
 * (a late create, or a handle carried by a failed create). `close()` is
 * idempotent, so a session already terminated by the main finally is a no-op.
 */
async function closeQuietly(session: Session): Promise<void> {
  try {
    await session.close();
  } catch {
    // Nothing observable to report and no raw error to log: the server-side
    // maxDurationMs backstop still reaps the VM.
  }
}

function toCreateError(err: unknown, elapsedMs: number): LuxorError {
  if (err instanceof LuxorConfigError) return err;
  if (err instanceof LuxorBootTimeoutError) return err;
  if (err instanceof LuxorSandboxError) return err;
  if (err instanceof LuxorTimeoutError || err instanceof WaitReadyFailedError) {
    return new LuxorBootTimeoutError(
      "Clean-room sandbox timed out before starting.",
      elapsedMs
    );
  }
  if (
    err instanceof UnauthorizedError ||
    err instanceof InvalidAuthTokenError ||
    err instanceof MissingAuthTokenError
  ) {
    return new LuxorConfigError(
      "Luxor rejected the sandbox API key. Check LUXOR_API_KEY in .env.local or Vercel Environment Variables."
    );
  }
  if (
    err instanceof QuotaExceededError ||
    err instanceof CapacityUnavailableError
  ) {
    return new LuxorProvisionError(
      "Luxor sandbox quota or capacity is exhausted. Retry shortly."
    );
  }
  if (err instanceof RateLimitedError) {
    return new LuxorProvisionError(
      "Luxor sandbox API rate limited the request. Retry shortly."
    );
  }
  return new LuxorProvisionError("Luxor sandbox failed to start.");
}

function toExecError(err: unknown, elapsedMs: number): LuxorError {
  if (err instanceof LuxorSandboxError) return err;
  if (err instanceof LuxorTimeoutError || err instanceof CommandTimeoutError) {
    return new LuxorTimeoutError(
      "Clean-room probe exceeded the sandbox execution ceiling.",
      elapsedMs
    );
  }
  if (err instanceof SessionTerminatedError) {
    return new LuxorSandboxError(
      "Luxor sandbox terminated while the clean-room probe was running.",
      "exec"
    );
  }
  return new LuxorSandboxError(
    "Luxor sandbox probe execution failed.",
    "exec"
  );
}

interface CreatedSession {
  session: Session;
  bootMs: number;
}

/**
 * Creates a RUNNING session without ever orphaning one: a create abandoned by
 * the host ceiling is terminated the moment it resolves, and a create that
 * rejects with an admitted-but-not-ready handle is terminated immediately.
 */
async function createSession(
  client: LuxorSandbox,
  createOptions: CreateOptions,
  bootTimeoutMs: number,
  bootStart: number,
  signal?: AbortSignal,
  onAbandon?: (cleanup: Promise<void>) => void
): Promise<CreatedSession> {
  if (signal?.aborted) {
    throw new LuxorSandboxError(
      "Clean-room probe aborted before sandbox creation.",
      "create"
    );
  }
  let abandoned = false;
  let abandonReported = false;
  const pending = client.create({
    ...createOptions,
    waitReady: true,
    waitTimeoutMs: bootTimeoutMs,
  });

  const guarded: Promise<Session | null> = pending.then(
    async (session) => {
      if (!abandoned) return session;
      // Late arrival after the boot ceiling or abort: the VM is up and billing.
      await closeQuietly(session);
      return null;
    },
    async (err) => {
      // A failed create can still carry an admitted, billing sandbox.
      const admitted = admittedSession(err);
      if (admitted) await closeQuietly(admitted);
      if (abandoned) return null;
      throw err;
    }
  );

  const reportAbandon = () => {
    abandoned = true;
    if (!abandonReported) {
      abandonReported = true;
      onAbandon?.(guarded.then(() => undefined, () => undefined));
    }
  };

  let session: Session | null;
  try {
    session = await raceWithTimeout(
      guarded,
      bootTimeoutMs + HOST_GRACE_MS,
      "Luxor sandbox.create()",
      reportAbandon,
      signal,
      () =>
        new LuxorSandboxError(
          "Clean-room probe aborted before sandbox creation.",
          "create"
        )
    );
  } catch (err) {
    reportAbandon();
    throw toCreateError(err, Date.now() - bootStart);
  }

  if (!session) {
    throw new LuxorBootTimeoutError(
      "Clean-room sandbox timed out before starting.",
      Date.now() - bootStart
    );
  }

  return { session, bootMs: Date.now() - bootStart };
}

async function execProbe(
  session: Session,
  command: string,
  hostTimeoutMs: number,
  signal?: AbortSignal
): Promise<ExecResult> {
  const started = Date.now();
  try {
    // @luxorai/sandbox 1.12.x accepts either a full argv array or command +
    // options.args; passing both throws, so the argv array is used alone and
    // the guest-agent enforces the same budget the host race backstops.
    return await raceWithTimeout(
      session.exec(["bash", "-lc", command], { timeoutMs: hostTimeoutMs }),
      hostTimeoutMs + HOST_GRACE_MS,
      "Luxor probe execution",
      undefined,
      signal,
      () =>
        new LuxorSandboxError("Clean-room probe aborted by client.", "exec")
    );
  } catch (err) {
    throw toExecError(err, Date.now() - started);
  }
}

/**
 * Boots a fresh isolated Luxor Linux microVM, transfers `script` via base64,
 * runs it under GNU `timeout` AND a host-side ceiling, and unconditionally
 * terminates the VM in `finally` via `await session.close()`.
 */
export async function runScriptInLuxorSandbox(
  options: RunProbeOptions
): Promise<SandboxExecResult> {
  if (typeof options.script !== "string" || options.script.trim() === "") {
    throw new LuxorConfigError("Probe script must be a non-empty string.");
  }

  const guestTimeoutSec = positiveInt(
    options.guestTimeoutSec,
    DEFAULT_GUEST_TIMEOUT_SEC
  );
  const hostTimeoutMs = positiveInt(
    options.hostTimeoutMs,
    DEFAULT_HOST_TIMEOUT_MS
  );
  const bootTimeoutMs = positiveInt(
    options.bootTimeoutMs,
    DEFAULT_BOOT_TIMEOUT_MS
  );
  const namePrefix =
    (options.namePrefix ?? "boottax")
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .slice(0, 24) || "boottax";
  const snapshotId = process.env.LUXOR_SNAPSHOT_ID?.trim() || undefined;

  if (options.signal?.aborted) {
    throw new LuxorSandboxError(
      "Clean-room probe aborted before sandbox creation.",
      "create"
    );
  }

  const client = getLuxorClient();
  const bootStart = Date.now();

  const { session, bootMs } = await createSession(
    client,
    {
      name: `${namePrefix}-${randomUUID().slice(0, 8)}`,
      cpuCores: 2,
      memoryMb: 4096,
      allowInbound: false,
      allowOutbound: true,
      maxDurationMs: SESSION_MAX_DURATION_MS,
      ...(snapshotId ? { snapshotId } : {}),
    },
    bootTimeoutMs,
    bootStart,
    options.signal,
    options.onAbandon
  );

  const sandboxBootMs = bootMs;
  const execStart = Date.now();
  // The probe result is captured rather than returned inside the try, so the
  // finally block holds nothing but the awaited termination. A close failure
  // then propagates on its own, sanitized, without being logged raw and
  // without an SDK payload attached; a successful close returns the result
  // unchanged, and a probe that already failed keeps its own error.
  let probeResult: SandboxExecResult | undefined;
  let tryFailed = false;
  try {
    // Inside the try: a throwing onVmReady callback must still tear the VM down.
    options.onVmReady?.(sandboxBootMs);

    const b64 = Buffer.from(options.script, "utf8").toString("base64");
    const wrappedCommand = [
      "set -o pipefail",
      `printf '%s' '${b64}' | base64 -d > /tmp/boottax-probe.sh`,
      "chmod +x /tmp/boottax-probe.sh",
      `timeout -k 2 ${guestTimeoutSec} bash /tmp/boottax-probe.sh`,
    ].join(" && ");

    const rawResult = await execProbe(
      session,
      wrappedCommand,
      hostTimeoutMs,
      options.signal
    );

    const execMs = Date.now() - execStart;
    const exitCode =
      typeof rawResult.exitCode === "number" ? rawResult.exitCode : -1;
    // SDK exports `stdoutText`/`stderrText`, which trim; decode raw bytes here
    // so sentinel lines and trailing newlines survive verbatim.
    const stdout = new TextDecoder().decode(rawResult.stdout ?? new Uint8Array());
    const stderr = new TextDecoder().decode(rawResult.stderr ?? new Uint8Array());

    // Guest-agent spent the exec budget (resolves with TIMED_OUT).
    if (rawResult.status === "TIMED_OUT") {
      throw new LuxorTimeoutError(
        `Clean-room probe timed out after ${hostTimeoutMs}ms.`,
        execMs
      );
    }

    // GNU timeout exits 124 on SIGTERM timeout or 137 on SIGKILL (-k 2).
    if (exitCode === 124 || exitCode === 137) {
      throw new LuxorTimeoutError(
        `Guest probe exceeded ${guestTimeoutSec}s GNU timeout (exit ${exitCode}).`,
        execMs
      );
    }

    probeResult = { exitCode, stdout, stderr, sandboxBootMs, execMs };
  } catch (err) {
    tryFailed = true;
    throw err;
  } finally {
    try {
      await session.close();
    } catch {
      if (!tryFailed) {
        throw new LuxorSandboxError(
          "Luxor sandbox could not be terminated after the clean-room probe.",
          "exec"
        );
      }
    }
  }

  return probeResult;
}

export interface PreflightProbeReport {
  ok: boolean;
  sandboxBootMs: number;
  execMs: number;
  kernel: string;
  user: string;
  binaries: Record<string, string | null>;
}

/**
 * One-shot binary availability check used by `scripts/preflight-luxor.ts`
 * before writing or deploying probes.
 */
export async function runPreflightBinaryProbe(): Promise<PreflightProbeReport> {
  const probeScript = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'printf "KERNEL=%s\\n" "$(uname -srm)"',
    'printf "USER=%s\\n" "$(whoami)"',
    'for bin in node npm python3 uv du timeout base64 strace tcpdump; do',
    '  if command -v "$bin" >/dev/null 2>&1; then',
    '    ver="$("$bin" --version 2>&1 | head -n 1 | tr -d "\\r" || true)"',
    '    printf "BIN:%s=%s\\n" "$bin" "${ver:-present}"',
    "  else",
    '    printf "BIN:%s=MISSING\\n" "$bin"',
    "  fi",
    "done",
  ].join("\n");

  const res = await runScriptInLuxorSandbox({
    script: probeScript,
    guestTimeoutSec: DEFAULT_GUEST_TIMEOUT_SEC,
    hostTimeoutMs: 15_000,
    namePrefix: "boottax-preflight",
  });

  let kernel = "unknown";
  let user = "unknown";
  const binaries: Record<string, string | null> = {};

  for (const line of res.stdout.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("KERNEL=")) {
      kernel = trimmed.slice("KERNEL=".length);
    } else if (trimmed.startsWith("USER=")) {
      user = trimmed.slice("USER=".length);
    } else if (trimmed.startsWith("BIN:")) {
      const rest = trimmed.slice("BIN:".length);
      const eq = rest.indexOf("=");
      if (eq > 0) {
        const name = rest.slice(0, eq);
        const val = rest.slice(eq + 1);
        binaries[name] = val === "MISSING" ? null : val;
      }
    }
  }

  const requiredPresent = Boolean(
    binaries.node &&
      binaries.npm &&
      binaries.du &&
      binaries.timeout &&
      binaries.base64
  );

  return {
    ok: res.exitCode === 0 && requiredPresent,
    sandboxBootMs: res.sandboxBootMs,
    execMs: res.execMs,
    kernel,
    user,
    binaries,
  };
}
