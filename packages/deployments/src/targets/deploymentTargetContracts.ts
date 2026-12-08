import { DeploymentTargetLinkContentV1Schema } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { deploymentTargetFitFieldsV1 } from '@happier-dev/protocol/deployments/deployShapeV1';
import { DeploymentTargetLinkHeaderV1Schema, DeploymentTargetLinkMetadataV1Schema, DeploymentTargetLinkMemberV1Schema, DeploymentTargetSourceV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PluginActionIconV2Schema } from '@happier-dev/protocol/plugins/actions/v2';
import { PluginJsonSchemaV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { PluginLocalizedStringV2Schema } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { DeploymentTargetPlanV1Schema, DeploymentTargetStatusIntervalMsV1Schema, DeploymentTargetNativeSelectorSchemaV1, DeploymentTargetGitSourceV1Schema,
    createDeploymentTargetRuntimeActionsV1Schema, createDeploymentTargetDataV1Schema, DeploymentTargetCreateResourceFieldV1Schema,
    type DeploymentTargetContributionV1 } from '@happier-dev/protocol/plugins/contributions/v2';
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

import { deploymentStoredContentV1Schema } from '../artifacts/storedDeploymentContent.js';
import { DeploymentIdentifierV1Schema as id } from '../artifacts/deploymentIdentity.js';
import type { DeploymentSourceMethodV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';

/** An invocation can override its link's authored choice; older links retain the Git default. */
export function resolveDeploymentSourceMethodV1(input: Readonly<{
    explicit?: DeploymentSourceMethodV1;
    recorded?: DeploymentSourceMethodV1;
}>): DeploymentSourceMethodV1 {
    return input.explicit ?? input.recorded ?? 'gitIntegration';
}

export const DeploymentActionRefV1Schema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('host'), actionId: ActionIdSchema }),
    z.strictObject({ kind: z.literal('plugin'), actionId: z.string().check(z.refine(value => parseQualifiedPluginActionId(value) !== null)) }),
]);
export type DeploymentActionRefV1 = z.infer<typeof DeploymentActionRefV1Schema>;

export const DeploymentResourceRefV1Schema = z.strictObject({ kind: z.literal('plugin'),
    resourceId: z.string().check(z.refine(value => parseQualifiedPluginContributionKey(value) !== null)),
});
export type DeploymentResourceRefV1 = z.infer<typeof DeploymentResourceRefV1Schema>;

type NormalizedTargetBase = {
    v: 1;
    source: z.infer<typeof DeploymentTargetSourceV1Schema>;
};
export type DeploymentRuntimeTargetV1 = Omit<Extract<DeploymentTargetContributionV1, { role: 'runtime' }>, 'actions' | 'nativeSelectorSchema'> & NormalizedTargetBase & {
    nativeSelectorSchema?: z.infer<typeof DeploymentTargetNativeSelectorSchemaV1> | undefined;
    actions: z.infer<ReturnType<typeof createDeploymentTargetRuntimeActionsV1Schema<typeof DeploymentActionRefV1Schema>>>;
};
export type DeploymentDataTargetV1 = Omit<Extract<DeploymentTargetContributionV1, { role: 'data' }>, 'dataV1'> & NormalizedTargetBase & {
    dataV1?: z.infer<ReturnType<typeof createDeploymentTargetDataV1Schema<typeof DeploymentActionRefV1Schema, typeof DeploymentResourceRefV1Schema>>> | undefined;
};
export type DeploymentTargetV1 = DeploymentRuntimeTargetV1 | DeploymentDataTargetV1;

const normalizedFields = () => ({
    ...deploymentTargetFitFieldsV1(),
    v: z.literal(1), id, source: DeploymentTargetSourceV1Schema, targetKind: id,
    title: PluginLocalizedStringV2Schema, description: z.optional(PluginLocalizedStringV2Schema), icon: PluginActionIconV2Schema,
    plans: z.optional(z.array(DeploymentTargetPlanV1Schema)),
    targetSchema: PluginJsonSchemaV2Schema, linkSchema: PluginJsonSchemaV2Schema,
});

/** Both normalized roles consume the declaration owner's closed role grammar. */
export const DeploymentTargetV1Schema: z.ZodMiniType<DeploymentTargetV1> = z.discriminatedUnion('role', [
    z.strictObject({ ...normalizedFields(), role: z.literal('runtime'), statusIntervalMs: z.optional(DeploymentTargetStatusIntervalMsV1Schema),
        generatedDomains: z.optional(z.literal(true)),
        logFollow: z.optional(z.literal(false)),
        nativeSelectorSchema: z.optional(DeploymentTargetNativeSelectorSchemaV1),
        createNativeSelectorSchema: z.optional(DeploymentTargetNativeSelectorSchemaV1),
        gitSource: z.optional(DeploymentTargetGitSourceV1Schema),
        createResourceField: z.optional(DeploymentTargetCreateResourceFieldV1Schema),
        actions: createDeploymentTargetRuntimeActionsV1Schema(DeploymentActionRefV1Schema) }),
    z.strictObject({ ...normalizedFields(), role: z.literal('data'),
        nativeSelectorSchema: DeploymentTargetNativeSelectorSchemaV1,
        dataV1: z.optional(createDeploymentTargetDataV1Schema(DeploymentActionRefV1Schema, DeploymentResourceRefV1Schema)) }),
]).check(z.refine(target => target.source.kind !== 'plugin' || target.nativeSelectorSchema !== undefined,
    { message: 'Contributed targets must declare a native selector.' }), z.refine(target => {
    if (target.role === 'data') {
        if (target.source.kind !== 'plugin') return true;
        const pluginId = target.source.contribution.pluginId;
        // The shared role grammar has already validated the reference objects.
        // Engine metadata and preview operands carry no invocation identity.
        return Object.values(target.dataV1 ?? {}).flatMap(group => Object.values(group ?? {})).every(ref => {
            if (typeof ref !== 'object' || ref === null) return true;
            if ('actionId' in ref && typeof ref.actionId === 'string') return 'kind' in ref && ref.kind === 'plugin'
                && parseQualifiedPluginActionId(ref.actionId)?.pluginId === pluginId;
            if ('resourceId' in ref && typeof ref.resourceId === 'string') return 'kind' in ref && ref.kind === 'plugin'
                && parseQualifiedPluginContributionKey(ref.resourceId)?.pluginId === pluginId;
            return true;
        });
    }
    const upload = target.actions.uploadDeploy;
    if (!upload) return true;
    return target.source.kind === 'plugin' && upload.kind === 'plugin'
        && parseQualifiedPluginActionId(upload.actionId)?.pluginId === target.source.contribution.pluginId;
}, { message: 'Contributed role references must belong to the target plugin.' }));
export { DeploymentTargetLinkHeaderV1Schema, DeploymentTargetLinkMemberV1Schema, DeploymentTargetSourceV1Schema };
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
    type DeploymentTargetLinkContentV1,
} from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
export const DeploymentTargetLinkStoredContentV1Schema = deploymentStoredContentV1Schema(DeploymentTargetLinkContentV1Schema);
export type DeploymentTargetLinkStoredContentV1 = z.infer<typeof DeploymentTargetLinkStoredContentV1Schema>;
export const DeploymentTargetLinkV1Schema = z.extend(DeploymentTargetLinkMetadataV1Schema, {
    content: DeploymentTargetLinkStoredContentV1Schema,
});
export type DeploymentTargetLinkV1 = z.infer<typeof DeploymentTargetLinkV1Schema>;
