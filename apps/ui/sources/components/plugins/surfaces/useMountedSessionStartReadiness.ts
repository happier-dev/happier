import type { HostSessionStartReadiness } from '@happier-dev/plugin-ui/hostApi';

import { useMissingMachineRecovery } from '@/components/machines/add/useMissingMachineRecovery';
import { describeMachineStartUnavailable } from '@/components/machines/page/machineStartAvailability';
import { useSessionStartMachineReadiness } from '@/components/sessions/new/useSessionStartMachineReadiness';
import { useWaitingMachine } from '@/components/settings/machines/managed/useWaitingMachine';
import { useHomeMachineReachability } from '@/sync/domains/machines/reachability/useHomeMachineReachability';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { t } from '@/text';

/** The way to get a computer, while this Home has no other one that could take the work: there is nothing to choose then. */
function useMachineAddition(serverId: string | null, machineId: string | null): Pick<HostSessionStartReadiness, 'addMachine'> {
    const { availability, machines } = useHomeMachineReachability({ serverId, enabled: serverId !== null && machineId !== null });
    const missing = machineId !== null && (availability.kind === 'present' || availability.kind === 'unreachable')
        && machines.every(({ id, outage, presence }) => id === machineId || (outage !== null && presence.nativeState !== 'asleep'));
    const { action } = useMissingMachineRecovery({ serverId, missing });
    return missing ? { addMachine: action } : {};
}

/** The start window's own answer for one Machine, with the Start Machines has for one that sleeps. */
export function useMountedSessionStartReadiness(serverId: string | null, machineId: string | null): HostSessionStartReadiness | null {
    const { readiness } = useSessionStartMachineReadiness(serverId, machineId);
    const presence = useMachinePresenceSummary(serverId, serverId ? machineId : null);
    const waiting = useWaitingMachine(serverId, readiness.status === 'offline' ? machineId : null);
    const refused = readiness.status !== 'ready' && readiness.status !== 'unknown' && readiness.status !== 'missing';
    const addition = useMachineAddition(serverId, refused ? machineId : null);
    if (serverId === null || machineId === null) return null;
    const machineName = presence.name ?? t('common.machine');
    if (readiness.status === 'ready') return { status: 'ready', machineName };
    if (readiness.status === 'unknown' || readiness.status === 'missing') return { status: 'unknown', machineName };
    if (readiness.status !== 'offline') {
        return { status: 'unavailable', machineName, reason: describeMachineStartUnavailable(readiness, machineName), ...addition };
    }
    const { nativeState } = presence;
    const starts = waiting?.action !== undefined && waiting.opensPage !== true;
    if (nativeState === 'starting' || (waiting !== null && waiting.action === undefined)) return { status: 'waking', machineName };
    const reason = waiting?.reason === undefined ? {} : { reason: waiting.reason };
    // A Machine that is only out of reach has nothing to press here; its page would say no more.
    if (!starts && nativeState !== 'asleep' && nativeState !== 'stopping') return { status: 'offline', machineName, ...reason, ...addition };
    return { status: 'asleep', machineName, ...reason, ...addition,
        ...(waiting?.action === undefined ? {} : { wake: { ...waiting.action, ...(starts ? { starts: true as const } : {}) } }) };
}
