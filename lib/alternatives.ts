// lib/alternatives.ts
// Pure, client-safe manually reviewed alternatives index. The large imported
// e18e/module-replacements dataset is server-side only (see
// lib/alternatives.server.ts and lib/alternatives.dataset.json).
import type { Ecosystem } from "./types";

export interface CuratedPair {
  readonly id: string;
  readonly ecosystem: Ecosystem;
  readonly category: string;
  readonly caveat: string;
  /** Two normalized package names. Order is not significant for matching. */
  readonly members: readonly [string, string];
}

export interface CuratedAlternative {
  readonly pairId: string;
  readonly ecosystem: Ecosystem;
  readonly category: string;
  readonly caveat: string;
  /** Normalized package name of the curated partner. */
  readonly partnerPkg: string;
  readonly source: "manual-reviewed";
}

/**
 * Reviewed, explicitly listed pairs only. A pair may be added only after
 * verifying functional overlap, maintenance, tradeoffs and two measured
 * receipts. Do not equate unrelated tools (e.g. Playwright and filesystem MCP).
 */
export const CURATED_PAIRS: readonly CuratedPair[] = [
  {
    id: "npm-zod-valibot",
    ecosystem: "npm",
    category: "Schema validation",
    caveat: "Different APIs. Review schema behavior and migration effort.",
    members: ["zod", "valibot"],
  },
] as const;

/** Canonical package name for identity and deduplication. */
export function normalizePackageName(ecosystem: Ecosystem, pkg: string): string {
  const trimmed = pkg.trim();
  if (ecosystem === "pypi") {
    return trimmed.toLowerCase().replace(/[-_.]+/g, "-");
  }
  return trimmed.toLowerCase();
}

export function identityKey(ecosystem: Ecosystem, pkg: string): string {
  return `${ecosystem}:${normalizePackageName(ecosystem, pkg)}`;
}

// Directional index: each key maps to every reviewed alternative for that
// package. Manual reviewed pairs are explicitly bidirectional (zod <-> valibot).
const ALTERNATIVE_INDEX: ReadonlyMap<string, readonly CuratedAlternative[]> =
  (() => {
    const mutable = new Map<string, CuratedAlternative[]>();
    const add = (key: string, alternative: CuratedAlternative) => {
      const existing = mutable.get(key) ?? [];
      if (
        !existing.some(
          (item) =>
            item.pairId === alternative.pairId &&
            item.partnerPkg === alternative.partnerPkg
        )
      ) {
        existing.push(alternative);
        mutable.set(key, existing);
      }
    };
    for (const pair of CURATED_PAIRS) {
      const [a, b] = pair.members.map((name) =>
        normalizePackageName(pair.ecosystem, name)
      );
      if (a === b) continue;
      add(identityKey(pair.ecosystem, a), {
        pairId: pair.id,
        ecosystem: pair.ecosystem,
        category: pair.category,
        caveat: pair.caveat,
        partnerPkg: b,
        source: "manual-reviewed",
      });
      add(identityKey(pair.ecosystem, b), {
        pairId: pair.id,
        ecosystem: pair.ecosystem,
        category: pair.category,
        caveat: pair.caveat,
        partnerPkg: a,
        source: "manual-reviewed",
      });
    }
    return mutable;
  })();

/**
 * All manually reviewed alternatives for a package, keyed by ecosystem +
 * normalized package. Preserves review order.
 */
export function getCuratedAlternatives(
  ecosystem: Ecosystem,
  pkg: string
): readonly CuratedAlternative[] {
  return ALTERNATIVE_INDEX.get(identityKey(ecosystem, pkg)) ?? [];
}

/**
 * Backward-compatible single-partner lookup for existing UI links.
 * Prefer getCuratedAlternatives / server discovery when multiple candidates
 * are needed.
 */
export function getCuratedAlternative(
  ecosystem: Ecosystem,
  pkg: string
): CuratedAlternative | null {
  return getCuratedAlternatives(ecosystem, pkg)[0] ?? null;
}

function pairKey(ecosystem: Ecosystem, a: string, b: string): string {
  const [left, right] = [a, b].sort();
  return `${ecosystem}:${left}|${right}`;
}

const PAIR_INDEX: ReadonlyMap<string, CuratedPair> = (() => {
  const index = new Map<string, CuratedPair>();
  for (const pair of CURATED_PAIRS) {
    const [a, b] = pair.members.map((name) =>
      normalizePackageName(pair.ecosystem, name)
    );
    if (a === b) continue;
    index.set(pairKey(pair.ecosystem, a, b), pair);
  }
  return index;
})();

/**
 * Returns the reviewed pair when both packages form a curated pair in the same
 * ecosystem (either order). Returns null for arbitrary or cross-ecosystem pairs.
 */
export function getSupportedPair(
  ecosystem: Ecosystem,
  pkgA: string,
  pkgB: string
): CuratedPair | null {
  return PAIR_INDEX.get(pairKey(ecosystem, pkgA, pkgB)) ?? null;
}

export function getSupportedPairByMembers(
  ecosystemA: Ecosystem,
  pkgA: string,
  ecosystemB: Ecosystem,
  pkgB: string
): CuratedPair | null {
  if (ecosystemA !== ecosystemB) return null;
  return getSupportedPair(ecosystemA, pkgA, pkgB);
}
