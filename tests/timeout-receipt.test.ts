import { describe, expect, it } from "vitest";
import { buildTimedOutHeavyReceipt } from "@/lib/npm-registry";
import {
  cacheKey,
  receiptKey,
  saveReceipt,
  type ReceiptCacheRedis,
} from "@/lib/redis";

function timeoutReceipt(overrides: {
  ecosystem?: "npm" | "pypi";
  pkg?: string;
  requestedSpec?: string;
  fallbackVersion?: string | null;
}) {
  const ecosystem = overrides.ecosystem ?? "pypi";
  const pkg = overrides.pkg ?? "requests";
  return buildTimedOutHeavyReceipt({
    ecosystem,
    pkg,
    requestedSpec: overrides.requestedSpec ?? `${pkg}==2.32.3`,
    fallbackMeta: null,
    fallbackVersion: overrides.fallbackVersion,
    elapsedMs: 10_000,
    sandboxBootMs: null,
  });
}

describe("timeout fallback receipt cache writes", () => {
  it("uses the validated exact pin when no registry fallback metadata exists", () => {
    const pypi = timeoutReceipt({ fallbackVersion: "2.32.3" });
    expect(pypi.resolvedVersion).toBe("2.32.3");
    expect(pypi.status).toBe("TIMED_OUT_HEAVY");

    const npm = timeoutReceipt({
      ecosystem: "npm",
      pkg: "left-pad",
      requestedSpec: "left-pad@1.3.0",
      fallbackVersion: "1.3.0",
    });
    expect(npm.resolvedVersion).toBe("1.3.0");

    const latest = timeoutReceipt({ fallbackVersion: null });
    expect(latest.resolvedVersion).toBe("latest");
  });

  it("does not overwrite a measured latest alias for an exact-pin timeout", async () => {
    const receipt = timeoutReceipt({ fallbackVersion: "2.32.3" });
    const sets: Array<{
      key: string;
      value: unknown;
      options?: { ex?: number; nx?: boolean };
    }> = [];
    const redis: ReceiptCacheRedis = {
      pipeline: () => ({
        set(key, value, options) {
          sets.push({ key, value, options });
          return undefined;
        },
        zadd() {
          return undefined;
        },
        zremrangebyrank() {
          return undefined;
        },
        async exec() {
          return [];
        },
      }),
    };

    await saveReceipt(receipt, { alsoCacheAsLatest: false }, redis);

    expect(sets.find((entry) => entry.key === receiptKey(receipt.id))?.value).toBe(receipt);
    expect(
      sets.find(
        (entry) => entry.key === cacheKey("pypi", "requests", "2.32.3")
      )?.options
    ).toEqual({ ex: 60 * 60 * 24 });
    const latest = sets.find(
      (entry) => entry.key === cacheKey("pypi", "requests", "latest")
    );
    expect(latest?.options).toEqual({ nx: true, ex: 60 * 60 * 24 });
    expect(
      sets.some(
        (entry) =>
          entry.key === cacheKey("pypi", "requests", "latest") &&
          entry.options?.nx !== true
      )
    ).toBe(false);
  });
});
