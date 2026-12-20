// lib/game.ts
// Pure, client-safe logic for "Guess the BootTax". Every round is derived only
// from real MEASURED receipts already present in the Explore window; nothing
// here fetches, profiles, launches a VM or invents numbers.
import { identityKey, normalizePackageName } from "./alternatives";
import { formatBytes, formatDuration } from "./format";
import type { ExploreRow } from "./explore";
import type { Ecosystem } from "./types";

export const GAME_ROUND_COUNT = 5;
export const BEST_SCORE_STORAGE_KEY = "boottax:guess:best:v1";
/** Minimum heavier/lighter disk ratio for a fair, non-ambiguous round. */
export const AMBIGUOUS_TIE_RATIO = 1.15;

export interface GameCandidate {
  id: string;
  ecosystem: Ecosystem;
  pkg: string;
  resolvedVersion: string;
  diskBytes: number;
  depCount: number;
  installMs?: number;
  hasInstallScripts?: boolean;
}

export interface GameRound {
  id: string;
  left: GameCandidate;
  right: GameCandidate;
  heavierId: string;
  lighterId: string;
}

export interface GameSetup {
  rounds: GameRound[];
  candidateCount: number;
  requestedRounds: number;
  sufficient: boolean;
  reason: "ok" | "insufficient-data";
}

export interface GameAnswerResult {
  correct: boolean;
  selected: GameCandidate;
  heavier: GameCandidate;
  lighter: GameCandidate;
  facts: string[];
}

export interface GameScore {
  score: number;
  streak: number;
  bestStreak: number;
  answered: number;
}

export interface StoredBestScore {
  score: number;
  rounds: number;
  bestStreak: number;
  playedAt: string;
}

export interface PreferredMatchup {
  ecosystem: Ecosystem;
  a: string;
  b: string;
}

/**
 * Curated, interesting pairings used first when both measured receipts exist
 * in the current Explore window. Order is significant: Express vs Zod leads
 * when available, matching the product example.
 */
export const PREFERRED_MATCHUPS: readonly PreferredMatchup[] = [
  { ecosystem: "npm", a: "express", b: "zod" },
  { ecosystem: "npm", a: "zod", b: "valibot" },
  { ecosystem: "npm", a: "axios", b: "ofetch" },
  { ecosystem: "npm", a: "moment", b: "date-fns" },
  { ecosystem: "npm", a: "lodash", b: "es-toolkit" },
  { ecosystem: "npm", a: "chalk", b: "picocolors" },
  { ecosystem: "pypi", a: "requests", b: "httpx" },
] as const;

export const INITIAL_SCORE: GameScore = {
  score: 0,
  streak: 0,
  bestStreak: 0,
  answered: 0,
};

export type Rng = () => number;

/** Deterministic PRNG (mulberry32) used for a stable initial SSR/client game. */
export function createSeededRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomUnit(rng: Rng): number {
  const raw = rng();
  if (!Number.isFinite(raw)) return 0.5;
  if (raw <= 0) return 0;
  if (raw >= 1) return 0.999999999;
  return raw;
}

function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(randomUnit(rng) * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function isValidRow(row: unknown): row is ExploreRow {
  if (!row || typeof row !== "object") return false;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id.length === 0) return false;
  if (typeof r.pkg !== "string" || r.pkg.trim().length === 0) return false;
  if (typeof r.resolvedVersion !== "string" || r.resolvedVersion.length === 0) {
    return false;
  }
  if (r.ecosystem !== "npm" && r.ecosystem !== "pypi") return false;
  if (
    typeof r.diskBytes !== "number" ||
    !Number.isFinite(r.diskBytes) ||
    !Number.isSafeInteger(r.diskBytes) ||
    r.diskBytes <= 0
  ) {
    return false;
  }
  if (!isNonNegativeSafeInteger(r.depCount)) return false;
  if (
    r.installMs !== undefined &&
    r.installMs !== null &&
    (typeof r.installMs !== "number" ||
      !Number.isFinite(r.installMs) ||
      r.installMs < 0)
  ) {
    return false;
  }
  if (
    r.hasInstallScripts !== undefined &&
    r.hasInstallScripts !== null &&
    typeof r.hasInstallScripts !== "boolean"
  ) {
    return false;
  }
  return true;
}

