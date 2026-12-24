import * as React from 'react';

import { subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveServerScopedMachineInventory } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';

/** A full Session or its list row. */
type EndedSession = Readonly<{
    active: boolean;
    serverId?: string;
    lifecycleStateReason?: unknown;
    metadata: Readonly<{ lifecycleStateReason?: unknown }> | null;
    metadataLayoutVersion?: number;
    ownerMetadataView?: unknown;
    access?: Session['access'];
    accessLevel?: Session['accessLevel'];
}> | null | undefined;

/** The Home's own record comes first: a guest's runner may hold no owner sign-in to write one. */
function isWithdrawalRecorded(session: EndedSession): session is NonNullable<EndedSession> {
    return session?.active === false
        && (session.lifecycleStateReason ?? session.metadata?.lifecycleStateReason) === 'machine_access_withdrawn';
}

function readMachineTarget(session: NonNullable<EndedSession>, serverId: string | null | undefined) {
    const machineId = ('agentState' in session ? readSessionOwnerMetadataView(session)
        : readSessionListRenderableOwnerMetadataView(session))?.machineId;
    return { serverId: serverId || session.serverId || getActiveServerSnapshot().serverId,
        machineId: machineId ?? '' };
}

/**
 * The one answer to "has this person lost the computer this Session ran on". The record says that access was
 * withdrawn when the Session ended; the computer in the Home's settled list says that access is back.
 */
export function isSessionMachineAccessRemoved(input: Readonly<{ session: EndedSession; serverId?: string | null }>): boolean {
    return isWithdrawalRecorded(input.session) && readSessionMachineListing(input.session, input.serverId) !== 'listed';
}

/** The Home's settled list no longer names the computer of this person's own Session, whether it still runs or not. */
export function isSessionMachineMissing({ session, serverId }: Readonly<{ session: EndedSession; serverId?: string | null }>): boolean {
    return session != null && readSessionMachineListing(session, serverId) === 'missing';
}

function readSessionMachineListing(session: NonNullable<EndedSession>, serverId: string | null | undefined): 'listed' | 'missing' | 'unknown' {
    const target = readMachineTarget(session, serverId);
    if (!target.serverId || !target.machineId) return 'unknown';
    const state = getStorage().getState();
    const inventory = resolveServerScopedMachineInventory<Machine>({
        ...target,
        // The active display fallback is no evidence of this Home's own list.
        activeServerId: '',
        activeMachines: [],
        machineListByServerId: state.machineListByServerId,
        machineRecordsByServerId: state.machineRecordsByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId,
    });
    if (inventory.status !== 'idle') return 'unknown';
    return inventory.machines?.length ? 'listed' : 'missing';
}

/** The same answer for a rendered Session. It follows that one computer, and only while a withdrawal is recorded. */
export function useSessionMachineAccessRemoved(session: EndedSession, serverId?: string | null): boolean {
    const target = isWithdrawalRecorded(session) ? readMachineTarget(session, serverId) : null;
    const targetServerId = target?.serverId;
    const machineId = target?.machineId;
    const subscribe = React.useCallback((listener: () => void) => subscribeServerScopedMachineTargets(
        () => getStorage().getState(), machineId ? [{ serverId: targetServerId, machineId }] : [], listener,
    ), [machineId, targetServerId]);
    const read = () => isSessionMachineAccessRemoved({ session, serverId });
    return React.useSyncExternalStore(subscribe, read, read);
}
