import { createBackoff, delay, linearBackoffDelay } from "@/utils/timing/time";
import type { PauseController } from "@/utils/timing/pauseController";
import { isServerFetchReadSupersededError, shouldRetryError } from '@/sync/runtime/connectivity/transientConnectivityErrors';

type InvalidateSyncCycleOutcome =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; error: unknown }>;

type InvalidateSyncCyclePending = Readonly<{
    settleOnFirstAttempt: boolean;
    notify: (outcome: InvalidateSyncCycleOutcome) => void;
}>;

const INVALIDATE_SYNC_CYCLE_SUCCEEDED: InvalidateSyncCycleOutcome = { ok: true };

/** The command published usable data and needs to retry the unfinished work. */
export const RETRY_INVALIDATION_IN_BACKGROUND = 'retry_in_background';

export type SyncQueueWaitOutcome =
    | Readonly<{ status: 'completed' }>
    | Readonly<{ status: 'wait_budget_expired' }>
    | Readonly<{ status: 'stopped' }>;

type SyncQueuePending = (outcome: SyncQueueWaitOutcome) => void;
type SyncQueueWaitOptions = { timeoutMs?: number; signal?: AbortSignal };

/** Cancels one operation's wait, never the queue's autonomous convergence. */
export class SupersededOperationError extends Error {
    constructor() {
        super('Sync wait superseded');
        this.name = 'SupersededOperationError';
    }
}

const SYNC_QUEUE_COMPLETED: SyncQueueWaitOutcome = { status: 'completed' };
const SYNC_QUEUE_STOPPED: SyncQueueWaitOutcome = { status: 'stopped' };

export class InvalidateSync {
    private _invalidated = false;
    private _invalidatedDouble = false;
    private _stopped = false;
    private _command: () => Promise<void | typeof RETRY_INVALIDATION_IN_BACKGROUND>;
    private _hasStartedCommandThisCycle = false;
    private _cyclePendings: InvalidateSyncCyclePending[] = [];
    private _nextCyclePendings: InvalidateSyncCyclePending[] = [];
    private _queuePendings: SyncQueuePending[] = [];
    private _onError?: (e: any) => void;
    private _onSuccess?: () => void;
    private _onRetryFailure?: (e: any, info: { failuresCount: number; nextDelayMs: number; nextRetryAt: number }) => void;
    private _onRetry?: (info: { failuresCount: number; nextDelayMs: number; nextRetryAt: number }) => void;
    private _pause?: PauseController;
    private _backoff: {
        minDelayMs: number;
        maxDelayMs: number;
        maxFailureCount: number | 'infinite';
    };
    private _shouldRetry: (e: any, failuresCount: number) => boolean;
    /** Ends the current retry backoff early; set only while the queue sleeps between failed attempts. */
    private _endBackoff: (() => void) | null = null;
    /** Usable data is out and only the unfinished rest waits: a new request reads at once, as on an idle queue. */
    private _backgroundRetryWaiting = false;

    constructor(
        command: () => Promise<void | typeof RETRY_INVALIDATION_IN_BACKGROUND>,
        opts?: {
            onError?: (e: any) => void;
            onSuccess?: () => void;
            onRetryFailure?: (e: any, info: { failuresCount: number; nextDelayMs: number; nextRetryAt: number }) => void;
            onRetry?: (info: { failuresCount: number; nextDelayMs: number; nextRetryAt: number }) => void;
            pause?: PauseController;
            backoff?: { minDelayMs: number; maxDelayMs: number; maxFailureCount: number | 'infinite' };
            shouldRetry?: (e: any, failuresCount: number) => boolean;
        }
    ) {
        this._command = command;
        this._onError = opts?.onError;
        this._onSuccess = opts?.onSuccess;
        this._onRetryFailure = opts?.onRetryFailure;
        this._onRetry = opts?.onRetry;
        this._pause = opts?.pause;
        const backoff = opts?.backoff;
        this._backoff = {
            minDelayMs: Math.max(0, Math.trunc(Number.isFinite(backoff?.minDelayMs) ? backoff!.minDelayMs : 500)),
            maxDelayMs: Math.max(0, Math.trunc(Number.isFinite(backoff?.maxDelayMs) ? backoff!.maxDelayMs : 30_000)),
            maxFailureCount: backoff?.maxFailureCount ?? 'infinite',
        };
        this._shouldRetry =
            opts?.shouldRetry
            ?? shouldRetryError;
    }

