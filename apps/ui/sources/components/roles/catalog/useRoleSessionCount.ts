import { readSessionRoleIdV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { storage, useStorage } from '@/sync/domains/state/storageStore';

const roleSessionCountsBySessions = new WeakMap<
    ReturnType<typeof storage.getState>['sessions'],
    ReadonlyMap<string, number>
>();

/** Sessions (not archived) that currently carry this role; a number, so only a change re-renders the reader. */
export function selectRoleSessionCount(state: ReturnType<typeof storage.getState>, roleId: string): number {
    const sessions = state.sessions;
    let counts = roleSessionCountsBySessions.get(sessions);
    if (!counts) {
        const built = new Map<string, number>();
        for (const id in sessions) {
            if (!Object.hasOwn(sessions, id)) continue;
            const session = sessions[id];
            if (!session || session.archivedAt) continue;
            const role = readSessionRoleIdV1(readSessionOwnerMetadataView(session));
            if (typeof role === 'string') {
                built.set(role, (built.get(role) ?? 0) + 1);
            }
        }
        roleSessionCountsBySessions.set(sessions, built);
        counts = built;
    }
    return counts.get(roleId) ?? 0;
}

export function useRoleSessionCount(roleId: string): number {
    return useStorage((state) => selectRoleSessionCount(state, roleId));
}
