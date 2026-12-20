// lib/fit-session.ts
// Plain, testable state controller for the capability fit panel. Network and
// profiling are injected; mount/options/filters never call profile. Stale
// async responses are discarded using baseline id + selection revision + epoch.
import {
  runCandidateQueue,
  type CandidateJobStatus,
  type CandidateProfileFn,
  type CandidateQueueJob,
  type CandidateQueueResult,
} from "./candidate-queue";
import type { FitResult } from "./capabilities";
import {
  buildMeasurableJobs,
  buildMeasuredOverridesParam,
  defaultJobSelection,
  isFitResultPayload,
  type MeasuredOverrideEntry,
} from "./fit-client";
import type { Receipt } from "./types";

export interface FitQuery {
  receiptId: string;
  caps?: string;
  measured?: string;
}

export interface FitFetchResult {
  ok: boolean;
  status: number;
  body: unknown;
}

export type FitFetchFn = (
  query: FitQuery,
  signal: AbortSignal | undefined
) => Promise<FitFetchResult>;

export interface QueueProgressEntry {
  status: CandidateJobStatus;
  message: string;
  result?: CandidateQueueResult;
}

export interface FitSessionState {
  receiptId: string;
  optionsPhase: "loading" | "ready" | "unsupported" | "error";
  optionsError: string | null;
  fitOptions: FitResult | null;
  selected: string[];
  matchPhase: "idle" | "loading" | "done" | "error";
  matchResult: FitResult | null;
  matchError: string | null;
  jobSelection: string[];
  queuePhase: "idle" | "ready" | "running" | "done";
  queueProgress: Record<string, QueueProgressEntry>;
  queueResults: CandidateQueueResult[];
  queueMessage: string | null;
  /** Epoch ms before which a new batch must not start after a profiler 429. */
  retryAfterUntilMs: number | null;
  runJobs: CandidateQueueJob[];
  measuredEntries: MeasuredOverrideEntry[];
}

export interface FitSessionOptions {
  receipt: Receipt;
  enablePypi: boolean;
  fetchFit: FitFetchFn;
  profile: CandidateProfileFn;
  nowMs?: () => number;
  onChange?: (state: FitSessionState) => void;
}

export class CapabilityFitSession {
  private receipt: Receipt;
  private enablePypi: boolean;
  private readonly fetchFit: FitFetchFn;
  private readonly profile: CandidateProfileFn;
  private readonly nowMs?: () => number;
  private readonly onChange?: (state: FitSessionState) => void;
  private readonly listeners = new Set<(state: FitSessionState) => void>();
  private state: FitSessionState;
  private disposed = false;
  private optionsAbort: AbortController | null = null;
  private matchAbort: AbortController | null = null;
  private queueAbort: AbortController | null = null;
  private stopRequested = false;
  private queueRunning = false;
  private queueToken = 0;
  private optionsSeq = 0;
  private matchSeq = 0;
  private selectionRevision = 0;
  private workEpoch = 0;
  private measuredOverrides = new Map<string, MeasuredOverrideEntry>();

  constructor(options: FitSessionOptions) {
    this.receipt = options.receipt;
    this.enablePypi = options.enablePypi;
    this.fetchFit = options.fetchFit;
    this.profile = options.profile;
    this.nowMs = options.nowMs;
    this.onChange = options.onChange;
    this.state = this.createInitialState(options.receipt.id);
  }

  private createInitialState(receiptId: string): FitSessionState {
    return {
      receiptId,
      optionsPhase: "loading",
      optionsError: null,
      fitOptions: null,
      selected: [],
      matchPhase: "idle",
      matchResult: null,
      matchError: null,
      jobSelection: [],
      queuePhase: "idle",
      queueProgress: {},
      queueResults: [],
      queueMessage: null,
      retryAfterUntilMs: null,
      runJobs: [],
      measuredEntries: [],
    };
  }

  getState(): FitSessionState {
    return this.state;
  }

