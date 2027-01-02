export { DeploymentDataParentBranchRefV1Schema, type DeploymentDataParentBranchRefV1 } from '@happier-dev/protocol/plugins/contributions/v2';
export { DeploymentTargetCredentialPrincipalV1Schema, DeploymentTargetProviderIdentityV1Schema,
    DeploymentTargetProviderEnvironmentV1Schema, DeploymentTargetRepositoryAccessV1Schema,
    DeploymentTargetPreparedNativeV1Schema, DeploymentTargetPreparedNativeV1ProtocolSchema,
    DeploymentTargetRoleCommonInputV1Schema, DeploymentTargetLifecycleInputV1Schema,
    DeploymentTargetPreparationBaseV1Schema, DeploymentTargetPreparationBaseV1ProtocolSchema, hasDeploymentTargetPreparationCoordinatesV1,
    DeploymentTargetPriorDeploymentRefV1Schema, DeploymentTargetRoleInputProtocolSchemasV1, DeploymentTargetRoleResultV1ProtocolSchema,
    DeploymentTargetInspectInputV1Schema, DeploymentTargetLinkRoleInputV1Schema, DeploymentTargetDeployInputV1Schema,
    DeploymentTargetUploadDeployInputV1Schema, DeploymentTargetObserveInputV1Schema, DeploymentTargetCancelInputV1Schema,
    DeploymentTargetRollbackInputV1Schema, DeploymentTargetPromoteInputV1Schema, DeploymentTargetTeardownInputV1Schema,
    DeploymentTargetRoleInputSchemasV1, DeploymentTargetRoleResultV1Schema, DeploymentTargetRoleFailureV1Schema,
    type DeploymentTargetCredentialPrincipalV1, type DeploymentTargetProviderIdentityV1,
    type DeploymentTargetProviderEnvironmentV1, type DeploymentTargetRepositoryAccessV1,
    type DeploymentTargetPreparedNativeV1,
    type DeploymentTargetRoleCommonInputV1, type DeploymentTargetLifecycleInputV1,
    type DeploymentTargetPreparationBaseV1, type DeploymentTargetPriorDeploymentRefV1,
    type DeploymentTargetInspectInputV1, type DeploymentTargetLinkRoleInputV1,
    type DeploymentTargetDeployInputV1, type DeploymentTargetUploadDeployInputV1,
    type DeploymentTargetObserveInputV1, type DeploymentTargetCancelInputV1,
    type DeploymentTargetRollbackInputV1, type DeploymentTargetPromoteInputV1, type DeploymentTargetTeardownInputV1,
    type DeploymentTargetRuntimeRoleV1, type DeploymentTargetRoleInputV1,
    type DeploymentTargetRoleResultV1, type DeploymentTargetRoleFailureV1 } from '@happier-dev/protocol/plugins/contributions/v2';

