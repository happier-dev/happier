import type { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import { processOwnerKey, type ProcessOwnerRef } from '../ownership/types';
import { createLeftBehindTracker } from './leftBehindTracker';

export function createLeftBehindPass(input: Readonly<{
    processOwnershipRuntime: ReturnType<typeof createProcessOwnershipRuntime>;
    onUnavailable?: (reason: string) => void;
}>) {
    const tracker = createLeftBehindTracker();
    const scheduledOwners = new Map<string, ProcessOwnerRef>();
    let nextTimer: NodeJS.Timeout | null = null;
    let nextTimerAtMs: number | null = null;
    let inFlightFresh: Promise<ReturnType<typeof observeView>> | null = null;
    let disposed = false;

    const clearTimer = () => {
        if (nextTimer !== null) {
            clearTimeout(nextTimer);
            nextTimer = null;
        }
        nextTimerAtMs = null;
    };

    const syncTimer = (capturedAtMs: number) => {
        if (disposed) {
            clearTimer();
            return;
        }
        let earliestAt: number | undefined;
        for (const [key, owner] of scheduledOwners) {
            const at = tracker.nextConfirmationAtMs(owner);
            if (at === undefined) {
                scheduledOwners.delete(key);
                continue;
            }
            earliestAt = earliestAt === undefined ? at : Math.min(earliestAt, at);
        }
        if (earliestAt === undefined) {
            clearTimer();
            return;
        }
        if (nextTimer !== null && nextTimerAtMs === earliestAt) return;
        clearTimer();
        nextTimerAtMs = earliestAt;
        // One earliest-deadline timer serves every pending left-behind owner so
        // concurrent exits coalesce into a single fresh confirmation census.
        const timer = setTimeout(() => {
            if (nextTimer === timer) {
                nextTimer = null;
                nextTimerAtMs = null;
            }
            void observeFresh().then(observation => {
                if (observation.status === 'ok') syncTimer(observation.capturedAtMs);
            }).catch(() => input.onUnavailable?.('read_failed'));
        }, Math.max(0, earliestAt - capturedAtMs));
        timer.unref();
        nextTimer = timer;
    };

    const observeView = (view: Awaited<ReturnType<typeof input.processOwnershipRuntime.readOwners>>) => {
        if (disposed) return { status: 'unavailable' as const, reason: 'disposed' };
        if (view.status !== 'ok') { input.onUnavailable?.(view.reason); return view; }
        tracker.observe({ status: 'ok', capturedAtMs: view.snapshot.capturedAtMs, rows: view.rows });
        const owners = new Map<string, ProcessOwnerRef>();
        for (const row of view.rows) if (row.owner && row.level === 'left_behind' && row.ownerEnded) owners.set(processOwnerKey(row.owner), row.owner);
        for (const key of scheduledOwners.keys()) {
            const owner = owners.get(key);
            if (!owner || tracker.nextConfirmationAtMs(owner) === undefined) scheduledOwners.delete(key);
        }
        syncTimer(view.snapshot.capturedAtMs);
        return { status: 'ok' as const, owners, capturedAtMs: view.snapshot.capturedAtMs };
    };
    const observeFresh = async () => {
        if (inFlightFresh) return await inFlightFresh;
        const pending = input.processOwnershipRuntime.readOwners({
            freshness: 'fresh',
            requesterAttribution: 'retained',
            fields: ['cgroup', 'ownershipEnvironment'],
            principalFilter: 'happier',
        }).then(observeView).finally(() => {
            if (inFlightFresh === pending) inFlightFresh = null;
        });
        inFlightFresh = pending;
        return await pending;
    };
    const scheduleOwners = (owners: Iterable<ProcessOwnerRef>, capturedAtMs: number) => {
        if (disposed) return;
        for (const owner of owners) {
            if (tracker.nextConfirmationAtMs(owner) === undefined) continue;
            scheduledOwners.set(processOwnerKey(owner), owner);
        }
        syncTimer(capturedAtMs);
    };
    const firstPass = async (
        owner?: ProcessOwnerRef,
        existingView?: Awaited<ReturnType<typeof input.processOwnershipRuntime.readOwners>>,
    ) => {
        if (disposed) return;
        // Never feed a pids-filtered partial census into the global tracker: absent
        // unrelated PIDs would wipe tracked candidates and cancel their timers.
        const reusableView = existingView && (existingView.status !== 'ok' || !existingView.scopedToPids)
            ? existingView
            : undefined;
        const observation = reusableView ? observeView(reusableView) : await observeFresh();
        if (observation.status !== 'ok') return;
        const owners = observation.owners;
        const requested: ProcessOwnerRef[] = [];
        const keys = owner ? [processOwnerKey(owner)] : [...owners.keys()];
        for (const key of keys) {
            const candidateOwner = owners.get(key);
            if (candidateOwner) requested.push(candidateOwner);
        }
        scheduleOwners(requested, observation.capturedAtMs);
    };
    return {
        firstPass,
        /** A watched census is already native evidence; never resample it merely to update confirmation. */
        observe(view: Awaited<ReturnType<typeof input.processOwnershipRuntime.readOwners>>) {
            const observation = observeView(view);
            if (observation.status === 'ok') scheduleOwners(observation.owners.values(), observation.capturedAtMs);
        },
        async readConfirmed() {
            const observation = await observeFresh();
            return observation.status === 'ok' ? { status: 'ok' as const, items: tracker.confirmed() } : observation;
        },
        /**
         * A fresh read of every current left-behind item, without the confirmation
         * interval. Only a caller that independently knows the owners ended (no
         * daemon is running for this Home) may act on it.
         */
        async readCurrent() {
            const observation = await observeFresh();
            return observation.status === 'ok' ? { status: 'ok' as const, items: tracker.current() } : observation;
        },
        confirmed: tracker.confirmed,
        dispose() { disposed = true; clearTimer(); scheduledOwners.clear(); },
    };
}
