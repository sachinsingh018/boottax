import { describe, expect, it } from "vitest";
import {
  buildNpmProbeScript,
  buildPypiProbeScript,
  parseProbeOutput,
} from "@/lib/probes";
import {
  buildReceiptDiskBreakdown,
  buildReceiptReport,
} from "@/lib/receipt-report";
import type { Receipt } from "@/lib/types";

function probeLine(payload: Record<string, unknown>): string {
  return `__BOOTTAX_JSON__:${JSON.stringify(payload)}\n`;
}

function basePayload(
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    resolvedVersion: "1.2.3",
    diskBytes: 1_000_000,
    depCount: 2,
    fileCount: 10,
    installMs: 500,
    importMs: 12,
    topHeavyDeps: [],
    installHooks: [],
    egressHosts: [],
    ...overrides,
  };
}

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "diskReceipt1",
    ecosystem: "npm",
    pkg: "demo",
    requestedSpec: "demo",
    resolvedVersion: "1.2.3",
    status: "MEASURED",
    verdict: "FEATHERWEIGHT",
    diskBytes: 1_000_000,
    depCount: 2,
    fileCount: 10,
    installMs: 500,
    importMs: 12,
    coldBootMs: 512,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 100,
    fallbackReason: null,
    createdAt: "2026-12-19T10:00:00.000Z",
    ...overrides,
  };
}

