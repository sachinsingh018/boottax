import { describe, expect, it } from "vitest";
import {
  CURATED_PAIRS,
  getCuratedAlternative,
  getSupportedPair,
  identityKey,
  normalizePackageName,
} from "@/lib/alternatives";
import {
  BYTES_PER_MB,
  compareMeasured,
  decideSupportedPair,
  dedupeLatestMeasured,
  describeDepDelta,
  describeDiskDelta,
  describeTimeDelta,
  formatPkgWithVersion,
  meetsBudget,
  mbToBytesNormalized,
  normalizeBudget,
  toCompactEvidence,
  validateCompactEvidence,
  type CompactEvidence,
} from "@/lib/decision";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "abc12345xy",
    ecosystem: "npm",
    pkg: "zod",
    requestedSpec: "zod",
    resolvedVersion: "3.25.76",
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 3 * MB,
    depCount: 2,
    fileCount: 100,
    installMs: 1200,
    importMs: 40,
    coldBootMs: 1240,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 800,
    fallbackReason: null,
    createdAt: "2026-12-18T10:00:00.000Z",
    ...overrides,
  };
}

function makeEvidence(overrides: Partial<CompactEvidence> = {}): CompactEvidence {
  return {
    id: "abc12345xy",
    ecosystem: "npm",
    pkg: "zod",
    resolvedVersion: "3.25.76",
    createdAt: "2026-12-18T10:00:00.000Z",
    diskBytes: 3 * MB,
    depCount: 2,
    installMs: 1200,
    hasInstallScripts: false,
    status: "MEASURED",
    ...overrides,
  };
}

describe("curated alternatives list", () => {
  it("contains zod <-> valibot for npm only", () => {
    expect(CURATED_PAIRS).toHaveLength(1);
    const zodAlt = getCuratedAlternative("npm", "zod");
    expect(zodAlt).not.toBeNull();
    expect(zodAlt?.partnerPkg).toBe("valibot");
    expect(zodAlt?.category).toBe("Schema validation");
    expect(zodAlt?.caveat).toContain("Different APIs");

    const valibotAlt = getCuratedAlternative("npm", "Valibot");
    expect(valibotAlt?.partnerPkg).toBe("zod");
  });

  it("does not infer pairs from names or cross ecosystems", () => {
    expect(getCuratedAlternative("pypi", "zod")).toBeNull();
    expect(getCuratedAlternative("npm", "express")).toBeNull();
    expect(getCuratedAlternative("npm", "@playwright/mcp")).toBeNull();
    expect(getSupportedPair("npm", "zod", "express")).toBeNull();
    expect(getSupportedPair("pypi", "zod", "valibot")).toBeNull();
  });

  it("matches supported pairs in either order", () => {
    expect(getSupportedPair("npm", "zod", "valibot")?.id).toBe("npm-zod-valibot");
    expect(getSupportedPair("npm", "valibot", "zod")?.id).toBe("npm-zod-valibot");
    expect(getSupportedPair("npm", "zod", "zod")).toBeNull();
  });

  it("normalizes package names per ecosystem", () => {
    expect(normalizePackageName("npm", " @Scope/Pkg ")).toBe("@scope/pkg");
    expect(normalizePackageName("pypi", "My_Pkg.Name")).toBe("my-pkg-name");
    expect(identityKey("npm", "zod")).not.toBe(identityKey("pypi", "zod"));
  });
});

