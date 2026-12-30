import { readProjectRepositoryIdentityV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { projectProjectListV1 } from '@happier-dev/protocol/workspaces';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { ScmRepositoryIdentificationFailureV1 } from '@happier-dev/protocol/scm/workingSnapshot';
import type { ProjectListKeywordListsV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';
import type { PublicActionInputById } from '@happier-dev/protocol/actions';
import type { ProjectsListOutputV1 } from '@happier-dev/protocol/projects/projectListProjectionV1';

import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { readCurrentProjectAccountRows, type ProjectAccountRowsSnapshot } from '@/sync/store/domains/projectAccountRows';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { isWorkspaceScopeReachableFromState } from '@/sync/domains/workspaces/workspaceReachability';

/**
 * The Account's persisted projects, each with the two facts its SCM working
 * snapshot already resolved.
 *
 * This is a PROJECTION of two incumbent owners and builds no index of its own.
 * The opened Project Account rows hold the reader's accepted checkouts,
 * preserving opaque reference ids and qualified `(serverId, machineId, rootPath)`;
 * the `projectKey`-keyed working snapshot already holds that project's resolved
 * `hostingProvider` and its worktrees. Reading both and pairing them is the
 * whole implementation.
 *
 * Nothing here probes. An unloaded snapshot can use already retained accepted
 * repository identity; an observed absence cannot revive that metadata.
 * Without either fact the project reports no `forge`. Opening a directory,
 * running `git remote`, or asking a machine for
 * a repository it has not already reported would turn a registry read into a
 * discovery crawl across every machine the reader owns.
 *
 * The placement page can filter by canonical repository identity. Callers
 * making automatic launch decisions still own placement and exactness.
 *
 * It also states whether what it returned is the WHOLE registry. A caller that
 * decides exactness — "exactly one reachable checkout, so launch there" —
 * cannot make that claim from a page, and a projection that silently stopped
 * short would let it: the row that proves the answer ambiguous is simply
 * missing. So `truncated` travels with the items and the caller refuses to be
 * exact when it is set.
 */

export type ProjectsListResult = ProjectsListOutputV1;
type ProjectsListItem = ProjectsListOutputV1['items'][number];


function worktreesOf(snapshot: ScmWorkingSnapshot | null): ProjectsListItem['worktrees'] {
    const worktrees = snapshot?.repo?.worktrees;
    // A failed worktree read also leaves an empty list: Git always names at least the main one.
    if (!worktrees?.length) return null;
    return worktrees.map((worktree) => ({
        path: worktree.path,
        branch: worktree.branch ?? null,
        isMain: worktree.isMain === true,
        isCurrent: worktree.isCurrent === true,
    }));
}

export async function listProjectsForActions(params: Readonly<PublicActionInputById['projects.list']>,
    openedRows?: ProjectAccountRowsSnapshot, keywordLists?: readonly ProjectListKeywordListsV1[]): Promise<ProjectsListResult> {
    return readProjects(params, openedRows, undefined, keywordLists);
}

/** Page only the machine-backed checkouts the New Session picker can present. */
export function listProjectPlacementPage(params: Readonly<{
    serverId: string;
    offset: number;
    limit: number;
    search: string;
    repository?: ScmHostingRepositoryIdentityV1;
    sourceWorkspaceId?: string;
}>, openedRows: ProjectAccountRowsSnapshot) {
    return readProjects({ serverId: params.serverId, includeUnlisted: true }, openedRows, params);
}

function readProjects(params: Parameters<typeof listProjectsForActions>[0], openedRows?: ProjectAccountRowsSnapshot,
    placementPage?: Parameters<typeof listProjectPlacementPage>[0], keywordLists?: readonly ProjectListKeywordListsV1[]): ProjectsListResult & { nextOffset?: number } {
    const state = storage.getState();
    const readSnapshot = typeof state.getWorkspaceScmSnapshot === 'function'
        ? state.getWorkspaceScmSnapshot.bind(state)
        : null;
    const activeServerId = String(getActiveServerSnapshot()?.serverId ?? '').trim();

    // Only an explicit request truncates. `Math.max(1, …)` keeps a caller that
    // asked for zero or a fraction from receiving an empty page labelled whole.
    const limit = typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.max(1, Math.floor(params.limit))
        : null;

    const items: ProjectsListItem[] = [];
    let identificationFailures: Map<string, ScmRepositoryIdentificationFailureV1> | undefined;
    const rows = openedRows ?? readCurrentProjectAccountRows(state);
    const home = params.serverId ?? rows?.scope.serverId ?? activeServerId;
    if (rows && resolveServerProfileScopeIdForIdentifier(rows.scope.serverId) !== resolveServerProfileScopeIdForIdentifier(home)) {
        throw Object.assign(new Error('Project Account Home mismatch'), { code: 'server_scope_mismatch' });
    }
    const projected = projectProjectListV1({ ...params, ...(limit === null ? {} : { limit }), serverId: home,
        listing: params.includeUnlisted === true ? 'all' : 'listed',
        workspaceRefs: rows?.workspaceRefs ?? [], organizations: rows?.organizations, keywordLists,
        coverage: rows?.status === 'ready' ? rows.coverage : 'unknown', normalizeServerId: resolveServerProfileScopeIdForIdentifier });
    const sourceWorkspaceId = placementPage?.sourceWorkspaceId;
    const sourceProjectKey = sourceWorkspaceId === undefined ? undefined
        : projected.items.find(item => item.projectKey.id === sourceWorkspaceId)?.project.projectKey;
    if (sourceWorkspaceId !== undefined && sourceProjectKey === undefined) {
        return { items, truncated: projected.truncated, coverage: projected.coverage };
    }
    const search = placementPage?.search.trim().toLowerCase();
    let remainingOffset = placementPage?.offset ?? 0;
    let scanned = 0;
    let nextOffset: number | undefined;
    for (const { ref, ...item } of projected.items) {
        if (placementPage) {
            if (item.machineId === undefined
                || (sourceProjectKey !== undefined && item.project.projectKey !== sourceProjectKey)
                || (search && !item.label?.toLowerCase().includes(search) && !item.rootPath.toLowerCase().includes(search))) continue;
            if (remainingOffset > 0) { remainingOffset--; continue; }
            // Count the backing rows, so even sparse repository matches read only one page.
            if (scanned === placementPage.limit) { nextOffset = placementPage.offset + scanned; break; }
            scanned++;
        }
        const scope = item.machineId === undefined
            ? null
            : { serverId: item.serverId, machineId: item.machineId, rootPath: item.rootPath };
        const snapshot = scope && readSnapshot ? readSnapshot(scope) : null;
        const forge = readProjectRepositoryIdentityV1({ checkout: ref, snapshot });
        if (placementPage?.repository !== undefined && !sameScmHostingRepositoryIdentity(placementPage.repository, forge)) continue;
        if (!placementPage && forge === null && snapshot?.repositoryIdentificationFailures) {
            for (const failure of snapshot.repositoryIdentificationFailures) {
                const { consumer } = failure.hostingSignIn.purpose;
                identificationFailures ??= new Map();
                identificationFailures.set(`${consumer.pluginId}/${consumer.localId}`, failure);
            }
        }
        items.push({
            ...item,
            reachable: scope ? isWorkspaceScopeReachableFromState(state, scope, activeServerId, rows?.scope ?? null) : null,
            ...(forge ? { forge } : {}),
            worktrees: worktreesOf(snapshot),
        });
    }
    return { items, truncated: projected.truncated, coverage: projected.coverage,
        ...(identificationFailures === undefined ? {} : { repositoryIdentificationFailures: [...identificationFailures.values()] }),
        ...(nextOffset === undefined ? {} : { nextOffset }) };
}