import type { DeploymentSourceMethodV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';

/** An invocation can override its link's authored choice; older links retain the Git default. */
export function resolveDeploymentSourceMethodV1(input: Readonly<{
    explicit?: DeploymentSourceMethodV1;
    recorded?: DeploymentSourceMethodV1;
}>): DeploymentSourceMethodV1 {
    return input.explicit ?? input.recorded ?? 'gitIntegration';
}

export {
    DeploymentActionRefV1Schema, DeploymentResourceRefV1Schema, DeploymentTargetV1Schema,
    type DeploymentActionRefV1, type DeploymentResourceRefV1, type DeploymentRuntimeTargetV1, type DeploymentDataTargetV1,
    type DeploymentTargetV1,
} from '@happier-dev/protocol/deployments/deploymentTargetV1';
export { DeploymentTargetLinkHeaderV1Schema, DeploymentTargetLinkMemberV1Schema, DeploymentTargetSourceV1Schema }
    from '@happier-dev/protocol/deployments/deploymentTargetLinkHeaderV1';
/** Replacements preserve workload identity only along their admitted Environment lineage. */
export function getDeploymentTargetLinkLineageV1(link: Readonly<{ id: string; environmentId: string; predecessorTargetLinkId?: string | undefined }>,
    retainedLinks: readonly Readonly<{ id: string; environmentId: string; predecessorTargetLinkId?: string | undefined }>[],
): ReadonlySet<string> {
    const links = new Map(retainedLinks.filter(value => value.environmentId === link.environmentId).map(value => [value.id, value]));
    const lineage = new Set([link.id]);
    let predecessor = link.predecessorTargetLinkId;
    while (predecessor && !lineage.has(predecessor)) {
        lineage.add(predecessor);
        predecessor = links.get(predecessor)?.predecessorTargetLinkId;
    }
    return lineage;
}
/** A Link created after Unlink/Detach starts fresh native custody without inheriting the detached Link's running versions. */
export function isUnlinkedDeploymentPredecessorV1(
    current: Readonly<{ createdAtMs?: number | undefined }>,
    predecessor: Readonly<{ state?: string | undefined; deletedAtMs?: number | undefined; detachedAtMs?: number | undefined }>,
): boolean {
    if (predecessor.state === 'detached' || predecessor.detachedAtMs !== undefined) return true;
    if (predecessor.deletedAtMs === undefined || current.createdAtMs === undefined) return false;
    return predecessor.deletedAtMs < current.createdAtMs
        || (predecessor.deletedAtMs === current.createdAtMs && predecessor.state !== 'none');
}
/** Active native-custody lineage stops at any Unlink/Detach boundary while preserving Move/Reinstall/Fleet replacements. */
export function getDeploymentTargetLinkCustodyLineageV1(
    link: Readonly<{ id: string; environmentId: string; createdAtMs?: number | undefined; predecessorTargetLinkId?: string | undefined }>,
    retainedLinks: readonly Readonly<{
        id: string; environmentId: string; createdAtMs?: number | undefined;
        predecessorTargetLinkId?: string | undefined; state?: string | undefined;
        deletedAtMs?: number | undefined; detachedAtMs?: number | undefined;
    }>[],
): ReadonlySet<string> {
    const links = new Map(retainedLinks.filter(value => value.environmentId === link.environmentId).map(value => [value.id, value]));
    const lineage = new Set([link.id]);
    let current: Readonly<{ createdAtMs?: number | undefined; predecessorTargetLinkId?: string | undefined }> = link;
    let predecessorId = current.predecessorTargetLinkId;
    while (predecessorId && !lineage.has(predecessorId)) {
        const predecessor = links.get(predecessorId);
        if (predecessor && isUnlinkedDeploymentPredecessorV1(current, predecessor)) break;
        lineage.add(predecessorId);
        if (!predecessor) break;
        current = predecessor;
        predecessorId = predecessor.predecessorTargetLinkId;
    }
    return lineage;
}
export { DeploymentTargetScopeV1Schema, DeploymentTargetLinksListInputV1Schema, DeploymentTargetLinksListResultV1Schema, DeploymentTargetLinkAlreadyLinkedResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
export type { DeploymentTargetLinkHeaderV1, DeploymentTargetScopeV1, DeploymentTargetLinksListInputV1, DeploymentTargetLinksListResultV1,
    DeploymentTargetLinkAlreadyLinkedResultV1 } from '@happier-dev/protocol';
export {
    DeploymentNativeComposeOriginV1Schema,
    type DeploymentNativeComposeOriginV1,
    DeploymentOwnServerTargetLinkContentV1Schema,
    type DeploymentOwnServerTargetLinkContentV1,
    DeploymentTargetLinkContentV1Schema,
    DeploymentTargetLinkContentStoredReadV1Schema,
    type DeploymentTargetLinkContentV1,
    DeploymentTargetLinkStoredContentV1Schema,
    DeploymentTargetLinkV1Schema,
    type DeploymentTargetLinkStoredContentV1,
    type DeploymentTargetLinkV1,
} from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