describe("compact evidence", () => {
  it("builds compact evidence without mutating the receipt", () => {
    const receipt = makeReceipt({
      pkg: "@scope/pkg",
      requestedSpec: "@scope/pkg@1.2.3",
      resolvedVersion: "1.2.3",
      installMs: 0,
    });
    const snapshot = structuredClone(receipt);
    const result = toCompactEvidence(receipt);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      id: "abc12345xy",
      ecosystem: "npm",
      pkg: "@scope/pkg",
      resolvedVersion: "1.2.3",
      createdAt: "2026-12-18T10:00:00.000Z",
      diskBytes: 3 * MB,
      depCount: 2,
      installMs: 0,
      hasInstallScripts: false,
      status: "MEASURED",
    });
    expect(receipt).toEqual(snapshot);
  });

  it("omits unknown optional values", () => {
    const receipt = makeReceipt({
      installMs: null as unknown as number,
      hasInstallScripts: undefined as unknown as boolean,
    });
    const result = toCompactEvidence(receipt);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect("installMs" in result.value).toBe(false);
    expect("hasInstallScripts" in result.value).toBe(false);
  });

  it("rejects fallback, failed, malformed and version-mismatched receipts", () => {
    expect(toCompactEvidence(makeReceipt({ status: "TIMED_OUT_HEAVY" })).ok).toBe(
      false
    );
    expect(toCompactEvidence(makeReceipt({ status: "FAILED" })).ok).toBe(false);
    expect(toCompactEvidence(makeReceipt({ id: "bad" })).ok).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ id: undefined as unknown as string })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ id: 123456789 as unknown as string })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ resolvedVersion: "01.2.3" })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ resolvedVersion: "1.2.3-.." })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ resolvedVersion: "1.2.3+." })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ createdAt: "9999" })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ createdAt: "2026-02-30T00:00:00.000Z" })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ createdAt: "2026-12-18 10:00:00" })).ok
    ).toBe(false);
    expect(toCompactEvidence(makeReceipt({ diskBytes: 0 })).ok).toBe(false);
    expect(toCompactEvidence(makeReceipt({ diskBytes: -5 })).ok).toBe(false);
    expect(toCompactEvidence(makeReceipt({ diskBytes: 1.5 })).ok).toBe(false);
    expect(toCompactEvidence(makeReceipt({ diskBytes: Number.NaN })).ok).toBe(false);
    expect(
      toCompactEvidence(makeReceipt({ diskBytes: Number.MAX_SAFE_INTEGER + 1 })).ok
    ).toBe(false);
    expect(toCompactEvidence(makeReceipt({ depCount: -1 })).ok).toBe(false);
    expect(toCompactEvidence(makeReceipt({ createdAt: "not-a-date" })).ok).toBe(
      false
    );
    expect(
      toCompactEvidence(makeReceipt({ resolvedVersion: "latest" })).ok
    ).toBe(false);
    expect(
      toCompactEvidence(
        makeReceipt({ requestedSpec: "zod@3.22.0", resolvedVersion: "3.25.76" })
      ).ok
    ).toBe(false);
    expect(
      toCompactEvidence(
        makeReceipt({ requestedSpec: "valibot", resolvedVersion: "3.25.76" })
      ).ok
    ).toBe(false);
  });

  it("matches normalized npm pin case against the stored resolved version", () => {
    const matching = toCompactEvidence(
      makeReceipt({
        requestedSpec: "zod@1.0.0-beta",
        resolvedVersion: "1.0.0-beta",
      })
    );
    expect(matching.ok).toBe(true);
    // validatePackageSpec lowercases npm versions, so a stored resolved
    // prerelease with different case must still match its normalized pin.
    const caseNormalized = toCompactEvidence(
      makeReceipt({
        requestedSpec: "zod@1.0.0-beta",
        resolvedVersion: "1.0.0-BETA",
      })
    );
    expect(caseNormalized.ok).toBe(true);
    const mismatch = toCompactEvidence(
      makeReceipt({
        requestedSpec: "zod@1.0.0-beta",
        resolvedVersion: "1.0.0-rc.1",
      })
    );
    expect(mismatch.ok).toBe(false);
  });

  it("rejects conflicting evidence sharing a receipt ID", () => {
    const base = makeEvidence({ diskBytes: 2 * MB });
    const conflicting = makeEvidence({ diskBytes: 3 * MB });
    expect(compareMeasured(base, conflicting).ok).toBe(false);
    const identical = compareMeasured(base, { ...base });
    expect(identical.ok).toBe(true);
  });

  it("accepts a pinned requested spec only when it matches the resolved version", () => {
    const matching = toCompactEvidence(
      makeReceipt({ requestedSpec: "zod@3.25.76", resolvedVersion: "3.25.76" })
    );
    expect(matching.ok).toBe(true);
    const tag = toCompactEvidence(
      makeReceipt({ requestedSpec: "zod@latest", resolvedVersion: "3.25.76" })
    );
    expect(tag.ok).toBe(true);
    const pypi = toCompactEvidence(
      makeReceipt({
        ecosystem: "pypi",
        pkg: "mcp-server-fetch",
        requestedSpec: "mcp-server-fetch==2025.1.0",
        resolvedVersion: "2025.1.0",
      })
    );
    expect(pypi.ok).toBe(true);
  });

  it("validates compact evidence from untrusted input", () => {
    expect(validateCompactEvidence(makeEvidence()).ok).toBe(true);
    expect(validateCompactEvidence({ ...makeEvidence(), status: "FAILED" }).ok).toBe(
      false
    );
    expect(validateCompactEvidence({ ...makeEvidence(), diskBytes: "3" }).ok).toBe(
      false
    );
    expect(validateCompactEvidence({ ...makeEvidence(), pkg: "Zod" }).ok).toBe(false);
    expect(
      validateCompactEvidence({ ...makeEvidence(), resolvedVersion: "latest" }).ok
    ).toBe(false);
  });
});

