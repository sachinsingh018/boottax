import { describe, expect, it } from "vitest";
import {
  handleAdviceRequest,
  type AdviceDeps,
} from "@/lib/advice.server";
import { BYTES_PER_MB } from "@/lib/decision";
import type { Ecosystem, Receipt } from "@/lib/types";

const MB = BYTES_PER_MB;

function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  return {
    id: "zodBase1234",
    ecosystem: "npm",
    pkg: "zod",
    requestedSpec: "zod",
    resolvedVersion: "3.25.76",
    status: "MEASURED",
    verdict: "MODERATE",
    diskBytes: 4 * MB,
    depCount: 5,
    fileCount: 100,
    installMs: 2000,
    importMs: 50,
    coldBootMs: 2050,
    topHeavyDeps: [],
    installHooks: [],
    hasInstallScripts: false,
    egressHosts: [],
    sandboxBootMs: 500,
    fallbackReason: null,
    createdAt: "2026-12-18T10:00:00.000Z",
    ...overrides,
  };
}

function zodBase(overrides: Partial<Receipt> = {}): Receipt {
  return makeReceipt({
    id: "zodBase1234",
    pkg: "zod",
    requestedSpec: "zod",
    resolvedVersion: "3.25.76",
    diskBytes: 4 * MB,
    depCount: 5,
    installMs: 2000,
    ...overrides,
  });
}

function valibotCandidate(overrides: Partial<Receipt> = {}): Receipt {
  return makeReceipt({
    id: "valCand1234",
    pkg: "valibot",
    requestedSpec: "valibot",
    resolvedVersion: "1.0.0",
    diskBytes: 1 * MB,
    depCount: 0,
    installMs: 700,
    ...overrides,
  });
}

interface MockState {
  deps: AdviceDeps;
  receiptCalls: string[];
  cacheCalls: Array<{ ecosystem: Ecosystem; pkg: string }>;
}

function mockDeps(options: {
  byId?: Record<string, Receipt | null>;
  byLatest?: Record<string, Receipt | null>;
  receiptError?: Error;
  cacheError?: Error;
}): MockState {
  const receiptCalls: string[] = [];
  const cacheCalls: Array<{ ecosystem: Ecosystem; pkg: string }> = [];
  const deps: AdviceDeps = {
    async getReceiptById(id) {
      receiptCalls.push(id);
      if (options.receiptError) throw options.receiptError;
      return options.byId?.[id] ?? null;
    },
    async getLatestCachedReceipt(ecosystem, pkg) {
      cacheCalls.push({ ecosystem, pkg });
      if (options.cacheError) throw options.cacheError;
      return options.byLatest?.[`${ecosystem}:${pkg}`] ?? null;
    },
  };
  return { deps, receiptCalls, cacheCalls };
}

describe("reviewed alternatives", () => {
  it.each([
    ["pypi","requests","pypi","httpx"],
    ["pypi","ruamel-yaml","pypi","pyyaml"],
    ["npm","@playwright/mcp","npm","@browsermcp/mcp"],
    ["npm","@cyanheads/git-mcp-server","pypi","mcp-server-git"],
    ["pypi","mcp-server-git","npm","@cyanheads/git-mcp-server"],
  ] as const)("routes %s %s to %s %s", async (ecosystem, pkg, target, partner) => {
    const base = makeReceipt({ecosystem, pkg, requestedSpec:pkg});
    const candidate = makeReceipt({id:"other12345",ecosystem:target,pkg:partner,requestedSpec:partner});
    const {deps,cacheCalls} = mockDeps({byId:{[base.id]:base},byLatest:{[target+":"+partner]:candidate}});
    const result = await handleAdviceRequest(new URLSearchParams({receiptId:base.id}),deps);
    expect(cacheCalls[0]).toEqual({ecosystem:target,pkg:partner});
    expect(result.body.candidate).toMatchObject({id:candidate.id,ecosystem:target,pkg:partner});
  });
  it("keeps the partner registry on a missing Git server receipt", async () => {
    const pkg = "@cyanheads/git-mcp-server";
    const base = makeReceipt({pkg, requestedSpec:pkg});
    const {deps} = mockDeps({byId:{[base.id]:base}});
    const result = await handleAdviceRequest(new URLSearchParams({receiptId:base.id}),deps);
    expect(result.body.alternatives?.[0]).toMatchObject({status:"missing",ecosystem:"pypi",pkg:"mcp-server-git"});
    expect(result.body.delta).toBeUndefined();
  });
});

