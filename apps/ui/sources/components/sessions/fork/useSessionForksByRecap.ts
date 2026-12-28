import * as React from 'react';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { forksSessionByRecap, type SessionForkSupportSource } from '@/sync/domains/sessionFork/forkUiSupport';
import { useServerScopedMachineRecordSelection } from '@/sync/store/hooks';

export function useSessionForksByRecap(
    session: SessionForkSupportSource | null | undefined,
    serverId: string | null | undefined,
    machineId: string | null | undefined,
): boolean {
    const targetMachineId = session ? machineId : null;
    const targets = React.useMemo(
        () => targetMachineId ? [{ serverId, machineId: targetMachineId }] : [],
        [serverId, targetMachineId],
    );
    return useServerScopedMachineRecordSelection(targets, state => forksSessionByRecap({
        session,
        machine: targetMachineId ? resolveServerScopedMachine(state, serverId, targetMachineId) : null,
    }), false, targets.length > 0);
}
