import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { resolveCanonicalMachineId } from '@/sync/domains/machines/identity/resolveCanonicalMachineId';
import { storage } from '@/sync/domains/state/storage';
import {
    readDisplayIdentityForSession,
    readMachineTargetForSession,
} from '@/sync/ops/sessionMachineTarget';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';

type RecentPathSessionSource = (Pick<
    Session,
    'id' | 'createdAt' | 'updatedAt' | 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView'
>
    | Pick<
        SessionListRenderableSession,
        'id' | 'createdAt' | 'updatedAt' | 'metadata' | 'metadataLayoutVersion'
    >) & Readonly<{ serverId?: string }> & Pick<Session, 'access' | 'accessLevel'>;

function readRecentSessionMetadata(session: RecentPathSessionSource) {
    return readSessionOwnerMetadataView({
        metadataLayoutVersion: 'metadataLayoutVersion' in session ? session.metadataLayoutVersion : undefined,
        metadata: session.metadata ?? null,
        ownerMetadataView: 'ownerMetadataView' in session ? session.ownerMetadataView : undefined,
    });
}

/**
 * The Machines this person started Sessions on, the newest Session's first, with or without a folder. A Session
 * somebody else started is not this person's use of its Machine.
 */
export function readRecentSessionMachineIds(sessions: ReadonlyArray<RecentPathSessionSource | string>): string[] {
    const startedAt = new Map<string, number>();
    for (const session of sessions) {
        if (typeof session === 'string' || !isSessionAccessOwner(session.access, session.accessLevel)) continue;
        const machineId = readRecentSessionMetadata(session)?.machineId;
        if (machineId) startedAt.set(machineId, Math.max(session.createdAt, startedAt.get(machineId) ?? 0));
    }
    return orderNewestFirst(startedAt);
}

/** The folder one Session ran in (its Machine and path), or null for a Happier-private folder or an unresolved one. */
export function readSessionFolder(session: RecentPathSessionSource, preferProvidedSessionMetadata?: boolean) {
    return resolveSessionFolder(session, readRecentSessionMetadata(session), preferProvidedSessionMetadata);
}

function resolveSessionFolder(
    session: Pick<RecentPathSessionSource, 'id' | 'serverId' | 'updatedAt' | 'createdAt'>,
    metadata: ReturnType<typeof readRecentSessionMetadata>,
    preferProvidedSessionMetadata?: boolean,
): Readonly<{ machineId: string; path: string; timestamp: number }> | null {
    // A private folder is never a recent folder (it is Happier's, not one the person chose).
    if (!metadata || readSessionDirectoryKind(metadata) === 'managed') return null;
    const reachableTarget = preferProvidedSessionMetadata ? null : readMachineTargetForSession(session.id);
    // One display resolution per session: reading the machine id and the path separately
    // resolved the same target, and re-read the same project, twice per session.
    const displayIdentity = reachableTarget
        ? null
        : readDisplayIdentityForSession({
            sessionId: preferProvidedSessionMetadata ? session.id : null,
            serverId: session.serverId,
            metadata,
            preferProvidedMetadata: preferProvidedSessionMetadata === true,
        });
    const machineId = reachableTarget?.machineId ?? displayIdentity?.machineId ?? '';
    const path = reachableTarget?.basePath ?? displayIdentity?.basePath ?? '';
    return machineId && path ? { machineId, path, timestamp: session.updatedAt || session.createdAt } : null;
}

