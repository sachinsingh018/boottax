import { describe, expect, it } from "vitest";
import { MCP_GUEST_CLIENT_SOURCE } from "@/lib/mcp-guest-source";
import {
  RUNTIME_SERIALIZATION_CONVENTION,
  RUNTIME_TOKEN_ESTIMATE_LABEL,
  RUNTIME_TOKEN_ESTIMATE_METHOD,
  buildRuntimeContextTax,
  computeRuntimeSelection,
  estimateTokensFromBytes,
  type RuntimeReport,
  type RuntimeToolMetric,
} from "@/lib/runtime-contract";
import {
  buildRuntimeAnalysisFilename,
  buildRuntimeAnalysisReport,
} from "@/lib/runtime-report";
import {
  getRuntimeProfile,
  RUNTIME_PROFILES,
  evaluateRuntimeEligibility,
} from "@/lib/runtime-allowlist";
import { buildRuntimeProbeScript } from "@/lib/runtime-probe";
import type { Receipt } from "@/lib/types";
import { BYTES_PER_MB } from "@/lib/decision";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");

function tool(
  name: string,
  serializedBytes: number
): RuntimeToolMetric {
  return {
    name,
    descriptionLength: name.length,
    descriptionTruncated: false,
    inputSchemaBytes: Math.floor(serializedBytes / 2),
    serializedBytes,
    schemaDepth: 3,
    schemaTruncated: false,
  };
}

function makeReceipt(): Receipt {
  return {
    id: "rtExport01",
    ecosystem: "npm",
    pkg: "@modelcontextprotocol/server-filesystem",
    requestedSpec: "@modelcontextprotocol/server-filesystem",
    resolvedVersion: "2.5.0",
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 4 * BYTES_PER_MB,
    depCount: 3,
    fileCount: 100,
    installMs: 1500,
    importMs: 40,
    coldBootMs: 1540,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 300,
    fallbackReason: null,
    createdAt: new Date(NOW - 60_000).toISOString(),
  };
}

function makeReport(overrides: Partial<RuntimeReport> = {}): RuntimeReport {
  const tools = [tool("read_file", 600), tool("list_directory", 400), tool("写文件", 100)];
  const context = buildRuntimeContextTax(
    {
      toolCount: tools.length,
      tools,
      totalSerializedBytes: 1100,
      complete: true,
      error: null,
    },
    true
  );
  return {
    schemaVersion: 1,
    kind: "boottax-runtime-report",
    receiptId: "rtExport01",
    package: {
      name: "@modelcontextprotocol/server-filesystem",
      resolvedVersion: "2.5.0",
      ecosystem: "npm",
    },
    measuredAt: "2026-12-19T11:58:00.000Z",
    status: "complete",
    reason: null,
    experiment: {
      packageName: "@modelcontextprotocol/server-filesystem",
      resolvedVersion: "2.5.0",
      strategy: "npm-install-then-stdio-mcp",
      entrypointBin: "mcp-server-filesystem",
      fixedArgs: [],
      requiresSandboxDirectoryArg: true,
      guestTimeoutSec: 32,
      hostTimeoutMs: 36_000,
      mcpStartupTimeoutMs: 6_000,
      mcpRequestTimeoutMs: 4_000,
      mcpTotalTimeoutMs: 12_000,
      maxTools: 200,
      maxPaginationRequests: 10,
      maxSchemaDepth: 12,
      maxMessageBytes: 262_144,
      limitations: ["Fixture limitation."],
    },
    filesystem: {
      basis: "apparent-bytes-excluding-directories",
      measuredRoots: ["project", "home", "workspace"],
      excludedFromMeasurement: ["instrumentation logs and runtime client script"],
      postInstallApparentBytes: 1000,
      postStartupApparentBytes: 1250,
      additionalRetainedApparentBytes: 250,
      postInstallAllocatedBytes: null,
      postStartupAllocatedBytes: null,
      additionalRetainedAllocatedBytes: null,
      allocationMethod: null,
      nodeModules: {
        apparentBeforeBytes: 700,
        apparentAfterBytes: 700,
        deltaBytes: 0,
      },
      homeDirectory: {
        apparentBeforeBytes: 200,
        apparentAfterBytes: 450,
        deltaBytes: 250,
      },
      workspace: {
        apparentBeforeBytes: 100,
        apparentAfterBytes: 100,
        deltaBytes: 0,
      },
      homeCacheDirectories: [],
      filesCreated: 1,
      filesRemoved: 0,
      filesChanged: 0,
      createdPaths: ["home/.cache/x"],
      removedPaths: [],
      notes: [],
    },
    network: {
      available: false,
      method: "none",
      observedOutboundDestinations: [],
      dnsQueries: [],
      dnsQueryAttempts: null,
      connectionAttempts: null,
      successfulTcpConnections: null,
      networkTransferBytes: null,
      notes: [],
    },
    mcp: {
      attempted: true,
      status: "complete",
      serverInfo: { name: "filesystem-mcp", version: "1.0.0", title: null },
      requestedProtocolVersion: "2025-06-18",
      negotiatedProtocolVersion: "2025-06-18",
      protocolSupported: true,
      serverSupportedProtocolVersions: [],
      toolCount: tools.length,
      tools,
      toolsListCaptured: true,
      totalSerializedBytes: 1100,
      complete: true,
      truncated: false,
      paginationRequests: 1,
      nextCursorPresent: false,
      serverRequestsObserved: 0,
      stdoutNonJsonLines: 0,
      malformedJsonRpcMessages: 0,
      invalidToolsSkipped: 0,
      error: null,
      notes: [],
      startupMs: 150,
      initializationMs: 40,
    },
    context,
    limitations: ["Fixture limitation."],
    notes: ["Fixture note."],
    ...overrides,
  };
}

