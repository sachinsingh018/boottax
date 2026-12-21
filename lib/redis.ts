// lib/redis.ts
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import type { Ecosystem, Receipt } from "./types";

const CACHE_TTL_SECONDS = 60 * 60 * 24; // 24 hours
const INFLIGHT_LOCK_TTL_SECONDS = 60; // SET NX EX 60
const RECENT_FEED_KEY = "recent:receipts";
const RECENT_FEED_MAX = 1000;

/** Upstash REST credentials are long opaque strings; anything shorter is a template stub. */
const MIN_CREDENTIAL_LENGTH = 16;

/**
 * `.env.local.example` ships template values (`https://replace-me.upstash.io`,
 * `replace_with_your_upstash_rest_token`, `replace_with_64_char_random_hex_secret`).
 * They must never reach an outbound fetch or authorize an agent request.
 */
const PLACEHOLDER_CREDENTIAL_RE =
  /(?:^|[^a-z0-9])(?:replace(?:[-_\s]?(?:me|with|your))?|change[-_\s]?me|placeholder|dummy|example|todo|tbd|your[-_\s]?(?:upstash|redis|rest|token|url|key|secret))(?:$|[^a-z0-9])|<[^>]*>|\{\{/i;

/**
 * Rejects `:` separators, whitespace and control characters so no input can forge
 * another key. `+`/`!`/`~` stay allowed for semver build metadata and PEP 440 epochs.
 * The 214 ceiling matches the validator's maximum package-spec length so a legal
 * spec can never be rejected here.
 */
const SAFE_KEY_PART_RE = /^[A-Za-z0-9._@/+!~-]{1,214}$/;

const STORAGE_UNCONFIGURED_MESSAGE =
  "BootTax storage is not configured. Set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.";

/** Generic, credential-free message surfaced by read paths during an outage. */
const STORAGE_UNAVAILABLE_MESSAGE =
  "BootTax storage is temporarily unavailable. Please retry in a moment.";

let cachedRedis: Redis | null = null;
let cachedLimiter: Ratelimit | null = null;
let cachedWaitLimiter: Ratelimit | null = null;
let cachedRuntimeLimiter: Ratelimit | null = null;

function isPlaceholderCredential(value: string): boolean {
  return PLACEHOLDER_CREDENTIAL_RE.test(value.trim());
}

function assertSafeKeyPart(value: string, label: string): void {
  if (typeof value !== "string" || !SAFE_KEY_PART_RE.test(value)) {
    throw new Error(`Unsafe ${label} rejected before building a storage key.`);
  }
}

/**
 * Fixed-text, server-side-only marker. Upstream error objects and messages may
 * embed REST endpoints or credentials, so they are never written anywhere.
 */
function logStorageWarning(operation: string): void {
  console.warn(`[boottax/redis] ${operation} unavailable.`);
}

export function getRedis(): Redis {
  if (cachedRedis) return cachedRedis;

  const url = process.env.UPSTASH_REDIS_REST_URL?.trim() ?? "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? "";

  if (
    !url ||
    !token ||
    token.length < MIN_CREDENTIAL_LENGTH ||
    isPlaceholderCredential(url) ||
    isPlaceholderCredential(token)
  ) {
    throw new Error(STORAGE_UNCONFIGURED_MESSAGE);
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(STORAGE_UNCONFIGURED_MESSAGE);
  }
  // Credentials travel in the Authorization header; refuse plaintext transports.
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    throw new Error(STORAGE_UNCONFIGURED_MESSAGE);
  }

  cachedRedis = new Redis({ url, token });
  return cachedRedis;
}

function getRateLimiter(): Ratelimit {
  if (cachedLimiter) return cachedLimiter;
  cachedLimiter = new Ratelimit({
    redis: getRedis(),
    limiter: Ratelimit.slidingWindow(6, "10 m"),
    prefix: "boottax:rl",
    analytics: false,
    enableTelemetry: false,
  });
  return cachedLimiter;
}

function getWaitRateLimiter(): Ratelimit {
  if (cachedWaitLimiter) return cachedWaitLimiter;
  cachedWaitLimiter = new Ratelimit({
    redis: getRedis(),
    limiter: Ratelimit.slidingWindow(20, "1 m"),
    prefix: "boottax:rl:wait",
    analytics: false,
    enableTelemetry: false,
  });
  return cachedWaitLimiter;
}

function getRuntimeRateLimiter(): Ratelimit {
  if (cachedRuntimeLimiter) return cachedRuntimeLimiter;
  cachedRuntimeLimiter = new Ratelimit({
    redis: getRedis(),
    limiter: Ratelimit.slidingWindow(3, "10 m"),
    prefix: "boottax:rl:runtime",
    analytics: false,
    enableTelemetry: false,
  });
  return cachedRuntimeLimiter;
}

export function receiptKey(id: string): string {
  assertSafeKeyPart(id, "receipt id");
  return `receipt:${id}`;
}

export function cacheKey(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): string {
  assertSafeKeyPart(ecosystem, "ecosystem");
  assertSafeKeyPart(pkg, "package name");
  assertSafeKeyPart(version, "version");
  return `cache:${ecosystem}:${pkg}:${version}`;
}

export function inflightKey(
  ecosystem: Ecosystem,
  pkg: string,
  version?: string
): string {
  // Base key inflight:<eco>:<pkg>; appends resolved version when supplied to avoid cross-version waits
  assertSafeKeyPart(ecosystem, "ecosystem");
  assertSafeKeyPart(pkg, "package name");
  if (version && version !== "latest") {
    assertSafeKeyPart(version, "version");
    return `inflight:${ecosystem}:${pkg}:${version}`;
  }
  return `inflight:${ecosystem}:${pkg}`;
}

export async function pingRedis(): Promise<{ ok: boolean; latencyMs: number }> {
  const started = Date.now();
  const pong = await getRedis().ping();
  return { ok: pong === "PONG", latencyMs: Date.now() - started };
}

/**
 * Storage failures propagate: callers must distinguish an outage from a genuine
 * miss so no surface can present an empty feed or "click to profile" as if the
 * data did not exist. Never swallows errors.
 */
export async function getReceiptById(id: string): Promise<Receipt | null> {
  try {
    const data = await getRedis().get<Receipt | string>(receiptKey(id));
    return normalizeReceipt(data);
  } catch {
    logStorageWarning("getReceiptById");
    throw new Error(STORAGE_UNAVAILABLE_MESSAGE);
  }
}

export async function getCachedReceipt(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): Promise<Receipt | null> {
  try {
    const data = await getRedis().get<Receipt | string>(
      cacheKey(ecosystem, pkg, version)
    );
    return normalizeReceipt(data);
  } catch {
    logStorageWarning("getCachedReceipt");
    throw new Error(STORAGE_UNAVAILABLE_MESSAGE);
  }
}

export async function getLatestCachedReceipt(
  ecosystem: Ecosystem,
  pkg: string
): Promise<Receipt | null> {
  return getCachedReceipt(ecosystem, pkg, "latest");
}

export interface ReceiptCachePipeline {
  set(
    key: string,
    value: unknown,
    options?: { ex?: number; nx?: boolean }
  ): unknown;
  zadd(key: string, member: { score: number; member: string }): unknown;
  zremrangebyrank(key: string, start: number, stop: number): unknown;
  exec(): Promise<unknown>;
}

export interface ReceiptCacheRedis {
  pipeline(): ReceiptCachePipeline;
}

export async function saveReceipt(
  receipt: Receipt,
  options: { alsoCacheAsLatest?: boolean } = {},
  redisClient?: ReceiptCacheRedis
): Promise<void> {
  const redis = redisClient ?? (getRedis() as unknown as ReceiptCacheRedis);
  const pipeline = redis.pipeline();

  // Permanent receipt record (no TTL)
  pipeline.set(receiptKey(receipt.id), receipt);

  // 24h version-pinned cache
  pipeline.set(
    cacheKey(receipt.ecosystem, receipt.pkg, receipt.resolvedVersion),
    receipt,
    { ex: CACHE_TTL_SECONDS }
  );

  // 24h "latest" alias for instant demo pills, badges, and /compare lookups
  if (options.alsoCacheAsLatest) {
    pipeline.set(cacheKey(receipt.ecosystem, receipt.pkg, "latest"), receipt, {
      ex: CACHE_TTL_SECONDS,
    });
  } else {
    // Populate "latest" only if empty so pinned-version runs still power badges without clobbering newer latest
    pipeline.set(cacheKey(receipt.ecosystem, receipt.pkg, "latest"), receipt, {
      nx: true,
      ex: CACHE_TTL_SECONDS,
    });
  }

  // Recent receipts sorted set for live feed & v3 leaderboard
  pipeline.zadd(RECENT_FEED_KEY, {
    score: Date.now(),
    member: receipt.id,
  });
  pipeline.zremrangebyrank(RECENT_FEED_KEY, 0, -(RECENT_FEED_MAX + 1));

  await pipeline.exec();
}

export interface SingleflightLock {
  acquired: boolean;
  key: string;
  token: string;
}

export async function acquireInflightLock(
  ecosystem: Ecosystem,
  pkg: string,
  version: string
): Promise<SingleflightLock> {
  const key = inflightKey(ecosystem, pkg, version);
  const token = randomUUID();
  const res = await getRedis().set(key, token, {
    nx: true,
    ex: INFLIGHT_LOCK_TTL_SECONDS,
  });
  return {
    acquired: res === "OK",
    key,
    token,
  };
}

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

export async function releaseInflightLock(
  lock: SingleflightLock
): Promise<void> {
  if (!lock.acquired) return;
  try {
    await getRedis().eval(RELEASE_LOCK_LUA, [lock.key], [lock.token]);
  } catch {
    // 60s EX TTL guarantees automatic lock expiration even on transient REST failures.
  }
}

export async function waitForInflightReceipt(
  ecosystem: Ecosystem,
  pkg: string,
  version: string,
  maxWaitMs = 18_000,
  pollIntervalMs = 500,
  signal?: AbortSignal
): Promise<Receipt | null> {
  if (signal?.aborted) return null;
  const deadline = Date.now() + maxWaitMs;
  const lockKey = inflightKey(ecosystem, pkg, version);

  while (Date.now() < deadline && !signal?.aborted) {
    // `Promise.withResolvers()` is unavailable under the pinned ES2022 lib.
    await new Promise<void>((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, pollIntervalMs);
      signal?.addEventListener("abort", onAbort, { once: true });
    });

    if (signal?.aborted) return null;

    const cached = await getCachedReceipt(ecosystem, pkg, version);
    if (cached) return cached;

    let lockExists = 1;
    try {
      lockExists = await getRedis().exists(lockKey);
    } catch {
      // A transient REST failure must not make a waiter claim the lock vanished.
      logStorageWarning("waitForInflightReceipt");
      continue;
    }
    if (lockExists === 0) {
      return getCachedReceipt(ecosystem, pkg, version);
    }
  }

  if (signal?.aborted) return null;
  return getCachedReceipt(ecosystem, pkg, version);
}

