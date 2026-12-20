// lib/advice-local.ts
// Client-safe helper that builds the same ready AdviceResponse/delta shape for
// any two exact measured compact evidence records (manual or dataset pairs).
import type {
  AdviceBudgetResult,
  AdviceDelta,
  AdviceResponse,
} from "./advice-contract";
import {
  compareMeasured,
  pickComparisonWinner,
  type CompactEvidence,
} from "./decision";

export interface BuiltAdviceDelta {
  delta: AdviceDelta;
  budget?: AdviceBudgetResult;
}

export function buildAdviceDelta(
  base: CompactEvidence,
  candidate: CompactEvidence,
  budgetBytes: number | null = null
): BuiltAdviceDelta | null {
  const comparison = compareMeasured(
    base,
    candidate,
    budgetBytes === null ? null : { bytes: budgetBytes }
  );
  if (!comparison.ok) return null;
  const rule = pickComparisonWinner(
    comparison.savedBytes,
    comparison.baseFits,
    comparison.candidateFits
  );
  const delta: AdviceDelta = {
    savedBytes: comparison.savedBytes,
    savedPct: comparison.savedPct,
    depDelta: comparison.depDelta,
    installDeltaMs: comparison.installDeltaMs,
    smaller: comparison.smaller,
    winner: rule.winner,
    code: rule.code,
    baseFits: comparison.baseFits,
    candidateFits: comparison.candidateFits,
    budgetBytes: comparison.budgetBytes,
    evidenceLinks: comparison.evidenceLinks,
  };
  const built: BuiltAdviceDelta = { delta };
  if (
    budgetBytes !== null &&
    comparison.baseFits !== null &&
    comparison.candidateFits !== null
  ) {
    built.budget = {
      underBytes: budgetBytes,
      baseFits: comparison.baseFits,
      candidateFits: comparison.candidateFits,
      winner: rule.winner,
    };
  }
  return built;
}

export function buildReadyAdvice(
  base: CompactEvidence,
  candidate: CompactEvidence,
  caveat: string,
  budgetBytes: number | null = null
): AdviceResponse | null {
  const built = buildAdviceDelta(base, candidate, budgetBytes);
  if (!built) return null;
  const body: AdviceResponse = {
    state: "ready",
    base,
    candidate,
    delta: built.delta,
    caveat,
  };
  if (built.budget) body.budget = built.budget;
  return body;
}