describe("runtime context tax calculations", () => {
  it("estimates tokens transparently from UTF-8 bytes and labels the method", () => {
    expect(estimateTokensFromBytes(0)).toBe(0);
    expect(estimateTokensFromBytes(1)).toBe(1);
    expect(estimateTokensFromBytes(4)).toBe(1);
    expect(estimateTokensFromBytes(5)).toBe(2);
    expect(estimateTokensFromBytes(-10)).toBe(0);
    expect(estimateTokensFromBytes(Number.NaN)).toBe(0);
    const unicode = Buffer.byteLength("café 中文 😀", "utf8");
    expect(estimateTokensFromBytes(unicode)).toBe(Math.ceil(unicode / 4));
    expect(RUNTIME_TOKEN_ESTIMATE_LABEL).toBe("ESTIMATED");
    expect(RUNTIME_TOKEN_ESTIMATE_METHOD).toContain("bytes");
    expect(RUNTIME_SERIALIZATION_CONVENTION).toBe("compact-json-utf8-tool-object");
  });

  it("builds context tax only after tools/list was captured and preserves incomplete status", () => {
    expect(
      buildRuntimeContextTax(
        {
          toolCount: 0,
          tools: [],
          totalSerializedBytes: 0,
          complete: false,
          error: null,
        },
        false
      )
    ).toBeNull();
    const incomplete = buildRuntimeContextTax(
      {
        toolCount: 2,
        tools: [tool("a", 10), tool("b", 20)],
        totalSerializedBytes: 30,
        complete: false,
        error: "requestTimeout",
      },
      true
    );
    expect(incomplete).not.toBeNull();
    expect(incomplete!.complete).toBe(false);
    expect(incomplete!.incompleteReason).toBe("requestTimeout");
    expect(incomplete!.totalSchemaBytes).toBe(30);
    expect(incomplete!.estimatedTokens).toBe(8);
  });

  it("computes empty, partial and full tool selections locally", () => {
    const context = makeReport().context!;
    const full = computeRuntimeSelection(context, [0, 1, 2]);
    expect(full.selectedToolCount).toBe(3);
    expect(full.selectedSchemaBytes).toBe(1100);
    expect(full.potentialReductionBytes).toBe(0);
    expect(full.potentialReductionEstimatedTokens).toBe(0);

    const partial = computeRuntimeSelection(context, [0, 2]);
    expect(partial.selectedToolCount).toBe(2);
    expect(partial.selectedSchemaBytes).toBe(700);
    expect(partial.potentialReductionBytes).toBe(400);
    expect(partial.potentialReductionEstimatedTokens).toBe(
      estimateTokensFromBytes(1100) - estimateTokensFromBytes(700)
    );
    expect(partial.potentialReductionPct).toBeCloseTo((100 * 400) / 1100);

    const empty = computeRuntimeSelection(context, []);
    expect(empty.selectedToolCount).toBe(0);
    expect(empty.selectedSchemaBytes).toBe(0);
    expect(empty.potentialReductionBytes).toBe(1100);

    const deduped = computeRuntimeSelection(context, [1, 1, 99, -1]);
    expect(deduped.selectedToolCount).toBe(1);
    expect(deduped.selectedSchemaBytes).toBe(400);

    const emptyContext = buildRuntimeContextTax(
      {
        toolCount: 0,
        tools: [],
        totalSerializedBytes: 0,
        complete: true,
        error: null,
      },
      true
    )!;
    const emptyInventory = computeRuntimeSelection(emptyContext, []);
    expect(emptyInventory.totalToolCount).toBe(0);
    expect(emptyInventory.potentialReductionBytes).toBe(0);
    expect(emptyInventory.potentialReductionPct).toBeNull();
  });
});

