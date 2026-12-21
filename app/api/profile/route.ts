// app/api/profile/route.ts
import { after, NextRequest, NextResponse } from "next/server";
import { toolReview } from "@/lib/package-actions";
import { computeVerdict } from "@/lib/format";
import {
  LuxorBootTimeoutError,
  LuxorConfigError,
  LuxorSandboxError,
  LuxorTimeoutError,
  runScriptInLuxorSandbox,
} from "@/lib/luxor";
import {
  buildTimedOutHeavyReceipt,
  fetchAbbreviatedPackument,
  generateReceiptId,
  type ResolvedNpmMetadata,
} from "@/lib/npm-registry";
import {
  buildNpmProbeScript,
  buildPypiProbeScript,
  parseProbeOutput,
  ProbeExecutionError,
  ProbeNotFoundError,
} from "@/lib/probes";
import {
  acquireInflightLock,
  checkInflightWaitRateLimit,
  checkUncachedRateLimit,
  extractClientIp,
  getCachedReceipt,
  isAuthorizedAgentRequest,
  releaseInflightLock,
  saveReceipt,
  waitForInflightReceipt,
  type RateLimitCheck,
  type SingleflightLock,
} from "@/lib/redis";
import type {
  Ecosystem,
  ProfileErrorCode,
  ProfileJsonResponse,
  Receipt,
  SseProgressEvent,
  SseStage,
} from "@/lib/types";
import { validatePackageSpec, type ValidatedSpec } from "@/lib/validate";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

type EmitFn = (
  stage: SseStage,
  message: string,
  extra?: Pick<SseProgressEvent, "receipt" | "error">
) => void;

interface PipelineOutcome {
  httpStatus: number;
  body: ProfileJsonResponse;
  headers?: Record<string, string>;
}

// Published messages are deliberately generic: raw SDK / registry / probe text is
// logged server-side only and never echoed to clients.
const GENERIC_PIPELINE_ERROR =
  "Profiling failed unexpectedly. Please retry in a moment.";
const GENERIC_SANDBOX_ERROR =
  "Clean-room sandbox is temporarily unavailable. Please retry in a moment.";
const GENERIC_INSTALL_ERROR =
  "Clean-room install failed before measurements completed.";
const INSTALL_FAILED_MESSAGE =
  "Package failed to install in the Linux clean-room sandbox (unsupported platform, missing native dependency, or installer failure).";
const GENERIC_STORAGE_ERROR =
  "Receipt could not be sealed because storage is unavailable. Please retry.";

const SSE_HEADERS: Record<string, string> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  // Flush chunks immediately through Vercel Fluid Compute / reverse proxies.
  "X-Accel-Buffering": "no",
};

/**
 * Re-validates a registry-resolved pin through the same allowlist before it can
 * reach the probe script. Falls back to the already-validated spec when the
 * registry answer does not round-trip (e.g. build metadata in the version).
 */
function pinInstallSpec(
  validated: ValidatedSpec,
  meta: ResolvedNpmMetadata | null
): string {
  if (!meta) return validated.installSpec;

  const candidate = `${validated.pkg}@${meta.resolvedVersion}`;
  const revalidated = validatePackageSpec(candidate, validated.ecosystem);
  if (
    revalidated.ok &&
    revalidated.pkg === validated.pkg &&
    revalidated.version === meta.resolvedVersion.toLowerCase()
  ) {
    return revalidated.installSpec;
  }
  return validated.installSpec;
}

/**
 * Reads the 24h cache and refuses entries that do not belong to the requested
 * key, so a stale or mis-keyed record can never be served as a receipt.
 * Storage failures propagate so an outage is never served as a cache miss
 * (which would boot a VM and bill compute for an already-sealed receipt).
 */
async function readVerifiedCache(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): Promise<Receipt | null> {
  const cached = await getCachedReceipt(ecosystem, pkg, version);
  if (!cached) return null;
  if (cached.ecosystem !== ecosystem || cached.pkg !== pkg) return null;
  return cached;
}

