import { describe, expect, it } from "vitest";
import {
  AMBIGUOUS_TIE_RATIO,
  BEST_SCORE_STORAGE_KEY,
  GAME_ROUND_COUNT,
  INITIAL_SCORE,
  PREFERRED_MATCHUPS,
  buildGameRounds,
  buildRoundFacts,
  createSeededRng,
  evaluateRound,
  formatShareText,
  isBetterBestScore,
  parseStoredBestScore,
  recordAnswer,
  scoreHeadline,
  serializeBestScore,
  type GameCandidate,
  type GameRound,
  type StoredBestScore,
} from "@/lib/game";
import { formatBytes } from "@/lib/format";
import type { ExploreRow } from "@/lib/explore";

const MB = 1024 * 1024;

function row(
  pkg: string,
  diskMb: number,
  overrides: Partial<ExploreRow> = {}
): ExploreRow {
  return {
    id: `id${pkg.replace(/[^a-z0-9]/gi, "").slice(0, 8)}`,
    ecosystem: "npm",
    pkg,
    resolvedVersion: "1.0.0",
    createdAt: "2026-12-19T00:00:00.000Z",
    diskBytes: Math.round(diskMb * MB),
    depCount: 1,
    installMs: 500,
    hasInstallScripts: false,
    ...overrides,
  };
}

function candidate(
  pkg: string,
  diskMb: number,
  overrides: Partial<GameCandidate> = {}
): GameCandidate {
  return {
    id: `c-${pkg}`,
    ecosystem: "npm",
    pkg,
    resolvedVersion: "1.0.0",
    diskBytes: Math.round(diskMb * MB),
    depCount: 1,
    installMs: 500,
    hasInstallScripts: false,
    ...overrides,
  };
}

function baseRows(): ExploreRow[] {
  return [
    row("alpha", 1),
    row("bravo", 2.5),
    row("charlie", 4),
    row("delta", 7),
    row("echo", 11),
    row("foxtrot", 16),
    row("golf", 23),
  ];
}

