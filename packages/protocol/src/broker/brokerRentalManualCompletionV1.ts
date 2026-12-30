import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { ManagedControllerCurrentnessV1Schema } from '../machines/managed/actionsV1.js';
import { ManagedSealedBootstrapRegistrationV1Schema } from '../machines/enrollmentV1.js';
import { z } from '../zodRuntimePolicy.js';

export const BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1 = '/internal/v1/broker/rentals/manual/complete';

const manualRentalCompletion = {
    v: z.literal(1),
    brokerId: DeploymentIdentifierV1Schema,
    homeId: DeploymentIdentifierV1Schema,
    operationId: z.uuid(),
    managedId: z.uuid(),
    intentRevision: ManagedControllerCurrentnessV1Schema.shape.expectedIntentRevision,
};

/** Continue the exact retained manual Start, with registration only if it is still needed. */
export const BrokerRentalManualCompletionV1Schema = z.union([
    z.strictObject({ ...manualRentalCompletion, registration: ManagedSealedBootstrapRegistrationV1Schema }),
    z.strictObject({ ...manualRentalCompletion, resumeStart: z.pick(ManagedSealedBootstrapRegistrationV1Schema, {
        machineId: true, installationId: true, installationEd25519Pk: true, installationXWingPk: true,
    }) }),
]);
export type BrokerRentalManualCompletionV1 = z.output<typeof BrokerRentalManualCompletionV1Schema>;
