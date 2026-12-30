import { brokerDigestSchemaV1 } from '../broker/brokerEntryV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import {
    DeploymentTargetVariablesReadInputV1Schema, DeploymentTargetVariablesSyncInputV1Schema,
} from '../plugins/contributions/deploymentTargetRolesV1.js';
import { z } from '../zodRuntimePolicy.js';
import { DeploymentArtifactContentReferenceV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { DeploymentBindingsPatchInputV1Schema, DeploymentBindingSavedSecretRevisionsV1Schema } from './deploymentBindingPatchV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from './deploymentIdentifiersV1.js';

const secretReference = {
    ref: DeploymentIdentifierV1Schema,
    resourceRevision: DeploymentRevisionV1Schema,
};

const variableAddress = () => ({
    target: DeploymentIdentifierV1Schema,
    operands: z.omit(DeploymentTargetVariablesReadInputV1Schema, { credentialRef: true }),
    credentialEntryDigest: brokerDigestSchemaV1,
});

/** The signed public address and custody pins for one hosted variables operation. */
export const DeploymentBrokerVariablesInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('role', [
    z.strictObject({ ...variableAddress(), role: z.literal('variables.read') }),
    z.strictObject({
        ...variableAddress(), role: z.literal('variables.sync'),
        preparedArtifact: DeploymentArtifactContentReferenceV1Schema,
        referencedSavedSecretRevisions: DeploymentBindingSavedSecretRevisionsV1Schema,
        savedSecretEntries: z.array(z.strictObject({ ...secretReference, entryDigest: brokerDigestSchemaV1 })),
    }),
]));
export type DeploymentBrokerVariablesInputV1 = z.output<typeof DeploymentBrokerVariablesInputV1Schema>;

/** Provider material sealed by the App for the exact signed Broker press. */
export const DeploymentBrokerVariablesSealedInputV1Schema = lazyZodSchema(() => z.strictObject({
    variables: DeploymentTargetVariablesSyncInputV1Schema.shape.set,
    providerVariables: DeploymentBindingsPatchInputV1Schema.shape.providerVariables,
    variableSecrets: z.array(z.strictObject({ ...secretReference, value: z.string() })),
}));
export type DeploymentBrokerVariablesSealedInputV1 = z.output<typeof DeploymentBrokerVariablesSealedInputV1Schema>;