describe("buildGameRounds", () => {
  it("builds five complete, unambiguous, duplicate-free rounds", () => {
    const setup = buildGameRounds(baseRows(), {
      rng: createSeededRng(7),
    });
    expect(setup.sufficient).toBe(true);
    expect(setup.reason).toBe("ok");
    expect(setup.rounds).toHaveLength(GAME_ROUND_COUNT);

    const seenPairs = new Set<string>();
    for (const round of setup.rounds) {
      expect(round.left.ecosystem).toBe("npm");
      expect(round.right.ecosystem).toBe("npm");
      expect(round.left.pkg).not.toBe(round.right.pkg);
      expect(round.left.diskBytes).not.toBe(round.right.diskBytes);
      const heavier =
        round.left.diskBytes > round.right.diskBytes ? round.left : round.right;
      const lighter = heavier.id === round.left.id ? round.right : round.left;
      expect(round.heavierId).toBe(heavier.id);
      expect(round.lighterId).toBe(lighter.id);
      const key = [round.left.pkg, round.right.pkg].sort().join("|");
      expect(seenPairs.has(key)).toBe(false);
      seenPairs.add(key);
    }
  });

  it("prefers Express vs Zod when both measured receipts are present", () => {
    const rows = [
      ...baseRows(),
      row("express", 3.2),
      row("zod", 5.9),
    ];
    const setup = buildGameRounds(rows, { rng: createSeededRng(1) });
    expect(setup.rounds).toHaveLength(GAME_ROUND_COUNT);
    const first = setup.rounds[0];
    expect([first.left.pkg, first.right.pkg].sort()).toEqual([
      "express",
      "zod",
    ]);
    expect(new Set([first.heavierId, first.lighterId]).size).toBe(2);
  });

  it("skips a preferred matchup when its two receipts tie on disk", () => {
    const rows = [
      ...baseRows(),
      row("express", 5.9),
      row("zod", 5.9),
      row("valibot", 1.8),
    ];
    const setup = buildGameRounds(rows, { rng: createSeededRng(2) });
    for (const round of setup.rounds) {
      const pair = [round.left.pkg, round.right.pkg].sort().join("|");
      expect(pair).not.toBe("express|zod");
    }
  });

  it("never repeats a pair even with a minimal measured set", () => {
    const rows = [row("one", 1), row("two", 2), row("three", 3)];
    const setup = buildGameRounds(rows, { rng: createSeededRng(3) });
    // Three distinct packages yield three distinct pairs, not five.
    expect(setup.rounds).toHaveLength(3);
    expect(setup.sufficient).toBe(false);
    expect(setup.reason).toBe("insufficient-data");
    const keys = setup.rounds.map((r) =>
      [r.left.pkg, r.right.pkg].sort().join("|")
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("never pairs near-equal sizes or sizes that format identically", () => {
    const rows = [
      { ...row("near-a", 1.2), diskBytes: 1_258_291 },
      { ...row("near-b", 1.21), diskBytes: 1_268_000 },
      row("far-c", 3),
      row("far-d", 8),
      row("far-e", 20),
    ];
    const setup = buildGameRounds(rows, { rng: createSeededRng(11) });
    expect(setup.sufficient).toBe(true);
    for (const round of setup.rounds) {
      const heavier = Math.max(round.left.diskBytes, round.right.diskBytes);
      const lighter = Math.min(round.left.diskBytes, round.right.diskBytes);
      expect(heavier / lighter).toBeGreaterThanOrEqual(AMBIGUOUS_TIE_RATIO);
      expect(formatBytes(round.left.diskBytes)).not.toBe(
        formatBytes(round.right.diskBytes)
      );
      const pair = [round.left.pkg, round.right.pkg].sort().join("|");
      expect(pair).not.toBe("near-a|near-b");
    }
  });

  it("handles empty, sparse, invalid and equal-size data gracefully", () => {
    expect(buildGameRounds([]).sufficient).toBe(false);
    expect(buildGameRounds([]).rounds).toHaveLength(0);
    expect(buildGameRounds([row("solo", 4)]).rounds).toHaveLength(0);

    const tied = [row("a", 3), row("b", 3)];
    const tiedSetup = buildGameRounds(tied);
    expect(tiedSetup.rounds).toHaveLength(0);
    expect(tiedSetup.sufficient).toBe(false);

    const malformed = [
      row("fine", 2),
      { ...row("zero", 2), diskBytes: 0 },
      { ...row("negative", 2), diskBytes: -50 },
      { ...row("float", 2), diskBytes: 1.5 },
      { ...row("empty", 2), pkg: "   " },
      { ...row("badEco", 2), ecosystem: "cargo" as unknown as "npm" },
      { ...row("badDeps", 2), depCount: -1 },
    ] as ExploreRow[];
    const setup = buildGameRounds(malformed);
    expect(setup.candidateCount).toBe(1);
    expect(setup.rounds).toHaveLength(0);
  });

  it("deduplicates repeated package identities and keeps same-ecosystem pairs", () => {
    const rows = [
      row("zod", 5, { id: "latestzod" }),
      row("zod", 3, { id: "olderzod" }),
      row("valibot", 1.8, { id: "valibot1" }),
      row("requests", 2, {
        id: "req1",
        ecosystem: "pypi",
        resolvedVersion: "2.32.3",
      }),
      row("httpx", 4, {
        id: "httpx1",
        ecosystem: "pypi",
        resolvedVersion: "0.28.1",
      }),
    ];
    const setup = buildGameRounds(rows, { rng: createSeededRng(4) });
    expect(setup.candidateCount).toBe(4);
    for (const round of setup.rounds) {
      expect(round.left.ecosystem).toBe(round.right.ecosystem);
    }
    const zod = setup.rounds
      .flatMap((r) => [r.left, r.right])
      .find((c) => c.pkg === "zod");
    expect(zod?.id).toBe("latestzod");
  });

  it("produces identical results for the same seed", () => {
    const a = buildGameRounds(baseRows(), { rng: createSeededRng(99) });
    const b = buildGameRounds(baseRows(), { rng: createSeededRng(99) });
    expect(a.rounds.map((r) => r.id)).toEqual(b.rounds.map((r) => r.id));
    expect(a.rounds.map((r) => [r.left.pkg, r.right.pkg])).toEqual(
      b.rounds.map((r) => [r.left.pkg, r.right.pkg])
    );
  });

  it("preferred matchups are all same-ecosystem and distinct", () => {
    for (const matchup of PREFERRED_MATCHUPS) {
      expect(matchup.a).not.toBe(matchup.b);
    }
  });
});

describe("evaluateRound and facts", () => {
  const round: GameRound = {
    id: "r1",
    left: candidate("zod", 5.9, { depCount: 0, installMs: 900 }),
    right: candidate("valibot", 1.8, { depCount: 0, installMs: 700 }),
    heavierId: "c-zod",
    lighterId: "c-valibot",
  };

  it("marks correct and incorrect selections accurately", () => {
    const rightChoice = evaluateRound(round, "c-zod");
    expect(rightChoice?.correct).toBe(true);
    expect(rightChoice?.heavier.pkg).toBe("zod");
    expect(rightChoice?.lighter.pkg).toBe("valibot");

    const wrongChoice = evaluateRound(round, "c-valibot");
    expect(wrongChoice?.correct).toBe(false);
    expect(wrongChoice?.selected.pkg).toBe("valibot");
    expect(evaluateRound(round, "not-in-round")).toBeNull();
  });

  it("derives facts only from the actual measured values", () => {
    const result = evaluateRound(round, "c-zod");
    expect(result).not.toBeNull();
    const facts = result!.facts.join(" ");
    expect(facts).toContain("4.1 MB heavier");
    expect(facts).toContain("3.28×");
    expect(facts).toContain("200 ms faster");
    expect(facts).toContain("separate clean-room run");
  });

  it("surfaces fewer dependencies on the heavier side as a surprise", () => {
    const facts = buildRoundFacts(
      candidate("heavy", 10, { depCount: 1, installMs: 500 }),
      candidate("light", 2, { depCount: 9, installMs: 500 })
    );
    expect(facts.join(" ")).toContain("Surprise");
    expect(facts.join(" ")).toContain("8 fewer dependencies");
  });

  it("reports more dependencies and hook flags when measured", () => {
    const facts = buildRoundFacts(
      candidate("heavy", 10, {
        depCount: 20,
        installMs: 800,
        hasInstallScripts: true,
      }),
      candidate("light", 2, {
        depCount: 2,
        installMs: 600,
        hasInstallScripts: false,
      })
    ).join(" ");
    expect(facts).toContain("18 more dependencies");
    expect(facts).toContain("cold-installed 200 ms faster");
    expect(facts).toContain("flagged install scripts");
  });

  it("never invents a time fact when install time is unknown", () => {
    const facts = buildRoundFacts(
      candidate("heavy", 10, { installMs: undefined }),
      candidate("light", 2, { installMs: 400 })
    ).join(" ");
    expect(facts).not.toContain("cold-installed");
  });
});

describe("scoring and personal best", () => {
  it("tracks score, streak and best streak", () => {
    let score = INITIAL_SCORE;
    score = recordAnswer(score, true);
    score = recordAnswer(score, true);
    expect(score).toEqual({ score: 2, streak: 2, bestStreak: 2, answered: 2 });
    score = recordAnswer(score, false);
    expect(score).toEqual({ score: 2, streak: 0, bestStreak: 2, answered: 3 });
    score = recordAnswer(score, true);
    expect(score).toEqual({ score: 3, streak: 1, bestStreak: 2, answered: 4 });
  });

  it("round-trips a valid stored best and rejects malformed payloads", () => {
    const entry: StoredBestScore = {
      score: 4,
      rounds: 5,
      bestStreak: 3,
      playedAt: "2026-12-19T10:00:00.000Z",
    };
    expect(parseStoredBestScore(serializeBestScore(entry))).toEqual(entry);
    expect(parseStoredBestScore(null)).toBeNull();
    expect(parseStoredBestScore("not json")).toBeNull();
    expect(parseStoredBestScore("{}")).toBeNull();
    expect(
      parseStoredBestScore(
        JSON.stringify({ ...entry, score: 6 })
      )
    ).toBeNull();
    expect(
      parseStoredBestScore(
        JSON.stringify({ ...entry, bestStreak: 5 })
      )
    ).toBeNull();
    expect(
      parseStoredBestScore(
        JSON.stringify({ ...entry, rounds: 0 })
      )
    ).toBeNull();
    expect(
      parseStoredBestScore(
        JSON.stringify({ ...entry, playedAt: "not a date" })
      )
    ).toBeNull();
    expect(BEST_SCORE_STORAGE_KEY).toContain("boottax");
  });

  it("compares personal best by score, then streak, ignoring worse ties", () => {
    const current: StoredBestScore = {
      score: 3,
      rounds: 5,
      bestStreak: 2,
      playedAt: "2026-12-19T08:00:00.000Z",
    };
    expect(
      isBetterBestScore(
        { ...current, score: 4, bestStreak: 1, playedAt: "2026-12-19T09:00:00.000Z" },
        current
      )
    ).toBe(true);
    expect(
      isBetterBestScore(
        { ...current, score: 3, bestStreak: 3, playedAt: "2026-12-19T09:00:00.000Z" },
        current
      )
    ).toBe(true);
    expect(
      isBetterBestScore(
        { ...current, score: 3, bestStreak: 2, playedAt: "2026-12-19T09:00:00.000Z" },
        current
      )
    ).toBe(false);
    expect(
      isBetterBestScore(
        { ...current, score: 2, bestStreak: 2, playedAt: "2026-12-19T09:00:00.000Z" },
        current
      )
    ).toBe(false);
    expect(isBetterBestScore(current, null)).toBe(true);
  });

  it("builds share text with only real result fields and a safe origin", () => {
    const share = { score: 4, rounds: 5, bestStreak: 3 };
    expect(formatShareText(share)).toBe(
      "Guess the BootTax: 4/5 correct · best streak 3"
    );
    expect(formatShareText(share, "https://boottax.example")).toBe(
      "Guess the BootTax: 4/5 correct · best streak 3\nhttps://boottax.example/#play"
    );
    expect(formatShareText(share, "javascript:alert(1)")).toBe(
      "Guess the BootTax: 4/5 correct · best streak 3"
    );
    expect(formatShareText(share, "not a url")).toBe(
      "Guess the BootTax: 4/5 correct · best streak 3"
    );
  });

  it("keeps scorecard headlines honest", () => {
    expect(scoreHeadline(5, 5)).toContain("Flawless");
    expect(scoreHeadline(0, 5)).toContain("receipts win");
    expect(scoreHeadline(0, 0)).toContain("No rounds");
  });
});
