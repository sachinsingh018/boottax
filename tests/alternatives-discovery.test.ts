import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  getAllDiscoveredAlternatives,
  getAlternativesDatasetAttribution,
  getAlternativesDatasetCounts,
  getDiscoveredAlternatives,
  getDiscoveredNativeSuggestions,
  isDiscoveredAlternative,
  sanitizeAlternativePackageName,
} from "@/lib/alternatives.server";
import { getCuratedAlternatives } from "@/lib/alternatives";
import {
  handleAdviceRequest,
  type AdviceDeps,
} from "@/lib/advice.server";
import { BYTES_PER_MB } from "@/lib/decision";
import type { Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;
const FIXED_DATE = "2026-12-19T10:00:00.000Z";

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "pkgBase1234",
    ecosystem: "npm",
    pkg: "express",
    requestedSpec: "express",
    resolvedVersion: "5.1.0",
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 4 * MB,
    depCount: 5,
    fileCount: 100,
    installMs: 2000,
    importMs: 40,
    coldBootMs: 2040,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 400,
    fallbackReason: null,
    createdAt: FIXED_DATE,
    ...overrides,
  };
}

function mockDeps(options: {
  byId?: Record<string, Receipt | null>;
  byLatest?: Record<string, Receipt | null>;
}) {
  const receiptCalls: string[] = [];
  const cacheCalls: Array<{ ecosystem: string; pkg: string }> = [];
  const deps: AdviceDeps = {
    async getReceiptById(id) {
      receiptCalls.push(id);
      return options.byId?.[id] ?? null;
    },
    async getLatestCachedReceipt(ecosystem, pkg) {
      cacheCalls.push({ ecosystem, pkg });
      return options.byLatest?.[`${ecosystem}:${pkg}`] ?? null;
    },
  };
  return { deps, receiptCalls, cacheCalls };
}

describe("normalized module-replacements dataset", () => {
  it("preserves attribution, license, revision and source URLs", () => {
    const attribution = getAlternativesDatasetAttribution();
    expect(attribution.project).toBe("e18e/module-replacements");
    expect(attribution.license).toBe("MIT");
    expect(attribution.repositoryUrl).toBe(
      "https://github.com/e18e/module-replacements"
    );
    expect(attribution.upstreamRevision).toMatch(/^[0-9a-f]{40}$/);
    expect(attribution.sourceUrl).toBeUndefined();
    expect(attribution.sourceUrls?.preferred).toContain(
      attribution.upstreamRevision
    );
    expect(attribution.sourceUrls?.native).toContain(
      attribution.upstreamRevision
    );
    expect(attribution.licenseUrl).toContain("/LICENSE");

    const counts = getAlternativesDatasetCounts();
    expect(counts.preferredMappings).toBe(489);
    expect(counts.nativeMappings).toBe(365);
    expect(Number(counts.packageAlternatives)).toBeGreaterThan(400);
    expect(Number(counts.nativeApis)).toBeGreaterThan(400);
    expect(counts.registryVerifiedCandidates).toBeGreaterThan(100);
  });

  it("never places invalid or unverified names in package alternatives", () => {
    const dataset = JSON.parse(
      readFileSync(new URL("../lib/alternatives.dataset.json", import.meta.url), "utf8")
    ) as {
      packages: Record<
        string,
        {
          alternatives: Array<{
            pkg: string;
            registryVerified: boolean;
            registryStatus: number;
          }>;
        }
      >;
    };
    for (const [sourcePkg, entry] of Object.entries(dataset.packages)) {
      for (const alternative of entry.alternatives) {
        expect(alternative.registryVerified, `${sourcePkg} -> ${alternative.pkg}`).toBe(true);
        expect(alternative.registryStatus, `${sourcePkg} -> ${alternative.pkg}`).toBe(200);
        expect(sanitizeAlternativePackageName(alternative.pkg)).toBe(alternative.pkg);
        expect(alternative.pkg).not.toBe(sourcePkg);
        expect(alternative.pkg).not.toBe("day.js");
      }
    }
    expect(sanitizeAlternativePackageName("Teleport")).toBeNull();
    expect(sanitizeAlternativePackageName("node:fs")).toBeNull();
    expect(sanitizeAlternativePackageName("--env-file")).toBeNull();
    expect(sanitizeAlternativePackageName("process.loadEnvFile")).toBeNull();
    expect(sanitizeAlternativePackageName("zod@3.25.76")).toBeNull();
    expect(sanitizeAlternativePackageName("@Scope/Pkg")).toBeNull();
    expect(sanitizeAlternativePackageName("zod.")).toBeNull();
    expect(sanitizeAlternativePackageName("https://evil.example/pkg")).toBeNull();
    expect(sanitizeAlternativePackageName("@scope/pkg")).toBe("@scope/pkg");
  });
});