    invalidate() {
        if (this._stopped) {
            return;
        }
        if (!this._invalidated) {
            this._invalidated = true;
            this._invalidatedDouble = false;
            this._doSync();
        } else if (this._backgroundRetryWaiting) {
            this.cutBackoff();
        } else {
            // When paused (e.g. endpoint supervision offline or app backgrounded), multiple
            // invalidations before the first command attempt should coalesce into a single run
            // once resumed. Only schedule a second post-run cycle if a command attempt already
            // started for the current cycle.
            if (!this._invalidatedDouble && this._hasStartedCommandThisCycle) {
                this._invalidatedDouble = true;
            }
        }
    }

    invalidateCoalesced(options?: { rerunIfStarted?: boolean }) {
        if (options?.rerunIfStarted) {
            this.invalidate();
            return;
        }
        if (this._stopped) {
            return;
        }
        if (this._invalidated) {
            if (this._backgroundRetryWaiting) this.cutBackoff();
            return;
        }
        this._invalidated = true;
        this._invalidatedDouble = false;
        this._doSync();
    }

    hasPendingWork(): boolean {
        return this._invalidated && !this._stopped;
    }

    /**
     * A user-initiated recovery (Retry) for a queue that is failing: when it sleeps out a retry backoff,
     * its next attempt starts now. An idle or running queue is left alone. Returns whether a backoff ended.
     * Automatic invalidations never end a backoff: only an explicit user action does.
     */
    cutBackoff(): boolean {
        const end = this._endBackoff;
        if (!end) return false;
        this._endBackoff = null;
        end();
        return true;
    }

    /**
     * A user-initiated read (pull to refresh, Retry): it starts at once even while the queue sleeps out
     * a retry backoff, and resolves with that attempt's cycle.
     */
    retryNow(opts?: { signal?: AbortSignal; settleOnFirstAttempt?: boolean }): Promise<void> {
        const pending = this.invalidateAndAwait(opts);
        this.cutBackoff();
        return pending;
    }