describe("runtime analysis JSON export", () => {
  it("includes receipt reference, evidence, tool inventory, selection and limitations", () => {
    const receipt = makeReceipt();
    const report = makeReport();
    const exported = buildRuntimeAnalysisReport(
      receipt,
      report,
      [0, 2],
      { origin: "https://boottax.example" }
    ) as Record<string, unknown>;
    expect(exported.kind).toBe("boottax-runtime-analysis-export");
    expect(exported.exportOnly).toBe(true);
    expect(exported.originalReceipt).toMatchObject({
      id: "rtExport01",
      path: "/r/rtExport01",
      url: "https://boottax.example/r/rtExport01",
      measuredAt: receipt.createdAt,
      package: {
        name: "@modelcontextprotocol/server-filesystem",
        resolvedVersion: "2.5.0",
        ecosystem: "npm",
      },
    });
    expect(exported.package).toEqual({
      name: "@modelcontextprotocol/server-filesystem",
      resolvedVersion: "2.5.0",
      ecosystem: "npm",
    });
    expect(exported.measuredAt).toBe("2026-12-19T11:58:00.000Z");
    const measurement = exported.runtimeMeasurement as Record<string, unknown>;
    expect(measurement.status).toBe("complete");
    expect(measurement.filesystem).toMatchObject({
      additionalRetainedApparentBytes: 250,
    });
    expect(measurement.network).toMatchObject({
      available: false,
      networkTransferBytes: null,
    });
    expect(measurement.context).toMatchObject({
      toolCount: 3,
      totalSchemaBytes: 1100,
      estimatedTokens: 275,
      tokenEstimationLabel: "ESTIMATED",
    });
    const selection = exported.toolSelection as Record<string, unknown>;
    expect(selection).toMatchObject({
      totalToolCount: 3,
      selectedToolCount: 2,
      totalSchemaBytes: 1100,
      selectedSchemaBytes: 700,
      selectedEstimatedTokens: 175,
      potentialReductionBytes: 400,
      originalMeasurementPreserved: true,
    });
    expect(selection.selectedTools).toEqual([
      { index: 0, name: "read_file", serializedBytes: 600, estimatedTokens: 150 },
      { index: 2, name: "写文件", serializedBytes: 100, estimatedTokens: 25 },
    ]);
    expect(String(selection.note)).toMatch(/no install disk savings/i);
    expect(exported.limitations).toEqual(["Fixture limitation."]);
    expect(exported.notes).toBeInstanceOf(Array);
  });

  it("exports partial startup failure without fabricating context selection", () => {
    const report = makeReport({
      status: "partial",
      reason: "entrypointUnavailable",
      context: null,
      mcp: {
        ...makeReport().mcp,
        status: "error",
        complete: false,
        toolsListCaptured: false,
        tools: [],
        error: "entrypointUnavailable",
      },
    });
    const exported = buildRuntimeAnalysisReport(makeReceipt(), report, [0]) as Record<
      string,
      unknown
    >;
    expect(exported.toolSelection).toMatchObject({
      available: false,
    });
    expect(String((exported.toolSelection as Record<string, unknown>).note)).toMatch(
      /did not complete/i
    );
    expect((exported.runtimeMeasurement as Record<string, unknown>).status).toBe(
      "partial"
    );
  });

  it("sanitizes export filenames", () => {
    expect(
      buildRuntimeAnalysisFilename(
        "@modelcontextprotocol/server-filesystem",
        "2.5.0"
      )
    ).toBe("boottax-runtime-modelcontextprotocol-server-filesystem-2.5.0.json");
    expect(buildRuntimeAnalysisFilename("***", "../..")).toBe(
      "boottax-runtime-package-unknown.json"
    );
  });
});