describe("directional multi-candidate discovery", () => {
  it("returns multiple candidates in upstream order and caps display at three", () => {
    expect(getAllDiscoveredAlternatives("npm", "express").map((a) => a.pkg)).toEqual([
      "h3",
      "@tinyhttp/app",
      "hono",
      "elysia",
      "polka",
    ]);
    expect(getDiscoveredAlternatives("npm", "express", 3).map((a) => a.pkg)).toEqual([
      "h3",
      "@tinyhttp/app",
      "hono",
    ]);
    expect(getDiscoveredAlternatives("npm", "moment").map((a) => a.pkg)).toEqual([
      "date-fns",
      "luxon",
      "dayjs",
    ]);
    expect(getAllDiscoveredAlternatives("npm", "moment").some((a) => a.pkg === "day.js")).toBe(false);
  });

  it("records upstream yup -> zod/mini as feature-of-package, not an alternative", () => {
    expect(getDiscoveredAlternatives("npm", "yup").map((item) => item.pkg)).toEqual([
      "valibot",
      "superstruct",
    ]);
    const suggestions = getDiscoveredNativeSuggestions("npm", "yup");
    expect(
      suggestions.some(
        (item) => item.name === "zod" && item.kind === "feature-of-package"
      )
    ).toBe(true);
  });

  it("keeps mappings directional while preserving manual bidirectional pairs", () => {
    expect(isDiscoveredAlternative("npm", "express", "hono")).toBe(true);
    expect(isDiscoveredAlternative("npm", "hono", "express")).toBe(false);
    expect(getAllDiscoveredAlternatives("npm", "hono")).toEqual([]);

    expect(isDiscoveredAlternative("npm", "moment", "date-fns")).toBe(true);
    expect(isDiscoveredAlternative("npm", "date-fns", "moment")).toBe(false);

    expect(
      getCuratedAlternatives("npm", "zod").map((a) => a.partnerPkg)
    ).toEqual(["valibot"]);
    expect(
      getCuratedAlternatives("npm", "valibot").map((a) => a.partnerPkg)
    ).toEqual(["zod"]);
    expect(isDiscoveredAlternative("npm", "zod", "valibot")).toBe(true);
    expect(isDiscoveredAlternative("npm", "valibot", "zod")).toBe(true);
  });

  it("separates native APIs, removals and non-package suggestions from npm packages", () => {
    expect(getDiscoveredAlternatives("npm", "dotenv")).toEqual([]);
    const dotenvNative = getDiscoveredNativeSuggestions("npm", "dotenv");
    expect(dotenvNative.map((item) => item.name)).toEqual([
      "process.loadEnvFile",
      "--env-file",
    ]);
    expect(dotenvNative.every((item) => item.kind === "native")).toBe(true);

    expect(getDiscoveredAlternatives("npm", "read-pkg").map((a) => a.pkg)).toEqual([
      "pkg-types",
    ]);
    const readPkgNative = getDiscoveredNativeSuggestions("npm", "read-pkg");
    expect(readPkgNative).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "node:fs", kind: "documented-non-package" }),
      ])
    );
    expect(readPkgNative.some((item) => item.name === "pkg-types" && item.kind === "native")).toBe(false);

    expect(getDiscoveredAlternatives("npm", "portal-vue")).toEqual([]);
    expect(getDiscoveredNativeSuggestions("npm", "portal-vue").map((item) => item.name)).toEqual([
      "Teleport",
    ]);
    expect(getDiscoveredNativeSuggestions("npm", "portal-vue")[0]?.kind).toBe(
      "documented-non-package"
    );

    expect(getDiscoveredAlternatives("npm", "clean-webpack-plugin")).toEqual([]);
    expect(
      getDiscoveredNativeSuggestions("npm", "clean-webpack-plugin")
    ).toEqual([
      expect.objectContaining({ name: "webpack", kind: "feature-of-package" }),
    ]);

    expect(getDiscoveredAlternatives("npm", "lodash").map((a) => a.pkg)).toEqual([
      "es-toolkit",
      "remeda",
      "radash",
    ]);
    expect(
      getDiscoveredNativeSuggestions("npm", "lodash").map((item) => item.kind)
    ).toContain("removal");

    const momentNative = getDiscoveredNativeSuggestions("npm", "moment");
    expect(momentNative.map((item) => item.name)).toEqual([
      "Date",
      "Temporal",
      "day.js",
    ]);
    expect(momentNative[2]?.kind).toBe("unverified-registry");
  });
});