async function runProfilePipeline(
  rawPkg: string,
  rawEcosystem: string,
  reqHeaders: Headers,
  emit: EmitFn,
  signal?: AbortSignal
): Promise<PipelineOutcome> {
  const startedAt = Date.now();
  emit("validating", "Validating package specifier...");

  // Allowlist gate: nothing below this line may touch Redis, the registry, or a VM
  // until the specifier is proven safe.
  const validated = validatePackageSpec(rawPkg, rawEcosystem);
  if (!validated.ok) {
    emit("error", validated.error, {
      error: { code: "INVALID_PACKAGE", message: validated.error },
    });
    return {
      httpStatus: 400,
      body: {
        ok: false,
        error: { code: "INVALID_PACKAGE", message: validated.error },
      },
    };
  }

  if (validated.ecosystem === "pypi" && process.env.ENABLE_PYPI_V2 !== "true") {
    const msg =
      "PyPI profiling is not enabled on this instance. Use ecosystem=npm.";
    emit("error", msg, {
      error: { code: "UNSUPPORTED_ECOSYSTEM", message: msg },
    });
    return {
      httpStatus: 400,
      body: {
        ok: false,
        error: { code: "UNSUPPORTED_ECOSYSTEM", message: msg },
      },
    };
  }

  // Fast npm abbreviated packument pre-check: resolves the exact version & rejects
  // 404 typos without booting a VM.
  let npmMeta: ResolvedNpmMetadata | null = null;
  let cacheVersion = validated.version;
  const requestedLatest = validated.version === "latest";

  if (validated.ecosystem === "npm") {
    const lookup = await fetchAbbreviatedPackument(
      validated.pkg,
      validated.version
    );
    if (!lookup.exists && lookup.reason === "NOT_FOUND") {
      const msg = `Package "${validated.requestedSpec}" was not found on npm.`;
      emit("error", msg, { error: { code: "NOT_FOUND", message: msg } });
      return {
        httpStatus: 404,
        body: { ok: false, error: { code: "NOT_FOUND", message: msg } },
      };
    }
    if (lookup.exists) {
      npmMeta = lookup;
      cacheVersion = lookup.resolvedVersion;
    }
  }

  // Install exactly the registry-resolved version (pinned after the allowlist)
  // instead of whatever a mutable dist-tag points at inside the VM.
  const installSpec = pinInstallSpec(validated, npmMeta);

  // 1. Check 24h Redis cache (zero Luxor cost, zero rate-limit penalty)
  let cached: Receipt | null;
  try {
    cached = await readVerifiedCache(
      validated.ecosystem,
      validated.pkg,
      cacheVersion
    );
  } catch {
    emit("error", GENERIC_STORAGE_ERROR, {
      error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
    });
    return {
      httpStatus: 503,
      body: {
        ok: false,
        error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
      },
    };
  }
  if (cached) {
    const hit: Receipt = { ...cached, cached: true };
    emit(
      "cache_hit",
      `Served cached receipt for ${hit.pkg}@${hit.resolvedVersion}.`
    );
    emit(
      hit.status === "TIMED_OUT_HEAVY" ? "fallback" : "complete",
      "Receipt ready (cached).",
      { receipt: hit }
    );
    return { httpStatus: 200, body: { ok: true, receipt: hit } };
  }

  const isAgentBypass = isAuthorizedAgentRequest(reqHeaders);
  const clientIp = extractClientIp(reqHeaders);

  // 2. Distributed singleflight lock (SET NX EX 30) to prevent duplicate VM boots
  let lock: SingleflightLock;
  try {
    lock = await acquireInflightLock(
      validated.ecosystem,
      validated.pkg,
      cacheVersion
    );
  } catch {
    emit("error", GENERIC_STORAGE_ERROR, {
      error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
    });
    return {
      httpStatus: 503,
      body: {
        ok: false,
        error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
      },
    };
  }

  if (!lock.acquired) {
    emit(
      "waiting_inflight",
      `Another clean-room run is already profiling ${validated.pkg}. Waiting for result...`
    );

    // Waiters poll Redis for up to 18s, so bound them separately from VM runs.
    if (!isAgentBypass) {
      let waitLimit;
      try {
        waitLimit = await checkInflightWaitRateLimit(clientIp);
      } catch {
        emit("error", GENERIC_STORAGE_ERROR, {
          error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
        });
        return {
          httpStatus: 503,
          body: {
            ok: false,
            error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
          },
        };
      }
      if (!waitLimit.allowed) {
        const msg = `Too many concurrent profiling waits. Retry in ${waitLimit.retryAfterSeconds}s.`;
        const headers = rateLimitHeaders(waitLimit);
        emit("error", msg, {
          error: {
            code: "RATE_LIMITED",
            message: msg,
            retryAfterSeconds: waitLimit.retryAfterSeconds,
          },
        });
        return {
          httpStatus: 429,
          headers,
          body: {
            ok: false,
            error: {
              code: "RATE_LIMITED",
              message: msg,
              retryAfterSeconds: waitLimit.retryAfterSeconds,
            },
          },
        };
      }
    }

    let awaited: Receipt | null = null;
    try {
      awaited = await waitForInflightReceipt(
        validated.ecosystem,
        validated.pkg,
        cacheVersion,
        18_000,
        500,
        signal
      );
    } catch {
      emit("error", GENERIC_STORAGE_ERROR, {
        error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
      });
      return {
        httpStatus: 503,
        body: {
          ok: false,
          error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
        },
      };
    }
    const verified =
      awaited &&
      awaited.ecosystem === validated.ecosystem &&
      awaited.pkg === validated.pkg
        ? awaited
        : null;

    if (verified) {
      const hit: Receipt = { ...verified, cached: true };
      emit(
        hit.status === "TIMED_OUT_HEAVY" ? "fallback" : "complete",
        "Receipt ready (shared inflight run).",
        { receipt: hit }
      );
      return { httpStatus: 200, body: { ok: true, receipt: hit } };
    }
    const msg =
      "Concurrent profiling run timed out before writing cache. Please retry.";
    emit("error", msg, { error: { code: "INTERNAL_ERROR", message: msg } });
    return {
      httpStatus: 504,
      body: { ok: false, error: { code: "INTERNAL_ERROR", message: msg } },
    };
  }

  // Leader owns `lock` and MUST release it in finally
  const extraHeaders: Record<string, string> = {};
  try {
    // A previous leader may have sealed the receipt while we waited on the lock.
    let settled: Receipt | null = null;
    try {
      settled = await readVerifiedCache(
        validated.ecosystem,
        validated.pkg,
        cacheVersion
      );
    } catch {
      emit("error", GENERIC_STORAGE_ERROR, {
        error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
      });
      return {
        httpStatus: 503,
        body: {
          ok: false,
          error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
        },
      };
    }
    if (settled) {
      const hit: Receipt = { ...settled, cached: true };
      emit(
        hit.status === "TIMED_OUT_HEAVY" ? "fallback" : "complete",
        "Receipt ready (shared inflight run).",
        { receipt: hit }
      );
      return { httpStatus: 200, body: { ok: true, receipt: hit } };
    }

    // 3. Sliding-window rate limit (6 uncached runs / 10 min) unless the
    // Agentverse / seeding secret matches.
    if (!isAgentBypass) {
      let rl: RateLimitCheck;
      try {
        rl = await checkUncachedRateLimit(clientIp);
      } catch {
        emit("error", GENERIC_STORAGE_ERROR, {
          error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
        });
        return {
          httpStatus: 503,
          body: {
            ok: false,
            error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
          },
        };
      }
      Object.assign(extraHeaders, rateLimitHeaders(rl));

      if (!rl.allowed) {
        const msg = `Rate limit reached (${rl.limit} uncached profiles per 10 min). Try a cached demo or retry in ${rl.retryAfterSeconds}s.`;
        emit("error", msg, {
          error: {
            code: "RATE_LIMITED",
            message: msg,
            retryAfterSeconds: rl.retryAfterSeconds,
          },
        });
        return {
          httpStatus: 429,
          headers: extraHeaders,
          body: {
            ok: false,
            error: {
              code: "RATE_LIMITED",
              message: msg,
              retryAfterSeconds: rl.retryAfterSeconds,
            },
          },
        };
      }
    }

    // 4. Provision ephemeral Luxor microVM & run the clean-room probe
    const enableEgress = process.env.ENABLE_EGRESS_TRACE_V2 === "true";
    const probeScript =
      validated.ecosystem === "npm"
        ? buildNpmProbeScript(
            installSpec, validated.pkg, enableEgress,
            process.env.ENABLE_NPM_HOOK_TRACE !== "false"
          )
        : buildPypiProbeScript(installSpec, validated.pkg, enableEgress);

    emit("booting_vm", "Booting isolated Luxor Linux microVM...");

    let sandboxBootMs: number | null = null;
    // True only once the guest itself started running the probe: only then does a
    // timeout prove the package is heavy rather than the VM being unavailable.
    let probeStarted = false;
    try {
      const execResult = await runScriptInLuxorSandbox({
        script: probeScript,
        guestTimeoutSec: 10,
        hostTimeoutMs: 12_000,
        namePrefix: `bt-${validated.ecosystem}`,
        signal,
        onAbandon: (p) => {
          try {
            after(() => p);
          } catch {
            // Outside Next.js request scope (e.g. unit tests)
          }
        },
        onVmReady: (bootMs) => {
          sandboxBootMs = bootMs;
          probeStarted = true;
          emit(
            "installing",
            `VM ready in ${bootMs}ms. Clean-room installing ${installSpec}...`
          );
        },
      });

      emit(
        "measuring",
        "Measuring unpacked disk weight, deps, and install hooks..."
      );

      // Parse first: sentinel errors (NOT_FOUND / INSTALL_FAILED) are the precise
      // diagnosis for a non-zero exit and must still reach their own handlers.
      const raw = parseProbeOutput(execResult.stdout, execResult.stderr);

      // A non-zero guest exit means the probe aborted; whatever it printed is
      // never a measurement. Only a clean exit may become a MEASURED receipt.
      if (execResult.exitCode !== 0) {
        console.error(
          `[boottax/profile] Probe exited with code ${execResult.exitCode}.`
        );
        emit("error", INSTALL_FAILED_MESSAGE, {
          error: { code: "INSTALL_FAILED", message: INSTALL_FAILED_MESSAGE },
        });
        return {
          httpStatus: 422,
          headers: extraHeaders,
          body: {
            ok: false,
            error: { code: "INSTALL_FAILED", message: INSTALL_FAILED_MESSAGE },
          },
        };
      }

      const resolvedVersion =
        raw.resolvedVersion !== "unknown"
          ? raw.resolvedVersion
          : npmMeta?.resolvedVersion ?? validated.version;

      const coldBootMs = raw.installMs + (raw.importMs ?? 0);
      const hasInstallScripts =
        raw.installHooks.length > 0 || Boolean(npmMeta?.hasInstallScript);

      const receipt: Receipt = {
        id: generateReceiptId(),
        ecosystem: validated.ecosystem,
        pkg: validated.pkg,
        requestedSpec: validated.requestedSpec,
        resolvedVersion,
        status: "MEASURED",
        verdict: computeVerdict(raw.diskBytes, raw.depCount, "MEASURED"),
        diskBytes: raw.diskBytes,
        depCount: raw.depCount,
        fileCount: raw.fileCount,
        installMs: raw.installMs,
        importMs: raw.importMs,
        coldBootMs,
        topHeavyDeps: raw.topHeavyDeps,
        installHooks: raw.installHooks,
        hasInstallScripts,
        egressHosts: raw.egressHosts,
        ...(raw.caBundles && raw.caBundles.length > 0
          ? { caBundles: raw.caBundles }
          : {}),
        ...(raw.caBundleEntries && raw.caBundleEntries.length > 0
          ? { caBundleEntries: raw.caBundleEntries }
          : {}),
        ...(raw.fileTypeBreakdown
          ? { fileTypeBreakdown: raw.fileTypeBreakdown }
          : {}),
        ...(raw.sandboxEnv ? { sandboxEnv: raw.sandboxEnv } : {}),
        ...(raw.hookNetwork ? { hookNetwork: raw.hookNetwork } : {}),
        ...(raw.opportunityMetadata
          ? { opportunityMetadata: raw.opportunityMetadata }
          : {}),
        ...(raw.diskAccounting ? { diskAccounting: raw.diskAccounting } : {}),
        sandboxBootMs: execResult.sandboxBootMs,
        fallbackReason: null,
        createdAt: new Date().toISOString(),
        cached: false,
      };

      try {
        await saveReceipt(receipt, { alsoCacheAsLatest: requestedLatest });
      } catch {
        // A measured receipt we cannot persist would yield a dead permalink, so
        // report storage explicitly instead of mislabelling it an install failure.
        console.error("[boottax/profile] Failed to seal receipt.");
        emit("error", GENERIC_STORAGE_ERROR, {
          error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
        });
        return {
          httpStatus: 503,
          headers: extraHeaders,
          body: {
            ok: false,
            error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
          },
        };
      }

      emit("complete", "Clean-room receipt sealed.", { receipt });
      return {
        httpStatus: 200,
        headers: extraHeaders,
        body: { ok: true, receipt },
      };
    } catch (err) {
      // A failure raised before the guest probe started (boot timeout, config,
      // quota, create rejection) is infrastructure, never evidence that the
      // package is heavy: generic 503, never stamped or cached as TIMED_OUT_HEAVY.
      if (
        err instanceof LuxorBootTimeoutError ||
        err instanceof LuxorConfigError ||
        (err instanceof LuxorSandboxError && err.stage === "create") ||
        !probeStarted
      ) {
        console.error("[boottax/profile] Sandbox was unavailable.");
        emit("error", GENERIC_SANDBOX_ERROR, {
          error: { code: "INTERNAL_ERROR", message: GENERIC_SANDBOX_ERROR },
        });
        return {
          httpStatus: 503,
          headers: extraHeaders,
          body: {
            ok: false,
            error: { code: "INTERNAL_ERROR", message: GENERIC_SANDBOX_ERROR },
          },
        };
      }

      // A sandbox-layer failure after the probe started (a VM that died or was
      // terminated mid-run) is still an outage — generic 503, never an install verdict.
      if (err instanceof LuxorSandboxError) {
        console.error("[boottax/profile] Sandbox run failed.");
        emit("error", GENERIC_SANDBOX_ERROR, {
          error: { code: "INTERNAL_ERROR", message: GENERIC_SANDBOX_ERROR },
        });
        return {
          httpStatus: 503,
          headers: extraHeaders,
          body: {
            ok: false,
            error: { code: "INTERNAL_ERROR", message: GENERIC_SANDBOX_ERROR },
          },
        };
      }

      if (err instanceof LuxorTimeoutError) {
        // Heavy package exceeded the 10s guest / 12s host ceiling -> graceful fallback
        const fallbackMeta =
          validated.ecosystem === "npm"
            ? npmMeta ??
              (await fetchAbbreviatedPackument(
                validated.pkg,
                validated.version
              ).then((r) => (r.exists ? r : null)))
            : null;

        const fallbackReceipt = buildTimedOutHeavyReceipt({
          ecosystem: validated.ecosystem,
          pkg: validated.pkg,
          requestedSpec: validated.requestedSpec,
          fallbackMeta,
          fallbackVersion: validated.version !== "latest" ? validated.version : null,
          // The ceiling the probe actually hit (guest GNU timeout or host race),
          // never the whole request time, which also contains queueing and cache I/O.
          elapsedMs: err.elapsedMs,
          sandboxBootMs,
        });

        try {
          await saveReceipt(fallbackReceipt, {
            alsoCacheAsLatest: requestedLatest,
          });
        } catch {
          console.error("[boottax/profile] Failed to seal fallback receipt.");
          emit("error", GENERIC_STORAGE_ERROR, {
            error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
          });
          return {
            httpStatus: 503,
            headers: extraHeaders,
            body: {
              ok: false,
              error: {
                code: "INTERNAL_ERROR",
                message: GENERIC_STORAGE_ERROR,
              },
            },
          };
        }

        emit(
          "fallback",
          "Install exceeded 10s sandbox ceiling; stamped TIMED_OUT_HEAVY.",
          { receipt: fallbackReceipt }
        );

        return {
          httpStatus: 200,
          headers: extraHeaders,
          body: { ok: true, receipt: fallbackReceipt },
        };
      }

      if (err instanceof ProbeNotFoundError) {
        const msg = `Package "${validated.requestedSpec}" was not found in ${validated.ecosystem}.`;
        emit("error", msg, { error: { code: "NOT_FOUND", message: msg } });
        return {
          httpStatus: 404,
          headers: extraHeaders,
          body: { ok: false, error: { code: "NOT_FOUND", message: msg } },
        };
      }

      if (err instanceof LuxorConfigError) {
        console.error("[boottax/profile] Luxor configuration error.");
        emit("error", GENERIC_SANDBOX_ERROR, {
          error: { code: "INTERNAL_ERROR", message: GENERIC_SANDBOX_ERROR },
        });
        return {
          httpStatus: 503,
          headers: extraHeaders,
          body: {
            ok: false,
            error: { code: "INTERNAL_ERROR", message: GENERIC_SANDBOX_ERROR },
          },
        };
      }

      if (err instanceof ProbeExecutionError) {
        console.error("[boottax/profile] Package install failed in sandbox.");
        emit("error", INSTALL_FAILED_MESSAGE, {
          error: { code: "INSTALL_FAILED", message: INSTALL_FAILED_MESSAGE },
        });
        return {
          httpStatus: 422,
          headers: extraHeaders,
          body: {
            ok: false,
            error: { code: "INSTALL_FAILED", message: INSTALL_FAILED_MESSAGE },
          },
        };
      }

      // Every unexpected failure stays generic: install stderr is
      // package-controlled text and SDK errors may name credentials, so nothing
      // from the error object is logged or published.
      const code: ProfileErrorCode = "INTERNAL_ERROR";
      console.error("[boottax/profile] Probe failed.");
      emit("error", GENERIC_INSTALL_ERROR, {
        error: { code, message: GENERIC_INSTALL_ERROR },
      });
      return {
        httpStatus: 500,
        headers: extraHeaders,
        body: {
          ok: false,
          error: { code, message: GENERIC_INSTALL_ERROR },
        },
      };
    }
  } catch {
    // Lock/Redis failure outside the probe block: still an outage, not a miss.
    console.error("[boottax/profile] Storage unavailable while profiling.");
    emit("error", GENERIC_STORAGE_ERROR, {
      error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
    });
    return {
      httpStatus: 503,
      headers: extraHeaders,
      body: {
        ok: false,
        error: { code: "INTERNAL_ERROR", message: GENERIC_STORAGE_ERROR },
      },
    };
  } finally {
    await releaseInflightLock(lock);
  }
}

