import { useSessionMachineDisplayTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useServerScopedMachine } from '@/sync/domains/state/storage';

import { useSessionMachineName } from './useSessionMachineName';

/** The computer a Session works on, and whether its later work waits until somebody turns that computer on: a cloud computer is woken for it. */
export function useSessionComputer(sessionId: string, serverId: string): Readonly<{ name: string | null; waits: boolean }> {
    const name = useSessionMachineName(sessionId, serverId);
    const machineId = useSessionMachineDisplayTarget(sessionId, serverId)?.machineId;
    const waits = useServerScopedMachine(serverId, machineId, machine => machine !== null && !machine.managedMachineRef);
    return { name, waits };
}
