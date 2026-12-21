import { evaluateOptimizeBaseline, getReviewedOptimization } from "./optimization-eligibility";
import { evaluateRuntimeEligibility } from "./runtime-allowlist";
import type { Receipt } from "./types";

// The feed is newest first. Never start a measurement just to populate the printer.
export function pickSampleReceipt(
  receipts: readonly Receipt[], optimizer: boolean, runtime: boolean, now = Date.now()
): Receipt | null {
  const measured = receipts.filter(r => r.status === "MEASURED");
  const reviewed = optimizer && measured.find(r =>
    getReviewedOptimization(r.ecosystem, r.pkg)?.verifiedVersions.includes(r.resolvedVersion) &&
    evaluateOptimizeBaseline(r, now).status === "eligible"
  );
  if (reviewed) return reviewed;
  const mcp = runtime && measured.find(r => evaluateRuntimeEligibility(r, now).status === "eligible");
  if (mcp) return mcp;
  return measured.find(r => r.ecosystem === "npm" && r.pkg === "zod")
    ?? measured.find(r => r.installHooks?.length)
    ?? measured[0] ?? null;
}