function rateLimitHeaders(rl: RateLimitCheck): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(rl.limit),
    "X-RateLimit-Remaining": String(rl.remaining),
    "X-RateLimit-Reset": String(Math.ceil(rl.resetMs / 1000)),
  };
  if (!rl.allowed) {
    headers["Retry-After"] = String(rl.retryAfterSeconds);
  }
  return headers;
}

function createSseResponse(
  run: (emit: EmitFn) => Promise<void> | void,
  startedAt: number
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;

      const sendChunk = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };

      const emit: EmitFn = (stage, message, extra) => {
        const evt: SseProgressEvent = {
          stage,
          message,
          elapsedMs: Date.now() - startedAt,
          ...extra,
        };
        sendChunk(`event: progress\ndata: ${JSON.stringify(evt)}\n\n`);
      };

      // Flush SSE headers immediately through Vercel Fluid Compute / reverse proxies
      sendChunk(": boottax-sse-open\n\n");

      try {
        await run(emit);
      } catch {
        console.error("[boottax/profile] Stream pipeline error.");
        emit("error", GENERIC_PIPELINE_ERROR, {
          error: { code: "INTERNAL_ERROR", message: GENERIC_PIPELINE_ERROR },
        });
      } finally {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // Client already disconnected
          }
        }
      }
    },
  });

  return new Response(stream, { status: 200, headers: SSE_HEADERS });
}