describe("budget normalization", () => {
  it("converts decimal MB to integer bytes centrally", () => {
    expect(mbToBytesNormalized(3)).toEqual({ ok: true, value: 3 * MB });
    expect(mbToBytesNormalized(2.5)).toEqual({
      ok: true,
      value: Math.round(2.5 * MB),
    });
    expect(mbToBytesNormalized(0)).toEqual({ ok: true, value: 0 });
  });

  it("rejects negative, nonfinite, malformed and absurd budgets", () => {
    expect(mbToBytesNormalized(-1).ok).toBe(false);
    expect(mbToBytesNormalized(Number.NaN).ok).toBe(false);
    expect(mbToBytesNormalized(Number.POSITIVE_INFINITY).ok).toBe(false);
    expect(mbToBytesNormalized("3" as unknown as number).ok).toBe(false);
    expect(mbToBytesNormalized(1_000_000_000).ok).toBe(false);
    expect(normalizeBudget(undefined)).toEqual({ ok: true, value: null });
    expect(normalizeBudget(null)).toEqual({ ok: true, value: null });
    expect(normalizeBudget({ bytes: -1 }).ok).toBe(false);
    expect(normalizeBudget({ bytes: 1.5 }).ok).toBe(false);
    expect(normalizeBudget({ bytes: 5, mb: 5 } as unknown as { bytes: number }).ok).toBe(
      false
    );
    expect(normalizeBudget(5 as unknown as { bytes: number }).ok).toBe(false);
  });
});