  subscribe(listener: (state: FitSessionState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<FitSessionState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange?.(this.state);
    for (const listener of this.listeners) listener(this.state);
  }

  private abortOptions(): void {
    if (this.optionsAbort) {
      this.optionsAbort.abort();
      this.optionsAbort = null;
    }
  }

  private cancelWorkAndEmit(): void {
    this.workEpoch += 1;
    this.selectionRevision += 1;
    this.queueToken += 1;
    this.stopRequested = true;
    this.queueRunning = false;
    if (this.matchAbort) {
      this.matchAbort.abort();
      this.matchAbort = null;
    }
    if (this.queueAbort) {
      this.queueAbort.abort();
      this.queueAbort = null;
    }
    this.measuredOverrides.clear();
    this.emit({
      matchPhase: "idle",
      matchResult: null,
      matchError: null,
      jobSelection: [],
      queuePhase: "idle",
      queueProgress: {},
      queueResults: [],
      queueMessage: null,
      runJobs: [],
      measuredEntries: [],
    });
  }

  /** Load reviewed capability options only (read-only GET, no profiling). */
  async loadOptions(): Promise<void> {
    this.abortOptions();
    const controller = new AbortController();
    this.optionsAbort = controller;
    const seq = ++this.optionsSeq;
    const receiptId = this.receipt.id;
    this.emit({ optionsPhase: "loading", optionsError: null });
    try {
      const response = await this.fetchFit({ receiptId }, controller.signal);
      if (
        this.disposed ||
        controller.signal.aborted ||
        this.receipt.id !== receiptId ||
        this.optionsSeq !== seq
      ) {
        return;
      }
      if (!response.ok || !isFitResultPayload(response.body)) {
        this.emit({
          optionsPhase: "error",
          optionsError:
            "Could not load reviewed capability options. Retry in a moment.",
        });
        return;
      }
      if (response.body.state === "no-selection" && response.body.capabilities) {
        this.emit({ optionsPhase: "ready", fitOptions: response.body });
      } else {
        this.emit({ optionsPhase: "unsupported", fitOptions: null });
      }
    } catch {
      if (
        this.disposed ||
        controller.signal.aborted ||
        this.receipt.id !== receiptId ||
        this.optionsSeq !== seq
      ) {
        return;
      }
      this.emit({
        optionsPhase: "error",
        optionsError:
          "Could not reach the capability service. Check your connection and retry.",
      });
    }
  }

  start(): Promise<void> {
    return this.loadOptions();
  }

  retryOptions(): Promise<void> {
    return this.loadOptions();
  }

  /** Reset all state when the receipt baseline changes. */
  setBaseline(receipt: Receipt, enablePypi = this.enablePypi): Promise<void> {
    this.abortOptions();
    this.matchAbort?.abort();
    this.queueAbort?.abort();
    this.matchAbort = null;
    this.queueAbort = null;
    this.queueToken += 1;
    this.stopRequested = true;
    this.queueRunning = false;
    this.workEpoch += 1;
    this.selectionRevision += 1;
    this.measuredOverrides.clear();
    this.receipt = receipt;
    this.enablePypi = enablePypi;
    this.state = this.createInitialState(receipt.id);
    this.onChange?.(this.state);
    for (const listener of this.listeners) listener(this.state);
    return this.loadOptions();
  }

  setEnablePypi(enablePypi: boolean): void {
    if (this.enablePypi === enablePypi) return;
    this.enablePypi = enablePypi;
    const jobs = this.state.matchResult
      ? buildMeasurableJobs(this.state.matchResult, this.enablePypi)
      : [];
    this.emit({
      jobSelection: this.state.jobSelection.filter((identity) =>
        jobs.some((job) => job.identity === identity)
      ),
    });
  }

  toggle(capabilityId: string): void {
    if (this.disposed) return;
    this.cancelWorkAndEmit();
    const next = this.state.selected.includes(capabilityId)
      ? this.state.selected.filter((id) => id !== capabilityId)
      : [...this.state.selected, capabilityId];
    this.emit({ selected: next });
  }

  clear(): void {
    if (this.disposed) return;
    this.cancelWorkAndEmit();
    this.emit({ selected: [] });
  }

  retryMatches(): Promise<void> {
    return this.findMatches();
  }

  /** Read saved evidence only. Never calls the profile function. */
  async findMatches(): Promise<void> {
    if (this.disposed || this.state.selected.length === 0) return;
    if (this.matchAbort) {
      this.matchAbort.abort();
      this.matchAbort = null;
    }
    this.cancelWorkAndEmit();
    const controller = new AbortController();
    this.matchAbort = controller;
    const seq = ++this.matchSeq;
    const receiptId = this.receipt.id;
    const revision = this.selectionRevision;
    const epoch = this.workEpoch;
    const caps = this.state.selected.slice();
    this.emit({ matchPhase: "loading", matchError: null });
    try {
      const response = await this.fetchFit(
        { receiptId, caps: caps.join(",") },
        controller.signal
      );
      if (
        this.disposed ||
        controller.signal.aborted ||
        this.receipt.id !== receiptId ||
        this.selectionRevision !== revision ||
        this.workEpoch !== epoch ||
        this.matchSeq !== seq
      ) {
        return;
      }
      if (!response.ok || !isFitResultPayload(response.body)) {
        this.emit({
          matchPhase: "error",
          matchError:
            "Capability matching returned an unexpected response. Retry in a moment.",
        });
        return;
      }
      const jobs = buildMeasurableJobs(response.body, this.enablePypi);
      this.emit({
        matchPhase: "done",
        matchResult: response.body,
        jobSelection: defaultJobSelection(jobs),
        queuePhase: jobs.length > 0 ? "ready" : "idle",
      });
    } catch {
      if (
        this.disposed ||
        controller.signal.aborted ||
        this.receipt.id !== receiptId ||
        this.selectionRevision !== revision ||
        this.workEpoch !== epoch ||
        this.matchSeq !== seq
      ) {
        return;
      }
      this.emit({
        matchPhase: "error",
        matchError:
          "Could not reach the capability service. Check your connection and retry.",
      });
    }
  }

  toggleJob(identity: string): void {
    if (this.disposed || this.state.queuePhase === "running") return;
    const selection = this.state.jobSelection;
    let next: string[];
    if (selection.includes(identity)) {
      next = selection.filter((id) => id !== identity);
    } else if (selection.length >= 3) {
      return;
    } else {
      next = [...selection, identity];
    }
    this.emit({ jobSelection: next, queueMessage: null });
  }

  stop(): void {
    this.stopRequested = true;
    if (this.queueAbort) this.queueAbort.abort();
    this.emit({
      queueMessage:
        "Stopping queue. Queued candidates will not run; an already-started remote VM may still complete.",
    });
  }

  /** Explicit confirmation handler. Duplicate calls while running are ignored. */
  async startQueue(): Promise<void> {
    if (this.disposed || this.queueRunning) return;
    const matchResult = this.state.matchResult;
    if (!matchResult) return;
    const nowMs = (): number => (this.nowMs ? this.nowMs() : Date.now());
    const retryUntil = this.state.retryAfterUntilMs;
    if (retryUntil !== null) {
      if (nowMs() < retryUntil) {
        const remaining = Math.max(1, Math.ceil((retryUntil - nowMs()) / 1000));
        this.emit({
          queueMessage: `Rate limited by the profiler. Retry in ${remaining}s. No automatic retry will be attempted.`,
        });
        return;
      }
      this.emit({ retryAfterUntilMs: null });
    }
    const jobs = buildMeasurableJobs(matchResult, this.enablePypi);
    const selectedJobs = jobs
      .filter((job) => this.state.jobSelection.includes(job.identity))
      .slice(0, 3);
    if (selectedJobs.length === 0) return;

    this.queueRunning = true;
    this.stopRequested = false;
    const token = ++this.queueToken;
    const controller = new AbortController();
    this.queueAbort = controller;
    const receiptId = this.receipt.id;
    const revision = this.selectionRevision;
    const epoch = this.workEpoch;
    const caps = this.state.selected.slice();
    this.emit({
      queuePhase: "running",
      queueMessage: null,
      queueResults: [],
      runJobs: selectedJobs,
      queueProgress: Object.fromEntries(
        selectedJobs.map((job) => [
          job.identity,
          { status: "pending" as const, message: "Queued." },
        ])
      ),
      measuredEntries: [],
    });

    try {
      const summary = await runCandidateQueue({
        baselineReceiptId: receiptId,
        selectionRevision: revision,
        jobs: selectedJobs,
        nowMs: this.nowMs ? () => this.nowMs!() : undefined,
        shouldStop: () => this.stopRequested,
        isCurrent: () =>
          !this.disposed &&
          this.receipt.id === receiptId &&
          this.selectionRevision === revision &&
          this.workEpoch === epoch,
        signal: controller.signal,
        onProgress: (update) => {
          if (
            this.queueToken !== token ||
            this.disposed ||
            this.receipt.id !== receiptId ||
            this.selectionRevision !== revision ||
            this.workEpoch !== epoch
          ) {
            return;
          }
          this.emit({
            queueProgress: {
              ...this.state.queueProgress,
              [update.job.identity]: {
                status: update.status,
                message: update.message,
                result: update.result,
              },
            },
          });
        },
        profile: this.profile,
      });

      if (
        this.disposed ||
        this.queueToken !== token ||
        this.receipt.id !== receiptId ||
        this.selectionRevision !== revision ||
        this.workEpoch !== epoch
      ) {
        return;
      }
      this.emit({ queueResults: summary.results });
      for (const result of summary.results) {
        if (
          result.status === "success" &&
          result.receiptId &&
          result.receipt
        ) {
          this.measuredOverrides.set(result.job.identity, {
            ecosystem: result.job.ecosystem,
            pkg: result.job.pkg,
            receiptId: result.receiptId,
          });
        }
      }
      const overrides = [...this.measuredOverrides.values()];
      this.emit({ measuredEntries: overrides });

      let message: string | null = null;
      if (summary.stoppedReason === "rate-limit") {
        const limited = summary.results.find(
          (result) => result.status === "rate-limited"
        );
        const retryAfterSeconds =
          typeof limited?.retryAfterSeconds === "number" &&
          Number.isFinite(limited.retryAfterSeconds) &&
          limited.retryAfterSeconds > 0
            ? Math.ceil(limited.retryAfterSeconds)
            : 1;
        this.emit({
          retryAfterUntilMs: nowMs() + retryAfterSeconds * 1000,
        });
        message =
          "Queue stopped at a profiler rate limit. No automatic retry was attempted.";
      } else if (summary.stoppedReason === "user-stop" || this.stopRequested) {
        message = "Queue stopped. An already-started remote VM may still complete.";
      } else if (
        summary.results.some((result) =>
          ["failed", "partial", "rate-limited", "stopped"].includes(result.status)
        )
      ) {
        message =
          "Some candidates did not return a complete measurement. Successful results are preserved.";
      }
      if (message) this.emit({ queueMessage: message });

      if (caps.length > 0) {
        const query: FitQuery = { receiptId, caps: caps.join(",") };
        const measuredParam = buildMeasuredOverridesParam(overrides);
        if (measuredParam) query.measured = measuredParam;
        try {
          const response = await this.fetchFit(query, undefined);
          if (
            this.disposed ||
            this.queueToken !== token ||
            this.receipt.id !== receiptId ||
            this.selectionRevision !== revision ||
            this.workEpoch !== epoch
          ) {
            return;
          }
          if (response.ok && isFitResultPayload(response.body)) {
            const refreshedJobs = buildMeasurableJobs(
              response.body,
              this.enablePypi
            );
            const nextSelection = this.state.jobSelection.filter((identity) =>
              refreshedJobs.some((job) => job.identity === identity)
            );
            this.emit({
              matchResult: response.body,
              jobSelection: nextSelection,
            });
          } else if (!message) {
            this.emit({
              queueMessage:
                "Measurements finished, but the match list could not be refreshed. Successful receipts are preserved below.",
            });
          }
        } catch {
          if (
            !this.disposed &&
            this.queueToken === token &&
            this.receipt.id === receiptId &&
            this.selectionRevision === revision &&
            this.workEpoch === epoch &&
            !message
          ) {
            this.emit({
              queueMessage:
                "Measurements finished, but the match list could not be refreshed. Successful receipts are preserved below.",
            });
          }
        }
      }
    } finally {
      if (this.queueToken === token) {
        this.queueRunning = false;
        this.queueAbort = null;
        this.emit({
          queuePhase:
            this.state.queuePhase === "running" ? "done" : this.state.queuePhase,
        });
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.abortOptions();
    this.cancelWorkAndEmit();
    this.listeners.clear();
  }
}