export interface RateLimitCheck {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetMs: number;
  retryAfterSeconds: number;
}

function toRateLimitCheck(res: {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}): RateLimitCheck {
  if (res.limit <= 0 || res.reset <= 0) {
    throw new Error(STORAGE_UNAVAILABLE_MESSAGE);
  }
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((res.reset - Date.now()) / 1000)
  );
  return {
    allowed: res.success,
    limit: res.limit,
    remaining: res.remaining,
    resetMs: res.reset,
    retryAfterSeconds,
  };
}

export async function checkUncachedRateLimit(
  ip: string
): Promise<RateLimitCheck> {
  const res = await getRateLimiter().limit(ip);
  return toRateLimitCheck(res);
}

/**
 * Bounds inflight-waiter polling (18s x 500ms per waiter) so a request burst
 * cannot drain the Upstash free-tier command allowance while waiting for a leader.
 */
export async function checkInflightWaitRateLimit(
  ip: string
): Promise<RateLimitCheck> {
  const res = await getWaitRateLimiter().limit(ip);
  return toRateLimitCheck(res);
}

/**
 * Dedicated sliding-window limiter for the experimental runtime experiment so
 * runtime VM runs never consume the normal profiling quota or vice versa.
 */
export async function checkRuntimeRateLimit(
  ip: string
): Promise<RateLimitCheck> {
  const res = await getRuntimeRateLimiter().limit(ip);
  return toRateLimitCheck(res);
}

