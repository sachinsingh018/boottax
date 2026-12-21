import { describe, expect, it } from "vitest";
import {
  buildNpmProbeScript,
  buildPypiProbeScript,
  parseProbeOutput,
} from "../lib/probes";

describe("bundled CA trust store detection", () => {
  it("preserves, sanitizes, deduplicates, and caps caBundles in parseProbeOutput", () => {
    const raw = Array.from({ length: 12 }, (_, idx) =>
      idx === 0 ? "certifi/cacert.pem\u0007" : `pkg-${idx}/cacert.pem`
    );
    raw.push("certifi/cacert.pem");
    const stdout = [
      '__BOOTTAX_JSON__:' +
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
        }),
    ].join("\n");

    const parsed = parseProbeOutput(stdout, "");
    expect(parsed.caBundles).toHaveLength(10);
    expect(parsed.caBundles?.[0]).toBe("certifi/cacert.pem");
    expect(new Set(parsed.caBundles).size).toBe(10);
  });

  it("omits caBundles when none are present", () => {
    const stdout =
      '__BOOTTAX_JSON__:' +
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
      });

    const parsed = parseProbeOutput(stdout, "");
    expect(parsed.caBundles).toBeUndefined();
  });

  it("emits CA bundle detection in both npm and PyPI probe scripts", () => {
    const npmScript = buildNpmProbeScript("zod@4.0.0", "zod", false, false);
    const pypiScript = buildPypiProbeScript("certifi==2026.1.1", "certifi", false);

    expect(npmScript).toContain("CA_BUNDLE_NAMES");
    expect(npmScript).toContain("cacert.pem");
    expect(npmScript).toContain("-----BEGIN CERTIFICATE-----");

    expect(pypiScript).toContain("ca_bundle_names");
    expect(pypiScript).toContain("cacert.pem");
    expect(pypiScript).toContain("-----BEGIN CERTIFICATE-----");
  });
});
