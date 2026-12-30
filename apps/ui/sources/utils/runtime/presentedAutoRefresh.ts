import { isRuntimeActive, subscribeToRuntimeActiveChange } from './isRuntimeActive';
import { readHostWindowFocus } from './readHostWindowFocus';

export type PresentedAutoRefreshDemand = Readonly<{
    intervalMs: number;
    stepIntervalMs?: number;
    maxIntervalMs?: number;
    /** The domain can own its initial read while retaining the shared observation and cadence. */
    refreshOnRetain?: boolean;
    /** An offline reader can retain recovery demand before it can attach a watch. */
    watchOnRetain?: boolean;
}>;
export type PresentedAutoRefreshWatchCallbacks<Unavailable> = Readonly<{
    onChange(): void;
    onReady(): void;
    onUnavailable(reason: Unavailable): void;
}>;
export type PresentedAutoRefreshReadSource = 'filesystem' | 'watch_ready' | 'reconnected';
type Target<Snapshot, Unavailable> = Readonly<{
    key: string;
    read(source?: PresentedAutoRefreshReadSource): Promise<Snapshot>;
    subscribeRecovery?(recover: () => void): () => void;
    onRecoveryWatchPending?(pending: boolean): void;
    watch?(callbacks: PresentedAutoRefreshWatchCallbacks<Unavailable>): () => void;
    onUnavailable?(reason: Unavailable): void;
    onWatchReadSettled?(): void;
    onWatchStopped?(): void;
}>;
type Consumer<Demand extends PresentedAutoRefreshDemand, Snapshot, Unavailable> = { demand: Demand; poll: Poll<Demand, Snapshot, Unavailable> };
type WatchState<Unavailable> = { status: 'idle' | 'pending' }
    | { status: 'ready'; initialReadSettled: boolean }
    | { status: 'unavailable'; reason: Unavailable };
type Poll<Demand extends PresentedAutoRefreshDemand, Snapshot, Unavailable> = {
    key: string;
    consumers: Set<Consumer<Demand, Snapshot, Unavailable>>;
    timer: ReturnType<typeof setTimeout> | null;
    running: boolean;
    delayMs: number;
    snapshot: Snapshot | null;
    watchState: WatchState<Unavailable>;
    stopWatch: ((previous: WatchState<Unavailable>['status']) => void) | null;
    stopRecovery: (() => void) | null;
};

/** Shared presented-demand scheduler; domain owners provide the read and optional push observation. */
export class PresentedAutoRefresh<Demand extends PresentedAutoRefreshDemand, Snapshot, Unavailable = never> {
    private polls = new Map<string, Poll<Demand, Snapshot, Unavailable>>();
    private stopListening: (() => void) | null = null;
    private disposed = false;

    constructor(
        private resolve: (demand: Demand) => Target<Snapshot, Unavailable> | null,
        private options: Readonly<{ requireWindowFocus?: boolean; intervalFromStart?: boolean }> = {},
    ) {}

    hasDemand(key: string): boolean { return this.polls.has(key); }
    dispose(): void {
        this.disposed = true;
        for (const poll of this.polls.values()) {
            poll.consumers.clear();
            this.remove(poll);
        }
        this.stopListening?.();
        this.stopListening = null;
    }
    hasReadyWatch(key: string): boolean { return this.polls.get(key)?.watchState.status === 'ready'; }
    hasConfirmedWatch(key: string): boolean {
        const state = this.polls.get(key)?.watchState;
        return state?.status === 'ready' && state.initialReadSettled;
    }
    getUnavailable(key: string): Unavailable | null {
        const state = this.polls.get(key)?.watchState;
        return state?.status === 'unavailable' ? state.reason : null;
    }

    /** The status owner has published a snapshot that can admit observation. */
    reconcile(key: string, options?: Readonly<{ reattachUnavailable?: boolean }>): void {
        const poll = this.polls.get(key);
        if (!poll) return;
        const target = this.resolvePoll(poll);
        if (!target) return;
        if (options?.reattachUnavailable && poll.watchState.status === 'unavailable') this.releaseWatch(poll);
        this.reconcileWatch(poll, target);
    }