describe("multi-alternative advice responses", () => {
  it("returns measured and missing alternatives without launching VMs", async () => {
    const momentBase = makeReceipt({
      id: "moment12345",
      pkg: "moment",
      requestedSpec: "moment",
      resolvedVersion: "2.30.1",
      diskBytes: 6 * MB,
      depCount: 1,
      installMs: 1200,
      hasInstallScripts: true,
    });
    const dateFns = makeReceipt({
      id: "datefns1234",
      pkg: "date-fns",
      requestedSpec: "date-fns",
      resolvedVersion: "4.1.0",
      diskBytes: 3 * MB,
      depCount: 0,
      installMs: 900,
      importMs: 12,
      hasInstallScripts: false,
    });
    const { deps, cacheCalls } = mockDeps({
      byId: { moment12345: momentBase },
      byLatest: { "npm:date-fns": dateFns },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=moment12345"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("ready");
    expect(out.body.base?.id).toBe("moment12345");
    expect(out.body.candidate?.pkg).toBe("date-fns");
    expect(out.body.delta?.savedBytes).toBe(3 * MB);
    expect(out.body.alternatives).toHaveLength(3);
    expect(out.body.alternatives?.map((a) => [a.pkg, a.status])).toEqual([
      ["date-fns", "measured"],
      ["luxon", "missing"],
      ["dayjs", "missing"],
    ]);
    const missing = out.body.alternatives?.[1];
    expect(missing?.candidate).toBeUndefined();
    expect(missing?.delta).toBeUndefined();
    expect(missing?.caveat).toContain("APIs");
    expect(missing?.attribution.project).toBe("e18e/module-replacements");
    expect(missing?.attribution.license).toBe("MIT");
    expect(missing?.attribution.sourceUrl).toContain("preferred.json");

    expect(out.body.nativeApis?.map((n) => [n.name, n.kind])).toEqual([
      ["Date", "native"],
      ["Temporal", "native"],
      ["day.js", "unverified-registry"],
    ]);
    expect(out.body.attribution?.project).toBe("e18e/module-replacements");
    expect(out.body.attribution?.license).toBe("MIT");
    expect(out.body.attribution?.upstreamRevision).toMatch(/^[0-9a-f]{40}$/);
    // day.js is rejected by the registry check and never measured/fetched.
    expect(cacheCalls).toEqual([
      { ecosystem: "npm", pkg: "date-fns" },
      { ecosystem: "npm", pkg: "luxon" },
      { ecosystem: "npm", pkg: "dayjs" },
    ]);
  });

  it("caps candidates at three and returns explicit missing alternatives", async () => {
    const expressBase = makeReceipt({ id: "express1234", pkg: "express" });
    const { deps, cacheCalls } = mockDeps({
      byId: { express1234: expressBase },
      byLatest: {},
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=express1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("missing");
    expect(out.body.missingPkg).toBe("h3");
    expect(out.body.candidate).toBeUndefined();
    expect(out.body.delta).toBeUndefined();
    expect(out.body.alternatives?.map((a) => [a.pkg, a.status])).toEqual([
      ["h3", "missing"],
      ["@tinyhttp/app", "missing"],
      ["hono", "missing"],
    ]);
    expect(out.body.alternatives?.every((a) => a.delta === undefined)).toBe(true);
    expect(cacheCalls).toEqual([
      { ecosystem: "npm", pkg: "h3" },
      { ecosystem: "npm", pkg: "@tinyhttp/app" },
      { ecosystem: "npm", pkg: "hono" },
    ]);
    expect(out.body.alternatives?.every((a) => a.caveat.length > 0)).toBe(true);
  });

  it("keeps partial cached candidates out of savings calculations", async () => {
    const expressBase = makeReceipt({ id: "express1234", pkg: "express" });
    const h3Timeout = makeReceipt({
      id: "h3timeout1",
      pkg: "h3",
      requestedSpec: "h3",
      resolvedVersion: "1.15.0",
      status: "TIMED_OUT_HEAVY",
    });
    const tiny = makeReceipt({
      id: "tinyapp123",
      pkg: "@tinyhttp/app",
      requestedSpec: "@tinyhttp/app",
      resolvedVersion: "3.0.0",
      diskBytes: 2 * MB,
      depCount: 2,
      installMs: 1000,
    });
    const { deps } = mockDeps({
      byId: { express1234: expressBase },
      byLatest: {
        "npm:h3": h3Timeout,
        "npm:@tinyhttp/app": tiny,
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=express1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("ready");
    expect(out.body.candidate?.pkg).toBe("@tinyhttp/app");
    expect(out.body.alternatives?.map((a) => [a.pkg, a.status])).toEqual([
      ["h3", "partial"],
      ["@tinyhttp/app", "measured"],
      ["hono", "missing"],
    ]);
    expect(out.body.alternatives?.[0]?.delta).toBeUndefined();
    expect(out.body.delta?.savedBytes).toBe(2 * MB);
  });

  it("returns native-only state for packages without verified npm alternatives", async () => {
    const dotenvBase = makeReceipt({
      id: "dotenv1234",
      pkg: "dotenv",
      requestedSpec: "dotenv",
      resolvedVersion: "16.4.7",
    });
    const { deps, cacheCalls } = mockDeps({
      byId: { dotenv1234: dotenvBase },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=dotenv1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("native");
    expect(out.body.candidate).toBeUndefined();
    expect(out.body.delta).toBeUndefined();
    expect(out.body.alternatives).toBeUndefined();
    expect(out.body.nativeApis?.map((n) => [n.name, n.kind])).toEqual([
      ["process.loadEnvFile", "native"],
      ["--env-file", "native"],
    ]);
    expect(out.body.attribution?.license).toBe("MIT");
    expect(out.body.attribution?.upstreamRevision).toMatch(/^[0-9a-f]{40}$/);
    expect(cacheCalls).toEqual([]);
  });

  it("keeps invalid manifest names out of alternatives for read-pkg and portal-vue", async () => {
    const readPkgBase = makeReceipt({
      id: "readpkg1234",
      pkg: "read-pkg",
      requestedSpec: "read-pkg",
      resolvedVersion: "9.0.0",
    });
    const { deps, cacheCalls } = mockDeps({
      byId: { readpkg1234: readPkgBase },
      byLatest: {},
    });
    const readPkg = await handleAdviceRequest(
      new URLSearchParams("receiptId=readpkg1234"),
      deps
    );
    expect(readPkg.body.alternatives?.map((a) => a.pkg)).toEqual(["pkg-types"]);
    expect(
      readPkg.body.nativeApis?.some(
        (n) => n.name === "node:fs" && n.kind === "documented-non-package"
      )
    ).toBe(true);
    expect(readPkg.body.alternatives?.some((a) => a.pkg === "node:fs")).toBe(false);
    expect(cacheCalls).toEqual([{ ecosystem: "npm", pkg: "pkg-types" }]);

    const portalBase = makeReceipt({
      id: "portal12345",
      pkg: "portal-vue",
      requestedSpec: "portal-vue",
      resolvedVersion: "2.1.7",
    });
    const portalDeps = mockDeps({ byId: { portal12345: portalBase } });
    const portal = await handleAdviceRequest(
      new URLSearchParams("receiptId=portal12345"),
      portalDeps.deps
    );
    expect(portal.body.state).toBe("native");
    expect(portal.body.alternatives).toBeUndefined();
    expect(portal.body.nativeApis?.map((n) => [n.name, n.kind])).toEqual([
      ["Teleport", "documented-non-package"],
    ]);
  });

  it("supports directional agent discovery and reject reverse arbitrary pairs", async () => {
    const expressBase = makeReceipt({ id: "express1234", pkg: "express" });
    const h3 = makeReceipt({
      id: "h3receipt1",
      pkg: "h3",
      requestedSpec: "h3",
      resolvedVersion: "1.15.0",
      diskBytes: 1 * MB,
      depCount: 1,
      installMs: 800,
    });
    const tinyTimeout = makeReceipt({
      id: "tinyapp123",
      pkg: "@tinyhttp/app",
      requestedSpec: "@tinyhttp/app",
      resolvedVersion: "3.0.0",
      status: "TIMED_OUT_HEAVY",
    });
    const { deps, cacheCalls } = mockDeps({
      byLatest: {
        "npm:express": expressBase,
        "npm:h3": h3,
        "npm:@tinyhttp/app": tinyTimeout,
      },
    });
    const discovery = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=express&underMB=2"),
      deps
    );
    expect(discovery.status).toBe(200);
    expect(discovery.body.state).toBe("ready");
    expect(discovery.body.candidate?.pkg).toBe("h3");
    expect(discovery.body.budget?.winner).toBe("candidate");
    expect(discovery.body.alternatives?.map((a) => [a.pkg, a.status])).toEqual([
      ["h3", "measured"],
      ["@tinyhttp/app", "partial"],
      ["hono", "missing"],
    ]);
    expect(cacheCalls.map((c) => c.pkg)).toEqual([
      "express",
      "h3",
      "@tinyhttp/app",
      "hono",
    ]);

    const hono = makeReceipt({
      id: "honoreceipt",
      pkg: "hono",
      requestedSpec: "hono",
      resolvedVersion: "4.6.9",
      diskBytes: 2 * MB,
    });
    const explicit = mockDeps({
      byLatest: { "npm:express": expressBase, "npm:hono": hono },
    });
    const allowed = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=express&against=hono"),
      explicit.deps
    );
    expect(allowed.status).toBe(200);
    expect(allowed.body.state).toBe("ready");
    expect(explicit.cacheCalls.map((c) => c.pkg)).toEqual(["express", "hono"]);

    const reverse = mockDeps({ byLatest: {} });
    const rejected = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=hono&against=express"),
      reverse.deps
    );
    expect(rejected.status).toBe(400);
    expect(rejected.body.state).toBe("invalid");
    expect(reverse.cacheCalls).toEqual([]);
  });

  it("returns missing receipt baseline without reading candidate caches", async () => {
    const { deps, cacheCalls } = mockDeps({ byLatest: {} });
    const out = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=express"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("missing");
    expect(out.body.missingPkg).toBe("express");
    expect(cacheCalls).toEqual([{ ecosystem: "npm", pkg: "express" }]);
  });
});
