import { HostedRestrictedRunDeliveryV2Schema } from '../automations/automationApiV3.js';
import { ArmedWorkflowRunMaterialV1Schema, type ArmedWorkflowRunMaterialV1 } from '../automations/automationArmedWorkflowMaterialV1.js';
import { DeploymentIdentifierV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { RestrictedArmingDelegationV1Schema, type RestrictedArmingDelegationV1 } from '../deployments/machineSecretGrantV1.js';
import { MachineInstallationBindingV2Schema } from '../machines/identity/machineInstallationBindingV1.js';
import { PrivateProvisionBrokerOperationCompletionV1Schema } from '../machines/managed/privateProvisionBrokerV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';

export const BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1 = '/internal/v1/broker/rentals/scheduled/complete';

/** Named: written out, the Workflow material is longer than the compiler can declare. */
export interface BrokerRentalScheduledOperandV1 {
    material: ArmedWorkflowRunMaterialV1;
    armingDelegation: RestrictedArmingDelegationV1;
    delegateSigningSeed: string;
}
export const BrokerRentalScheduledOperandV1Schema: z.ZodMiniType<BrokerRentalScheduledOperandV1> = z.strictObject({
    material: ArmedWorkflowRunMaterialV1Schema,
    armingDelegation: RestrictedArmingDelegationV1Schema,
    delegateSigningSeed: z.string().check(z.refine(value => decodeCanonicalBase64UrlFixedLength(value, 32) !== null)),
});

/** The Broker's delivery to the installation it confirmed. The Home can enroll that computer and relay the sealed Run. */
export const BrokerRentalScheduledDeliveryV1Schema = z.strictObject({
    managedId: z.uuid(),
    endsAt: z.int().check(z.positive()),
    installationBinding: MachineInstallationBindingV2Schema,
    hostedRunDelivery: HostedRestrictedRunDeliveryV2Schema,
});
export type BrokerRentalScheduledDeliveryV1 = z.output<typeof BrokerRentalScheduledDeliveryV1Schema>;

export const BrokerRentalScheduledCompletionV1Schema = z.strictObject({
    v: z.literal(1),
    brokerId: DeploymentIdentifierV1Schema,
    homeId: DeploymentIdentifierV1Schema,
    managedId: BrokerRentalScheduledDeliveryV1Schema.shape.managedId,
    token: PrivateProvisionBrokerOperationCompletionV1Schema.shape.token,
    intentRevision: PrivateProvisionBrokerOperationCompletionV1Schema.shape.intentRevision,
});
export type BrokerRentalScheduledCompletionV1 = z.output<typeof BrokerRentalScheduledCompletionV1Schema>;
