import { expect, it } from "vitest";
import { pickSampleReceipt } from "../lib/sample-receipt";
import type { Receipt } from "../lib/types";

const FIXED_NOW = Date.parse("2026-12-20T00:00:00Z");
const BASE_ID = "optBase1234";
const VALID_VERSION = "4.0.0";
const MB = 1024 * 1024;
function makeBaseline(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: BASE_ID,
    ecosystem: "npm",
    pkg: "zod",
    requestedSpec: "zod",
    resolvedVersion: VALID_VERSION,
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 4 * MB,
    depCount: 3,
    fileCount: 200,
    installMs: 1500,
    importMs: 40,
    coldBootMs: 1540,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 400,
    fallbackReason: null,
    createdAt: new Date(FIXED_NOW - 2 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

const zod = makeBaseline();
const pg = makeBaseline({pkg: "pg", requestedSpec: "pg", resolvedVersion: "8.23.1"});
const mcp = makeBaseline({pkg: "@modelcontextprotocol/server-filesystem", requestedSpec: "@modelcontextprotocol/server-filesystem"});
it("prefers reviewed fresh profiles only with an enabled experiment", () => {
  const feed = [zod, mcp, pg];
  expect(pickSampleReceipt(feed, true, true, FIXED_NOW)).toBe(pg);
  expect(pickSampleReceipt(feed, false, true, FIXED_NOW)).toBe(mcp);
  expect(pickSampleReceipt(feed, false, false, FIXED_NOW)).toBe(zod);
  expect(pickSampleReceipt(feed, true, true, FIXED_NOW + 86400000)).toBe(zod);
});
it("never invents a sample or promotes partial receipts", () => {
  expect(pickSampleReceipt([], true, true)).toBeNull();
  expect(pickSampleReceipt([{...pg, status: "TIMED_OUT_HEAVY"}], true, true)).toBeNull();
});
