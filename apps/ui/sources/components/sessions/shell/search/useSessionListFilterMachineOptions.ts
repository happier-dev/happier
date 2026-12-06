import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useStorage } from '@/sync/domains/state/storageStore';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import type { SessionListFilterMachineOption } from './sessionListConditionFields';
import type { SessionListViewFilters } from './sessionListViewFilters';

const NO_MACHINES: readonly SessionListFilterMachineOption[] = Object.freeze([]);

/**
 * The names of the machines a Sessions filter holds ("Machine is devbox-fsn1", not its id), read through the machine
 * display-name owner. Only the held machines are read, so the list does not follow the whole inventory.
 */
export function useSessionListFilterMachineOptions(machines: SessionListViewFilters['machines']): readonly SessionListFilterMachineOption[] {
    const refs = React.useMemo(() => [...(machines?.include ?? []), ...(machines?.exclude ?? [])], [machines]);
    const labels = useStorage(useShallow((state) => refs.map((ref) =>
        getSettledMachineDisplayName(resolveServerScopedMachine(state, ref.serverId, ref.machineId)))));
    return React.useMemo(() => {
        const named = refs.flatMap((ref, index) => {
            const label = labels[index];
            return label ? [{ serverId: ref.serverId, machineId: ref.machineId, label }] : [];
        });
        return named.length > 0 ? named : NO_MACHINES;
    }, [labels, refs]);
}
