import * as React from 'react';

import { resolveServerScopedMachine, subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import type { SessionListFilterMachineOption } from './sessionListConditionFields';
import type { SessionListViewFilters } from './sessionListViewFilters';

const NO_MACHINES: readonly SessionListFilterMachineOption[] = Object.freeze([]);
const NOOP_SUBSCRIBE = () => () => {};
const READ_NO_MACHINES = () => NO_MACHINES;

function areMachineOptionsEqual(
    left: readonly SessionListFilterMachineOption[],
    right: readonly SessionListFilterMachineOption[],
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
        const a = left[index]!;
        const b = right[index]!;
        if (a.serverId !== b.serverId || a.machineId !== b.machineId || a.label !== b.label) return false;
    }
    return true;
}

/**
 * The names of the machines a Sessions filter holds ("Machine is devbox-fsn1", not its id), read through the machine
 * display-name owner. Subscribes strictly to the held `(serverId, machineId)` keys so unrelated fleet heartbeats never wake it.
 */
export function useSessionListFilterMachineOptions(machines: SessionListViewFilters['machines']): readonly SessionListFilterMachineOption[] {
    const refs = React.useMemo(() => [...(machines?.include ?? []), ...(machines?.exclude ?? [])], [machines]);
    const previousRef = React.useRef<readonly SessionListFilterMachineOption[]>(NO_MACHINES);
    const subscribe = React.useMemo(() => {
        if (refs.length === 0) return NOOP_SUBSCRIBE;
        return (listener: () => void) => subscribeServerScopedMachineTargets(storage.getState, refs, listener);
    }, [refs]);
    const getSnapshot = React.useMemo(() => {
        if (refs.length === 0) return READ_NO_MACHINES;
        return (): readonly SessionListFilterMachineOption[] => {
            const state = storage.getState();
            const named: SessionListFilterMachineOption[] = [];
            for (const ref of refs) {
                const label = getSettledMachineDisplayName(resolveServerScopedMachine(state, ref.serverId, ref.machineId));
                if (label) named.push({ serverId: ref.serverId, machineId: ref.machineId, label });
            }
            const next = named.length > 0 ? named : NO_MACHINES;
            if (areMachineOptionsEqual(previousRef.current, next)) return previousRef.current;
            previousRef.current = next;
            return next;
        };
    }, [refs]);
    return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
