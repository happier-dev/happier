// Storage transports are Protocol-owned to preserve its dependency direction.
import { z } from '../zodRuntimePolicy.js';
import { BrokerJobV1Schema } from '../broker/brokerJobV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentBindingsPreparedInputV1Schema, DeploymentEnvironmentUpdateInputV1Schema,
    DeploymentEnvironmentUpdatePatchV1BaseSchema, deploymentEnvironmentPrivateContentPatchFieldsV1 } from './deploymentActionsV1.js';
import { DeploymentArtifactContentReferenceV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';
import { MachineSecretGrantV1Schema } from './machineSecretGrantV1.js';
import { DeploymentTargetVariablesSyncInputV1Schema } from '../plugins/contributions/deploymentTargetRolesV1.js';
import { DeploymentBindingsPatchInputV1Schema, DeploymentBindingSavedSecretRevisionsV1Schema } from './deploymentBindingPatchV1.js';
import { DeploymentTelemetryFunnelPatchV1Schema, DeploymentTelemetryTokenHashV1Schema } from './deploymentTelemetryV1.js';

/** Private prepared installation envelopes accompany the single public binding intent. */
export const DeploymentBindingsSetStorageInputV1Schema = z.extend(DeploymentBindingsPreparedInputV1Schema, {
    grants: z.array(MachineSecretGrantV1Schema),
    retainGrantsForOwnServerDataRoleRemoval: z.optional(z.literal(true)),
    /** The grants are this one recipient's copy seal of the unchanged content's backup credential. */
    copyRestoreSeal: z.optional(z.strictObject({ machineId: DeploymentIdentifierV1Schema, installationId: DeploymentIdentifierV1Schema })),
    telemetrySyncAcknowledgement: z.optional(z.strictObject({
        telemetryMachineId: DeploymentIdentifierV1Schema,
        telemetryTokenHash: DeploymentTelemetryTokenHashV1Schema,
    })),
    targetLinkContent: z.optional(z.strictObject({
        targetLinkId: DeploymentIdentifierV1Schema, expectedTargetLinkRevision: DeploymentRevisionV1Schema,
        ...DeploymentArtifactContentReferenceV1Schema.shape,
    })),
});
export type DeploymentBindingsSetStorageInputV1 = z.infer<typeof DeploymentBindingsSetStorageInputV1Schema>;

/** Update remains the sole placement front door; binding custody commits in that same CAS. */
export const DeploymentEnvironmentUpdateStorageInputV1Schema = lazyZodSchema(() => z.safeExtend(DeploymentEnvironmentUpdateInputV1Schema, {
    referencedSavedSecretRevisions: z.optional(DeploymentBindingSavedSecretRevisionsV1Schema.check(z.minLength(1))),
    patch: z.optional(z.omit(DeploymentEnvironmentUpdatePatchV1BaseSchema, deploymentEnvironmentPrivateContentPatchFieldsV1)),
    hostedTelemetryFunnel: z.optional(DeploymentTelemetryFunnelPatchV1Schema),
    authoredInputDigest: z.optional(z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u))),
    preparedBindings: z.optional(z.strictObject({
        grants: z.array(MachineSecretGrantV1Schema),
        referencedSavedSecretRevisions: DeploymentBindingsPreparedInputV1Schema.shape.referencedSavedSecretRevisions,
    })),
}).check(z.refine(input => input.cloudflareWorkerBuilds === undefined
    || input.mode === undefined && input.authoredInputDigest === undefined && input.preparedBindings === undefined
        && input.referencedSavedSecretRevisions === undefined,
{ message: 'A Worker Builds selection uses the existing Environment content reference.' })).check(z.refine(input =>
    input.hostedTelemetryFunnel === undefined || (input.patch === undefined && input.mode === undefined
        && input.previewWatcher === undefined && input.defaultsFor === undefined && input.creationDefaults === undefined
        && input.cloudflareWorkerBuilds === undefined && input.referencedSavedSecretRevisions === undefined
        && input.authoredInputDigest === undefined && input.preparedBindings === undefined),
{ message: 'A hosted funnel update changes only the funnel.' })));
export type DeploymentEnvironmentUpdateStorageInputV1 = z.infer<typeof DeploymentEnvironmentUpdateStorageInputV1Schema>;

const hostedVariableTarget = {
    serverId: DeploymentIdentifierV1Schema, environmentId: DeploymentIdentifierV1Schema,
    targetLinkId: DeploymentIdentifierV1Schema,
};
const hostedVariableWrite = {
    ...hostedVariableTarget, expectedRevision: DeploymentRevisionV1Schema, expectedTargetLinkRevision: DeploymentRevisionV1Schema,
    actionOperationId: DeploymentIdentifierV1Schema,
};

/** The signed-in Account prepares only the selected Git platform's variable operands. */
export const DeploymentHostedBindingsSetStorageInputV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({
        ...hostedVariableWrite, providerVariables: DeploymentBindingsPatchInputV1Schema.shape.providerVariables,
        variables: DeploymentTargetVariablesSyncInputV1Schema.shape.set,
        referencedSavedSecretRevisions: DeploymentBindingSavedSecretRevisionsV1Schema,
        variableSecrets: z.array(z.strictObject({ ref: DeploymentIdentifierV1Schema, resourceRevision: DeploymentRevisionV1Schema, value: z.string() })),
    }),
    z.strictObject({ ...hostedVariableWrite, broker: z.literal(true), brokerJob: z.optional(BrokerJobV1Schema) }),
]));
export type DeploymentHostedBindingsSetStorageInputV1 = z.infer<typeof DeploymentHostedBindingsSetStorageInputV1Schema>;

export const DeploymentHostedBrokerVariablesReadInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...hostedVariableTarget, brokerJob: BrokerJobV1Schema,
}));
