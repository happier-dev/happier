import * as React from 'react';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { selectMachineFleet } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveMachineDaemonReadServerId } from '@/sync/domains/machines/useMachineDaemonReadTarget';
import { useAccountInventoryDemand, useIsMachineListSettled, useMachineListForServer, useMachineListStatusForServer } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { describeMachinePresenceSummary } from '@/utils/sessions/machinePresenceLine';

const NO_MACHINES: readonly string[] = [];
const MACHINE_INVENTORY = ['machines'] as const;

export type HomeMachineOutage = Readonly<{
    kind: 'offline' | 'unreachable';
    sentence: string;
    /** Present when the outage identifies a single Machine. */
    machineId?: string;
    /** The same as a title, for a line that goes on after it. */
    title?: string;
}>;

type HomeMachine = Readonly<{
    id: string;
    presence: MachinePresenceSummary;
    outage: HomeMachineOutage | null;
}>;

export type HomeMachineAvailability = Readonly<{ kind: 'loading' | 'unavailable' | 'empty' | 'present' }>
    | Readonly<{ kind: 'unreachable'; outage: HomeMachineOutage }>;

type HomeMachineFacts = Readonly<{
    machines: readonly HomeMachine[];
    availability: HomeMachineAvailability;
    outage: HomeMachineOutage | null;
}>;

function describeOutage(machineId: string, presence: MachinePresenceSummary): HomeMachineOutage | null {
    if (presence.reachability !== 'unreachable') return null;
    const machine = presence.sentenceName ?? presence.name ?? t('machine.thisMachineInSentence');
    const { nativeWord } = describeMachinePresenceSummary(presence);
    if (nativeWord) return { kind: 'unreachable', machineId, sentence: `${machine} · ${nativeWord}` };
    if (presence.presenceOnline === false) return { kind: 'offline', machineId, sentence: t('widgetGlances.appUnlistedOffline', { machine }),
        title: t('machineProcesses.states.offlineTitle', { machine }) };
    return { kind: 'unreachable', machineId, sentence: `${machine} · ${t('settingsOverview.machineUnreachableFromHome')}` };
}

/**
 * Owns Home's roster demand and projects the Machine presence owner's cause for every Home card.
 * A card nobody sees follows nothing: it holds what it last showed and reads the current facts when shown again.
 */
export function useHomeMachineReachability(options: Readonly<{ serverId?: string | null; machineId?: string | null; enabled?: boolean }> = {}) {
    const activeServerId = useActiveServerSnapshot().serverId;
    const serverId = resolveMachineDaemonReadServerId(options.serverId, activeServerId);
    const presented = useLayoutPresentationActive();
    const enabled = options.enabled !== false && Boolean(serverId);
    const followedServerId = enabled && presented ? serverId : null;
    useAccountInventoryDemand(MACHINE_INVENTORY, followedServerId !== null && serverId === resolveMachineDaemonReadServerId(activeServerId));
    const roster = useMachineListForServer(serverId, enabled, presented);
    const ids = React.useMemo(() => presented && roster ? selectMachineFleet(roster).map(machine => machine.id) : NO_MACHINES, [presented, roster]);
    const settled = useIsMachineListSettled(followedServerId);
    const status = useMachineListStatusForServer(followedServerId ?? '');
    const presence = useMachinePresenceSummaries(serverId, ids);
    const machines = React.useMemo<readonly HomeMachine[]>(() => ids.map((id, index) => {
        const fact = presence[index]!;
        return { id, presence: fact, outage: describeOutage(id, fact) };
    }), [ids, presence]);
    const availability = React.useMemo<HomeMachineAvailability>(() => {
        if (!settled) return { kind: status === 'error' || status === 'signedOut' ? 'unavailable' : 'loading' };
        const first = machines[0];
        if (!first) return { kind: 'empty' };
        if (!first.outage || !machines.every(machine => machine.outage !== null)) return { kind: 'present' };
        const outage = machines.length === 1 ? first.outage : {
            kind: 'unreachable' as const,
            sentence: t('widgetGlances.appUnlistedMany', { count: machines.length }),
        };
        return { kind: 'unreachable', outage };
    }, [machines, settled, status]);
    const outage = options.machineId
        ? machines.find(machine => machine.id === options.machineId)?.outage ?? null
        : availability.kind === 'unreachable' ? availability.outage : null;
    const facts: HomeMachineFacts = { machines, availability, outage };
    const shown = React.useRef<Readonly<{ serverId: string; machineId: string | null | undefined; facts: HomeMachineFacts }> | null>(null);
    if (!presented) return shown.current?.serverId === serverId && shown.current.machineId === options.machineId ? shown.current.facts : facts;
    shown.current = { serverId, machineId: options.machineId, facts };
    return facts;
}
