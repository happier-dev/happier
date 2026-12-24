import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ScmHostingRepositoryIdentityV1Schema } from '../scm/hostingRepositoryIdentity.js';
import { DeploymentDataParentBranchRefV1Schema } from './deploymentDataParentBranchReferenceV1.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';
import { DeploymentTextV1Schema as text, DeploymentTemplateRefV1Schema,
    EnvironmentVariableBindingInputV1Schema, EnvironmentBackupDestinationBindingInputV1Schema } from './storedAppInputV1.js';
import { DeploymentBackupRestoreRepositorySourceV1Schema, DeploymentBackupRestoreTargetReferenceV1Schema } from './deploymentBackupRestoreReferenceV1.js';
import { DeploymentBackupConfigurationV1Schema } from './deploymentBackupActionsV1.js';
import { BackupVaultPreviewConsentSchema } from '../auth/hostedTermsAcceptance.js';
import type { WorkflowDefinitionV1 } from '../workflows/workflowV1.js';

const PREVIEW_ENROLLMENT_ACTION_ID = 'deployments.environments.get';

/** The stored source of a preview enrollment. The claim replaces it with the Environment's current preview program. */
export function createPreviewEnrollmentSourceV1(template: Readonly<{ serverId: string; environmentId: string }>): WorkflowDefinitionV1 {
    return { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'preview-source', actionId: PREVIEW_ENROLLMENT_ACTION_ID, input: {
        serverId: { kind: 'literal', value: template.serverId }, environmentId: { kind: 'literal', value: template.environmentId } } }] };
}

/** The Environment named by a stored preview enrollment source, or undefined for any other Workflow. */
export function readPreviewEnrollmentSourceV1(definition: WorkflowDefinitionV1): Readonly<{ serverId: string; environmentId: string }> | undefined {
    const [block] = definition.blocks;
    if (definition.blocks.length !== 1 || block?.kind !== 'action' || block.id !== 'preview-source' || block.actionId !== PREVIEW_ENROLLMENT_ACTION_ID) return undefined;
    const { serverId, environmentId } = block.input;
    return serverId?.kind === 'literal' && typeof serverId.value === 'string' && environmentId?.kind === 'literal' && typeof environmentId.value === 'string'
        ? { serverId: serverId.value, environmentId: environmentId.value } : undefined;
}

/** Private selections reuse the exact template and managed-data references. */
export const DeploymentPreviewDataSelectionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('template'), templateRef: DeploymentTemplateRefV1Schema,
        dataExportNames: z.array(text), connectTo: z.optional(z.strictObject({ service: text })),
        copyFrom: z.optional(z.extend(DeploymentBackupRestoreTargetReferenceV1Schema, z.pick(DeploymentBackupRestoreRepositorySourceV1Schema, { snapshotId: true, backupOperationId: true }).shape)),
        destinationBackup: z.optional(z.strictObject({
            configuration: z.omit(DeploymentBackupConfigurationV1Schema, { ownership: true }),
            termsAcceptance: z.optional(BackupVaultPreviewConsentSchema),
            prefix: z.string(), bindings: z.array(EnvironmentBackupDestinationBindingInputV1Schema),
        })),
    }),
    z.strictObject({ kind: z.literal('managed'), dataTargetLinkId: id,
        ownership: z.enum(['happierManaged', 'providerNative']),
        database: z.optional(text), role: z.optional(text),
        parentBranchRef: z.extend(DeploymentDataParentBranchRefV1Schema, { displayName: z.optional(text) }) }),
]));
export type DeploymentPreviewDataSelectionV1 = z.infer<typeof DeploymentPreviewDataSelectionV1Schema>;

/** Template intent only: child admission owns runtime identity and binding authority. */
export const DeploymentPreviewTemplateV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1), enabled: z.boolean(), forkPreviews: z.enum(['off', 'approveEachCommit']),
    repository: ScmHostingRepositoryIdentityV1Schema, runtimeTargetLinkId: id,
    domain: z.nullable(z.strictObject({ domainId: id, templateSlug: text, hostnamePattern: text })),
    bindingBlueprints: z.array(EnvironmentVariableBindingInputV1Schema), data: z.array(DeploymentPreviewDataSelectionV1Schema),
}));
export type DeploymentPreviewTemplateV1 = z.infer<typeof DeploymentPreviewTemplateV1Schema>;

export { DeploymentPreviewDomainFactV1Schema, type DeploymentPreviewDomainFactV1 } from './deploymentPreviewReferenceV1.js';

/** The host admits the actual builder/runtime placement from complete Machine inventory. */
export const DeploymentPreviewForkEligibilityV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('eligible') }),
    z.strictObject({ kind: z.literal('ineligible'), reason: z.enum(['production_workload', 'unsupported_target']) }),
    z.strictObject({ kind: z.literal('unavailable'), reason: z.enum(['inventory_unavailable', 'inventory_incomplete', 'placement_unavailable']) }),
]));
export type DeploymentPreviewForkEligibilityV1 = z.infer<typeof DeploymentPreviewForkEligibilityV1Schema>;
