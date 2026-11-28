import * as React from 'react';

import { storage } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import type { Session } from '@/sync/domains/state/storageTypes';
import {
    readDisplayMachineIdForSession,
    resolveDisplayMachineIdForSessionFromState,
    type SessionMachineTargetState,
} from '@/sync/ops/sessionMachineTarget';

export function getRecentMachinesFromSessions(params: {
    machines: Machine[];
    sessions: Array<Session | string> | null | undefined;
}): Machine[] {
    if (!params.sessions || params.machines.length === 0) return [];

    const byId = new Map(params.machines.map((m) => [m.id, m] as const));
    const seen = new Set<string>();
    const machinesWithTimestamp: Array<{ machine: Machine; timestamp: number }> = [];

    params.sessions.forEach((item) => {
        if (typeof item === 'string') return;
        const machineId = readDisplayMachineIdForSession({
            sessionId: item.id,
            metadata: item.metadata ?? null,
        });
        if (!machineId || seen.has(machineId)) return;
        const machine = byId.get(machineId);
        if (!machine) return;
        seen.add(machineId);
        machinesWithTimestamp.push({
            machine,
            timestamp: item.updatedAt || item.createdAt,
        });
    });

    return machinesWithTimestamp
        .sort((a, b) => b.timestamp - a.timestamp)
        .map((item) => item.machine);
}

/**
 * The machine (among `candidateMachineIds`) that ran the most recently active session, of any agent.
 * Single pass over the session records so it can run inside a store selector.
 */
export function resolveMostRecentSessionMachineIdFromState(params: Readonly<{
    state: SessionMachineTargetState;
    candidateMachineIds: readonly string[];
}>): string | null {
    const sessions = params.state.sessions;
    if (!sessions || params.candidateMachineIds.length === 0) return null;

    const candidates = new Set(params.candidateMachineIds);
    let bestMachineId: string | null = null;
    let bestUpdatedAt = -Infinity;
    for (const [sessionId, session] of Object.entries(sessions)) {
        const updatedAt = session?.updatedAt ?? 0;
        if (updatedAt <= bestUpdatedAt) continue;
        const machineId = resolveDisplayMachineIdForSessionFromState({
            state: params.state,
            sessionId,
            metadata: session?.metadata ?? null,
        });
        if (!machineId || !candidates.has(machineId)) continue;
        bestMachineId = machineId;
        bestUpdatedAt = updatedAt;
    }
    return bestMachineId;
}

/**
 * Subscribes to the machine that ran the most recent session. Returns a primitive and recomputes only when
 * the session or machine records change, so unrelated store updates do not re-render the caller.
 * `candidateMachineIds` must be identity-stable (memoized) at the caller.
 */
export function useMostRecentSessionMachineId(candidateMachineIds: readonly string[]): string | null {
    const cacheRef = React.useRef<{
        sessions: unknown;
        machines: unknown;
        candidateMachineIds: readonly string[];
        result: string | null;
    } | null>(null);
    return storage((state) => {
        if (!state.isDataReady) return null;
        const cached = cacheRef.current;
        if (
            cached
            && cached.sessions === state.sessions
            && cached.machines === state.machines
            && cached.candidateMachineIds === candidateMachineIds
        ) {
            return cached.result;
        }
        const result = resolveMostRecentSessionMachineIdFromState({
            state: state as SessionMachineTargetState,
            candidateMachineIds,
        });
        cacheRef.current = { sessions: state.sessions, machines: state.machines, candidateMachineIds, result };
        return result;
    });
}
