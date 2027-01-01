import { randomUUID } from '@/platform/randomUUID';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver, resolveServerProfileScopeIdForIdentifier, type ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { isManagedWorkspaceRefV2, WorkspaceRefV1WriteSchema, type MachineWorkspaceRefV1, type WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { resolveWorkspaceRefV1, createWorkspaceRefResolverV1, enrichWorkspaceRefV1, resolveWorkspaceProjectKeyV1, projectWorkspaceRefV1, normalizeWorkspaceRootPathV1, workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveProjectAccountWorkspaceRefRemovalV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';

import type { WorkspaceScopeBase } from './workspaceScope';
import { normalizeWorkspaceScopeBase } from './workspaceScope';
import type { WorkspaceRefV1 } from './workspaceRefModel';

function normalizeOptionalLabel(raw: unknown): string | null {
    if (raw == null) return null;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function findWorkspaceRefByScope(
    workspaceRefs: ReadonlyArray<WorkspaceRefV1>,
    scope: WorkspaceScopeBase,
): WorkspaceRefV1 | null {
    const result = resolveWorkspaceRefByScope(workspaceRefs, scope);
    return result.kind === 'resolved' ? result.ref : null;
}

/** `findWorkspaceRefByScope` for many scopes over the same refs (a list of Sessions): one pass over the refs. */
export function createWorkspaceRefScopeFinder(
    workspaceRefs: ReadonlyArray<WorkspaceRefV1>,
): (scope: WorkspaceScopeBase) => WorkspaceRefV1 | null {
    const resolve = createWorkspaceRefResolverV1(workspaceRefs, workspaceRefResolutionContextV1());
    return (scope) => {
        const result = resolve(scope.workspace ?? scope);
        return result.kind === 'resolved' ? result.ref : null;
    };
}

export function workspaceRefResolutionContextV1(capturedScopeResolver?: ProfileScopeResolver) {
    // Capture only when normalization is demanded, then use the same profile
    // projection for every candidate in this operation. The next operation
    // captures afresh; this is never a retained routing/admission decision.
    let resolveServerId: ProfileScopeResolver | undefined = capturedScopeResolver;
    return {
        normalizeServerId: (id: string) => (resolveServerId ??= captureServerProfileScopeResolver())(id),
        normalizeRootPath: (path: string) => normalizeWorkspaceRootPathV1(path),
    };
}

/** Accepted Project anchors, not optional repository/Source enrichment, associate checkouts. */
export function sameWorkspaceProject(left: WorkspaceRefV1, right: WorkspaceRefV1): boolean {
    const a = projectWorkspaceRefV1(left);
    const b = projectWorkspaceRefV1(right);
    return resolveServerProfileScopeIdForIdentifier(a.serverId) === resolveServerProfileScopeIdForIdentifier(b.serverId)
        && a.projectKey === b.projectKey;
}

export function resolveWorkspaceRefByScope(workspaceRefs: readonly WorkspaceRefV1[], scope: WorkspaceScopeBase) {
    return resolveWorkspaceRefV1(workspaceRefs, scope.workspace ?? scope, workspaceRefResolutionContextV1());
}

/** Resolve accepted checkout authority; never manufacture a ref from a selected root. */
export function resolveProjectCheckoutWorkspaceRef(
    workspaceRefs: readonly WorkspaceRefV1[],
    projectRef: WorkspaceRefV1,
    rootPath: string,
): WorkspaceRefV1 | null {
    const selected = isManagedWorkspaceRefV2(projectRef)
        ? resolveWorkspaceRefByAddress(workspaceRefs, { ...workspaceAddressFromRefV2(projectRef), rootPath })
        : resolveWorkspaceRefByScope(workspaceRefs, { serverId: projectRef.serverId, machineId: projectRef.machineId, rootPath });
    return selected.kind === 'resolved' && sameWorkspaceProject(selected.ref, projectRef) ? selected.ref : null;
}

/** The person's checkouts of one Source on one Home: the Project checkouts that Source was opened into. */
export function selectSourceCheckoutWorkspaceRefs(
    workspaceRefs: readonly WorkspaceRefV1[],
    sourceId: string,
    serverId: string,
    target: 'machine',
): MachineWorkspaceRefV1[];
export function selectSourceCheckoutWorkspaceRefs(
    workspaceRefs: readonly WorkspaceRefV1[],
    sourceId: string,
    serverId: string,
    target?: 'machine',
): WorkspaceRefV1[];
export function selectSourceCheckoutWorkspaceRefs(
    workspaceRefs: readonly WorkspaceRefV1[],
    sourceId: string,
    serverId: string,
    target?: 'machine',
): WorkspaceRefV1[] {
    return workspaceRefs.filter((ref) => ref.source?.sourceId === sourceId
        && areServerProfileIdentifiersEquivalent(ref.serverId, serverId)
        && (target !== 'machine' || !isManagedWorkspaceRefV2(ref)));
}

/** The person's most recently opened checkout of a Source on its Home. */
export function selectMostRecentSourceCheckout(
    workspaceRefs: readonly WorkspaceRefV1[],
    sourceId: string,
    serverId: string,
    target: 'machine',
): MachineWorkspaceRefV1 | null;
export function selectMostRecentSourceCheckout(
    workspaceRefs: readonly WorkspaceRefV1[],
    sourceId: string,
    serverId: string,
    target?: 'machine',
): WorkspaceRefV1 | null;
export function selectMostRecentSourceCheckout(
    workspaceRefs: readonly WorkspaceRefV1[],
    sourceId: string,
    serverId: string,
    target?: 'machine',
): WorkspaceRefV1 | null {
    return selectSourceCheckoutWorkspaceRefs(workspaceRefs, sourceId, serverId, target).reduce<WorkspaceRefV1 | null>(
        (latest, ref) => latest === null || (ref.lastOpenedAtMs ?? 0) > (latest.lastOpenedAtMs ?? 0) ? ref : latest,
        null,
    );
}

/** Choose the newest online checkout, falling back through unknown and offline presence. */
export function selectReachableSourceCheckout<Ref extends WorkspaceRefV1>(
    refs: readonly Ref[],
    readOnline: (ref: Ref, index: number) => boolean | null,
): Readonly<{ ref: Ref; online: boolean | null }> | null {
    const rank = (online: boolean | null) => online === true ? 2 : online === null ? 1 : 0;
    let best: { ref: Ref; online: boolean | null } | null = null;
    for (const [index, ref] of refs.entries()) {
        const online = readOnline(ref, index);
        if (!best || rank(online) > rank(best.online)
            || (online === best.online && (ref.lastOpenedAtMs ?? 0) > (best.ref.lastOpenedAtMs ?? 0))) {
            best = { ref, online };
        }
    }
    return best;
}

export function resolveWorkspaceRefById(workspaceRefs: readonly WorkspaceRefV1[], id: string, serverId?: string) {
    return resolveWorkspaceRefV1(workspaceRefs, { id, ...(serverId !== undefined ? { serverId } : {}) }, workspaceRefResolutionContextV1());
}

export function resolveWorkspaceRefProjectKeyById(workspaceRefs: readonly WorkspaceRefV1[], id: string, serverId?: string): string | null {
    const result = resolveWorkspaceRefById(workspaceRefs, id, serverId);
    return result.kind === 'resolved' ? projectWorkspaceRefV1(result.ref).projectKey : null;
}

export function resolveWorkspaceRefByAddress(workspaceRefs: readonly WorkspaceRefV1[], address: WorkspaceAddressV2) {
    return resolveWorkspaceRefV1(workspaceRefs, address, workspaceRefResolutionContextV1());
}

export function upsertWorkspaceRefByScope(
    workspaceRefs: ReadonlyArray<WorkspaceRefV1>,
    input: Readonly<{
        scope: WorkspaceScopeBase;
        nowMs: number;
        patch: Partial<Pick<WorkspaceRefV1, 'label' | 'lastOpenedAtMs' | 'repositoryIdentity' | 'source'>>;
    }>,
): WorkspaceRefV1[] {
    const normalized = normalizeWorkspaceScopeBase(input.scope);
    if (!normalized) return [...workspaceRefs];

    const resolution = resolveWorkspaceRefByScope(workspaceRefs, normalized);
    if (resolution.kind === 'ambiguous') throw Object.assign(new Error('Workspace scope is ambiguous'), { code: 'workspace_ref_ambiguous' });
    const existing = resolution.kind === 'resolved' ? resolution.ref : null;

    // Remembering an open does not enrich or normalize an accepted structural row.
    if (existing && input.patch.label === undefined && input.patch.repositoryIdentity === undefined && input.patch.source === undefined) {
        const next = input.patch.lastOpenedAtMs === undefined ? existing : { ...existing, lastOpenedAtMs: input.patch.lastOpenedAtMs };
        return workspaceRefs.map(ref => ref === existing ? next : ref);
    }

    const base = existing ?? {
        id: randomUUID(),
        serverId: normalized.serverId,
        machineId: normalized.machineId,
        rootPath: normalized.rootPath,
        label: null,
        createdAtMs: Math.floor(input.nowMs),
        lastOpenedAtMs: null,
    };

    const facts = {
        ...(input.patch.repositoryIdentity ? { repositoryIdentity: input.patch.repositoryIdentity } : {}),
        ...(input.patch.source ? { source: input.patch.source } : {}),
    };
    // An existing checkout that first learns its repository joins that repository's Project (the enrichment owner decides).
    const enriched = enrichWorkspaceRefV1(base, facts, workspaceRefs, workspaceRefResolutionContextV1());
    const next = WorkspaceRefV1WriteSchema.parse({
        ...enriched,
        projectKey: existing ? enriched.projectKey : resolveWorkspaceProjectKeyV1(workspaceRefs, { ...base, ...facts }, workspaceRefResolutionContextV1()),
        label: input.patch.label !== undefined ? normalizeOptionalLabel(input.patch.label) : base.label ?? null,
        lastOpenedAtMs: input.patch.lastOpenedAtMs !== undefined ? input.patch.lastOpenedAtMs : base.lastOpenedAtMs ?? null,
    });

    return existing ? workspaceRefs.map(ref => ref === existing ? next : ref) : [...workspaceRefs, next];
}

export type WorkspaceRefRelationshipReference = Readonly<{
    relationshipId: string;
    alphaWorkspaceRefId: string;
    betaWorkspaceRefId: string;
}>;

export type WorkspaceRefRemoval =
    | Readonly<{ ok: true; workspaceRefs: WorkspaceRefV1[] }>
    | Readonly<{ ok: false; code: 'workspace_ref_ambiguous' | 'workspace_ref_invalid' }>
    | Readonly<{ ok: false; code: 'workspace_ref_in_use'; relationshipIds: readonly string[] }>;

export type WorkspaceRefAccountRemovalResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; code: 'workspace_ref_ambiguous' | 'workspace_ref_invalid' }>
    | Readonly<{ ok: false; code: 'workspace_ref_in_use'; relationshipIds: readonly string[] }>
    | Readonly<{ ok: false; code: 'workspace_settings_unreadable' }>;

export type WorkspaceRefAccountMutation =
    | Readonly<{
        kind: 'upsert';
        scope: WorkspaceScopeBase;
        nowMs: number;
        patch: Partial<Pick<WorkspaceRefV1, 'label' | 'lastOpenedAtMs' | 'repositoryIdentity' | 'source'>>;
    }>
    | Readonly<{
        kind: 'set_label';
        serverId: string;
        workspaceRefId: string;
        label: string | null;
    }>
    | Readonly<{
        kind: 'set_pinned';
        serverId: string;
        workspaceRefId: string;
        pinned: boolean;
    }>
    | Readonly<{
        kind: 'migrate_label';
        scope: WorkspaceScopeBase;
        nowMs: number;
        legacyKey: string;
        label: string;
    }>
    | Readonly<{
        kind: 'remove';
        serverId: string;
        workspaceRefId: string;
    }>;

export type WorkspaceRefAccountMutationResult = WorkspaceRefAccountRemovalResult
    | Readonly<{ ok: true; workspaceRefId: string }>
    | Readonly<{ ok: true; workspaceRefId?: string; migrated: false }>
    | Readonly<{ ok: true; workspaceRefId: string; migrated: true }>
    | Readonly<{ ok: false; code: 'workspace_ref_not_found' }>;

/**
 * A Project may own its own reference and label, but a workspace-sync
 * relationship resolves both of its endpoints through persisted `WorkspaceRef`
 * ids. Removing a referenced ref would leave the relationship pointing at an
 * endpoint the daemon can no longer resolve, so removal fails closed here and
 * the caller must stop syncing through the daemon relationship owner first.
 * A paused relationship still holds its endpoints and still blocks removal.
 */
export function resolveWorkspaceRefRemoval(
    workspaceRefs: ReadonlyArray<WorkspaceRefV1>,
    input: Readonly<{
        serverId: string;
        workspaceRefId: string;
        relationships: ReadonlyArray<WorkspaceRefRelationshipReference>;
    }>,
): WorkspaceRefRemoval {
    try {
        return { ok: true, workspaceRefs: [...resolveProjectAccountWorkspaceRefRemovalV1(
            { workspaceRefs, relationships: input.relationships }, input, workspaceRefResolutionContextV1(),
        )] };
    } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error) {
            if (error.code === 'workspace_ref_ambiguous' || error.code === 'workspace_ref_invalid') return { ok: false, code: error.code };
            if (error.code === 'workspace_ref_in_use' && 'relationshipIds' in error && Array.isArray(error.relationshipIds)) {
                return { ok: false, code: 'workspace_ref_in_use', relationshipIds: error.relationshipIds.filter((id: unknown): id is string => typeof id === 'string') };
            }
        }
        throw error;
    }
}