    retain(demand: Demand): () => void {
        if (this.disposed) return () => {};
        if (!Number.isFinite(demand.intervalMs) || demand.intervalMs < 0) return () => {};
        const target = this.resolve(demand);
        if (!target) return () => {};
        let poll = this.polls.get(target.key);
        if (!poll) {
            poll = { key: target.key, consumers: new Set(), timer: null, running: false,
                delayMs: demand.intervalMs, snapshot: null, watchState: { status: 'idle' }, stopWatch: null, stopRecovery: null };
            this.polls.set(target.key, poll);
        }
        const previousInterval = this.policy(poll)?.intervalMs;
        const consumer = { demand, poll };
        poll.consumers.add(consumer);
        if (previousInterval === undefined) this.subscribeRecovery(poll, target);
        if (!this.stopListening) {
            let active = this.isActive();
            this.stopListening = subscribeToRuntimeActiveChange(() => {
                const nextActive = this.isActive();
                if (nextActive === active) return;
                active = nextActive;
                for (const current of this.polls.values()) {
                    this.clearTimer(current);
                    if (!active) this.releaseWatch(current);
                    else {
                        const next = this.resolvePoll(current);
                        if (next) this.reconcileWatch(current, next);
                        this.schedule(current, 0);
                    }
                }
            }, { includeWindowFocus: this.options.requireWindowFocus !== false });
        }
        if (demand.watchOnRetain !== false) this.reconcileWatch(poll, target);
        if (previousInterval !== undefined && demand.intervalMs > 0 && demand.intervalMs < previousInterval) {
            poll.delayMs = demand.intervalMs;
            this.clearTimer(poll);
            this.schedule(poll, demand.intervalMs);
        } else if (demand.refreshOnRetain !== false) this.schedule(poll, 0);
        else if (demand.intervalMs > 0) this.schedule(poll, demand.intervalMs);

        return () => {
            const current = consumer.poll;
            const previous = this.policy(current);
            current.consumers.delete(consumer);
            if (current.consumers.size === 0) this.remove(current);
            else {
                const next = this.policy(current)!;
                if (next.intervalMs === 0) this.clearTimer(current);
                else if (previous && next.intervalMs > previous.intervalMs) {
                    current.delayMs = Math.max(next.intervalMs, current.delayMs);
                    this.clearTimer(current);
                    this.schedule(current, current.delayMs);
                }
            }
            if (this.polls.size === 0) {
                this.stopListening?.();
                this.stopListening = null;
            }
        };
    }

    private isActive(): boolean {
        return isRuntimeActive() && (this.options.requireWindowFocus === false || readHostWindowFocus() !== false);
    }

    private subscribeRecovery(poll: Poll<Demand, Snapshot, Unavailable>, target: Target<Snapshot, Unavailable>): void {
        poll.stopRecovery = target.subscribeRecovery?.(() => {
            if (!this.isActive() || poll.consumers.size === 0) return;
            const current = this.resolvePoll(poll);
            if (!current) return;
            this.releaseWatch(poll);
            if (!this.reconcileWatch(poll, current, 'reconnected')) this.revalidate(current, 'reconnected');
        }) ?? null;
    }

    private revalidate(target: Target<Snapshot, Unavailable>, source: PresentedAutoRefreshReadSource, onSettled?: () => void): void {
        void target.read(source).then(onSettled).catch(() => {
            // The status owner publishes the failure.
        });
    }

    private reconcileWatch(poll: Poll<Demand, Snapshot, Unavailable>, target: Target<Snapshot, Unavailable>,
        readySource: 'watch_ready' | 'reconnected' = 'watch_ready'): boolean {
        if (!this.isActive() || poll.consumers.size === 0 || poll.watchState.status !== 'idle' || !target.watch) return false;
        poll.watchState = { status: 'pending' };
        const recovering = readySource === 'reconnected';
        if (recovering) target.onRecoveryWatchPending?.(true);
        this.clearTimer(poll);
        const stopWatch = target.watch({
            onChange: () => this.revalidate(target, 'filesystem'),
            // A read after native enrollment closes the initial snapshot-to-attachment window.
            onReady: () => {
                const enrollment = { status: 'ready' as const, initialReadSettled: false };
                poll.watchState = enrollment;
                this.clearTimer(poll);
                this.revalidate(target, readySource, () => {
                    if (poll.watchState !== enrollment) return;
                    enrollment.initialReadSettled = true;
                    target.onWatchReadSettled?.();
                });
            },
            onUnavailable: reason => {
                const previous = poll.watchState.status;
                poll.watchState = { status: 'unavailable', reason };
                if (previous === 'ready') target.onWatchStopped?.();
                target.onUnavailable?.(reason);
                if (recovering && previous === 'pending') this.revalidate(target, 'reconnected');
                // The ordinary fallback remains available until a future presentation or recovery.
                if (this.policy(poll)?.intervalMs) this.schedule(poll, poll.delayMs);
            },
        });
        poll.stopWatch = previous => {
            stopWatch();
            // Once the watch answers, the recovery read owns settlement.
            if (recovering && previous === 'pending') target.onRecoveryWatchPending?.(false);
            if (previous === 'ready') target.onWatchStopped?.();
        };
        return true;
    }

