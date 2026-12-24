import { z } from '../zodRuntimePolicy.js';
import { ActionIdSchema } from '../actions/actionIds.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { PluginActionIconV2Schema } from '../plugins/actions/vocabulary.js';
import { parseQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { DeploymentTargetPlanV1Schema, DeploymentTargetStatusIntervalMsV1Schema, DeploymentTargetNativeSelectorSchemaV1,
    DeploymentTargetGitSourceV1Schema, createDeploymentTargetRuntimeActionsV1Schema, createDeploymentTargetDataV1Schema,
    DeploymentTargetCreateResourceFieldV1Schema, type DeploymentTargetContributionV1, type DeploymentTargetPlanV1 } from '../plugins/contributions/deploymentTargets.js';
import { PluginJsonSchemaV2Schema, PluginLocalizedStringV2Schema } from '../plugins/contributions/publicTypes.js';
import { deploymentTargetFitFieldsV1 } from './deployShapeV1.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';
import { DeploymentTargetSourceV1Schema } from './deploymentTargetLinkHeaderV1.js';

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
    plans?: DeploymentTargetPlanV1[] | undefined;
};
export type DeploymentRuntimeTargetV1 = Omit<Extract<DeploymentTargetContributionV1, { role: 'runtime' }>, 'actions' | 'nativeSelectorSchema' | 'plans'> & NormalizedTargetBase & {
    nativeSelectorSchema?: z.infer<typeof DeploymentTargetNativeSelectorSchemaV1> | undefined;
    actions: z.infer<ReturnType<typeof createDeploymentTargetRuntimeActionsV1Schema<typeof DeploymentActionRefV1Schema>>>;
};
export type DeploymentDataTargetV1 = Omit<Extract<DeploymentTargetContributionV1, { role: 'data' }>, 'dataV1' | 'plans'> & NormalizedTargetBase & {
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