function toCandidate(row: ExploreRow): GameCandidate {
  const candidate: GameCandidate = {
    id: row.id,
    ecosystem: row.ecosystem,
    pkg: normalizePackageName(row.ecosystem, row.pkg),
    resolvedVersion: row.resolvedVersion,
    diskBytes: row.diskBytes,
    depCount: row.depCount,
  };
  if (typeof row.installMs === "number" && Number.isFinite(row.installMs)) {
    candidate.installMs = row.installMs;
  }
  if (typeof row.hasInstallScripts === "boolean") {
    candidate.hasInstallScripts = row.hasInstallScripts;
  }
  return candidate;
}

function candidateKey(candidate: GameCandidate): string {
  return identityKey(candidate.ecosystem, candidate.pkg);
}

function isPairValid(a: GameCandidate, b: GameCandidate): boolean {
  if (a.ecosystem !== b.ecosystem) return false;
  if (candidateKey(a) === candidateKey(b)) return false;
  const heavier = Math.max(a.diskBytes, b.diskBytes);
  const lighter = Math.min(a.diskBytes, b.diskBytes);
  if (lighter <= 0 || heavier / lighter < AMBIGUOUS_TIE_RATIO) return false;
  // Avoid revealing two identical rounded sizes (e.g. "1.2 MB" vs "1.2 MB").
  if (formatBytes(heavier) === formatBytes(lighter)) return false;
  return true;
}

function pairKey(a: GameCandidate, b: GameCandidate): string {
  const keys = [candidateKey(a), candidateKey(b)].sort();
  return keys.join("|");
}

function buildRound(
  left: GameCandidate,
  right: GameCandidate,
  index: number
): GameRound {
  const heavier = left.diskBytes > right.diskBytes ? left : right;
  const lighter = heavier.id === left.id ? right : left;
  return {
    id: `round-${index + 1}:${pairKey(left, right)}`,
    left,
    right,
    heavierId: heavier.id,
    lighterId: lighter.id,
  };
}

export interface BuildGameOptions {
  rounds?: number;
  rng?: Rng;
}

/**
 * Build up to `rounds` (default 5) unambiguous, duplicate-free matchups from
 * the measured rows supplied by ExploreData. Pairs are same-ecosystem, never
 * identical packages, never equal-size ties and never repeated within a game.
 */