export async function getRecentReceipts(limit = 20, offset = 0): Promise<Receipt[]> {
  const safeLimit = Math.min(Math.max(1, Math.floor(limit) || 1), 100);
  // The sorted set intentionally retains only the newest 200 receipts.
  const safeOffset = Math.min(Math.max(0, Math.floor(offset) || 0), RECENT_FEED_MAX - 1);

  let ids: string[];
  try {
    // `zrevrange` is unsupported by @upstash/redis; use zrange with { rev: true }.
    ids = await getRedis().zrange<string[]>(
      RECENT_FEED_KEY,
      safeOffset,
      safeOffset + safeLimit - 1,
      { rev: true }
    );
  } catch {
    // Never degrade an outage into a false empty feed.
    logStorageWarning("getRecentReceipts");
    throw new Error(STORAGE_UNAVAILABLE_MESSAGE);
  }

  if (!ids || ids.length === 0) return [];

  let rawList: (Receipt | string | null)[];
  try {
    const keys = ids.map((id) => receiptKey(id));
    rawList = await getRedis().mget<(Receipt | string | null)[]>(...keys);
  } catch {
    logStorageWarning("getRecentReceipts");
    throw new Error(STORAGE_UNAVAILABLE_MESSAGE);
  }

  const receipts: Receipt[] = [];
  for (const entry of rawList) {
    const normalized = normalizeReceipt(entry);
    if (normalized) receipts.push(normalized);
  }
  return receipts;
}

export function extractClientIp(headers: Headers): string {
  // Rightmost X-Forwarded-For entry is the hop observed by the trusted edge
  // (Vercel appends the connecting peer). Taking the leftmost entry would let any
  // client spoof an arbitrary IP and bypass the 6-run VM rate limit.
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "127.0.0.1";
}

export function isAuthorizedAgentRequest(headers: Headers): boolean {
  const expected = process.env.BOOTTAX_AGENT_SECRET?.trim() ?? "";
  const provided = headers.get("x-boottax-agent-secret")?.trim() ?? "";
  if (!expected || !provided) return false;

  // A template secret from `.env.local.example` must never authorize a bypass.
  if (expected.length < MIN_CREDENTIAL_LENGTH || isPlaceholderCredential(expected)) {
    return false;
  }

  // Digest comparison keeps both buffers the same length, so no length oracle leaks.
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}

function normalizeReceipt(raw: Receipt | string | null): Receipt | null {
  if (!raw) return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<Receipt>;
  if (typeof candidate.id !== "string" || typeof candidate.pkg !== "string") {
    return null;
  }
  return candidate as Receipt;
}