/** Every folder these Sessions ran in, on any Machine, newest first and once each. */
export function listSessionFolders(sessions: readonly SessionListRenderableSession[], serverId: string):
    ReadonlyArray<Readonly<{ machineId: string; path: string; timestamp: number }>> {
    const newest = new Map<string, Readonly<{ machineId: string; path: string; timestamp: number }>>();
    for (const session of sessions) {
        if (session.metadataUnavailable || !isSessionContentReadable(readSessionContentAvailability(session))
            || !isSessionAccessOwner(session.access, session.accessLevel)) continue;
        const { id, updatedAt, createdAt } = session;
        const folder = resolveSessionFolder({ id, serverId, updatedAt, createdAt },
            readSessionListRenderableOwnerMetadataView(session), true);
        if (!folder) continue;
        const key = `${folder.machineId}\u0000${folder.path}`;
        const known = newest.get(key);
        if (!known || folder.timestamp > known.timestamp) newest.set(key, folder);
    }
    return [...newest.values()].sort((a, b) => b.timestamp - a.timestamp);
}

function collectRecentFolderTimes(
    sessions: ReadonlyArray<RecentPathSessionSource | string>,
    options?: Readonly<{ machineId: string; preferProvidedSessionMetadata?: boolean }>,
): Map<string, Map<string, number>> {
    const foldersByMachine = new Map<string, Map<string, number>>();
    for (const session of sessions) {
        if (typeof session === 'string') continue;
        const folder = readSessionFolder(session, options?.preferProvidedSessionMetadata);
        if (!folder || (options && folder.machineId !== options.machineId)) continue;

        let timestamps = foldersByMachine.get(folder.machineId);
        if (!timestamps) {
            timestamps = new Map();
            foldersByMachine.set(folder.machineId, timestamps);
        }
        const previous = timestamps.get(folder.path);
        if (previous === undefined || folder.timestamp > previous) timestamps.set(folder.path, folder.timestamp);
    }
    return foldersByMachine;
}

function orderNewestFirst(timestamps: Map<string, number>): string[] {
    return [...timestamps].sort((left, right) => right[1] - left[1]).map(([value]) => value);
}

/** Ordered folder choices per Machine. Timestamps are only relevant when they change the order. */
export function readRecentSessionFolderFacts(sessions: readonly RecentPathSessionSource[]): readonly (string | number)[] {
    const foldersByMachine = collectRecentFolderTimes(sessions);
    const facts: (string | number)[] = [];
    for (const [machineId, timestamps] of [...foldersByMachine].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) {
        const paths = orderNewestFirst(timestamps);
        facts.push(machineId, paths.length, ...paths);
    }
    return facts;
}

export function getRecentPathsForMachine(params: {
    machineId: string;
    recentMachinePaths: ReadonlyArray<Readonly<{ machineId: string; path: string }>>;
    sessions?: ReadonlyArray<RecentPathSessionSource | string> | null | undefined;
    /** Pre-projected recent paths for this exact Machine, newest first, from the Session recency owner. */
    sessionPaths?: ReadonlyArray<string> | null | undefined;
    /** The caller already projected exact-owner metadata; do not replace it through a bare-id store lookup. */
    preferProvidedSessionMetadata?: boolean;
}): string[] {
    const paths: string[] = [];
    const pathSet = new Set<string>();
    // Canonicalisation runs once per recent entry and once per session below; the store's id-keyed
    // record is the index those lookups need, so it is used directly instead of a flattened list.
    const machines = storage.getState().machines ?? {};

    // First, add paths from recentMachinePaths (most recent first by storage order)
    for (const entry of params.recentMachinePaths) {
        const canonical = resolveCanonicalMachineId(entry.machineId, machines);
        const entryMachineId = canonical?.machineId ?? entry.machineId;
        if (entryMachineId === params.machineId && !pathSet.has(entry.path)) {
            paths.push(entry.path);
            pathSet.add(entry.path);
        }
    }

    if (params.sessionPaths) {
        for (const path of params.sessionPaths) {
            if (!path || pathSet.has(path)) continue;
            pathSet.add(path);
            paths.push(path);
        }
        return paths;
    }

    if (params.sessions) {
        const timestamps = collectRecentFolderTimes(params.sessions, params).get(params.machineId);
        if (timestamps) {
            for (const path of orderNewestFirst(timestamps)) {
                if (!pathSet.has(path)) paths.push(path);
            }
        }
    }

    return paths;
}
