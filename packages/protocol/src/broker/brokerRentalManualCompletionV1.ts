import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { ManagedControllerCurrentnessV1Schema } from '../machines/managed/actionsV1.js';
import { ManagedSealedBootstrapRegistrationV1Schema } from '../machines/enrollmentV1.js';
import { z } from '../zodRuntimePolicy.js';

export const BROKER_RENTAL_MANUAL_COMPLETE_PATH_V1 = '/internal/v1/broker/rentals/manual/complete';

/** The Home can relay only the sealed registration of its retained manual start. */
export const BrokerRentalManualCompletionV1Schema = z.strictObject({
    v: z.literal(1),
    brokerId: DeploymentIdentifierV1Schema,
    homeId: DeploymentIdentifierV1Schema,
    operationId: z.uuid(),
    managedId: z.uuid(),
    intentRevision: ManagedControllerCurrentnessV1Schema.shape.expectedIntentRevision,
    registration: ManagedSealedBootstrapRegistrationV1Schema,
});
export type BrokerRentalManualCompletionV1 = z.output<typeof BrokerRentalManualCompletionV1Schema>;
