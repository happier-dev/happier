import path from 'node:path';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import type { MachineWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { listSessionMarkers, readKeptScopedSession } from '@/daemon/sessionRegistry';
import type { StoredCredentials } from '@/persistence';
import type { LocalServiceRunTargetDiscoveryOptions } from '../launch/runTargets';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';

import type { LocalServiceWorkspaceFact } from './provenance';

export type LocalServiceAcceptedWorkspaceReadDiagnostic = Readonly<{
    code: 'local_services_accepted_workspaces_unavailable';
    severity: 'warning';
    message: string;
}>;

export type LocalServiceWorkspaceFactsSnapshot = Readonly<{
    facts: readonly LocalServiceWorkspaceFact[];
    acceptedWorkspaceRefs: readonly MachineWorkspaceRefV1[];
    diagnostics: readonly LocalServiceAcceptedWorkspaceReadDiagnostic[];
}>;

export type LocalServiceWorkspaceSessionMarker = Readonly<{
    happySessionId?: string;
    cwd?: unknown;
    metadata?: unknown;
    respawn?: unknown;
}>;

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value as Readonly<Record<string, unknown>>
        : null;
}

function readTrimmedString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizeWorkspacePath(value: unknown): string | null {
    const raw = readTrimmedString(value);
    if (!raw || !path.isAbsolute(raw)) return null;
    const normalized = path.normalize(raw);
    const root = path.parse(normalized).root;
    return normalized.length > root.length
        ? normalized.replace(/[\\/]+$/u, '')
        : normalized;
}

function readMarkerWorkspacePathCandidates(
    marker: LocalServiceWorkspaceSessionMarker,
    currentMachineId?: string,
): readonly string[] {
    const metadata = readRecord(marker.metadata);
    const respawn = readRecord(marker.respawn);
    return [
        readTrimmedString(marker.cwd),
        readTrimmedString(metadata?.path),
        readTrimmedString(respawn?.directory),
    ]
        .filter((candidate) => candidate.length > 0)
        .map((candidate) => metadata && currentMachineId
            ? resolveSessionWorkspaceRootForMachine({
                metadata,
                machineId: currentMachineId,
                candidatePath: candidate,
            }).machinePath
            : candidate);
}

export function mergeLocalServiceWorkspaceFacts(
    ...sources: readonly (readonly LocalServiceWorkspaceFact[])[]
): readonly LocalServiceWorkspaceFact[] {
    const byPath = new Map<string, LocalServiceWorkspaceFact>();
    for (const source of sources) {
        for (const fact of source) {
            const normalized = normalizeWorkspacePath(fact.path);
            if (!normalized || byPath.has(normalized)) continue;
            byPath.set(normalized, {
                ...(fact.id ? { id: fact.id } : {}),
                path: normalized,
            });
        }
    }
    return Object.freeze([...byPath.values()].sort((left, right) => left.path.localeCompare(right.path)));
}

export function resolveLocalServiceWorkspaceFactsFromSessionMarkers(
    markers: readonly LocalServiceWorkspaceSessionMarker[],
    currentMachineId?: string,
): readonly LocalServiceWorkspaceFact[] {
    const facts: LocalServiceWorkspaceFact[] = [];
    for (const marker of markers) {
        for (const candidate of readMarkerWorkspacePathCandidates(marker, currentMachineId)) {
            const normalized = normalizeWorkspacePath(candidate);
            if (!normalized) continue;
            facts.push({ path: normalized });
        }
    }
    return mergeLocalServiceWorkspaceFacts(facts);
}

