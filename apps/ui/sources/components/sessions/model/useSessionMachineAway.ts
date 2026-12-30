import { isSessionStoppedOrArchived } from '@/sync/domains/session/control/sessionStopHold';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { useIsMachineListUnread } from '@/sync/store/hooks';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionMachineReachability } from './useSessionMachineReachability';

const isInactiveByItself = (session: Session | null): boolean =>
    session !== null && session.active !== true && !isSessionStoppedOrArchived(session);

/**
 * Whether this Session reads as inactive only because its computer can't be reached. Its requests are still open then.
 * The computer's own state is read only while the Session is inactive. `machineAwayUnread`: nobody can say it yet, because
 * the Home's computers weren't read. A computer that isn't among them, or a read that failed, ends that.
 */
export function useSessionMachineAway(sessionId: string, serverId?: string | null, observedSession?: Session | null): Readonly<{
    machineAway: boolean;
    machineAwayUnread: boolean;
    machinePowerWord: string | null;
}> {
    const storedInactive = useSessionSelector(sessionId, serverId ?? undefined, isInactiveByItself);
    const inactive = observedSession === undefined ? storedInactive : isInactiveByItself(observedSession);
    const { machineReachability, machinePower } = useSessionMachineReachability(inactive ? sessionId : '', serverId,
        inactive ? observedSession : undefined);
    const machineAway = inactive && machineReachability === 'unreachable';
    const unknown = inactive && machineReachability === 'unknown';
    const { serverId: activeServerId } = useActiveServerSnapshot(unknown && !serverId);
    const machineAwayUnread = useIsMachineListUnread(unknown ? serverId || activeServerId : null);
    return { machineAway, machineAwayUnread, machinePowerWord: machineAway ? machinePower?.word ?? null : null };
}
