import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { subscribeMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveMachinePresence } from '@/sync/domains/machines/reachability/machinePresence';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import { readMachineStatusNextRefreshAtMs } from '@/utils/sessions/machineUtils';

const subscribeDisabled = () => () => {};

/** Preserve callers' sampled instant, waking only for authoritative presence changes. */
export function useMachinePresenceNowMs(machines: readonly Parameters<typeof readMachineStatusNextRefreshAtMs>[0][], enabled = true): number {
    const presentation = useLayoutPresentationSignal();
    const source = React.useMemo(() => {
        type Row = typeof machines[number];
        let sampledAtMs = Date.now();
        const facts = new Map(machines.map(row => [row, resolveMachinePresence(row, sampledAtMs)]));
        const getSnapshot = () => sampledAtMs;
        return { getSnapshot, subscribe: (listener: () => void) => followSignal(presentation, presented => {
            if (!presented) return;
            const token = {};
            const changed = new Set(facts.keys());
            const deadlines = new Map<Row, number>();
            let wakeAt: number | null = null;
            const refresh = (atWake = false) => {
                const nowMs = Date.now();
                let nextWake = atWake ? null : wakeAt;
                if (atWake) {
                    for (const [row, deadline] of deadlines) {
                        if (deadline <= nowMs) changed.add(row);
                        else if (nextWake === null || deadline < nextWake) nextWake = deadline;
                    }
                }
                let presenceChanged = false;
                for (const row of changed) {
                    const presence = resolveMachinePresence(row, nowMs);
                    if (presence !== facts.get(row)) {
                        facts.set(row, presence);
                        presenceChanged = true;
                    }
                    const deadline = readMachineStatusNextRefreshAtMs(row, nowMs);
                    if (deadline === null) deadlines.delete(row);
                    else {
                        deadlines.set(row, deadline);
                        if (nextWake === null || deadline < nextWake) nextWake = deadline;
                    }
                }
                changed.clear();
                if (deadlines.size === 0) nextWake = null;
                if (atWake || wakeAt !== nextWake) {
                    wakeAt = nextWake;
                    if (wakeAt === null) sessionListRuntimeClock.clearWake(token);
                    else sessionListRuntimeClock.requestWake(token, wakeAt);
                }
                if (presenceChanged) {
                    sampledAtMs = Math.max(nowMs, sampledAtMs + 1);
                    listener();
                }
            };
            const onActivity = () => refresh();
            const stops = [...facts.keys()].map(row => subscribeMachineActivity(row, onActivity, () => { changed.add(row); }));
            const stopClock = sessionListRuntimeClock.subscribeWake(token, () => refresh(true));
            refresh();
            return () => { for (const stop of stops) stop(); stopClock(); };
        }) };
    }, [machines, presentation]);
    return React.useSyncExternalStore(enabled ? source.subscribe : subscribeDisabled, source.getSnapshot, source.getSnapshot);
}
