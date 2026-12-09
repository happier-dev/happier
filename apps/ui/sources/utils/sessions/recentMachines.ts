import { storage } from '@/sync/domains/state/storage';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readDisplayMachineIdForSession, resolveDisplayMachineIdForSessionFromState } from '@/sync/ops/sessionMachineTarget';
import { createProjectForSessionResolver } from '@/sync/runtime/orchestration/projectForSessionResolver';

type RecentMachineSession = Pick<Session | SessionListRenderableSession, 'id' | 'createdAt' | 'updatedAt' | 'metadata'>;

export function getRecentMachinesFromSessions(params: {
    machines: readonly Machine[];
    sessions: readonly (RecentMachineSession | string)[] | null | undefined;
    resolveMachineId?: (session: RecentMachineSession) => string;
}): Machine[] {
    if (!params.sessions || params.machines.length === 0) return [];

    const byId = new Map(params.machines.map((machine) => [machine.id, machine] as const));
    const recent = new Map<string, { machine: Machine; timestamp: number }>();
    for (const session of params.sessions) {
        if (typeof session === 'string') continue;
        const machineId = params.resolveMachineId
            ? params.resolveMachineId(session)
            : readDisplayMachineIdForSession({ sessionId: session.id, metadata: session.metadata });
        const machine = byId.get(machineId);
        if (!machine) continue;

        const timestamp = session.updatedAt || session.createdAt;
        const previous = recent.get(machineId);
        if (!previous || timestamp > previous.timestamp) {
            recent.set(machineId, { machine, timestamp });
        }
    }

    return [...recent.values()]
        .sort((a, b) => b.timestamp - a.timestamp)
        .map((item) => item.machine);
}

/** Read the active server's session list, including warm rows without a full session record. */
export function readRecentSessionMachines(machines: readonly Machine[]): Machine[] {
    const { sessions, sessionListRenderables, machines: machinesById } = storage.getState();
    const state = { sessions, machines: machinesById, getProjectForSession: createProjectForSessionResolver(sessions) };
    return getRecentMachinesFromSessions({
        machines,
        sessions: Object.values(sessionListRenderables),
        resolveMachineId: session => resolveDisplayMachineIdForSessionFromState({
            state,
            sessionId: session.id,
            metadata: session.metadata,
        }),
    });
}