export function buildGameRounds(
  rows: readonly ExploreRow[],
  options: BuildGameOptions = {}
): GameSetup {
  const requested = Number.isFinite(options.rounds)
    ? Math.max(1, Math.floor(options.rounds as number))
    : GAME_ROUND_COUNT;
  const rng = options.rng ?? Math.random;

  // Deduplicate by ecosystem + package (latest row wins; ExploreData is
  // already newest-first, so first occurrence is the latest).
  const byKey = new Map<string, GameCandidate>();
  for (const row of rows) {
    if (!isValidRow(row)) continue;
    const candidate = toCandidate(row);
    const key = candidateKey(candidate);
    if (!byKey.has(key)) byKey.set(key, candidate);
  }
  const candidates = [...byKey.values()];

  const chosenPairs: Array<[GameCandidate, GameCandidate]> = [];
  const chosenPairKeys = new Set<string>();
  const addPair = (a: GameCandidate, b: GameCandidate) => {
    if (chosenPairs.length >= requested) return;
    if (!isPairValid(a, b)) return;
    const key = pairKey(a, b);
    if (chosenPairKeys.has(key)) return;
    chosenPairKeys.add(key);
    const swap = randomUnit(rng) < 0.5;
    chosenPairs.push(swap ? [b, a] : [a, b]);
  };

  // 1. Interesting preferred comparisons first when both receipts exist. The
  // first available matchup (Express vs Zod when measured) stays as the lead;
  // the remaining preferred matchups are shuffled so replays vary.
  const availablePreferred: Array<[GameCandidate, GameCandidate]> = [];
  for (const preferred of PREFERRED_MATCHUPS) {
    const a = byKey.get(identityKey(preferred.ecosystem, preferred.a));
    const b = byKey.get(identityKey(preferred.ecosystem, preferred.b));
    if (a && b && isPairValid(a, b)) availablePreferred.push([a, b]);
  }
  if (availablePreferred.length > 0) {
    const [lead, ...rest] = availablePreferred;
    addPair(lead[0], lead[1]);
    for (const [a, b] of shuffle(rest, rng)) {
      if (chosenPairs.length >= requested) break;
      addPair(a, b);
    }
  }

  // 2. Fill remaining rounds with random valid pairs, preferring packages that
  // have not appeared yet so rounds stay varied.
  if (chosenPairs.length < requested) {
    const allPairs: Array<[GameCandidate, GameCandidate]> = [];
    for (let i = 0; i < candidates.length; i += 1) {
      for (let j = i + 1; j < candidates.length; j += 1) {
        const a = candidates[i];
        const b = candidates[j];
        if (isPairValid(a, b)) allPairs.push([a, b]);
      }
    }
    const shuffled = shuffle(allPairs, rng);
    const usedKeys = () => {
      const used = new Set<string>();
      for (const [a, b] of chosenPairs) {
        used.add(candidateKey(a));
        used.add(candidateKey(b));
      }
      return used;
    };

    // Pass 1: neither package has appeared in an earlier round.
    for (const [a, b] of shuffled) {
      if (chosenPairs.length >= requested) break;
      const used = usedKeys();
      if (used.has(candidateKey(a)) || used.has(candidateKey(b))) continue;
      addPair(a, b);
    }
    // Pass 2: at least one fresh package.
    for (const [a, b] of shuffled) {
      if (chosenPairs.length >= requested) break;
      const used = usedKeys();
      if (used.has(candidateKey(a)) && used.has(candidateKey(b))) continue;
      addPair(a, b);
    }
    // Pass 3: allow package reuse, still no duplicate pair and no ties.
    for (const [a, b] of shuffled) {
      if (chosenPairs.length >= requested) break;
      addPair(a, b);
    }
  }

  const rounds = chosenPairs.map(([left, right], index) =>
    buildRound(left, right, index)
  );
  const sufficient = rounds.length >= requested;
  return {
    rounds,
    candidateCount: candidates.length,
    requestedRounds: requested,
    sufficient,
    reason: sufficient ? "ok" : "insufficient-data",
  };
}

function depUnit(count: number): string {
  return count === 1 ? "dependency" : "dependencies";
}

function formatRatio(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "";
  if (ratio >= 100) return `${Math.round(ratio)}×`;
  if (ratio >= 10) return `${ratio.toFixed(1)}×`;
  return `${ratio.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}×`;
}

/**
 * Build surprising or clarifying facts strictly from the two measured
 * receipts. Never invents statistics; time is labeled as one clean-room run.
 */
export function buildRoundFacts(
  heavier: GameCandidate,
  lighter: GameCandidate
): string[] {
  const facts: string[] = [];
  const diff = heavier.diskBytes - lighter.diskBytes;
  if (diff > 0 && lighter.diskBytes > 0) {
    const ratio = formatRatio(heavier.diskBytes / lighter.diskBytes);
    facts.push(
      `${heavier.pkg} is ${formatBytes(diff)} heavier than ${lighter.pkg}${
        ratio ? ` — ${ratio} its measured install tree.` : "."
      }`
    );
  }

  const depDiff = heavier.depCount - lighter.depCount;
  if (depDiff > 0) {
    facts.push(
      `The heavier install also pulls ${depDiff} more ${depUnit(depDiff)} (${heavier.depCount} vs ${lighter.depCount}).`
    );
  } else if (depDiff < 0) {
    const fewer = Math.abs(depDiff);
    facts.push(
      `Surprise: the heavier install has ${fewer} fewer ${depUnit(fewer)} (${heavier.depCount} vs ${lighter.depCount}).`
    );
  }

  const heavierTime = heavier.installMs;
  const lighterTime = lighter.installMs;
  if (
    typeof heavierTime === "number" &&
    typeof lighterTime === "number" &&
    Number.isFinite(heavierTime) &&
    Number.isFinite(lighterTime) &&
    heavierTime !== lighterTime
  ) {
    const faster = heavierTime < lighterTime ? heavier : lighter;
    const slowerTime = faster.id === heavier.id ? lighterTime : heavierTime;
    const fasterTime = faster.id === heavier.id ? heavierTime : lighterTime;
    facts.push(
      `${faster.pkg} cold-installed ${formatDuration(slowerTime - fasterTime)} faster in its separate clean-room run.`
    );
  }

  if (heavier.hasInstallScripts === true && lighter.hasInstallScripts === false) {
    facts.push(
      `${heavier.pkg} flagged install scripts; ${lighter.pkg} recorded none.`
    );
  } else if (
    lighter.hasInstallScripts === true &&
    heavier.hasInstallScripts === false
  ) {
    facts.push(
      `${lighter.pkg} recorded install scripts even though it was lighter on disk.`
    );
  }

  if (facts.length === 0) {
    facts.push(
      `${heavier.pkg} measured ${formatBytes(heavier.diskBytes)} vs ${lighter.pkg} ${formatBytes(lighter.diskBytes)}.`
    );
  }
  return facts.slice(0, 4);
}

