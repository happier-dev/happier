import { isSessionStoppedOrArchived } from '@/sync/domains/session/control/sessionStopHold';
import { useSessionSelector } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionMachineReachability } from './useSessionMachineReachability';

const isInactiveByItself = (session: Session | null): boolean =>
    session !== null && session.active !== true && !isSessionStoppedOrArchived(session);

/**
 * Whether this Session reads as inactive only because its computer can't be reached. Its requests are still open then.
 * The computer's own state is read only while the Session is inactive.
 */
export function useSessionMachineAway(sessionId: string, serverId?: string | null): Readonly<{ machineAway: boolean; machinePowerWord: string | null }> {
    const inactive = useSessionSelector(sessionId, serverId ?? undefined, isInactiveByItself);
    const { machineReachability, machinePower } = useSessionMachineReachability(inactive ? sessionId : '', serverId);
    const machineAway = inactive && machineReachability === 'unreachable';
    return { machineAway, machinePowerWord: machineAway ? machinePower?.word ?? null : null };
}
