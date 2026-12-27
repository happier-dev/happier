import * as React from 'react';

import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import type { StorageState } from '@/sync/store/types';
import { sync } from '@/sync/sync';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { SessionActionSession } from './sessionActionTypes';

type StopComputer = Readonly<{ serverId: string; machineId: string }>;
const NO_COMPUTERS: readonly (StopComputer | null)[] = [];

export function readSessionStopComputer(session: SessionActionSession, serverId: string | null | undefined): StopComputer | null {
    if (!serverId || session.active !== false || session.archivedAt != null || session.access?.role !== 'owner'
        || session.access.capabilities.stopSession !== true) return null;
    const ownerMetadata = 'agentState' in session
        ? readSessionOwnerMetadataView(session)
        : readSessionListRenderableOwnerMetadataView(session);
    return ownerMetadata?.machineId ? { serverId, machineId: ownerMetadata.machineId } : null;
}

/** Check the exact computer record while Stop is presented. Temporary computers are absent from ordinary discovery. */
export function useSessionStopComputers(computers: readonly (StopComputer | null)[]): readonly (boolean | null)[] {
    const targets = React.useMemo(() => computers.filter((computer): computer is StopComputer => computer !== null), [computers]);
    const selectAccess = React.useCallback((state: StorageState) => computers.map(computer => {
        if (!computer) return false;
        const machine = resolveServerScopedMachine(state, computer.serverId, computer.machineId);
        return machine === null ? null : machine.kind === 'ephemeral_session_runner' && machine.revokedAt === null;
    }), [computers]);
    const access = useServerScopedMachineRecordSelection(targets, selectAccess, false, targets.length > 0);
    const requested = React.useRef<Map<string, Set<string>> | null>(null);
    React.useEffect(() => {
        const missing = new Map<string, string[]>();
        computers.forEach((computer, index) => {
            if (!computer || access[index] !== null) return;
            const requestedByHome = requested.current ??= new Map();
            let requestedIds = requestedByHome.get(computer.serverId);
            if (!requestedIds) requestedByHome.set(computer.serverId, requestedIds = new Set());
            if (requestedIds.has(computer.machineId)) return;
            requestedIds.add(computer.machineId);
            let ids = missing.get(computer.serverId);
            if (!ids) missing.set(computer.serverId, ids = []);
            ids.push(computer.machineId);
        });
        for (const [serverId, ids] of missing) {
            fireAndForget(sync.refreshMachines({ serverId, machineIds: ids, reconcileMissing: true }).catch(error => {
                // A failed read says nothing about the computer; the next opening asks again.
                for (const id of ids) requested.current?.get(serverId)?.delete(id);
                throw error;
            }), { tag: 'sessionStopComputer' });
        }
    }, [computers, access]);
    return access;
}

export function useSessionStopComputer(session: SessionActionSession, serverId: string | null | undefined, presented = true): boolean {
    const target = presented ? readSessionStopComputer(session, serverId) : null;
    const machineId = target?.machineId;
    const home = target?.serverId;
    const computers = React.useMemo(() => machineId && home ? [{ machineId, serverId: home }] : NO_COMPUTERS, [machineId, home]);
    return useSessionStopComputers(computers)[0] === true;
}