describe("compareMeasured", () => {
  it("reports signed savings when candidate is smaller", () => {
    const base = makeEvidence({ diskBytes: 4 * MB, depCount: 5, installMs: 3000 });
    const candidate = makeEvidence({
      id: "cand12345",
      pkg: "valibot",
      diskBytes: MB,
      depCount: 0,
      installMs: 500,
    });
    const result = compareMeasured(base, candidate);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.savedBytes).toBe(3 * MB);
    expect(result.savedPct).toBe(75);
    expect(result.depDelta).toBe(-5);
    expect(result.installDeltaMs).toBe(-2500);
    expect(result.smaller).toBe("candidate");
    expect(result.budgetBytes).toBeNull();
    expect(result.baseFits).toBeNull();
    expect(result.candidateFits).toBeNull();
    expect(result.evidenceLinks.base.href).toBe("/r/abc12345xy");
    expect(result.evidenceLinks.candidate.href).toBe("/r/cand12345");
    expect(result.base.resolvedVersion).toBe("3.25.76");
  });

  it("reports negative savings when candidate is larger", () => {
    const base = makeEvidence({ diskBytes: MB, depCount: 0, installMs: 500 });
    const candidate = makeEvidence({
      id: "cand12345",
      pkg: "valibot",
      diskBytes: 4 * MB,
      depCount: 5,
      installMs: 3000,
    });
    const result = compareMeasured(base, candidate);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.savedBytes).toBe(-3 * MB);
    expect(result.savedPct).toBe(-300);
    expect(result.depDelta).toBe(5);
    expect(result.installDeltaMs).toBe(2500);
    expect(result.smaller).toBe("base");
    // Smaller package may be slower / have more deps.
    expect(describeTimeDelta(result.installDeltaMs).direction).toBe("slower");
    expect(describeDepDelta(result.depDelta).direction).toBe("more");
  });

  it("supports a smaller candidate that is slower and has more deps", () => {
    const base = makeEvidence({
      diskBytes: 4 * MB,
      depCount: 5,
      installMs: 3000,
    });
    const candidate = makeEvidence({
      id: "cand12345",
      pkg: "valibot",
      diskBytes: MB,
      depCount: 8,
      installMs: 5000,
    });
    const result = compareMeasured(base, candidate);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.savedBytes).toBe(3 * MB);
    expect(result.smaller).toBe("candidate");
    expect(result.depDelta).toBe(3);
    expect(describeDepDelta(result.depDelta).direction).toBe("more");
    expect(result.installDeltaMs).toBe(2000);
    expect(describeTimeDelta(result.installDeltaMs).direction).toBe("slower");
  });

  it("handles equal size as a tie", () => {
    const base = makeEvidence({ diskBytes: 2 * MB });
    const candidate = makeEvidence({
      id: "cand12345",
      pkg: "valibot",
      diskBytes: 2 * MB,
    });
    const result = compareMeasured(base, candidate);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.savedBytes).toBe(0);
    expect(result.savedPct).toBe(0);
    expect(result.smaller).toBe("tie");
  });

  it("uses strict < for the budget boundary", () => {
    const budget = 3 * MB;
    expect(meetsBudget(budget - 1, budget)).toBe(true);
    expect(meetsBudget(budget, budget)).toBe(false);
    expect(meetsBudget(budget + 1, budget)).toBe(false);

    const exact = compareMeasured(
      makeEvidence({ diskBytes: budget }),
      makeEvidence({ id: "cand12345", pkg: "valibot", diskBytes: budget - 1 }),
      { bytes: budget }
    );
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(exact.baseFits).toBe(false);
    expect(exact.candidateFits).toBe(true);

    const normalized = compareMeasured(
      makeEvidence({ diskBytes: 2 * MB }),
      makeEvidence({ id: "cand12345", pkg: "valibot", diskBytes: MB }),
      { mb: 2.5 }
    );
    expect(normalized.ok).toBe(true);
    if (!normalized.ok) return;
    expect(normalized.budgetBytes).toBe(Math.round(2.5 * MB));
    expect(normalized.baseFits).toBe(true);
  });

  it("avoids rounding a tiny positive difference to zero MB", () => {
    const result = compareMeasured(
      makeEvidence({ diskBytes: MB + 512 }),
      makeEvidence({ id: "cand12345", pkg: "valibot", diskBytes: MB }),
      null
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.savedBytes).toBe(512);
    const described = describeDiskDelta(result.savedBytes);
    expect(described.direction).toBe("smaller");
    expect(described.text).toBe("512 B smaller");
    expect(described.text).not.toMatch(/^0\s*MB/);
  });

  it("rejects malformed and missing evidence", () => {
    const good = makeEvidence();
    expect(compareMeasured(null as unknown as CompactEvidence, good).ok).toBe(false);
    expect(compareMeasured(good, undefined as unknown as CompactEvidence).ok).toBe(
      false
    );
    expect(
      compareMeasured({ ...good, diskBytes: -1 }, good).ok
    ).toBe(false);
    expect(
      compareMeasured(good, { ...good, status: "FAILED" as unknown as "MEASURED" })
        .ok
    ).toBe(false);
    expect(compareMeasured(good, good, { mb: -1 }).ok).toBe(false);
  });

  it("handles incomplete install time without claiming a time improvement", () => {
    const base = makeReceipt({ installMs: null as unknown as number });
    const candidate = makeReceipt({
      id: "cand12345",
      pkg: "valibot",
      requestedSpec: "valibot",
      installMs: 900,
    });
    const baseEvidence = toCompactEvidence(base);
    const candEvidence = toCompactEvidence(candidate);
    expect(baseEvidence.ok && candEvidence.ok).toBe(true);
    if (!baseEvidence.ok || !candEvidence.ok) return;
    const result = compareMeasured(baseEvidence.value, candEvidence.value);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.installDeltaMs).toBeNull();
    expect(describeTimeDelta(result.installDeltaMs)).toEqual({
      direction: "unknown",
      text: "Cold install time unavailable",
    });
  });

  it("treats null and 0 install times distinctly", () => {
    const zero = makeEvidence({ installMs: 0 });
    const other = makeEvidence({ id: "cand12345", pkg: "valibot", installMs: 500 });
    const result = compareMeasured(zero, other);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.installDeltaMs).toBe(500);
    expect(describeTimeDelta(-500)).toEqual({
      direction: "faster",
      text: "500 ms faster",
    });
  });

  it("keeps cross-ecosystem identities distinct and preserves scoped names", () => {
    const npmZod = makeEvidence({ ecosystem: "npm", pkg: "zod" });
    const pypiZod = makeEvidence({
      id: "pyzod12345",
      ecosystem: "pypi",
      pkg: "zod",
      resolvedVersion: "1.0.0",
    });
    expect(npmZod.pkg).toBe("zod");
    expect(identityKey(npmZod.ecosystem, npmZod.pkg)).not.toBe(
      identityKey(pypiZod.ecosystem, pypiZod.pkg)
    );
    const scoped = toCompactEvidence(
      makeReceipt({
        pkg: "@modelcontextprotocol/server-filesystem",
        requestedSpec: "@modelcontextprotocol/server-filesystem",
        resolvedVersion: "2025.1.0",
      })
    );
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;
    expect(scoped.value.pkg).toBe("@modelcontextprotocol/server-filesystem");
    expect(formatPkgWithVersion("npm", scoped.value.pkg, "2025.1.0")).toBe(
      "@modelcontextprotocol/server-filesystem@2025.1.0"
    );
    expect(formatPkgWithVersion("pypi", "mcp-server-fetch", "2025.1.0")).toBe(
      "mcp-server-fetch==2025.1.0"
    );
  });

  it("preserves a pinned historical baseline version and evidence links", () => {
    const base = makeEvidence({
      resolvedVersion: "3.22.0",
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    const candidate = makeEvidence({
      id: "cand12345",
      pkg: "valibot",
      resolvedVersion: "1.0.0",
    });
    const result = compareMeasured(base, candidate);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.base.resolvedVersion).toBe("3.22.0");
    expect(result.candidate.resolvedVersion).toBe("1.0.0");
    expect(result.evidenceLinks.base).toMatchObject({
      id: "abc12345xy",
      href: "/r/abc12345xy",
      version: "3.22.0",
    });
    expect(result.evidenceLinks.candidate).toMatchObject({
      id: "cand12345",
      href: "/r/cand12345",
      version: "1.0.0",
    });
  });
});