/** Evaluate one selection against a round. Returns null for an invalid ID. */
export function evaluateRound(
  round: GameRound,
  selectedId: string
): GameAnswerResult | null {
  let selected: GameCandidate;
  if (selectedId === round.left.id) selected = round.left;
  else if (selectedId === round.right.id) selected = round.right;
  else return null;

  const heavier =
    round.heavierId === round.left.id
      ? round.left
      : round.heavierId === round.right.id
        ? round.right
        : round.left.diskBytes >= round.right.diskBytes
          ? round.left
          : round.right;
  const lighter = heavier.id === round.left.id ? round.right : round.left;
  return {
    correct: selected.id === heavier.id,
    selected,
    heavier,
    lighter,
    facts: buildRoundFacts(heavier, lighter),
  };
}

/** Update score and streak from one truthful correct/incorrect outcome. */
export function recordAnswer(previous: GameScore, correct: boolean): GameScore {
  const streak = correct ? previous.streak + 1 : 0;
  return {
    score: previous.score + (correct ? 1 : 0),
    streak,
    bestStreak: Math.max(previous.bestStreak, streak),
    answered: previous.answered + 1,
  };
}

/** Safely parse a locally stored personal best; invalid JSON returns null. */
export function parseStoredBestScore(raw: string | null): StoredBestScore | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const { score, rounds, bestStreak, playedAt } = record;
  if (
    typeof score !== "number" ||
    typeof rounds !== "number" ||
    typeof bestStreak !== "number" ||
    !Number.isSafeInteger(score) ||
    !Number.isSafeInteger(rounds) ||
    !Number.isSafeInteger(bestStreak)
  ) {
    return null;
  }
  if (rounds < 1 || score < 0 || score > rounds) return null;
  if (bestStreak < 0 || bestStreak > score) return null;
  if (typeof playedAt !== "string" || !Number.isFinite(Date.parse(playedAt))) {
    return null;
  }
  return { score, rounds, bestStreak, playedAt };
}

export function serializeBestScore(entry: StoredBestScore): string {
  return JSON.stringify(entry);
}

/** True when candidate deserves to replace current as the local best. */
export function isBetterBestScore(
  candidate: StoredBestScore,
  current: StoredBestScore | null
): boolean {
  if (!current) return true;
  const candidateScaled = candidate.score * current.rounds;
  const currentScaled = current.score * candidate.rounds;
  if (candidateScaled !== currentScaled) {
    return candidateScaled > currentScaled;
  }
  return candidate.bestStreak > current.bestStreak;
}

/** Build a share string from the completed game only (no invented stats). */
export function formatShareText(
  summary: { score: number; rounds: number; bestStreak: number },
  origin?: string
): string {
  const base = `Guess the BootTax: ${summary.score}/${summary.rounds} correct · best streak ${summary.bestStreak}`;
  if (!origin) return base;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return base;
    const clean = url.origin.replace(/\/+$/, "");
    return `${base}\n${clean}/#play`;
  } catch {
    return base;
  }
}

export function scoreHeadline(score: number, rounds: number): string {
  if (rounds <= 0) return "No rounds available yet.";
  if (score === rounds) return "Flawless receipt audit.";
  const ratio = score / rounds;
  if (ratio >= 0.8) return "Sharp eye for install weight.";
  if (ratio >= 0.6) return "Solid read on the receipts.";
  if (score > 0) return "Good instincts — the receipts had surprises.";
  return "The receipts win this round.";
}
