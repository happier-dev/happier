import { DeploymentEnvironmentHeaderV1Schema, DeploymentTargetLinkHeaderV1Schema } from '@happier-dev/protocol';
import type { DeploymentTargetLinksListInputV1, DeploymentTargetLinksListResultV1 } from '@happier-dev/protocol';
import type { Prisma } from '@prisma/client';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { qualifyTeamOperationAuthenticationInTx, resolveTeamActorContextInTx, type TeamActorContext } from '@/app/teams/actorContext';
import { isEffectiveTeamMembership } from '@/app/teams/memberships/effectiveMembership';
import { resolveProjectSourcesAccessInTx } from '@/app/projects/sources/projectSourceService';
import { deploymentFailure, projectDeploymentSourceAdmissionRead, type DeploymentAuthentication } from './deploymentAdmission';
import { projectDeploymentEnvironmentHeader } from './deploymentEnvironmentService';
import { projectDeploymentTargetHeader } from './deploymentTargetLinkService';
import { admitDeploymentStoredContentsInTx } from './deploymentStoredContent';
import { projectDeploymentListRow } from './deploymentListProjection';
import { openDeploymentReadCursor, refuseDeploymentReadCursor, sealDeploymentReadCursor } from './deploymentReadCursor';
import { deploymentEnvironmentPrincipalSelect } from './deploymentEnvironmentDeployers';

/** A live Link: neither deleted nor detached. The one definition its readers and admission share. */
export const liveDeploymentTargetLinkWhere = { deletedAt: null, detachedAt: null } as const satisfies Prisma.DeploymentTargetLinkWhereInput;

/** Inventory headers and their private content use the same persisted owner and live-Link scope. */
export function deploymentTargetLinkInventoryWhere(input: Pick<DeploymentTargetLinksListInputV1, 'scope' | 'selection'>): Prisma.DeploymentTargetLinkWhereInput {
    const { scope, selection } = input;
    return { ...liveDeploymentTargetLinkWhere,
        ...(selection ? { targetKind: selection.targetKind, sourceKind: selection.source.kind,
            ...(selection.source.kind === 'plugin'
                ? { pluginId: selection.source.contribution.pluginId, contributionLocalId: selection.source.contribution.localId }
                : { hostTargetId: selection.source.id }) } : {}),
        environment: { deletedAt: null, projectSource: { OR: [{ owner: { equals: scope } },
            ...(scope.kind === 'account' ? [{ owner: { equals: getActivePrismaRuntime().DbNull }, createdByAccountId: scope.accountId }] : [])] } } };
}

/** A finite preparation demand lists only admitted headers; private identity comparison belongs to the linking client. */
export async function listDeploymentTargetLinksInTx(tx: Tx, actorAccountId: string, input: DeploymentTargetLinksListInputV1,
    authentication: DeploymentAuthentication = {},
): Promise<DeploymentTargetLinksListResultV1> {
    if (await readCurrentServerIdentityId(process.env, tx) !== input.serverId) return deploymentFailure('deployment_unavailable');
    let admittedTeamActor: TeamActorContext | undefined;
    if (input.scope.kind === 'account') {
        if (input.scope.accountId !== actorAccountId || !(await tx.account.findFirst({ where: { id: actorAccountId, status: 'active' }, select: { id: true } }))) {
            return deploymentFailure('deployment_unavailable');
        }
    } else {
        const context = await resolveTeamActorContextInTx(tx, { actorAccountId, teamId: input.scope.teamId });
        if (!context?.membership || !isEffectiveTeamMembership({ accountStatus: context.accountStatus,
            membershipStatus: context.membership.status, teamArchivedAt: context.team.archivedAt })) return deploymentFailure('deployment_unavailable');
        if (!(await qualifyTeamOperationAuthenticationInTx(tx, { ...authentication, context })).ok) return deploymentFailure('deployment_unavailable');
        admittedTeamActor = context;
    }
    const scope = input.scope;
    const selection = input.selection;
    let cursor: string | undefined;
    try { cursor = openDeploymentReadCursor(actorAccountId, input); }
    catch { return refuseDeploymentReadCursor(); }
    const limit = Math.min(input.limit ?? ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ARTIFACT_LIST_PAGE_MAX_ITEMS_V1);
    const rows = await tx.deploymentTargetLink.findMany({ where: { ...deploymentTargetLinkInventoryWhere({ scope, selection }),
        ...(cursor ? { id: { gt: cursor } } : {}),
    }, orderBy: { id: 'asc' }, take: limit + 1,
    include: { environment: { include: { principals: deploymentEnvironmentPrincipalSelect } }, machines: { orderBy: { position: 'asc' } } } });
    const window = rows.slice(0, limit);
    const sourceIds = [...new Set(window.map(({ environment }) => environment.projectSourceId))];
    const reads = await resolveProjectSourcesAccessInTx(tx, actorAccountId, sourceIds, authentication, {
        includeDeleted: true,
        ...(admittedTeamActor ? { admittedTeamActors: [admittedTeamActor], qualifiedTeamIds: new Set([admittedTeamActor.team.id]) } : {}),
    });
    const sources = new Map(sourceIds.map(id => [id, projectDeploymentSourceAdmissionRead(reads.get(id))]));
    const candidates: { row: (typeof rows)[number]; environment: ReturnType<typeof projectDeploymentEnvironmentHeader>;
        targetLink: ReturnType<typeof projectDeploymentTargetHeader> }[] = [];
    const items: Extract<DeploymentTargetLinksListResultV1, { ok: true }>['items'] = [];
    let coverage: 'complete' | 'partial' = 'complete';
    for (const row of window) {
        const read = sources.get(row.environment.projectSourceId);
        const source = read?.ok ? read.admission : null;
        if (!source || source.owner.kind !== scope.kind
            || (source.owner.kind === 'account' && scope.kind === 'account' && source.owner.accountId !== scope.accountId)
            || (source.owner.kind === 'team' && scope.kind === 'team' && source.owner.teamId !== scope.teamId)) {
            coverage = 'partial'; continue;
        }
        const environment = projectDeploymentListRow(DeploymentEnvironmentHeaderV1Schema,
            () => projectDeploymentEnvironmentHeader(row.environment, input.serverId, source));
        const targetLink = environment && projectDeploymentListRow(DeploymentTargetLinkHeaderV1Schema, () => projectDeploymentTargetHeader(row));
        if (!targetLink) { coverage = 'partial'; continue; }
        candidates.push({ row, environment, targetLink });
    }
    const environments = [...new Map(candidates.map(({ row }) => [row.environmentId, row.environment])).values()];
    const failures = await admitDeploymentStoredContentsInTx(tx, actorAccountId, scope, [
        ...environments.map(reference => ({ reference, expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, access: 'read' as const })),
        ...candidates.map(({ row: reference }) => ({ reference, expectedStoredKind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, access: 'read' as const })),
    ]);
    const environmentFailures = new Map(environments.map((environment, index) => [environment.id, failures[index]]));
    for (const [index, { row, environment, targetLink }] of candidates.entries()) {
        if (environmentFailures.get(row.environmentId) || failures[environments.length + index]) { coverage = 'partial'; continue; }
        items.push({ environment, targetLink });
    }
    const last = rows[Math.min(rows.length, limit) - 1];
    const nextCursor = rows.length > limit && last
        ? items.at(-1)?.targetLink.id === last.id ? last.id : sealDeploymentReadCursor(actorAccountId, input, last.id)
        : null;
    // Opaque positions advance all-omitted pages without disclosing an unreadable identity.
    return { ok: true, items, nextCursor, coverage };
}