describe("decideSupportedPair", () => {
  const zod = makeEvidence({ diskBytes: 4 * MB, pkg: "zod" });
  const valibot = makeEvidence({
    id: "cand12345",
    pkg: "valibot",
    diskBytes: MB,
  });

  it("names the only side that fits the budget", () => {
    const decision = decideSupportedPair({
      base: zod,
      candidate: valibot,
      budget: { bytes: 2 * MB },
    });
    expect(decision.ok).toBe(true);
    expect(decision.winner).toBe("candidate");
    expect(decision.code).toBe("candidate-fits-only");
    expect(decision.pair?.id).toBe("npm-zod-valibot");

    const reversed = decideSupportedPair({
      base: valibot,
      candidate: zod,
      budget: { bytes: 2 * MB },
    });
    expect(reversed.winner).toBe("base");
    expect(reversed.code).toBe("base-fits-only");
  });

  it("names the smaller side when both fit, and tie on equal size", () => {
    const decision = decideSupportedPair({
      base: zod,
      candidate: valibot,
      budget: { mb: 10 },
    });
    expect(decision.winner).toBe("candidate");
    expect(decision.code).toBe("candidate-smaller");

    const tie = decideSupportedPair({
      base: zod,
      candidate: makeEvidence({ id: "cand12345", pkg: "valibot", diskBytes: 4 * MB }),
      budget: { mb: 10 },
    });
    expect(tie.winner).toBe("tie");
    expect(tie.code).toBe("tie");
  });

  it("says neither fits when both exceed the budget", () => {
    const decision = decideSupportedPair({
      base: zod,
      candidate: valibot,
      budget: { mb: 0.5 },
    });
    expect(decision.winner).toBe("none");
    expect(decision.code).toBe("neither-fits");
    expect(decision.comparison?.baseFits).toBe(false);
    expect(decision.comparison?.candidateFits).toBe(false);
  });

  it("without a budget picks smaller by disk for a supported pair", () => {
    const decision = decideSupportedPair({ base: zod, candidate: valibot });
    expect(decision.winner).toBe("candidate");
    expect(decision.code).toBe("candidate-smaller");
  });

  it("returns no winner when evidence is missing", () => {
    expect(
      decideSupportedPair({ base: zod, candidate: null })
    ).toMatchObject({ winner: "none", code: "missing-evidence", comparison: null });
    expect(
      decideSupportedPair({ base: null, candidate: valibot })
    ).toMatchObject({ winner: "none", code: "missing-evidence", comparison: null });
  });

  it("gives arbitrary non-equivalent pairs numeric comparison only", () => {
    const express = makeEvidence({
      id: "exp1234567",
      pkg: "express",
      diskBytes: 2 * MB,
    });
    const decision = decideSupportedPair({ base: zod, candidate: express });
    expect(decision.ok).toBe(true);
    expect(decision.winner).toBe("none");
    expect(decision.code).toBe("unsupported-pair");
    expect(decision.pair).toBeNull();
    expect(decision.comparison?.savedBytes).toBe(2 * MB);
  });

  it("rejects malformed evidence or budget", () => {
    const bad = decideSupportedPair({
      base: { ...zod, diskBytes: 0 },
      candidate: valibot,
    });
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe("invalid");
    const badBudget = decideSupportedPair({
      base: zod,
      candidate: valibot,
      budget: { mb: Number.NaN },
    });
    expect(badBudget.ok).toBe(false);
    expect(badBudget.code).toBe("invalid");
  });
});

