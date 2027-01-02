import { TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1, mergeTeamCredentialCatalogResourcesV1, type TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';
import type { PlannedSessionTeamCredentialContextV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { resolveAccountAgentTeamCredentialDemand, type ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamCredentialCatalogAddress } from '@/sync/domains/teams/teamCredentialCatalogAddress';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { storage } from '@/sync/domains/state/storage';
import { loadCompleteTeamsDirectory, refreshTeamCredentialResourceCatalog } from '@/sync/engine/teams/teamsDirectoryEngine';
import { isCompleteTeamsDirectorySnapshot, getTeamCredentialResourceCatalogSnapshot } from '@/sync/store/teams/teamsSnapshots';
import type { TeamCredentialResourceStatus, TeamCredentialResourceStatusByKey } from '@/sync/domains/teams/teamCredentialResourceStatus';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';

const EMPTY_RESOURCES: readonly TeamCredentialResourceCatalogEntryV1[] = Object.freeze([]);

export function homeTeamCredentialCatalogSelection(
    address: TeamCredentialCatalogAddress,
    application?: TeamCredentialProviderApplicationQueryV1,
    executionMachineId?: string,
    plannedSession?: PlannedSessionTeamCredentialContextV1,
    includeOwnBrokeredTeamShares?: true,
) {
    // Generic discovery is Home-scoped. Only the application projection resolves native delivery.
    return { address, application, executionMachineId: application ? executionMachineId : undefined,
        plannedSession: application && executionMachineId ? plannedSession : undefined,
        ...(includeOwnBrokeredTeamShares ? { includeOwnBrokeredTeamShares } : {}) };
}

type CatalogSnapshot = ReturnType<typeof getTeamCredentialResourceCatalogSnapshot>;
type CatalogDemand = ReturnType<typeof resolveAccountAgentTeamCredentialDemand> | null;
type CatalogProjection = Readonly<{
    resources: readonly TeamCredentialResourceCatalogEntryV1[];
    resourceStatusByKey: TeamCredentialResourceStatusByKey;
    current: boolean;
}>;

export function projectHomeCatalogSnapshots(
    snapshots: readonly CatalogSnapshot[],
    selections: readonly ReturnType<typeof homeTeamCredentialCatalogSelection>[],
    demand: CatalogDemand,
    homeUnreachable = false,
): CatalogProjection {
    const resourceStatusByKey = new Map<string, TeamCredentialResourceStatus>();
    let current = true;
    for (const snapshot of snapshots) {
        // The snapshot owner retains admitted choices through a transient read failure.
        const status: TeamCredentialResourceStatus = (homeUnreachable && snapshot?.address.teamId != null)
            || snapshot?.error?.kind === 'unreachable'
            ? { kind: 'homeUnreachable' }
            : snapshot?.selectionCurrent ? { kind: 'current' }
                : snapshot?.error ? { kind: 'failed', code: snapshot.error.code ?? snapshot.error.kind, reason: snapshot.error.kind }
                    : { kind: 'pending' };
        if (snapshot?.status !== 'ready' || snapshot.stale) current = false;
        for (const resource of snapshot?.data ?? []) {
            const key = `${resource.teamId}:${resource.id}`;
            const previous = resourceStatusByKey.get(key);
            if (!previous || previous.kind === 'current' || status.kind === 'failed' || status.kind === 'homeUnreachable') {
                resourceStatusByKey.set(key, status);
            }
        }
    }
    const pages = snapshots.map((snapshot, index) => {
        const resources = snapshot?.data ?? [];
        const application = selections[index]?.application;
        return application ? { application, resources } : { unqualifiedResources: resources };
    });
    const resourcesByKey = mergeTeamCredentialCatalogResourcesV1(pages, demand?.connectedServiceKeys ?? null, {
        requireProviderModels: Boolean(demand && demand.applications.length > 0),
        providerApplications: demand?.applications,
        connectedServicesByApplication: demand?.connectedServicesByApplication,
    });
    for (const key of resourceStatusByKey.keys()) if (!resourcesByKey.has(key)) resourceStatusByKey.delete(key);
    return { resources: [...resourcesByKey.values()], resourceStatusByKey, current };
}

/** Finite consumers demand the same Home snapshots and application projection as the mounted picker. */
export async function loadHomeTeamCredentialModelCatalog(input: Readonly<{
    scope: ServerAccountScope;
    agentTargetKey: string;
    machineId: string;
    declarationContext: ProviderDeclarationContext;
    assertCurrent: () => void;
    signal?: AbortSignal;
}>): Promise<CatalogProjection & Readonly<{ teamNameById: Readonly<Record<string, string>> }>> {
    const features = await getServerFeaturesSnapshot({ serverId: input.scope.serverId, signal: input.signal });
    input.assertCurrent();
    const admission = resolveRuntimeFeatureDecisionFromSnapshot({ featureId: 'teams.credentialResources',
        snapshot: features, settings: storage.getState().settings,
        scope: { scopeKind: 'spawn', serverId: input.scope.serverId } });
    const teamNameById: Record<string, string> = {};
    if (admission?.state !== 'enabled' || isEmbedWindowContext()) return {
        resources: EMPTY_RESOURCES, resourceStatusByKey: new Map<string, TeamCredentialResourceStatus>(), teamNameById,
        current: admission?.state === 'disabled' || admission?.state === 'unsupported',
    };
    const query = { v: 1 as const, scope: 'member' as const, archived: 'active' as const, limit: TEAM_DIRECTORY_PAGE_LIMIT_DEFAULT_V1 };
    const directory = await loadCompleteTeamsDirectory(input.scope, query, input.signal);
    input.assertCurrent();
    const demand = resolveAccountAgentTeamCredentialDemand(input.agentTargetKey, input.declarationContext);
    const applications: readonly (TeamCredentialProviderApplicationQueryV1 | undefined)[] = [undefined, ...demand.applications];
    const audienceIds = [null, ...(directory?.data ?? []).map(team => team.id)];
    const targets = audienceIds.flatMap(teamId => applications.map(application =>
        homeTeamCredentialCatalogSelection({ serverId: input.scope.serverId, teamId }, application, input.machineId)));
    await Promise.all(targets.map(async ({ address, application, executionMachineId }) => {
        const held = getTeamCredentialResourceCatalogSnapshot(input.scope, address, application, executionMachineId);
        if (held?.status !== 'ready' || held.stale || !held.selectionCurrent) {
            await refreshTeamCredentialResourceCatalog(input.scope, address, application, executionMachineId);
        }
    }));
    input.assertCurrent();
    const projected = projectHomeCatalogSnapshots(targets.map(({ address, application, executionMachineId }) =>
        getTeamCredentialResourceCatalogSnapshot(input.scope, address, application, executionMachineId)), targets, demand,
        directory?.error?.kind === 'unreachable');
    for (const team of directory?.data ?? []) teamNameById[team.id] = team.name;
    return { ...projected, teamNameById,
        current: projected.current && isCompleteTeamsDirectorySnapshot(directory) && demand.requirements !== null };
}