    async invalidateAndAwait(opts: { timeoutMs: number; signal?: AbortSignal }): Promise<SyncQueueWaitOutcome>;
    async invalidateAndAwait(opts?: { settleOnFirstAttempt?: boolean; signal?: AbortSignal; coalesce?: boolean }): Promise<void>;
    async invalidateAndAwait(opts?: SyncQueueWaitOptions & { settleOnFirstAttempt?: boolean; coalesce?: boolean }): Promise<void | SyncQueueWaitOutcome> {
        if (opts?.signal?.aborted) throw new SupersededOperationError();
        if (opts?.timeoutMs !== undefined) return this._invalidateAndAwaitQueue(opts);
        if (this._stopped) {
            return;
        }
        await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
                opts?.signal?.removeEventListener('abort', cancel);
            };
            const cancel = () => {
                cleanup();
                this._cyclePendings = this._cyclePendings.filter(entry => entry !== pending);
                this._nextCyclePendings = this._nextCyclePendings.filter(entry => entry !== pending);
                reject(new SupersededOperationError());
            };
            const pending: InvalidateSyncCyclePending = {
                settleOnFirstAttempt: opts?.settleOnFirstAttempt === true,
                notify: (outcome) => {
                    cleanup();
                    if (!outcome.ok) {
                        reject(outcome.error);
                        return;
                    }
                    resolve();
                },
            };
            if (!opts?.coalesce && this._invalidated && this._hasStartedCommandThisCycle) {
                this._nextCyclePendings.push(pending);
            } else {
                this._cyclePendings.push(pending);
            }
            opts?.signal?.addEventListener('abort', cancel, { once: true });
            if (opts?.coalesce) this.invalidateCoalesced();
            else this.invalidate();
        });
    }

    private async _invalidateAndAwaitQueue(opts: SyncQueueWaitOptions): Promise<SyncQueueWaitOutcome> {
        if (opts.signal?.aborted) throw new SupersededOperationError();
        if (this._stopped) return SYNC_QUEUE_STOPPED;
        let pending!: InvalidateSyncCyclePending;
        const cycle = new Promise<InvalidateSyncCycleOutcome>((resolve) => {
            pending = { settleOnFirstAttempt: false, notify: resolve };
            if (this._invalidated && this._hasStartedCommandThisCycle) {
                this._nextCyclePendings.push(pending);
            } else {
                this._cyclePendings.push(pending);
            }
        });
        this.invalidate();
        try {
            const queue = await this.awaitQueue(opts);
            if (queue.status !== 'completed') return queue;
            const outcome = await cycle;
            if (!outcome.ok) throw outcome.error;
            return queue;
        } finally {
            this._cyclePendings = this._cyclePendings.filter(entry => entry !== pending);
            this._nextCyclePendings = this._nextCyclePendings.filter(entry => entry !== pending);
        }
    }

    async awaitQueue(opts?: SyncQueueWaitOptions) {
        if (opts?.signal?.aborted) throw new SupersededOperationError();
        if (this._stopped) {
            return SYNC_QUEUE_STOPPED;
        }
        if (!this._invalidated && this._queuePendings.length === 0) {
            return SYNC_QUEUE_COMPLETED;
        }
        const timeoutMs = opts?.timeoutMs;
        if (!opts?.signal && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
            return await new Promise<SyncQueueWaitOutcome>(resolve => {
                this._queuePendings.push(resolve);
            });
        }

        return await new Promise<SyncQueueWaitOutcome>((resolve, reject) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const cleanup = () => {
                clearTimeout(timer);
                opts?.signal?.removeEventListener('abort', cancel);
            };
            const pending: SyncQueuePending = (outcome) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(outcome);
            };
            const cancel = () => {
                if (settled) return;
                settled = true;
                cleanup();
                this._queuePendings = this._queuePendings.filter(entry => entry !== pending);
                reject(new SupersededOperationError());
            };
            this._queuePendings.push(pending);
            opts?.signal?.addEventListener('abort', cancel, { once: true });
            if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
                timer = setTimeout(() => {
                    this._queuePendings = this._queuePendings.filter(entry => entry !== pending);
                    pending({ status: 'wait_budget_expired' });
                }, timeoutMs);
            }
        });
    }

    stop() {
        if (this._stopped) {
            return;
        }
        this._stopped = true;
        this._notifyPendings();
    }

    private _notifyPendings = () => {
        for (let pending of this._cyclePendings) {
            pending.notify(INVALIDATE_SYNC_CYCLE_SUCCEEDED);
        }
        for (let pending of this._nextCyclePendings) {
            pending.notify(INVALIDATE_SYNC_CYCLE_SUCCEEDED);
        }
        for (let pending of this._queuePendings) {
            pending(SYNC_QUEUE_STOPPED);
        }
        this._cyclePendings = [];
        this._nextCyclePendings = [];
        this._queuePendings = [];
    }

    private _notifyCyclePendings = (outcome: InvalidateSyncCycleOutcome, firstAttemptOnly = false) => {
        const retained: InvalidateSyncCyclePending[] = [];
        for (let pending of this._cyclePendings) {
            if (firstAttemptOnly && !pending.settleOnFirstAttempt) retained.push(pending);
            else pending.notify(outcome);
        }
        this._cyclePendings = retained;
        if (firstAttemptOnly && this._nextCyclePendings.length > 0) {
            const retainedNext: InvalidateSyncCyclePending[] = [];
            for (let pending of this._nextCyclePendings) {
                if (!pending.settleOnFirstAttempt) retainedNext.push(pending);
                else pending.notify(outcome);
            }
            this._nextCyclePendings = retainedNext;
        }
    }

    private _promoteNextCyclePendings = () => {
        if (this._nextCyclePendings.length === 0) {
            return;
        }
        this._cyclePendings.push(...this._nextCyclePendings);
        this._nextCyclePendings = [];
    }

    private _notifyQueuePendings = () => {
        for (let pending of this._queuePendings) {
            pending(SYNC_QUEUE_COMPLETED);
        }
        this._queuePendings = [];
    }

    private _runWithBackoff = async (): Promise<void> => {
        let failuresCount = 0;
        while (true) {
            if (this._stopped) {
                return;
            }
            if (this._pause) {
                await this._pause.waitUntilResumed();
            }

            let backgroundRetry = false;
            let error: unknown;
            try {
                this._hasStartedCommandThisCycle = true;
                if (await this._command() !== RETRY_INVALIDATION_IN_BACKGROUND) return;
                backgroundRetry = true;
                this._notifyCyclePendings(INVALIDATE_SYNC_CYCLE_SUCCEEDED);
                this._notifyQueuePendings();
            } catch (e) {
                // Retry replaces a cancelled read inside this same queue owner.
                // Keep its waiters and failure budget; no backoff is warranted.
                if (isServerFetchReadSupersededError(e)) {
                    // The replacement starts after the queued invalidations and serves their waiters too.
                    this._invalidatedDouble = false;
                    this._promoteNextCyclePendings();
                    continue;
                }
                // Bootstrap observes a settled attempt; ordinary refresh callers
                // still wait for this cycle's retry recovery.
                this._notifyCyclePendings({ ok: false, error: e }, true);
                error = e;
            }

            failuresCount += 1;
            const maxFailureCount = this._backoff.maxFailureCount === 'infinite'
                ? Number.POSITIVE_INFINITY
                : Math.max(1, Math.trunc(this._backoff.maxFailureCount));
            if (!backgroundRetry && (!this._shouldRetry(error, failuresCount) || failuresCount >= maxFailureCount)) {
                throw error;
            }
            if (failuresCount >= maxFailureCount) return;

            // Pause-aware: do not schedule retry timers while paused.
            if (this._pause) {
                await this._pause.waitUntilResumed();
            }

            const minDelayMs = this._backoff.minDelayMs;
            const maxDelayMs = this._backoff.maxDelayMs;
            const nextDelayMs = linearBackoffDelay(failuresCount, minDelayMs, Math.max(minDelayMs, maxDelayMs), Math.min(50, maxFailureCount));
            if (!backgroundRetry) {
                const retryInfo = { failuresCount, nextDelayMs, nextRetryAt: Date.now() + nextDelayMs };
                this._onRetryFailure?.(error, retryInfo);
                this._onRetry?.(retryInfo);
            }
            let timer: ReturnType<typeof setTimeout> | null = null;
            // A request made during the last read starts the next one without the delay.
            if (backgroundRetry && (this._invalidatedDouble || this._nextCyclePendings.length > 0)) {
                this._invalidatedDouble = false;
                this._promoteNextCyclePendings();
                continue;
            }
            this._backgroundRetryWaiting = backgroundRetry;
            const cut = await new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), nextDelayMs);
                this._endBackoff = () => resolve(true);
            });
            this._endBackoff = null;
            this._backgroundRetryWaiting = false;
            if (timer) clearTimeout(timer);
            if (cut || backgroundRetry) {
                // The next read serves the invalidations made after the last read began.
                this._invalidatedDouble = false;
                this._promoteNextCyclePendings();
            }
        }
    };

    private _doSync = async () => {
        this._hasStartedCommandThisCycle = false;
        let outcome: InvalidateSyncCycleOutcome = INVALIDATE_SYNC_CYCLE_SUCCEEDED;
        try {
            await this._runWithBackoff();
            this._onSuccess?.();
        } catch (e) {
            // Non-retryable errors (e.g. auth/config) should not brick the sync queue.
            // We treat this as a "give up for now" and allow future invalidations to retry.
            this._onError?.(e);
            outcome = { ok: false, error: e };
        }
        if (this._stopped) {
            this._notifyPendings();
            return;
        }
        this._notifyCyclePendings(outcome);
        if (this._invalidatedDouble) {
            this._invalidatedDouble = false;
            this._promoteNextCyclePendings();
            this._doSync();
        } else if (this._nextCyclePendings.length > 0) {
            this._promoteNextCyclePendings();
            this._doSync();
        } else {
            this._invalidated = false;
            this._notifyQueuePendings();
        }
    }
}

