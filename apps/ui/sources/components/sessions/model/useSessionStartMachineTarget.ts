import { isMachineStartedOnSend } from '@/components/sessions/new/components/machineSelection/buildMachineDestinationModel';
import { useSessionMachineControlTarget } from '@/components/sessions/model/useSessionMachineTarget';
import type { SessionMachineControlTarget } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { useServerScopedMachine } from '@/sync/store/hooks';

/**
 * Where a start for this Session goes: its computer that answers, or a sleeping one the start itself wakes. An offline
 * computer, or one that "Start it for new messages" leaves asleep, is no target.
 */
export function useSessionStartMachineTarget(sessionId: string, serverId?: string | null): Readonly<{
    target: SessionMachineControlTarget | null;
    /** The computer sleeps and wakes with the start; it answers nothing before that. */
    startsAsleepMachine: boolean;
}> {
    const target = useSessionMachineControlTarget(sessionId, serverId);
    const startsOnSend = useServerScopedMachine(serverId, target?.machineId, machine => isMachineStartedOnSend(machine));
    const startsAsleepMachine = target !== null && target.confidence !== 'reachable' && startsOnSend;
    return { target: target?.confidence === 'reachable' || startsAsleepMachine ? target : null, startsAsleepMachine };
}