/** One Account-row read supplies both scan roots and declaration provenance; the rows the Account feed keeps current here need none. */
export async function readLocalServiceWorkspaceFacts(input: Readonly<{
    credentials: StoredCredentials;
    serverId: string;
    serverBaseUrl: string;
    machineId: string;
    markers: readonly LocalServiceWorkspaceSessionMarker[];
    signal?: AbortSignal;
    /** A requester's own Session read qualifies declarations by that requester's Account rows. */
    account?: LocalServiceRunTargetDiscoveryOptions['projectDefinitionAccount'];
}>): Promise<LocalServiceWorkspaceFactsSnapshot> {
    input.signal?.throwIfAborted();
    let acceptedWorkspaceRefs: readonly MachineWorkspaceRefV1[] = [];
    const diagnostics: LocalServiceAcceptedWorkspaceReadDiagnostic[] = [];
    try {
        const { readInstalledProjectAccountRowsSnapshot, readProjectAccountRows } = await import('@/workspaces/projectAccountRows');
        const selectedHomeServerId = await resolveServerProfileHomeIdentityId(input.serverId) ?? input.serverId;
        input.signal?.throwIfAborted();
        const read = { ...(input.account?.account ?? { credentials: input.credentials }), serverId: input.serverId,
            ...(input.signal ? { signal: input.signal } : {}) };
        const snapshot = await runWithServerHttpBaseUrl(input.account?.serverHttpBaseUrl ?? input.serverBaseUrl, async () =>
            await readInstalledProjectAccountRowsSnapshot(read)
                ?? await readProjectAccountRows({ ...read, selection: { kinds: ['workspace-ref'], serverId: selectedHomeServerId } }));
        input.signal?.throwIfAborted();
        const homeServerId = await resolveServerProfileHomeIdentityId(input.serverId) ?? input.serverId;
        input.signal?.throwIfAborted();
        acceptedWorkspaceRefs = snapshot.workspaceRefs.filter((ref): ref is MachineWorkspaceRefV1 => (
            ref.serverId === homeServerId && ref.machineId === input.machineId
        ));
    } catch (error) {
        input.signal?.throwIfAborted();
        diagnostics.push({
            code: 'local_services_accepted_workspaces_unavailable',
            severity: 'warning',
            message: readTrimmedString(readRecord(error)?.code) || 'project_account_rows_unavailable',
        });
    }
    return {
        facts: mergeLocalServiceWorkspaceFacts(
            acceptedWorkspaceRefs.map(ref => ({ id: ref.id, path: ref.rootPath })),
            resolveLocalServiceWorkspaceFactsFromSessionMarkers(input.markers, input.machineId),
        ),
        acceptedWorkspaceRefs,
        diagnostics,
    };
}

/**
 * Resolve the normalized workspace path(s) a given session id is anchored to, from
 * session markers. Used by the launcher feed to turn a per-request `sessionId` into a
 * workspace-PATH scope (D1): every service in that path is kept, regardless of which
 * session started it. Returns an empty array when the session has no resolvable marker.
 */
export function resolveSessionWorkspacePathsFromSessionMarkers(
    markers: readonly LocalServiceWorkspaceSessionMarker[],
    sessionId: string,
    currentMachineId?: string,
): readonly string[] {
    const target = readTrimmedString(sessionId);
    if (!target) return [];
    const paths = new Set<string>();
    for (const marker of markers) {
        if (readTrimmedString(marker.happySessionId) !== target) continue;
        for (const candidate of readMarkerWorkspacePathCandidates(marker, currentMachineId)) {
            const normalized = normalizeWorkspacePath(candidate);
            if (normalized) {
                paths.add(normalized);
            }
        }
    }
    return Object.freeze([...paths]);
}

/** The folder(s) this Machine recorded for a Session it runs, or for another person's Session that it keeps after its process ended. */
export async function readSessionWorkspacePaths(sessionId: string, machineId: string): Promise<readonly string[]> {
    const running = resolveSessionWorkspacePathsFromSessionMarkers(await listSessionMarkers(), sessionId, machineId);
    if (running.length > 0) return running;
    const kept = await readKeptScopedSession(sessionId);
    return kept ? resolveSessionWorkspacePathsFromSessionMarkers([{ happySessionId: sessionId, respawn: kept.respawn }], sessionId, machineId) : [];
}