export class ValueSync<T> {
    private _latestValue: T | undefined;
    private _hasValue = false;
    private _processing = false;
    private _stopped = false;
    private _command: (value: T) => Promise<void>;
    private _pendings: SyncQueuePending[] = [];

    constructor(command: (value: T) => Promise<void>) {
        this._command = command;
    }

    setValue(value: T) {
        if (this._stopped) {
            return;
        }
        this._latestValue = value;
        this._hasValue = true;
        if (!this._processing) {
            this._processing = true;
            this._doSync();
        }
    }

    async setValueAndAwait(value: T) {
        if (this._stopped) {
            return;
        }
        await new Promise<void>(resolve => {
            this._pendings.push(() => resolve());
            this.setValue(value);
        });
    }

    async awaitQueue(opts?: { timeoutMs?: number }) {
        if (this._stopped) {
            return SYNC_QUEUE_STOPPED;
        }
        if (!this._processing && this._pendings.length === 0) {
            return SYNC_QUEUE_COMPLETED;
        }
        const timeoutMs = opts?.timeoutMs;
        if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
            return await new Promise<SyncQueueWaitOutcome>(resolve => {
                this._pendings.push(resolve);
            });
        }

        return await new Promise<SyncQueueWaitOutcome>((resolve) => {
            let settled = false;
            let timer: ReturnType<typeof setTimeout>;
            const pending: SyncQueuePending = (outcome) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(outcome);
            };

            this._pendings.push(pending);
            timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                this._pendings = this._pendings.filter((entry) => entry !== pending);
                resolve({ status: 'wait_budget_expired' });
            }, timeoutMs);
        });
    }

    stop() {
        if (this._stopped) {
            return;
        }
        this._stopped = true;
        this._notifyPendings();
    }

    private _notifyPendings = () => {
        for (let pending of this._pendings) {
            pending(SYNC_QUEUE_STOPPED);
        }
        this._pendings = [];
    }

    private _doSync = async () => {
        while (this._hasValue && !this._stopped) {
            const value = this._latestValue!;
            this._hasValue = false;
            
            try {
                const backoffForever = createBackoff({
                    maxFailureCount: Number.POSITIVE_INFINITY,
                    onError: (e: unknown) => {
                        console.warn(e);
                    },
                });
                await backoffForever(async () => {
                    if (this._stopped) {
                        return;
                    }
                    await this._command(value);
                });
            } catch (e) {
                // Non-retryable errors should stop this processing loop, but not deadlock awaiters.
                console.warn(e);
                break;
            }
            
            if (this._stopped) {
                this._notifyPendings();
                return;
            }
        }
        
        this._processing = false;
        for (const pending of this._pendings) pending(SYNC_QUEUE_COMPLETED);
        this._pendings = [];
    }
}
