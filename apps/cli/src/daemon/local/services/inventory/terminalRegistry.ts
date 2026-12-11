/**
 * Deterministic terminal-to-port registration store.
 *
 * The daemon PTY session manager registers the pids it spawns here on spawn and
 * removes them on close/exit/reap. The local-services scanner consults this store
 * during normalization so a listener whose pid (or recovered lineage pid) was spawned
 * by a known terminal gets a high-confidence workspace stamp plus its originating
 * session attribution — independent of whether the listener's own cwd resolves.
 *
 * Two lifecycle invariants validated against the reference terminal manager:
 *  - replace-by-`terminalKey` on register: a relaunched service overwrites the stale
 *    pid set for its terminal instead of unioning/duplicating it.
 *  - identity-checked `unregister`: a record is removed only when the caller's run
 *    identity (`terminalId`) still owns it, so a late exit from an OLDER run cannot
 *    evict a NEWER run that re-claimed the same `terminalKey` (via restart()).
 *
 * This is a daemon-internal correlation input only. It never accepts pid/workspace
 * from a UI/plugin/RPC caller and never exposes raw pid/port authority.
 */

import { invalidateProcessLaunchDiscovery } from '@/processes/launchNotification';

export type TerminalProcessRegistration = Readonly<{
    workspacePath: string;
    sessionId?: string;
    terminalId: string;
}>;

export type TerminalSessionRecord = Readonly<{
    terminalKey: string;
    terminalId: string;
    workspacePath: string;
    sessionId: string;
    pids: readonly number[];
    restartTerminalKey?: string;
}>;

type StoredRecord = {
    terminalKey: string;
    terminalId: string;
    workspacePath: string;
    sessionId?: string;
    pids: ReadonlySet<number>;
    restartTerminalKey?: string;
};

export type RegisterTerminalProcessesInput = Readonly<{
    terminalKey: string;
    workspacePath: string;
    pids: readonly number[];
    terminalId: string;
    sessionId?: string;
    restartTerminalKey?: string;
}>;

export type UnregisterTerminalInput = Readonly<{
    terminalKey: string;
    terminalId: string;
}>;

export type TerminalProcessRegistry = Readonly<{
    registerTerminalProcesses(input: RegisterTerminalProcessesInput): void;
    unregister(input: UnregisterTerminalInput): void;
    lookupByPid(pid: number): TerminalProcessRegistration | null;
    listProcesses(): readonly Readonly<TerminalProcessRegistration & { pid: number }>[];
    /** True when at least one active Session PTY (optionally matching sessionId) has live root PIDs. */
    hasActiveSessionTerminals(sessionId?: string): boolean;
    /** Active Session-attributed terminal registrations (optionally filtered by sessionId). */
    listSessionTerminals(sessionId?: string): readonly TerminalSessionRecord[];
    /** True when pid is a registered root PID or descendant of a root PID owned by sessionId. */
    isPidInSessionCustody(input: Readonly<{
        sessionId: string;
        pid: number;
        processes: ReadonlyMap<number, Readonly<{ ppid?: number }>>;
    }>): boolean;
}>;

function normalizePids(pids: readonly number[]): Set<number> {
    const out = new Set<number>();
    for (const pid of pids) {
        if (Number.isInteger(pid) && pid > 0) {
            out.add(pid);
        }
    }
    return out;
}

