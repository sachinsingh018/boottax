import { expect, it } from "vitest";
import { toolReview } from "@/lib/package-actions";
import type { Receipt } from "@/lib/types";

it("binds a tool review to the exact measured receipt and withholds partial pins", () => {
  const base = { id: "localDemo1", pkg: "@demo/tool", ecosystem: "npm", resolvedVersion: "1.0.2",
    status: "MEASURED", verdict: "MODERATE", installHooks: [], hasInstallScripts: true,
    requestedSpec: "@demo/tool", diskBytes: 3000000, depCount: 1, fileCount: 12,
    installMs: 100, importMs: 5, coldBootMs: 105, topHeavyDeps: [], egressHosts: [],
    sandboxBootMs: 500, fallbackReason: null, createdAt: "2026-12-19T01:01:01Z",
  } satisfies Receipt;
  expect(toolReview(base)).toMatchObject({
    receiptId: base.id, status: "review_required", footprintVerdict: "MODERATE",
    installCommand: "npm install -- @demo/tool@1.0.2", pinnedSpec: "@demo/tool@1.0.2",
    securityClearance: false, installScriptsFlagged: true,
  });
  expect(toolReview({ ...base, status: "TIMED_OUT_HEAVY" })).toMatchObject({
    status: "incomplete", footprintVerdict: null, installCommand: null, pinnedSpec: null,
  });
});