describe("advice receiptId mode", () => {
  it("returns ready evidence with both exact versions and signed savings", async () => {
    const { deps, receiptCalls, cacheCalls } = mockDeps({
      byId: { zodBase1234: zodBase() },
      byLatest: { "npm:valibot": valibotCandidate() },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=zodBase1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("ready");
    expect(out.body.base).toMatchObject({
      id: "zodBase1234",
      pkg: "zod",
      resolvedVersion: "3.25.76",
    });
    expect(out.body.candidate).toMatchObject({
      id: "valCand1234",
      pkg: "valibot",
      resolvedVersion: "1.0.0",
    });
    expect(out.body.delta?.savedBytes).toBe(3 * MB);
    expect(out.body.delta?.savedPct).toBe(75);
    expect(out.body.delta?.winner).toBe("candidate");
    expect(out.body.delta?.evidenceLinks.base.href).toBe("/r/zodBase1234");
    expect(out.body.delta?.evidenceLinks.candidate.href).toBe("/r/valCand1234");
    expect(out.body.caveat).toContain("Different APIs");
    expect(out.body.budget).toBeUndefined();
    expect(receiptCalls).toEqual(["zodBase1234"]);
    // Baseline pinned receipt is never swapped for the latest alias.
    expect(cacheCalls).toEqual([
      { ecosystem: "npm", pkg: "valibot" },
      { ecosystem: "npm", pkg: "arktype" },
    ]);
  });

  it("reports equal disk sizes as a tie", async () => {
    const { deps } = mockDeps({
      byId: { zodBase1234: zodBase({ diskBytes: 2 * MB }) },
      byLatest: {
        "npm:valibot": valibotCandidate({ diskBytes: 2 * MB }),
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=zodBase1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.delta?.savedBytes).toBe(0);
    expect(out.body.delta?.smaller).toBe("tie");
    expect(out.body.delta?.winner).toBe("tie");
  });

  it("returns unsupported without looking up a candidate for uncurated packages", async () => {
    const mcp = zodBase({
      id: "mcpBase12345",
      pkg: "zzz-unreviewed-pkg",
      requestedSpec: "zzz-unreviewed-pkg",
      resolvedVersion: "1.0.0",
    });
    const { deps, cacheCalls } = mockDeps({ byId: { mcpBase12345: mcp } });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=mcpBase12345"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("unsupported");
    expect(out.body.base?.id).toBe("mcpBase12345");
    expect(out.body.delta).toBeUndefined();
    expect(cacheCalls).toEqual([]);
  });

  it("returns missing with missingPkg when the curated partner cache expired", async () => {
    const { deps } = mockDeps({
      byId: { zodBase1234: zodBase() },
      byLatest: {},
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=zodBase1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("missing");
    expect(out.body.missingPkg).toBe("valibot");
    expect(out.body.base?.id).toBe("zodBase1234");
    expect(out.body.delta).toBeUndefined();
  });

  it("rejects malformed receipt IDs before touching storage", async () => {
    const { deps, receiptCalls, cacheCalls } = mockDeps({});
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=bad"),
      deps
    );
    expect(out.status).toBe(400);
    expect(out.body.state).toBe("invalid");
    expect(receiptCalls).toEqual([]);
    expect(cacheCalls).toEqual([]);
  });

  it("returns 404 for an unknown valid ID", async () => {
    const { deps } = mockDeps({ byId: {} });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=unknown123"),
      deps
    );
    expect(out.status).toBe(404);
    expect(out.body.state).toBe("missing");
  });

  it("returns partial for timeout baseline receipts", async () => {
    const { deps, cacheCalls } = mockDeps({
      byId: {
        zodBase1234: zodBase({ status: "TIMED_OUT_HEAVY" }),
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=zodBase1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("partial");
    expect(out.body.delta).toBeUndefined();
    expect(cacheCalls).toEqual([]);
  });

  it("returns partial when the cached candidate is a timeout", async () => {
    const { deps } = mockDeps({
      byId: { zodBase1234: zodBase() },
      byLatest: {
        "npm:valibot": valibotCandidate({ status: "TIMED_OUT_HEAVY" }),
        "npm:arktype": zodBase({
          id: "arktype1234",
          pkg: "arktype",
          requestedSpec: "arktype",
          resolvedVersion: "3.0.11",
          status: "TIMED_OUT_HEAVY",
        }),
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=zodBase1234"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("partial");
    expect(out.body.delta).toBeUndefined();
  });

  it("rejects wrong cache identity instead of comparing", async () => {
    const { deps } = mockDeps({
      byId: { zodBase1234: zodBase() },
      byLatest: { "npm:valibot": zodBase() },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=zodBase1234"),
      deps
    );
    expect(out.status).toBe(503);
    expect(out.body.state).toBe("unavailable");
    expect(out.body.delta).toBeUndefined();
  });

  it("maps storage errors to unavailable", async () => {
    const { deps } = mockDeps({
      byId: { zodBase1234: zodBase() },
      cacheError: new Error("secret token leaked in upstream error"),
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=zodBase1234"),
      deps
    );
    expect(out.status).toBe(503);
    expect(out.body).toEqual({ state: "unavailable" });
    expect(JSON.stringify(out.body)).not.toContain("secret");
  });

  it("preserves a pinned historical baseline instead of a latest alias", async () => {
    const { deps, cacheCalls } = mockDeps({
      byId: {
        pinned12345: zodBase({
          id: "pinned12345",
          requestedSpec: "zod@3.22.0",
          resolvedVersion: "3.22.0",
          diskBytes: 2 * MB,
          createdAt: "2025-06-01T00:00:00.000Z",
        }),
      },
      byLatest: {
        "npm:valibot": valibotCandidate({ resolvedVersion: "1.0.0" }),
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("receiptId=pinned12345"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("ready");
    expect(out.body.base?.resolvedVersion).toBe("3.22.0");
    expect(out.body.base?.id).toBe("pinned12345");
    expect(out.body.candidate?.resolvedVersion).toBe("1.0.0");
    expect(cacheCalls).toEqual([
      { ecosystem: "npm", pkg: "valibot" },
      { ecosystem: "npm", pkg: "arktype" },
    ]);
  });
});

describe("advice agent mode", () => {
  it("compares discovered curated partners and normalizes decimal MB budget", async () => {
    const { deps, cacheCalls, receiptCalls } = mockDeps({
      byLatest: {
        "npm:zod": zodBase(),
        "npm:valibot": valibotCandidate(),
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams(
        "ecosystem=npm&pkg=zod&against=valibot&underMB=2.5"
      ),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("ready");
    expect(out.body.budget).toEqual({
      underBytes: Math.round(2.5 * MB),
      baseFits: false,
      candidateFits: true,
      winner: "candidate",
    });
    expect(out.body.delta?.winner).toBe("candidate");
    expect(out.body.delta?.code).toBe("candidate-fits-only");
    expect(out.body.caveat).toContain("migration effort");
    expect(receiptCalls).toEqual([]);
    expect(cacheCalls).toHaveLength(2);
  });

  it("supports reviewed pairs in either order and optional against discovery", async () => {
    const { deps, cacheCalls } = mockDeps({
      byLatest: {
        "npm:zod": zodBase(),
        "npm:valibot": valibotCandidate(),
      },
    });
    const reversed = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=valibot&against=zod"),
      deps
    );
    expect(reversed.status).toBe(200);
    expect(reversed.body.state).toBe("ready");
    expect(reversed.body.base?.pkg).toBe("valibot");
    expect(reversed.body.candidate?.pkg).toBe("zod");
    expect(reversed.body.delta?.winner).toBe("base");

    const discovery = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zod"),
      deps
    );
    expect(discovery.status).toBe(200);
    expect(discovery.body.state).toBe("ready");
    expect(discovery.body.candidate?.pkg).toBe("valibot");
    expect(cacheCalls.length).toBe(5);
  });

  it("returns neither-fits as a ready domain state with no winner", async () => {
    const { deps } = mockDeps({
      byLatest: {
        "npm:zod": zodBase({ diskBytes: 4 * MB }),
        "npm:valibot": valibotCandidate({ diskBytes: 2 * MB }),
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams(
        "ecosystem=npm&pkg=zod&against=valibot&underMB=1"
      ),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("ready");
    expect(out.body.delta?.winner).toBe("none");
    expect(out.body.delta?.code).toBe("neither-fits");
    expect(out.body.budget?.baseFits).toBe(false);
    expect(out.body.budget?.candidateFits).toBe(false);
  });

  it("returns missing with missingPkg when a cached receipt is absent", async () => {
    const { deps } = mockDeps({
      byLatest: { "npm:zod": zodBase() },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zod&against=valibot"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("missing");
    expect(out.body.missingPkg).toBe("valibot");
    expect(out.body.base?.id).toBe("zodBase1234");

    const { deps: deps2 } = mockDeps({
      byLatest: { "npm:valibot": valibotCandidate() },
    });
    const missingBase = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zod&against=valibot"),
      deps2
    );
    expect(missingBase.status).toBe(200);
    expect(missingBase.body.state).toBe("missing");
    expect(missingBase.body.missingPkg).toBe("zod");
  });

  it("returns unsupported for uncurated discovery without storage reads", async () => {
    const { deps, cacheCalls, receiptCalls } = mockDeps({});
    const out = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zzz-unreviewed-pkg"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("unsupported");
    expect(cacheCalls).toEqual([]);
    expect(receiptCalls).toEqual([]);
  });

  it("rejects unsupported pairs, pinned/versioned names, malformed budgets and duplicates", async () => {
    const { deps, cacheCalls, receiptCalls } = mockDeps({});
    const invalidQueries = [
      "ecosystem=npm&pkg=zod&against=express",
      "ecosystem=npm&pkg=zod%403.25.76&against=valibot",
      "ecosystem=npm&pkg=zod%40latest&against=valibot",
      "ecosystem=npm&pkg=zod&against=valibot%401.0.0",
      "ecosystem=npm&pkg=zod&against=valibot&underMB=-1",
      "ecosystem=npm&pkg=zod&against=valibot&underMB=abc",
      "ecosystem=npm&pkg=zod&against=valibot&underMB=1000000000",
      "ecosystem=npm&pkg=zod&against=valibot&extra=1",
      "ecosystem=npm&pkg=zod&pkg=zod&against=valibot",
      "receiptId=zodBase1234&ecosystem=npm&pkg=zod",
      "receiptId=zodBase1234&receiptId=zodBase1234",
      "ecosystem=rubygems&pkg=zod",
      "",
    ];
    for (const query of invalidQueries) {
      const out = await handleAdviceRequest(new URLSearchParams(query), deps);
      expect(out.status, query).toBe(400);
      expect(out.body.state, query).toBe("invalid");
    }
    expect(cacheCalls).toEqual([]);
    expect(receiptCalls).toEqual([]);
  });

  it("returns partial for a timed-out baseline or candidate", async () => {
    const { deps } = mockDeps({
      byLatest: {
        "npm:zod": zodBase({ status: "TIMED_OUT_HEAVY" }),
        "npm:valibot": valibotCandidate(),
      },
    });
    const out = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zod&against=valibot"),
      deps
    );
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("partial");
    expect(out.body.delta).toBeUndefined();

    const { deps: deps2 } = mockDeps({
      byLatest: {
        "npm:zod": zodBase(),
        "npm:valibot": valibotCandidate({ status: "TIMED_OUT_HEAVY" }),
      },
    });
    const out2 = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zod&against=valibot"),
      deps2
    );
    expect(out2.status).toBe(200);
    expect(out2.body.state).toBe("partial");
    expect(out2.body.base?.id).toBe("zodBase1234");
  });

  it("maps storage outage to 503 and rejects wrong cache identity", async () => {
    const { deps } = mockDeps({ cacheError: new Error("outage") });
    const out = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zod&against=valibot"),
      deps
    );
    expect(out.status).toBe(503);
    expect(out.body).toEqual({ state: "unavailable" });

    const { deps: wrongDeps } = mockDeps({
      byLatest: {
        "npm:zod": zodBase(),
        "npm:valibot": zodBase({ pkg: "zod" }),
      },
    });
    const wrong = await handleAdviceRequest(
      new URLSearchParams("ecosystem=npm&pkg=zod&against=valibot"),
      wrongDeps
    );
    expect(wrong.status).toBe(503);
    expect(wrong.body.state).toBe("unavailable");
  });
});
