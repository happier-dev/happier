import { createWorkspaceRefResolverV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { deriveWorkspaceSyncTopology, resolveWorkspaceSyncHandoffRoute, resolveWorkspaceSyncRelationshipTransferDirection } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import { WorkspaceSyncRelationshipV1Schema, type WorkspaceSyncRelationshipV1, type WorkspaceSyncStatusV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

import {
    normalizeWorkspaceScopeBase,
    type WorkspaceScopeBase,
} from '@/sync/domains/workspaces/workspaceScope';
import { getPathRemainderWithinBase } from '@happier-dev/protocol/sessions/control/handoff/workspaceTransferSourcePathSafety';
import { leafFolderName } from '@/utils/path/pathUtils';
import { shortenPathsToDistinctEndings } from '@/utils/worktree/workspaceHandles';
import { resolveWorkspaceRefById, workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';

export type WorkspaceSyncRelationshipModel = Readonly<{
    all: readonly WorkspaceSyncRelationshipV1[];
    enabled: readonly WorkspaceSyncRelationshipV1[];
    byId: ReadonlyMap<string, WorkspaceSyncRelationshipV1>;
    invalidCount: number;
}>;

export type WorkspaceSyncRelationshipEndpoint = Readonly<{
    workspaceRefId: string;
    workspaceRef: WorkspaceRefV1 | null;
    label: string;
    name: string;
    machineName: string | null;
}>;

export type WorkspaceSyncRelationshipSummary = Readonly<{
    serverId?: string;
    relationshipId: string;
    relationship: WorkspaceSyncRelationshipV1;
    alpha: WorkspaceSyncRelationshipEndpoint;
    beta: WorkspaceSyncRelationshipEndpoint;
    status: WorkspaceSyncStatusV1 | null;
}>;

export type WorkspaceSyncLinkedHandoffChoice = Readonly<{
    sourceWorkspaceRefId: string;
    targetWorkspaceRefId: string;
    hubMachineName: string;
    routeLabel: string;
    relationshipIds: readonly string[];
}>;

const EMPTY_RELATIONSHIPS: readonly unknown[] = [];

function workspaceRefsForSummaries(summaries: readonly WorkspaceSyncRelationshipSummary[]): WorkspaceRefV1[] {
    // Repeated observations reuse the resolved ref; different candidates must never be collapsed by id.
    return [...new Set(summaries.flatMap(summary => [summary.alpha.workspaceRef, summary.beta.workspaceRef])
        .filter((ref): ref is WorkspaceRefV1 => ref !== null))];
}

function containingHomeForSummaries(summaries: readonly WorkspaceSyncRelationshipSummary[]): string | undefined {
    const serverId = summaries[0]?.serverId;
    return serverId && summaries.every(summary => summary.serverId === serverId) ? serverId : undefined;
}

/**
 * Single fail-closed projection for persisted relationship definitions.
 * Runtime status remains daemon-owned and must not be inferred here.
 */
export function projectWorkspaceSyncRelationships(raw: unknown): WorkspaceSyncRelationshipModel {
    const entries = Array.isArray(raw) ? raw : EMPTY_RELATIONSHIPS;
    const byId = new Map<string, WorkspaceSyncRelationshipV1>();
    const all: WorkspaceSyncRelationshipV1[] = [];
    let invalidCount = 0;

    for (const entry of entries) {
        const parsed = createStoredReadSchema(WorkspaceSyncRelationshipV1Schema).safeParse(entry);
        if (!parsed.success) {
            invalidCount += 1;
            continue;
        }
        all.push(parsed.data);
        byId.set(parsed.data.relationshipId, parsed.data);
    }

    return {
        all,
        enabled: all.filter((relationship) => relationship.enabled),
        byId,
        invalidCount,
    };
}

export function endpointFor(
    workspaceRefId: string,
    workspaceRefs: readonly WorkspaceRefV1[],
    machineNamesById: Readonly<Record<string, string>>,
    serverId?: string,
): WorkspaceSyncRelationshipEndpoint {
    const resolution = resolveWorkspaceRefById(workspaceRefs, workspaceRefId, serverId);
    const workspaceRef = resolution.kind === 'resolved' ? resolution.ref : null;
    return describeWorkspaceSyncEndpointWithMachineNames(workspaceRefId, workspaceRef, machineNamesById);
}

function describeWorkspaceSyncEndpointWithMachineNames(
    workspaceRefId: string,
    workspaceRef: WorkspaceRefV1 | null,
    machineNamesById: Readonly<Record<string, string>> | undefined,
): WorkspaceSyncRelationshipEndpoint {
    const machineId = workspaceRef?.machineId;
    return describeWorkspaceSyncEndpoint(workspaceRefId, workspaceRef, machineId ? machineNamesById?.[machineId] : null);
}

export function describeWorkspaceSyncEndpoint(
    workspaceRefId: string,
    workspaceRef: WorkspaceRefV1 | null,
    machineName: string | null | undefined,
): WorkspaceSyncRelationshipEndpoint {
    return {
        workspaceRefId,
        workspaceRef,
        label: workspaceRef?.label?.trim() || workspaceRef?.rootPath || workspaceRefId,
        name: workspaceRef?.label?.trim() || leafFolderName(workspaceRef?.rootPath) || workspaceRefId,
        machineName: machineName?.trim() || null,
    };
}

/**
 * Names folders by the end of their path when their names collide. Path comparisons also use
 * path endings for unlabeled folders, even when their leaf names already differ.
 */
export function nameWorkspaceSyncFoldersApart(
    endpoints: readonly WorkspaceSyncRelationshipEndpoint[],
    style: 'short' | 'path' = 'path',
): ReadonlyMap<string, string> {
    const folders = endpoints.map(({ workspaceRefId, workspaceRef, label }) => {
        const ownLabel = workspaceRef?.label?.trim();
        const name = ownLabel || leafFolderName(workspaceRef?.rootPath) || workspaceRefId;
        return { workspaceRefId, path: workspaceRef?.rootPath.trim(), label, ownLabel, name };
    });
    const endings = shortenPathsToDistinctEndings(folders.flatMap(({ path }) => path ? [path] : []));
    return new Map(folders.map(({ workspaceRefId, path, label, ownLabel, name }) => {
        const fallback = style === 'short' ? name : ownLabel || label;
        const shared = path && folders.some(folder => folder.path !== path && folder.name === name);
        const distinct = path && (shared || (style === 'path' && !ownLabel)) ? endings.get(path) : undefined;
        return [workspaceRefId, distinct ?? fallback];
    }));
}

export function nameWorkspaceSyncRelationshipEndpoints(
    alpha: WorkspaceSyncRelationshipEndpoint,
    beta: WorkspaceSyncRelationshipEndpoint,
): Pick<WorkspaceSyncRelationshipSummary, 'alpha' | 'beta'> {
    if (alpha.name !== beta.name) return { alpha, beta };
    const names = nameWorkspaceSyncFoldersApart([alpha, beta], 'short');
    const named = (endpoint: WorkspaceSyncRelationshipEndpoint): WorkspaceSyncRelationshipEndpoint => ({
        ...endpoint,
        name: names.get(endpoint.workspaceRefId) ?? endpoint.name,
        label: alpha.label === beta.label ? endpoint.workspaceRef?.rootPath ?? endpoint.label : endpoint.label,
    });
    return { alpha: named(alpha), beta: named(beta) };
}

const EMPTY_ENDPOINT_REFS: ReadonlyMap<string, WorkspaceRefV1 | null> = new Map();

/** Resolve each watched endpoint once, keeping missing and ambiguous refs unavailable. */
export function resolveWorkspaceSyncEndpointRefs(
    relationships: WorkspaceSyncRelationshipModel,
    workspaceRefs: readonly WorkspaceRefV1[],
    serverId?: string,
): ReadonlyMap<string, WorkspaceRefV1 | null> {
    if (relationships.all.length === 0) return EMPTY_ENDPOINT_REFS;
    const resolve = createWorkspaceRefResolverV1(workspaceRefs, workspaceRefResolutionContextV1());
    const endpointIds = new Set(relationships.all.flatMap(relationship => [
        relationship.alphaWorkspaceRefId, relationship.betaWorkspaceRefId,
    ]));
    const endpoints = new Map<string, WorkspaceRefV1 | null>();
    for (const id of endpointIds) {
        const endpoint = resolve({ id, ...(serverId !== undefined ? { serverId } : {}) });
        endpoints.set(id, endpoint.kind === 'resolved' ? endpoint.ref : null);
    }
    return endpoints;
}

/**
 * Canonical UI projection for endpoint identity and daemon-owned status. Repeated
 * status observations are collapsed by relationship instead of becoming rows.
 */
export function projectWorkspaceSyncRelationshipSummaries(input: Readonly<{
    relationships: WorkspaceSyncRelationshipModel;
    endpointRefs: ReadonlyMap<string, WorkspaceRefV1 | null>;
    statuses: readonly WorkspaceSyncStatusV1[];
    machineNamesById?: Readonly<Record<string, string>>;
    serverId?: string;
}>): readonly WorkspaceSyncRelationshipSummary[] {
    const statusesByRelationshipId = new Map(
        input.statuses.map((status) => [status.relationshipId, status]),
    );

    const describeEndpoint = (id: string) => {
        const ref = input.endpointRefs.get(id) ?? null;
        return describeWorkspaceSyncEndpointWithMachineNames(id, ref, input.machineNamesById);
    };
    return input.relationships.all.map((relationship) => ({
        ...(input.serverId ? { serverId: input.serverId } : {}),
        relationshipId: relationship.relationshipId,
        relationship,
        ...nameWorkspaceSyncRelationshipEndpoints(
            describeEndpoint(relationship.alphaWorkspaceRefId),
            describeEndpoint(relationship.betaWorkspaceRefId),
        ),
        status: statusesByRelationshipId.get(relationship.relationshipId) ?? null,
    }));
}

function endpointMatchesScope(
    endpoint: WorkspaceSyncRelationshipEndpoint,
    scope: WorkspaceScopeBase,
    endpointRole: 'source' | 'target',
): boolean {
    const endpointScope = endpoint.workspaceRef
        ? normalizeWorkspaceScopeBase(endpoint.workspaceRef)
        : null;
    return endpointScope !== null
        && endpointScope.serverId === scope.serverId
        && endpointScope.machineId === scope.machineId
        && (
            endpointRole === 'source'
                ? getPathRemainderWithinBase(scope.rootPath, endpointScope.rootPath) !== null
                : endpointScope.rootPath === scope.rootPath
        );
}

/** Describes explicit link choices for the selected folder. The Protocol
 * handoff resolver validates the route when a choice is selected. */
export function selectWorkspaceSyncRelationshipSummariesForHandoff(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
    scopes: Readonly<{ source: WorkspaceScopeBase; target: WorkspaceScopeBase }>,
): readonly WorkspaceSyncRelationshipSummary[] {
    const source = normalizeWorkspaceScopeBase(scopes.source);
    const target = normalizeWorkspaceScopeBase(scopes.target);
    if (!source || !target) return [];

    return summaries.filter((summary) => {
        if (!summary.relationship.enabled) return false;
        if (!summary.alpha.workspaceRef || !summary.beta.workspaceRef) return false;
        const forward = endpointMatchesScope(summary.alpha, source, 'source')
            && endpointMatchesScope(summary.beta, target, 'target');
        if (forward) return true;

        return endpointMatchesScope(summary.beta, source, 'source')
            && endpointMatchesScope(summary.alpha, target, 'target')
            && resolveWorkspaceSyncRelationshipTransferDirection({
                relationship: summary.relationship,
                sourceWorkspaceRefId: summary.beta.workspaceRefId,
                targetWorkspaceRefId: summary.alpha.workspaceRefId,
            }) !== null;
    });
}

/**
 * The chosen folder is the first folder of a one-way link whose second folder is the Session's: that link brings files
 * from there to here, so a move with files would work against it.
 */
export function isWorkspaceSyncHandoffAgainstOneWayLink(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
    scopes: Readonly<{ source: WorkspaceScopeBase; target: WorkspaceScopeBase }>,
): boolean {
    const oneWay = summaries.filter((summary) => summary.relationship.mode !== 'keep_both_in_sync');
    // Seen from the chosen folder it is an ordinary link; the Session may work below its folder in every selection.
    const source = normalizeWorkspaceScopeBase(scopes.source);
    const target = normalizeWorkspaceScopeBase(scopes.target);
    return source !== null && target !== null && oneWay.some((summary) => summary.relationship.enabled
        && endpointMatchesScope(summary.alpha, target, 'target')
        && endpointMatchesScope(summary.beta, source, 'source'));
}

export function resolveWorkspaceSyncHandoffChoice(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
    input: Pick<Parameters<typeof resolveWorkspaceSyncHandoffRoute>[0],
        'serverId' | 'sourceMachineId' | 'sourceSessionPath' | 'targetMachineId' | 'targetRootPath' | 'relationshipId'
    >,
    workspaceRefs: readonly WorkspaceRefV1[] = workspaceRefsForSummaries(summaries),
) {
    if (summaries.length === 0) return null;
    const result = resolveWorkspaceSyncHandoffRoute({
        ...input,
        context: workspaceRefResolutionContextV1(),
        workspaceRefs,
        relationships: summaries.map(summary => summary.relationship),
    });
    return result.ok ? result : null;
}

type WorkspaceSyncHandoffChoice = NonNullable<ReturnType<typeof resolveWorkspaceSyncHandoffChoice>>;

export function projectWorkspaceSyncLinkedHandoffChoice(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
    choice: WorkspaceSyncHandoffChoice | null,
): WorkspaceSyncLinkedHandoffChoice | null {
    if (choice?.route.kind !== 'via_hub') return null;
    const { source, target, route } = choice;
    const endpoints = summaries.flatMap(summary => [summary.alpha, summary.beta]);
    const endpoint = (id: string) => endpoints.find(entry => entry.workspaceRef?.id === id);
    const hub = endpoint(route.hubWorkspaceRefId);
    return {
        sourceWorkspaceRefId: source.id,
        targetWorkspaceRefId: target.id,
        hubMachineName: hub?.machineName ?? hub?.label ?? route.controllerMachineId,
        routeLabel: [endpoint(source.id)?.label ?? source.rootPath, hub?.label ?? route.hubWorkspaceRefId,
            endpoint(target.id)?.label ?? target.rootPath].join(' → '),
        relationshipIds: route.relationships.map(({ relationshipId }) => relationshipId),
    };
}

export type WorkspaceSyncSetAttention = Readonly<{
    conflictedLinkCount: number;
    unknownLinkCount: number;
}>;

const EMPTY_SET_ATTENTION: WorkspaceSyncSetAttention = Object.freeze({ conflictedLinkCount: 0, unknownLinkCount: 0 });

function projectWorkspaceSyncLinkAttention(summary: WorkspaceSyncRelationshipSummary): WorkspaceSyncSetAttention {
    if (!summary.relationship.enabled) return EMPTY_SET_ATTENTION;
    const status = summary.status;
    return {
        conflictedLinkCount: status && (status.conflictCount > 0 || status.state === 'conflicted') ? 1 : 0,
        unknownLinkCount: !status || status.state === 'controller_unavailable'
            || status.state === 'disconnected' || status.state === 'error' || status.state === 'stopped'
            || status.endpointStates.alpha === null || status.endpointStates.beta === null ? 1 : 0,
    };
}

/** One Protocol topology projection feeds all closed-row attention badges. */
export function projectWorkspaceSyncSetAttentionByWorkspaceRefId(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
): ReadonlyMap<string, WorkspaceSyncSetAttention> {
    const summariesById = new Map(summaries.map((summary) => [summary.relationshipId, summary] as const));
    const topology = deriveWorkspaceSyncTopology({
        context: workspaceRefResolutionContextV1(),
        workspaceRefs: workspaceRefsForSummaries(summaries),
        serverId: containingHomeForSummaries(summaries),
        relationships: summaries.map((summary) => summary.relationship),
    });
    const result = new Map<string, WorkspaceSyncSetAttention>();
    for (const set of topology.sets) {
        let conflictedLinkCount = 0;
        let unknownLinkCount = 0;
        for (const relationship of set.relationships) {
            const summary = summariesById.get(relationship.relationshipId);
            if (!summary) continue;
            const attention = projectWorkspaceSyncLinkAttention(summary);
            conflictedLinkCount += attention.conflictedLinkCount;
            unknownLinkCount += attention.unknownLinkCount;
        }
        const attention = { conflictedLinkCount, unknownLinkCount };
        for (const relationship of set.relationships) {
            result.set(relationship.alphaWorkspaceRefId, attention);
            result.set(relationship.betaWorkspaceRefId, attention);
        }
    }
    return result;
}

/** The Protocol topology owner decides which saved links share this WorkspaceRef. */
export function resolveWorkspaceSyncSetSummaries(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
    workspaceRefId: string,
): readonly WorkspaceSyncRelationshipSummary[] {
    const topology = deriveWorkspaceSyncTopology({
        context: workspaceRefResolutionContextV1(),
        workspaceRefs: workspaceRefsForSummaries(summaries),
        serverId: containingHomeForSummaries(summaries),
        relationships: summaries.map((summary) => summary.relationship),
    });
    const set = topology.sets.find((candidate) => candidate.hubWorkspaceRefId === workspaceRefId
        || candidate.relationships.some((relationship) => relationship.alphaWorkspaceRefId === workspaceRefId
            || relationship.betaWorkspaceRefId === workspaceRefId));
    if (!set) return [];
    const relationshipIds = new Set(set.relationships.map((relationship) => relationship.relationshipId));
    return summaries.filter((summary) => relationshipIds.has(summary.relationshipId));
}

/** Select the source shown by Add machine from the current link set. */
export function selectWorkspaceSyncAddMachineHub(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
    workspaceRefId: string,
): WorkspaceRefV1 | null {
    const refs = workspaceRefsForSummaries(summaries);
    const serverId = containingHomeForSummaries(summaries);
    const set = deriveWorkspaceSyncTopology({
        context: workspaceRefResolutionContextV1(),
        workspaceRefs: refs,
        serverId,
        relationships: summaries.map((summary) => summary.relationship),
    }).sets.find((candidate) => candidate.relationships.some((relationship) => (
        relationship.alphaWorkspaceRefId === workspaceRefId || relationship.betaWorkspaceRefId === workspaceRefId
    )));
    if (!set) return null;
    const resolution = resolveWorkspaceRefById(refs, set.hubWorkspaceRefId, serverId);
    return resolution.kind === 'resolved' ? resolution.ref : null;
}

export function resolveWorkspaceSyncSetAttention(
    summaries: readonly WorkspaceSyncRelationshipSummary[],
    workspaceRefId: string,
): WorkspaceSyncSetAttention {
    return projectWorkspaceSyncSetAttentionByWorkspaceRefId(summaries).get(workspaceRefId) ?? EMPTY_SET_ATTENTION;
}