describe("dedupeLatestMeasured", () => {
  it("excludes fallback/failed receipts and keeps latest per ecosystem+pkg", () => {
    const older = makeReceipt({
      id: "older12345",
      createdAt: "2026-01-01T00:00:00.000Z",
      diskBytes: 2 * MB,
    });
    const newer = makeReceipt({
      id: "newer12345",
      createdAt: "2026-02-01T00:00:00.000Z",
      diskBytes: 3 * MB,
    });
    const fallback = makeReceipt({
      id: "fallback12",
      status: "TIMED_OUT_HEAVY",
      createdAt: "2026-03-01T00:00:00.000Z",
      diskBytes: 5 * MB,
    });
    const failed = makeReceipt({
      id: "failed1234",
      status: "FAILED",
      createdAt: "2026-03-02T00:00:00.000Z",
    });
    const pypiZod = makeReceipt({
      id: "pypizod123",
      ecosystem: "pypi",
      pkg: "zod",
      requestedSpec: "zod==1.0.0",
      resolvedVersion: "1.0.0",
      createdAt: "2026-01-15T00:00:00.000Z",
    });
    const scoped = makeReceipt({
      id: "scoped1234",
      pkg: "@scope/pkg",
      requestedSpec: "@scope/pkg@1.0.0",
      resolvedVersion: "1.0.0",
      createdAt: "2026-02-10T00:00:00.000Z",
    });

    const ranked = dedupeLatestMeasured([
      older,
      fallback,
      newer,
      failed,
      pypiZod,
      scoped,
    ]);
    expect(ranked.map((e) => e.id)).toEqual([
      "scoped1234",
      "newer12345",
      "pypizod123",
    ]);
    expect(ranked.find((e) => e.id === "newer12345")?.diskBytes).toBe(3 * MB);
    expect(ranked.every((e) => e.status === "MEASURED")).toBe(true);
  });
});
