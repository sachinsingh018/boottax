import { describe, expect, it } from "vitest";
import {
  buildNpmProbeScript,
  buildPypiProbeScript,
  parseProbeOutput,
} from "../lib/probes";

const VALID_SHA = "a".repeat(64);
const VALID_SHA_2 = "b".repeat(64);

describe("bundled CA trust store, file-type breakdown & sandbox env", () => {
  it("preserves, sanitizes, deduplicates, and caps caBundles and caBundleEntries", () => {
    const raw = Array.from({ length: 12 }, (_, idx) =>
      idx === 0 ? "certifi/cacert.pem\u0007" : `pkg-${idx}/cacert.pem`
    );
    raw.push("certifi/cacert.pem");
    const stdout = [
      "__BOOTTAX_JSON__:" +
        JSON.stringify({
          resolvedVersion: "2026.1.1",
          diskBytes: 1234,
          depCount: 1,
          fileCount: 5,
          installMs: 100,
          importMs: 10,
          topHeavyDeps: [],
          installHooks: [],
          egressHosts: [],
          caBundles: raw,
          caBundleEntries: [
            { path: "certifi/cacert.pem\u0007", sha256: VALID_SHA },
            { path: "certifi/cacert.pem", sha256: VALID_SHA },
            { path: "bad/sha.pem", sha256: "not-hex" },
            { path: "jre/lib/security/cacerts", sha256: VALID_SHA_2 },
          ],
          fileTypeBreakdown: {
            runtimeBytes: 1000,
            sourceAndTestsBytes: 2000,
            typesBytes: 300,
            otherBytes: 40,
          },
          sandboxEnv: {
            os: "linux",
            arch: "x64",
            runtime: "node 22.12.0",
            installer: "npm 10.9.0",
          },
        }),
    ].join("\n");

    const parsed = parseProbeOutput(stdout, "");
    expect(parsed.caBundles).toHaveLength(10);
    expect(parsed.caBundles?.[0]).toBe("certifi/cacert.pem");
    expect(new Set(parsed.caBundles).size).toBe(10);

    expect(parsed.caBundleEntries).toEqual([
      { path: "certifi/cacert.pem", sha256: VALID_SHA },
      { path: "jre/lib/security/cacerts", sha256: VALID_SHA_2 },
    ]);
    expect(parsed.fileTypeBreakdown).toEqual({
      runtimeBytes: 1000,
      sourceAndTestsBytes: 2000,
      typesBytes: 300,
      otherBytes: 40,
    });
    expect(parsed.sandboxEnv).toEqual({
      os: "linux",
      arch: "x64",
      runtime: "node 22.12.0",
      installer: "npm 10.9.0",
    });
  });

  it("omits caBundles, fileTypeBreakdown, and sandboxEnv when absent/invalid", () => {
    const stdout =
      "__BOOTTAX_JSON__:" +
      JSON.stringify({
        resolvedVersion: "1.0.0",
        diskBytes: 100,
        depCount: 0,
        fileCount: 1,
        installMs: 50,
        importMs: 5,
        topHeavyDeps: [],
        installHooks: [],
        egressHosts: [],
        caBundles: [],
        fileTypeBreakdown: { runtimeBytes: -1 },
        sandboxEnv: { os: "linux" },
      });

    const parsed = parseProbeOutput(stdout, "");
    expect(parsed.caBundles).toBeUndefined();
    expect(parsed.caBundleEntries).toBeUndefined();
    expect(parsed.fileTypeBreakdown).toBeUndefined();
    expect(parsed.sandboxEnv).toBeUndefined();
  });

  it("emits CA bundle + sha256 + fileTypeBreakdown + sandboxEnv in npm and PyPI probes", () => {
    const npmScript = buildNpmProbeScript("zod@4.0.0", "zod", false, false);
    const pypiScript = buildPypiProbeScript("certifi==2026.1.1", "certifi", false);

    expect(npmScript).toContain("CA_BUNDLE_NAMES");
    expect(npmScript).toContain("'cacerts'");
    expect(npmScript).toContain("sha256");
    expect(npmScript).toContain("fileTypeBreakdown");
    expect(npmScript).toContain("sandboxEnv");

    expect(pypiScript).toContain("ca_bundle_names");
    expect(pypiScript).toContain("'cacerts'");
    expect(pypiScript).toContain("hashlib.sha256");
    expect(pypiScript).toContain("fileTypeBreakdown");
    expect(pypiScript).toContain("sandboxEnv");
  });
});
