"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { formatBytes, formatDepCount, formatDuration } from "@/lib/format";
import {
  BEST_SCORE_STORAGE_KEY,
  GAME_ROUND_COUNT,
  INITIAL_SCORE,
  buildGameRounds,
  createSeededRng,
  evaluateRound,
  formatShareText,
  isBetterBestScore,
  parseStoredBestScore,
  recordAnswer,
  scoreHeadline,
  serializeBestScore,
  type GameAnswerResult,
  type GameScore,
  type GameSetup,
  type StoredBestScore,
} from "@/lib/game";
import type { ExploreData } from "@/lib/explore";
import type { GameCandidate } from "@/lib/game";

async function copyToClipboard(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Clipboard API unavailable or denied; fall through to selection copy.
  }
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.readOnly = true;
    area.style.position = "fixed";
    area.style.top = "0";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(area);
    return copied;
  } catch {
    return false;
  }
}

function candidateRegistryLabel(candidate: GameCandidate): string {
  return candidate.ecosystem === "pypi" ? "PyPI" : "npm";
}

interface GuessBootTaxProps {
  exploreData: ExploreData;
}

const INITIAL_SEED = 0x424f4f54; // "BOOT"

export function GuessBootTax({ exploreData }: GuessBootTaxProps) {
  const [setup, setSetup] = useState<GameSetup>(() =>
    buildGameRounds(exploreData.latest, {
      rounds: GAME_ROUND_COUNT,
      rng: createSeededRng(INITIAL_SEED),
    })
  );
  const [roundIndex, setRoundIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [answer, setAnswer] = useState<GameAnswerResult | null>(null);
  const [score, setScore] = useState<GameScore>(INITIAL_SCORE);
  const [finished, setFinished] = useState(false);
  const [best, setBest] = useState<StoredBestScore | null>(null);
  const [newBest, setNewBest] = useState(false);
  const [origin, setOrigin] = useState("");
  const [copyStatus, setCopyStatus] = useState("");

  const rowsRef = useRef(exploreData.latest);
  const nextButtonRef = useRef<HTMLButtonElement | null>(null);
  const scorecardRef = useRef<HTMLHeadingElement | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    rowsRef.current = exploreData.latest;
  }, [exploreData.latest]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(BEST_SCORE_STORAGE_KEY);
      setBest(parseStoredBestScore(raw));
    } catch {
      setBest(null);
    }
    if (window.location?.origin) setOrigin(window.location.origin);
    return () => window.clearTimeout(copyTimerRef.current);
  }, []);

  useEffect(() => {
    if (answer && !finished) nextButtonRef.current?.focus();
  }, [answer, finished]);

  useEffect(() => {
    if (finished) scorecardRef.current?.focus();
  }, [finished]);

  const startGame = useCallback((useRandom: boolean) => {
    const next = buildGameRounds(rowsRef.current, {
      rounds: GAME_ROUND_COUNT,
      rng: useRandom ? Math.random : createSeededRng(INITIAL_SEED),
    });
    setSetup(next);
    setRoundIndex(0);
    setSelectedId(null);
    setAnswer(null);
    setScore(INITIAL_SCORE);
    setFinished(false);
    setNewBest(false);
    setCopyStatus("");
  }, []);

  const rounds = setup.rounds;
  const round = rounds[roundIndex] ?? null;

  function handleSelect(candidateId: string) {
    if (!round || answer !== null) return;
    const result = evaluateRound(round, candidateId);
    if (!result) return;
    setSelectedId(candidateId);
    setAnswer(result);
    setScore((previous) => recordAnswer(previous, result.correct));
  }

  function finishGame() {
    if (rounds.length === 0) return;
    const entry: StoredBestScore = {
      score: score.score,
      rounds: rounds.length,
      bestStreak: score.bestStreak,
      playedAt: new Date().toISOString(),
    };
    let stored = best;
    try {
      const raw = window.localStorage.getItem(BEST_SCORE_STORAGE_KEY);
      stored = parseStoredBestScore(raw) ?? best;
    } catch {
      stored = best;
    }
    const improved = isBetterBestScore(entry, stored);
    if (improved) {
      try {
        window.localStorage.setItem(
          BEST_SCORE_STORAGE_KEY,
          serializeBestScore(entry)
        );
      } catch {
        // Storage can be blocked; the scorecard still reflects this session.
      }
      setBest(entry);
      setNewBest(true);
    } else {
      setBest(stored);
      setNewBest(false);
    }
    setFinished(true);
  }

  function handleNext() {
    if (!answer) return;
    if (roundIndex >= rounds.length - 1) {
      finishGame();
      return;
    }
    setRoundIndex((index) => index + 1);
    setSelectedId(null);
    setAnswer(null);
  }

  async function handleCopyResult() {
    const text = formatShareText(
      {
        score: score.score,
        rounds: rounds.length,
        bestStreak: score.bestStreak,
      },
      origin || undefined
    );
    const ok = await copyToClipboard(text);
    setCopyStatus(
      ok
        ? "Result copied to clipboard."
        : "Copy unavailable — select the share text above and copy it manually."
    );
    window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopyStatus(""), 3500);
  }

  const isLastRound = roundIndex >= rounds.length - 1;
  const maxDisk = round
    ? Math.max(round.left.diskBytes, round.right.diskBytes)
    : 1;

  const header = (
    <header className="flex max-w-3xl flex-col gap-3">
      <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-amber-400">
        Play · {GAME_ROUND_COUNT} rounds
      </p>
      <h1 className="text-3xl font-semibold tracking-tight text-zinc-50 sm:text-4xl">
        Guess the BootTax
      </h1>
      <p className="text-base leading-relaxed text-zinc-300">
        Two real measured installs. Pick the heavier one. Every round comes from
        saved receipts already in the Explore window — no new VMs, no invented
        numbers.
      </p>
    </header>
  );

  if (exploreData.storage === "unavailable") {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {header}
        <div
          role="alert"
          className="rounded-lg border border-amber-500/40 bg-zinc-900/80 p-5 text-sm leading-relaxed text-amber-100"
        >
          Recent measurements unavailable — the receipt feed could not be
          reached, so the game cannot build fair rounds right now. Retry in a
          moment or print a receipt from the{" "}
          <a
            href="#profiler"
            className="text-amber-300 underline decoration-amber-400/60 underline-offset-2 hover:text-amber-200"
          >
            Profiler
          </a>
          .
        </div>
      </div>
    );
  }

  if (!setup.sufficient) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {header}
        <div className="rounded-lg border border-dashed border-zinc-700 bg-zinc-900/50 p-5 text-sm leading-relaxed text-zinc-300">
          <h2 className="font-mono text-xs uppercase tracking-widest text-amber-300">
            Not enough measured comparisons yet
          </h2>
          <p className="mt-2">
            Found{" "}
            <strong className="text-zinc-100">
              {setup.rounds.length} of {setup.requestedRounds}
            </strong>{" "}
            unambiguous comparisons from{" "}
            <strong className="text-zinc-100">{setup.candidateCount}</strong>{" "}
            measured package{setup.candidateCount === 1 ? "" : "s"} in the
            current Explore window. Equal or near-equal sizes (within 15%) and
            pairs that would display the same rounded size are skipped so no
            round has an ambiguous reveal.
          </p>
          <p className="mt-1 text-zinc-400">
            Profile a few more packages to build five fair rounds. Only saved
            measured receipts are used.
          </p>
          <a
            href="#profiler"
            className="mt-4 inline-flex min-h-11 items-center rounded-md bg-amber-400 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-zinc-950 transition hover:bg-amber-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
          >
            Open Profiler
          </a>
        </div>
      </div>
    );
  }

  if (finished) {
    const shareText = formatShareText(
      {
        score: score.score,
        rounds: rounds.length,
        bestStreak: score.bestStreak,
      },
      origin || undefined
    );
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {header}
        <section
          aria-labelledby="game-scorecard-heading"
          className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-5 sm:p-7"
        >
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-amber-300">
            Final scorecard
          </p>
          <h2
            id="game-scorecard-heading"
            ref={scorecardRef}
            tabIndex={-1}
            className="mt-2 text-2xl font-semibold tracking-tight text-zinc-50 outline-none sm:text-3xl"
          >
            {scoreHeadline(score.score, rounds.length)}
          </h2>

          <dl className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
              <dt className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                Correct
              </dt>
              <dd className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-zinc-50">
                {score.score}/{rounds.length}
              </dd>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
              <dt className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                Best streak
              </dt>
              <dd className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-zinc-50">
                {score.bestStreak}
              </dd>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4">
              <dt className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                Personal best
              </dt>
              <dd className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-zinc-50">
                {best ? `${best.score}/${best.rounds}` : "—"}
              </dd>
            </div>
          </dl>

          {newBest && (
            <p className="mt-3 font-mono text-xs text-emerald-300">
              New personal best saved on this device.
            </p>
          )}

          <div className="mt-5 flex flex-col gap-3">
            <div className="rounded-md border border-zinc-800 bg-zinc-950/60 p-3">
              <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                Share line
              </p>
              <code className="mt-1 block select-all whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs text-zinc-200">
                {shareText}
              </code>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => startGame(true)}
                className="min-h-11 cursor-pointer rounded-md bg-amber-400 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-zinc-950 transition hover:bg-amber-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
              >
                Play again
              </button>
              <button
                type="button"
                onClick={() => void handleCopyResult()}
                className="min-h-11 cursor-pointer rounded-md border border-zinc-600 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-zinc-100 transition hover:border-amber-400/70 hover:text-amber-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
              >
                Copy result
              </button>
            </div>
            <p
              role="status"
              aria-live="polite"
              className="min-h-5 font-mono text-xs text-zinc-400"
            >
              {copyStatus}
            </p>
          </div>

          <p className="mt-4 text-xs leading-relaxed text-zinc-400">
            Rounds use saved clean-room measurements from the current Explore
            window. Your personal best is stored only in this browser.
          </p>
        </section>
      </div>
    );
  }

  if (!round) return null;

  const options: [GameCandidate, GameCandidate] = [round.left, round.right];

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      {header}

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-zinc-800 bg-zinc-900/60 px-4 py-3 font-mono text-xs text-zinc-300">
        <span>
          Round{" "}
          <strong className="text-zinc-50">
            {roundIndex + 1} / {rounds.length}
          </strong>
        </span>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            Score <strong className="tabular-nums text-amber-300">{score.score}</strong>
          </span>
          <span>
            Streak{" "}
            <strong className="tabular-nums text-amber-300">{score.streak}</strong>
          </span>
          {best && (
            <span className="text-zinc-400">
              Best{" "}
              <strong className="tabular-nums text-zinc-200">
                {best.score}/{best.rounds}
              </strong>
            </span>
          )}
        </span>
      </div>

      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
        <div
          className="h-full bg-amber-400 transition-[width] duration-300 ease-out motion-reduce:transition-none"
          style={{
            width: `${Math.round(((roundIndex + (answer ? 1 : 0)) / rounds.length) * 100)}%`,
          }}
        />
      </div>

      <h2 className="text-xl font-semibold tracking-tight text-zinc-50 sm:text-2xl">
        Which install is heavier?
      </h2>

      <div
        role="group"
        aria-label="Choose the package with the larger measured installed size"
        className="grid gap-3 sm:grid-cols-2"
      >
        {options.map((candidate) => {
          const isSelected = selectedId === candidate.id;
          const revealed = answer !== null;
          const isHeavier = revealed && candidate.id === answer.heavier.id;
          const isLighter = revealed && candidate.id === answer.lighter.id;
          const pct = Math.max(
            4,
            Math.round((candidate.diskBytes / Math.max(1, maxDisk)) * 100)
          );
          return (
            <button
              key={candidate.id}
              type="button"
              disabled={revealed}
              aria-pressed={isSelected}
              onClick={() => handleSelect(candidate.id)}
              className={`group min-h-[9.5rem] min-w-0 rounded-xl border p-4 text-left transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 sm:p-5 ${
                revealed
                  ? isHeavier
                    ? "border-amber-400/80 bg-amber-400/[0.07]"
                    : "border-zinc-700 bg-zinc-900/50"
                  : isSelected
                    ? "border-amber-400 bg-zinc-900"
                    : "cursor-pointer border-zinc-700 bg-zinc-900/60 hover:border-amber-400/70 hover:bg-zinc-900"
              } ${revealed ? "cursor-default" : ""}`}
            >
              <span className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-widest text-zinc-400">
                <span>{candidateRegistryLabel(candidate)} · measured receipt</span>
                {revealed && (
                  <span
                    className={`rounded-sm px-1.5 py-0.5 font-bold ${
                      isHeavier
                        ? "bg-amber-400 text-zinc-950"
                        : "border border-zinc-600 text-zinc-300"
                    }`}
                  >
                    {isHeavier ? "Heavier" : isLighter ? "Lighter" : ""}
                  </span>
                )}
              </span>
              <span className="mt-2 block break-words font-mono text-base font-bold text-zinc-50 [overflow-wrap:anywhere] sm:text-lg">
                {candidate.pkg}
              </span>
              <span className="mt-0.5 block font-mono text-[11px] text-zinc-400">
                v{candidate.resolvedVersion}
              </span>

              {revealed ? (
                <span className="mt-3 block">
                  <span className="block font-mono text-2xl font-extrabold tabular-nums tracking-tight text-zinc-50">
                    {formatBytes(candidate.diskBytes)}
                  </span>
                  <span
                    aria-hidden="true"
                    className="mt-2 block h-2.5 w-full overflow-hidden rounded-full bg-zinc-800"
                  >
                    <span
                      className={`game-bar-fill block h-full rounded-full ${
                        isHeavier ? "bg-amber-400" : "bg-zinc-400"
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </span>
                  <span className="mt-1.5 block font-mono text-[11px] text-zinc-400">
                    {formatDepCount(candidate.depCount, "MEASURED")}
                    {typeof candidate.installMs === "number"
                      ? ` · cold install ${formatDuration(candidate.installMs)}`
                      : ""}
                  </span>
                </span>
              ) : (
                <span className="mt-4 block font-mono text-[11px] uppercase tracking-wider text-amber-300/90 group-hover:text-amber-200">
                  Select this package →
                </span>
              )}
            </button>
          );
        })}
      </div>

      {answer && (
        <section
          aria-label="Round result"
          className={`rounded-xl border p-4 sm:p-5 ${
            answer.correct
              ? "border-emerald-500/50 bg-emerald-500/[0.06]"
              : "border-amber-500/50 bg-amber-500/[0.05]"
          }`}
        >
          <p
            role="status"
            aria-live="polite"
            className="sr-only"
          >
            {answer.correct
              ? `Correct. ${answer.heavier.pkg} is heavier at ${formatBytes(answer.heavier.diskBytes)}.`
              : `Not quite. ${answer.heavier.pkg} is heavier at ${formatBytes(answer.heavier.diskBytes)}.`}
          </p>
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-zinc-400">
            Answer revealed
          </p>
          <h3
            className={`mt-1 text-lg font-semibold ${
              answer.correct ? "text-emerald-200" : "text-amber-100"
            }`}
          >
            {answer.correct
              ? "Correct — you called the heavier install."
              : `Not quite — ${answer.heavier.pkg} is heavier.`}
          </h3>
          <p className="mt-1 text-sm text-zinc-300">
            <strong className="font-semibold text-zinc-100">
              {answer.heavier.pkg}
            </strong>{" "}
            measured {formatBytes(answer.heavier.diskBytes)} vs{" "}
            <strong className="font-semibold text-zinc-100">
              {answer.lighter.pkg}
            </strong>{" "}
            {formatBytes(answer.lighter.diskBytes)}.
          </p>
          <ul className="mt-3 flex flex-col gap-1.5 text-sm leading-relaxed text-zinc-300">
            {answer.facts.map((fact) => (
              <li key={fact} className="border-l-2 border-amber-400/60 pl-2.5">
                {fact}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-400">
            Both sizes come from saved clean-room receipts. Cold-install times
            are single VM observations, not runtime guarantees.
          </p>
          <button
            ref={nextButtonRef}
            type="button"
            onClick={handleNext}
            className="mt-4 min-h-11 cursor-pointer rounded-md bg-amber-400 px-4 py-2 font-mono text-xs font-bold uppercase tracking-wider text-zinc-950 transition hover:bg-amber-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
          >
            {isLastRound ? "See scorecard" : "Next round"}
          </button>
        </section>
      )}
    </div>
  );
}

export function GameTeaser({
  exploreData,
  onPlay,
}: {
  exploreData: ExploreData;
  onPlay: () => void;
}) {
  const measuredPackages = exploreData.latest.length;
  return (
    <aside
      aria-label="Guess the BootTax game"
      className="mt-5 rounded-lg border border-zinc-800 bg-zinc-900/50 p-3.5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-amber-400">
            Play · {GAME_ROUND_COUNT} rounds
          </p>
          <h2 className="mt-1 text-base font-semibold text-zinc-100">
            Guess the BootTax
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed text-zinc-400">
            Pick the heavier install. Each round reveals the real disk usage.
            {exploreData.storage === "unavailable"
              ? " The receipt feed is unavailable right now."
              : measuredPackages > 0
                ? ` ${measuredPackages} measured package${measuredPackages === 1 ? "" : "s"} in the pool.`
                : " Profile a couple of packages to build rounds."}
          </p>
        </div>
        <button
          type="button"
          onClick={onPlay}
          className="min-h-11 shrink-0 cursor-pointer rounded-md border border-amber-400/70 bg-amber-400/10 px-3.5 py-2 font-mono text-xs font-bold uppercase tracking-wider text-amber-200 transition hover:bg-amber-400/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 active:translate-y-px"
        >
          Play
        </button>
      </div>
    </aside>
  );
}
