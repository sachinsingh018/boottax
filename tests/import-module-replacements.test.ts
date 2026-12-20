import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error Plain ESM import script has no declaration file.
import { assertRegistryResultsComplete, verifyNpmRegistry } from "../scripts/import-module-replacements.mjs";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockResponse(status: number): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    body: { cancel: vi.fn().mockResolvedValue(undefined) },
  } as unknown as Response;
}

describe("module-replacements importer fail-closed registry checks", () => {
  it("demotes only definitive 404/410 responses and verifies 200", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/missing")) return mockResponse(404);
      if (url.endsWith("/gone")) return mockResponse(410);
      return mockResponse(200);
    }) as unknown as typeof fetch;

    await expect(verifyNpmRegistry("present")).resolves.toMatchObject({
      verified: true,
      status: 200,
    });
    await expect(verifyNpmRegistry("missing")).resolves.toMatchObject({
      verified: false,
      status: 404,
    });
    await expect(verifyNpmRegistry("gone")).resolves.toMatchObject({
      verified: false,
      status: 410,
    });
  });

  it.each([429, 500, 503])(
    "retries transient HTTP %i and aborts instead of demoting",
    async (status) => {
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return mockResponse(status);
      }) as unknown as typeof fetch;

      await expect(
        verifyNpmRegistry("flaky-pkg", { attempts: 2, retryBaseMs: 1 })
      ).rejects.toThrow(new RegExp(`transient HTTP ${status}`));
      expect(calls).toBe(2);
    }
  );

  it("aborts after network errors instead of returning status 0", async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;

    await expect(
      verifyNpmRegistry("offline-pkg", { attempts: 2, retryBaseMs: 1 })
    ).rejects.toThrow(/network error: fetch failed/);
    expect(calls).toBe(2);
  });

  it("rejects non-definitive unexpected statuses", async () => {
    globalThis.fetch = vi.fn(async () =>
      mockResponse(403)
    ) as unknown as typeof fetch;

    await expect(verifyNpmRegistry("blocked-pkg")).rejects.toThrow(
      /Unexpected npm registry status 403/
    );
  });

  it("refuses incomplete registry results before writing output", () => {
    const good = new Map([
      ["ok", { verified: true, status: 200, registryUrl: "https://example.test/ok" }],
      ["missing", { verified: false, status: 404, registryUrl: "https://example.test/missing" }],
    ]);
    expect(() => assertRegistryResultsComplete(good)).not.toThrow();

    for (const status of [0, 429, 500, 503, 302]) {
      const bad = new Map([
        ["bad", { verified: false, status, registryUrl: "https://example.test/bad" }],
      ]);
      expect(() => assertRegistryResultsComplete(bad)).toThrow(
        /incomplete registry verification/
      );
    }

    const inconsistent = new Map([
      ["odd", { verified: true, status: 404, registryUrl: "https://example.test/odd" }],
    ]);
    expect(() => assertRegistryResultsComplete(inconsistent)).toThrow(
      /verified=true for status 404/
    );
  });
});
