import { useMemo } from 'react';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { selectReachableSourceCheckout, selectSourceCheckoutWorkspaceRefs } from '@/sync/domains/workspaces/workspaceRefs';

import { readProjectWorkspaceRefs } from './domains/projectAccountRows';
import { useWorkspaceRefsSelector } from './hooks';

type CheckoutState = Parameters<typeof readProjectWorkspaceRefs>[0] & Parameters<typeof resolveServerScopedMachine>[0];

export function readReachableSourceCheckout(state: CheckoutState, projectSourceId: string, serverId: string, target?: 'machine') {
    const refs = selectSourceCheckoutWorkspaceRefs(readProjectWorkspaceRefs(state), projectSourceId, serverId, target);
    return selectReachableSourceCheckout(refs, ref => {
        // A managed guest has no Machine presence row of its own.
        if (isManagedWorkspaceRefV2(ref)) return null;
        const machine = resolveServerScopedMachine(state, serverId, ref.machineId);
        return machine ? isMachineOnline(machine) : null;
    });
}

const samePresence = (left: readonly MachinePresenceSummary[], right: readonly MachinePresenceSummary[]) =>
    left.length === right.length && left.every((row, i) => row.presenceOnline === right[i]?.presenceOnline);

export function useReachableSourceCheckout(projectSourceId: string | null | undefined, serverId: string | undefined, target?: 'machine') {
    const refs = useWorkspaceRefsSelector(rows => projectSourceId && serverId
        ? selectSourceCheckoutWorkspaceRefs(rows, projectSourceId, serverId, target) : []);
    const ids = useMemo(() => refs.map(ref => isManagedWorkspaceRefV2(ref) ? '' : ref.machineId), [refs]);
    const presence = useMachinePresenceSummaries(serverId, ids, undefined, samePresence);
    return useMemo(() => selectReachableSourceCheckout(refs, (_ref, index) => presence[index]?.presenceOnline ?? null), [refs, presence]);
}