/**
 * GET /api/profile?ecosystem=npm&pkg=@playwright/mcp
 * Streams live Server-Sent Events (SSE) progress updates for the web UI.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const { searchParams } = request.nextUrl;
  const rawPkg = searchParams.get("pkg") ?? "";
  const rawEco = searchParams.get("ecosystem") ?? "npm";
  const startedAt = Date.now();

  // Validate before opening the stream: an invalid spec must never reach Redis,
  // the npm registry, or a Luxor VM.
  const precheck = validatePackageSpec(rawPkg, rawEco);

  const run = async (emit: EmitFn): Promise<void> => {
    if (!precheck.ok) {
      emit("error", precheck.error, {
        error: { code: "INVALID_PACKAGE", message: precheck.error },
      });
      return;
    }
    await runProfilePipeline(
      rawPkg,
      rawEco,
      request.headers,
      emit,
      request.signal
    );
  };

  return createSseResponse(run, startedAt);
}

/**
 * POST /api/profile
 * Clean JSON endpoint for the Fetch.ai Agentverse Hosted Agent, demo seeding, and curl.
 * Honors the optional `x-boottax-agent-secret` header to bypass IP rate limiting.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json<ProfileJsonResponse>(
      {
        ok: false,
        error: {
          code: "INVALID_PACKAGE",
          message:
            "Request body must be valid JSON with a 'pkg' string field.",
        },
      },
      { status: 400 }
    );
  }

  // `null`, arrays and primitives are valid JSON but never valid request bodies.
  const body =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as { ecosystem?: unknown; pkg?: unknown })
      : null;

  const rawPkg = typeof body?.pkg === "string" ? body.pkg : "";
  const rawEco =
    typeof body?.ecosystem === "string" ? body.ecosystem : "npm";

  const noopEmit: EmitFn = () => {};
  try {
    const outcome = await runProfilePipeline(
      rawPkg,
      rawEco,
      request.headers,
      noopEmit,
      request.signal
    );
    const result = outcome.body;
    const response = result.ok && result.receipt
      ? { ...result, toolReview: toolReview(result.receipt) }
      : result;
    return NextResponse.json<ProfileJsonResponse>(response, {
      status: outcome.httpStatus,
      headers: outcome.headers,
    });
  } catch {
    console.error("[boottax/profile] POST pipeline error.");
    return NextResponse.json<ProfileJsonResponse>(
      {
        ok: false,
        error: { code: "INTERNAL_ERROR", message: GENERIC_PIPELINE_ERROR },
      },
      { status: 500 }
    );
  }
}