    private releaseWatch(poll: Poll<Demand, Snapshot, Unavailable>): void {
        const previous = poll.watchState.status;
        const stop = poll.stopWatch;
        poll.watchState = { status: 'idle' };
        poll.stopWatch = null;
        stop?.(previous);
    }

    private policy(poll: Poll<Demand, Snapshot, Unavailable>): Demand | undefined {
        let fastest: Demand | undefined;
        for (const { demand } of poll.consumers) {
            if (fastest && demand.intervalMs === 0) continue;
            if (!fastest || fastest.intervalMs === 0 || demand.intervalMs < fastest.intervalMs
                || demand.intervalMs === fastest.intervalMs && (demand.maxIntervalMs ?? demand.intervalMs) < (fastest.maxIntervalMs ?? fastest.intervalMs)) fastest = demand;
        }
        return fastest;
    }

    private clearTimer(poll: Poll<Demand, Snapshot, Unavailable>): void {
        if (poll.timer !== null) clearTimeout(poll.timer);
        poll.timer = null;
    }

    private remove(poll: Poll<Demand, Snapshot, Unavailable>): void {
        this.clearTimer(poll);
        this.releaseWatch(poll);
        poll.stopRecovery?.();
        poll.stopRecovery = null;
        if (this.polls.get(poll.key) === poll) this.polls.delete(poll.key);
    }

    private schedule(poll: Poll<Demand, Snapshot, Unavailable>, delayMs: number): void {
        if (poll.timer !== null || poll.running || poll.consumers.size === 0
            || poll.watchState.status === 'ready'
            || poll.watchState.status === 'pending' && (poll.snapshot !== null || delayMs > 0)
            || this.policy(poll)?.intervalMs === 0 && poll.snapshot !== null || !this.isActive()) return;
        poll.timer = setTimeout(() => { void this.run(poll); }, delayMs);
    }

    private resolvePoll(poll: Poll<Demand, Snapshot, Unavailable>): Target<Snapshot, Unavailable> | null {
        const consumer = poll.consumers.values().next().value;
        const target = consumer ? this.resolve(consumer.demand) : null;
        if (!target) { this.remove(poll); return null; }
        if (target.key === poll.key) return target;
        this.polls.delete(poll.key);
        this.releaseWatch(poll);
        poll.stopRecovery?.();
        poll.stopRecovery = null;
        const existing = this.polls.get(target.key);
        if (existing) {
            const previous = this.policy(existing);
            for (const retained of poll.consumers) {
                retained.poll = existing;
                existing.consumers.add(retained);
            }
            poll.consumers.clear();
            this.clearTimer(poll);
            const next = this.policy(existing)!;
            if (next.intervalMs > 0 && (!previous || previous.intervalMs === 0 || next.intervalMs < previous.intervalMs)) {
                existing.delayMs = next.intervalMs;
                this.clearTimer(existing);
                this.schedule(existing, existing.delayMs);
            }
            this.reconcileWatch(existing, target);
            return null;
        }
        poll.key = target.key;
        this.polls.set(target.key, poll);
        this.subscribeRecovery(poll, target);
        return target;
    }

    private async run(poll: Poll<Demand, Snapshot, Unavailable>): Promise<void> {
        if (poll.running || poll.consumers.size === 0 || !this.isActive()) return;
        this.clearTimer(poll);
        const target = this.resolvePoll(poll);
        if (!target) return;
        poll.running = true;
        const startedAtMs = Date.now();
        try {
            const snapshot = await target.read();
            const policy = this.policy(poll);
            if (!policy) return;
            const maximum = Math.max(policy.intervalMs, policy.maxIntervalMs ?? policy.intervalMs);
            poll.delayMs = snapshot !== poll.snapshot ? policy.intervalMs
                : Math.min(maximum, Math.max(policy.intervalMs, poll.delayMs + (policy.stepIntervalMs ?? 0)));
            poll.snapshot = snapshot;
        } catch {
            // The status owner presents read failures; a later fallback or pushed change can recover.
        } finally {
            poll.running = false;
            if (poll.consumers.size > 0) {
                const next = this.resolvePoll(poll);
                if (next) {
                    this.reconcileWatch(poll, next);
                    if (this.policy(poll)!.intervalMs > 0) {
                        const delayMs = this.options.intervalFromStart
                            ? poll.delayMs - ((Date.now() - startedAtMs) % poll.delayMs)
                            : poll.delayMs;
                        this.schedule(poll, delayMs);
                    }
                }
            }
        }
    }
}