describe("honest disk accounting metrics", () => {
  it("parses npm allocated bytes, separate fresh cache and primary footprint", () => {
    const parsed = parseProbeOutput(
      probeLine(
        basePayload({
          diskAccounting: {
            apparentBytes: 1_000_000,
            allocatedBytes: 1_048_576,
            allocationUnitBytes: 512,
            allocationMethod: "gnu-du-B1",
            npmCache: {
              apparentBytes: 250_000,
              allocatedBytes: 253_952,
              basis: "ephemeral-fresh-install-cache",
            },
            python: null,
            notes: ["separate cache note"],
          },
        })
      ),
      ""
    );
    expect(parsed.diskBytes).toBe(1_000_000);
    expect(parsed.diskAccounting).toEqual({
      apparentBytes: 1_000_000,
      allocatedBytes: 1_048_576,
      allocationUnitBytes: 1,
      allocationMethod: "gnu-du-B1",
      npmCache: {
        apparentBytes: 250_000,
        allocatedBytes: 253_952,
        basis: "ephemeral-fresh-install-cache",
      },
      python: null,
      notes: ["separate cache note"],
    });
  });

  it("preserves valid zero and unavailable null metrics without mixing them into primary bytes", () => {
    const zero = parseProbeOutput(
      probeLine(
        basePayload({
          diskAccounting: {
            apparentBytes: 1_000_000,
            allocatedBytes: 0,
            allocationUnitBytes: 512,
            allocationMethod: "st_blocks-512",
            npmCache: null,
            python: { cacheDisabled: true, hardlinksCountedOnce: true },
            notes: [],
          },
        })
      ),
      ""
    );
    expect(zero.diskBytes).toBe(1_000_000);
    expect(zero.diskAccounting?.allocatedBytes).toBe(0);
    expect(zero.diskAccounting?.python).toEqual({
      cacheDisabled: true,
      hardlinksCountedOnce: true,
    });

    const unavailable = parseProbeOutput(
      probeLine(
        basePayload({
          diskAccounting: {
            apparentBytes: 1_000_000,
            allocatedBytes: null,
            allocationUnitBytes: 512,
            allocationMethod: null,
            npmCache: { apparentBytes: null, allocatedBytes: null },
            python: null,
            notes: [],
          },
        })
      ),
      ""
    );
    expect(unavailable.diskAccounting?.allocatedBytes).toBeNull();
    expect(unavailable.diskAccounting?.allocationMethod).toBeNull();
    expect(unavailable.diskAccounting?.allocationUnitBytes).toBeNull();
    expect(unavailable.diskAccounting?.npmCache).toEqual({
      apparentBytes: null,
      allocatedBytes: null,
      basis: "ephemeral-fresh-install-cache",
    });
  });

  it("keeps the receipt valid when secondary metrics are malformed or missing", () => {
    const malformed = parseProbeOutput(
      probeLine(
        basePayload({
          diskAccounting: {
            apparentBytes: 1_000_000,
            allocatedBytes: -5,
            allocationMethod: "gnu-du-B1",
            npmCache: { apparentBytes: "bad", allocatedBytes: 1.5 },
            python: { cacheDisabled: "yes" },
            notes: [42, "ok"],
          },
        })
      ),
      ""
    );
    expect(malformed.diskBytes).toBe(1_000_000);
    expect(malformed.diskAccounting?.allocatedBytes).toBeNull();
    expect(malformed.diskAccounting?.allocationMethod).toBeNull();
    expect(malformed.diskAccounting?.npmCache).toEqual({
      apparentBytes: null,
      allocatedBytes: null,
      basis: "ephemeral-fresh-install-cache",
    });
    expect(malformed.diskAccounting?.python).toEqual({
      cacheDisabled: false,
      hardlinksCountedOnce: false,
    });
    expect(malformed.diskAccounting?.notes).toEqual(["ok"]);

    const badApparent = parseProbeOutput(
      probeLine(
        basePayload({
          diskAccounting: {
            apparentBytes: Number.NaN,
            allocatedBytes: 123,
          },
        })
      ),
      ""
    );
    expect(badApparent.diskBytes).toBe(1_000_000);
    expect(badApparent.diskAccounting).toBeUndefined();

    const legacy = parseProbeOutput(probeLine(basePayload()), "");
    expect(legacy.diskBytes).toBe(1_000_000);
    expect(legacy.diskAccounting).toBeUndefined();
    expect(legacy.opportunityMetadata).toBeUndefined();
  });

  it("builds a legacy-safe breakdown with no fabricated block totals", () => {
    const legacy = buildReceiptDiskBreakdown(makeReceipt());
    expect(legacy.available).toBe(false);
    expect(legacy.primaryApparentBytes).toBe(1_000_000);
    expect(legacy.allocatedBytes).toBeNull();
    expect(legacy.allocationUnitBytes).toBeNull();
    expect(legacy.allocationMethod).toBeNull();
    expect(legacy.npmCache).toBeNull();
    expect(legacy.python).toBeNull();
    expect(legacy.notes.join(" ")).toMatch(/no block total is fabricated/i);

    const partialWithBadData = buildReceiptDiskBreakdown(
      makeReceipt({
        status: "TIMED_OUT_HEAVY",
        diskAccounting: {
          apparentBytes: 123,
          allocatedBytes: 99,
          allocationUnitBytes: 512,
          allocationMethod: "gnu-du-B1",
          npmCache: null,
          python: null,
          notes: ["should be ignored"],
        },
      })
    );
    expect(partialWithBadData.available).toBe(false);
    expect(partialWithBadData.primaryApparentBytes).toBeNull();
    expect(partialWithBadData.allocatedBytes).toBeNull();
    expect(partialWithBadData.notes.join(" ")).toMatch(/partial\/unmeasured/i);
  });

  it("exports disk breakdown in receipt JSON and keeps the primary footprint unchanged", () => {
    const receipt = makeReceipt({
      diskAccounting: {
        apparentBytes: 1_000_000,
        allocatedBytes: 0,
        allocationUnitBytes: 512,
        allocationMethod: "gnu-du-B1",
        npmCache: {
          apparentBytes: 50_000,
          allocatedBytes: 49_152,
          basis: "ephemeral-fresh-install-cache",
        },
        python: null,
        notes: ["Primary apparent bytes stay separate from allocated bytes."],
      },
    });
    const report = buildReceiptReport(receipt, {
      origin: "https://boottax.example",
    }) as {
      measurement: { measured: Record<string, unknown> };
      diskBreakdown: Record<string, unknown>;
    };
    expect(report.measurement.measured).toEqual({
      installedBytes: 1_000_000,
      dependencyCount: 2,
      fileCount: 10,
      coldInstallMs: 500,
      importCheckMs: 12,
      coldBootMs: 512,
    });
    expect(report.diskBreakdown).toMatchObject({
      available: true,
      primaryApparentBytes: 1_000_000,
      allocatedBytes: 0,
      allocationUnitBytes: 1,
      allocationMethod: "gnu-du-B1",
      npmCache: {
        apparentBytes: 50_000,
        allocatedBytes: 49_152,
        basis: "ephemeral-fresh-install-cache",
      },
      python: null,
    });
    expect(JSON.stringify(report)).not.toContain("NaN");

    const legacyReport = buildReceiptReport(makeReceipt()) as {
      diskBreakdown: { available: boolean; allocatedBytes: number | null };
    };
    expect(legacyReport.diskBreakdown.available).toBe(false);
    expect(legacyReport.diskBreakdown.allocatedBytes).toBeNull();
  });

  it("uses safe probe instrumented paths for npm and Python offline fixtures", () => {
    const npm = buildNpmProbeScript("demo@1.2.3", "demo", false);
    expect(npm).toContain('DISK_BYTES="$(du -sb node_modules');
    expect(npm).toContain('du -s -B1 node_modules');
    expect(npm).toContain('du -sb "$CACHE_DIR"');
    expect(npm).toContain('du -s -B1 "$CACHE_DIR"');
    expect(npm).toContain("opportunityMetadata");
    expect(npm).toContain("diskAccounting");
    expect(npm).toContain("ephemeral-fresh-install-cache");
    expect(npm).toContain("scanComplete");
    expect(npm).toContain("declaredOptionalDependencies");
    expect(npm).toContain("binding.gyp");
    expect(npm).toContain("node_modules/@");

    const pypi = buildPypiProbeScript("demo==1.2.3", "demo", false);
    expect(pypi).toContain("st_blocks");
    expect(pypi).toContain("* 512");
    expect(pypi).toContain("seen_inodes");
    expect(pypi).toContain("hardlinksCountedOnce");
    expect(pypi).toContain("cacheDisabled");
    expect(pypi).toContain("diskAccounting");
    expect(pypi).not.toContain("npm_config_omit");
  });
});