export function createTerminalProcessRegistry(): TerminalProcessRegistry {
    const recordsByKey = new Map<string, StoredRecord>();
    const keyByPid = new Map<number, string>();

    const dropPidsFromIndex = (record: StoredRecord): void => {
        for (const pid of record.pids) {
            if (keyByPid.get(pid) === record.terminalKey) {
                keyByPid.delete(pid);
            }
        }
    };

    const registry: TerminalProcessRegistry = {
        listProcesses() {
            return [...recordsByKey.values()].flatMap(record => [...record.pids].map(pid => ({
                pid, terminalId: record.terminalId, workspacePath: record.workspacePath,
                ...(record.sessionId ? { sessionId: record.sessionId } : {}),
            })));
        },
        registerTerminalProcesses(input) {
            const existing = recordsByKey.get(input.terminalKey);
            // Replace-by-terminalKey: drop the prior pid set before indexing the new one.
            if (existing) {
                dropPidsFromIndex(existing);
            }
            const pids = normalizePids(input.pids);
            const record: StoredRecord = {
                terminalKey: input.terminalKey,
                terminalId: input.terminalId,
                workspacePath: input.workspacePath,
                ...(input.sessionId ? { sessionId: input.sessionId } : {}),
                ...(input.restartTerminalKey ? { restartTerminalKey: input.restartTerminalKey } : {}),
                pids,
            };
            recordsByKey.set(input.terminalKey, record);
            for (const pid of pids) {
                keyByPid.set(pid, input.terminalKey);
            }
            invalidateProcessLaunchDiscovery(record.sessionId || existing?.sessionId ? registry : undefined);
        },
        unregister(input) {
            const existing = recordsByKey.get(input.terminalKey);
            // Identity-checked: only the owning run may remove its record.
            if (!existing || existing.terminalId !== input.terminalId) {
                return;
            }
            dropPidsFromIndex(existing);
            recordsByKey.delete(input.terminalKey);
            invalidateProcessLaunchDiscovery(existing.sessionId ? registry : undefined);
        },
        lookupByPid(pid) {
            const terminalKey = keyByPid.get(pid);
            if (terminalKey === undefined) return null;
            const record = recordsByKey.get(terminalKey);
            if (!record) return null;
            return {
                workspacePath: record.workspacePath,
                ...(record.sessionId ? { sessionId: record.sessionId } : {}),
                terminalId: record.terminalId,
            };
        },
        hasActiveSessionTerminals(sessionId) {
            for (const record of recordsByKey.values()) {
                if (!record.sessionId || record.pids.size === 0) continue;
                if (sessionId === undefined || record.sessionId === sessionId) {
                    return true;
                }
            }
            return false;
        },
        listSessionTerminals(sessionId) {
            const out: TerminalSessionRecord[] = [];
            for (const record of recordsByKey.values()) {
                if (!record.sessionId || record.pids.size === 0) continue;
                if (sessionId !== undefined && record.sessionId !== sessionId) continue;
                out.push({
                    terminalKey: record.terminalKey,
                    terminalId: record.terminalId,
                    workspacePath: record.workspacePath,
                    sessionId: record.sessionId,
                    pids: [...record.pids],
                    ...(record.restartTerminalKey ? { restartTerminalKey: record.restartTerminalKey } : {}),
                });
            }
            return out;
        },
        isPidInSessionCustody({ sessionId, pid, processes }) {
            if (!Number.isInteger(pid) || pid <= 1) return false;
            const ownedRootPids = new Set<number>();
            for (const record of recordsByKey.values()) {
                if (record.sessionId !== sessionId || record.pids.size === 0) continue;
                for (const rootPid of record.pids) ownedRootPids.add(rootPid);
            }
            if (ownedRootPids.size === 0) return false;
            const visited = new Set<number>();
            let current: number | undefined = pid;
            while (typeof current === 'number' && Number.isInteger(current) && current > 1 && !visited.has(current)) {
                if (ownedRootPids.has(current)) return true;
                visited.add(current);
                const parent = processes.get(current)?.ppid;
                current = typeof parent === 'number' && parent > 1 ? parent : undefined;
            }
            return false;
        },
    };
    return registry;
}

/**
 * Daemon-process shared singleton. The PTY session manager and the local-services
 * inventory runtime run in the same daemon process, so a single in-memory store is
 * the canonical shared state (no IPC/disk). Tests inject a fresh instance directly;
 * product code defaults to this shared one.
 */
let sharedRegistry: TerminalProcessRegistry | null = null;

export function getSharedTerminalProcessRegistry(): TerminalProcessRegistry {
    sharedRegistry ??= createTerminalProcessRegistry();
    return sharedRegistry;
}
