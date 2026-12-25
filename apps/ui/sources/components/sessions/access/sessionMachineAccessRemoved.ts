import * as React from 'react';

import { subscribeServerScopedMachineTargets } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveServerScopedMachineInventory } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getStorage } from '@/sync/domains/state/storageStore';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';

/** A full Session or its list row. */
type EndedSession = Readonly<{
    active: boolean;
    serverId?: string;
    lifecycleStateReason?: unknown;
    metadata: object | null;
    metadataLayoutVersion?: number;
    ownerMetadataView?: unknown;
    access?: Session['access'];
    accessLevel?: Session['accessLevel'];
}> | null | undefined;

/** The Home's own record comes first: a guest's runner may hold no owner sign-in to write one. */
function isWithdrawalRecorded(session: EndedSession): session is NonNullable<EndedSession> {
    if (session?.active !== false) return false;
    const { metadata } = session;
    return (session.lifecycleStateReason ?? (metadata && 'lifecycleStateReason' in metadata ? metadata.lifecycleStateReason : undefined))
        === 'machine_access_withdrawn';
}

function readMachineTarget(session: NonNullable<EndedSession>, serverId: string | null | undefined) {
    const machineId = ('agentState' in session ? readSessionOwnerMetadataView(session)
        : readSessionListRenderableOwnerMetadataView(session))?.machineId;
    return { serverId: serverId || session.serverId || getActiveServerSnapshot().serverId,
        machineId: machineId ?? '' };
}

/**
 * What the Home's computer list says about one computer: `unread` until this start has read the whole list,
 * `unnamed` when the Session doesn't tell this reader which computer it ran on.
 */
export type SessionMachineListing = 'listed' | 'missing' | 'unread' | 'unnamed';

function readMachineListing(target: Readonly<{ serverId: string; machineId: string }>): SessionMachineListing {
    if (!target.serverId || !target.machineId) return 'unnamed';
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
    if (inventory.status !== 'idle') return 'unread';
    return inventory.machines?.length ? 'listed' : 'missing';
}

/**
 * The record says that access was withdrawn when the Session ended, and it stays when access comes back; only a read
 * list tells whether it still holds. Somebody else's Session never names its computer: there the record is all there is.
 */
function holdsWithdrawal(session: NonNullable<EndedSession>, listing: SessionMachineListing): boolean {
    return listing === 'missing' || (listing === 'unnamed' && !isSessionAccessOwner(session.access, session.accessLevel));
}

/** The one answer to "has this person lost the computer this Session ran on". */
export function isSessionMachineAccessRemoved({ session, serverId }: Readonly<{ session: EndedSession; serverId?: string | null }>): boolean {
    return isWithdrawalRecorded(session) && holdsWithdrawal(session, readMachineListing(readMachineTarget(session, serverId)));
}

/** The Home's settled list no longer names the computer of this person's own Session, whether it still runs or not. */
export function isSessionMachineMissing({ session, serverId }: Readonly<{ session: EndedSession; serverId?: string | null }>): boolean {
    return session != null && readMachineListing(readMachineTarget(session, serverId)) === 'missing';
}

/** The listing for a rendered reader. It follows that one computer only, and nothing while there is no target. */
function useMachineListing(serverId: string | undefined, machineId: string | undefined): SessionMachineListing {
    const subscribe = React.useCallback((listener: () => void) => subscribeServerScopedMachineTargets(
        () => getStorage().getState(), machineId ? [{ serverId, machineId }] : [], listener,
    ), [machineId, serverId]);
    const read = () => readMachineListing({ serverId: serverId ?? '', machineId: machineId ?? '' });
    return React.useSyncExternalStore(subscribe, read, read);
}

/** The same answer for a rendered Session, followed only while a withdrawal is recorded. */
export function useSessionMachineAccessRemoved(session: EndedSession, serverId?: string | null): boolean {
    const target = isWithdrawalRecorded(session) ? readMachineTarget(session, serverId) : null;
    const listing = useMachineListing(target?.serverId, target?.machineId);
    return isWithdrawalRecorded(session) && holdsWithdrawal(session, listing);
}

/** The listing for a rendered Session that no longer runs. */
export function useSessionMachineListing(session: EndedSession, serverId?: string | null): SessionMachineListing {
    const target = session?.active === false ? readMachineTarget(session, serverId) : null;
    return useMachineListing(target?.serverId, target?.machineId);
}

/** The Home's settled list no longer names a computer that a draft has chosen. */
export function useMachineMissing(serverId: string | null, machineId: string | null): boolean {
    return useMachineListing(serverId ?? undefined, machineId ?? undefined) === 'missing';
}