describe("runtime allowlist and probe builder", () => {
  it("allows only reviewed credential-free stdio MCP packages", () => {
    expect(RUNTIME_PROFILES.map((profile) => profile.pkg)).toEqual([
      "@modelcontextprotocol/server-filesystem",
      "@playwright/mcp",
    ]);
    expect(getRuntimeProfile("zod")).toBeNull();
    expect(getRuntimeProfile("@playwright/mcp")?.fixedArgs).toEqual([
      "--headless",
      "--isolated",
    ]);
    const receipt = makeReceipt();
    expect(evaluateRuntimeEligibility(receipt, NOW, receipt.id)).toMatchObject({
      status: "eligible",
      reason: "ok",
    });
    expect(
      evaluateRuntimeEligibility(
        { ...receipt, pkg: "zod", requestedSpec: "zod" },
        NOW,
        receipt.id
      )
    ).toMatchObject({
      status: "unsupported",
      reason: "unreviewed-runtime-package",
    });
  });

  it("builds shell-safe probe scripts for both profiles and round-trips the embedded client", () => {
    const specs: Array<{ pkg: string; version: string; bin: string }> = [
      {
        pkg: "@modelcontextprotocol/server-filesystem",
        version: "2.5.0",
        bin: "mcp-server-filesystem",
      },
      { pkg: "@playwright/mcp", version: "0.0.88", bin: "playwright-mcp" },
    ];
    for (const item of specs) {
      const profile = getRuntimeProfile(item.pkg)!;
      const script = buildRuntimeProbeScript(
        `${item.pkg}@${item.version}`,
        profile
      );
      expect(script.startsWith("#!/usr/bin/env bash")).toBe(true);
      expect(script).toContain(`SPEC='${item.pkg}@${item.version}'`);
      expect(script).toContain(`BIN_NAME='${item.bin}'`);
      expect(script).toContain("mcp-runtime.js");
      expect(script).toContain("RT_MCP_STARTUP_TIMEOUT_MS='6000'");
      expect(script).toContain('strace -f -o /dev/null node -e ""');
      expect(script).toContain('RT_STRACE_STATUS="$STRACE_STATUS"');
      const guestMatch = script.match(
        /printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d > "\$INSTR_DIR\/mcp-runtime\.js"/
      );
      expect(guestMatch).not.toBeNull();
      expect(
        Buffer.from(guestMatch![1], "base64").toString("utf8")
      ).toBe(MCP_GUEST_CLIENT_SOURCE);
      const argsMatch = script.match(/ARGS_B64='([A-Za-z0-9+/=]+)'/);
      expect(argsMatch).not.toBeNull();
      expect(
        JSON.parse(
          Buffer.from(argsMatch![1], "base64").toString("utf8")
        )
      ).toEqual([...profile.fixedArgs]);
      if (profile.fixedArgs.length > 0) {
        expect(script).not.toContain(profile.fixedArgs[0]);
      }
      expect(script).not.toMatch(/\$\('[^']*--headless/);
    }
    const filesystem = getRuntimeProfile(
      "@modelcontextprotocol/server-filesystem"
    )!;
    expect(() =>
      buildRuntimeProbeScript(
        "@modelcontextprotocol/server-filesystem@2.5.0 --registry=evil",
        filesystem
      )
    ).toThrow();
    expect(() =>
      buildRuntimeProbeScript("https://evil.example/pkg", filesystem)
    ).toThrow();
  });
});
