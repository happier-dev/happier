import { AutomationTriggerIdSchema } from '../../automations/automationTriggerIdentity.js';
import { BrokerRentalScheduledRunRetentionV1Schema, BrokerRentalStartV1Schema } from '../../broker/brokerRentalStartV1.js';
import { HomeComputerFundingV1Schema } from './homeComputeV1.js';
import { BrokerPermissionRefV1Schema, BrokerPermissionPublicKeyV1Schema } from '../../broker/brokerPermissionV1.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../crypto/accountMlDsa65.js';
import { DeploymentIdentifierV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { RestrictedArmingDelegationV1Schema } from '../../deployments/machineSecretGrantV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../peer/mediation/strictBase64Url.js';
import { z } from '../../zodRuntimePolicy.js';

export const canonicalKey = (length: number) => z.string().check(z.refine(value =>
  decodeCanonicalBase64UrlFixedLength(value, length) !== null));

export const audience = () => ({
  brokerId: DeploymentIdentifierV1Schema,
  homeId: DeploymentIdentifierV1Schema,
  accountId: DeploymentIdentifierV1Schema,
});

export const armAuthorizationScope = () => ({
  v: z.literal(1),
  ...audience(),
  armId: DeploymentIdentifierV1Schema,
  automationId: RestrictedArmingDelegationV1Schema.shape.automationId,
  templateVersion: RestrictedArmingDelegationV1Schema.shape.templateVersion,
  triggerId: AutomationTriggerIdSchema,
});

/** Encrypted Workflow definition metadata retained by the installed Account for withdrawal. */
export const PrivateProvisionBrokerArmReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...armAuthorizationScope(),
  delegatePublicKey: canonicalKey(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
  withdrawalSigningSeed: canonicalKey(32),
  /** The person turned it off and no receipt has come yet: it may still start until one does. */
  withdrawalPending: z.optional(z.literal(true)),
}));
export type PrivateProvisionBrokerArmReferenceV1 = z.infer<typeof PrivateProvisionBrokerArmReferenceV1Schema>;

/** Encrypted Workflow metadata used to end the schedule's Broker rental permission. */
export const WorkflowBrokerRentalArmReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('broker-rental'),
  ...audience(),
  triggerId: AutomationTriggerIdSchema,
  manualStart: z.optional(z.strictObject({
    funding: HomeComputerFundingV1Schema,
    durationMs: BrokerRentalScheduledRunRetentionV1Schema.shape.durationMs,
  })),
  permission: BrokerPermissionRefV1Schema,
  permissionReceiptPublicKey: BrokerPermissionPublicKeyV1Schema,
  withdrawalSigningSeed: canonicalKey(32),
  withdrawalPending: z.optional(z.literal(true)),
}));
export type WorkflowBrokerRentalArmReferenceV1 = z.infer<typeof WorkflowBrokerRentalArmReferenceV1Schema>;

/** Sealed start input for one installed event trigger. Its Permission is signed after the save and carries the arming id. */
export const WorkflowBrokerEventRentalArmV1Schema = lazyZodSchema(() => z.strictObject({
  brokerId: DeploymentIdentifierV1Schema,
  triggerId: AutomationTriggerIdSchema,
  presetId: DeploymentIdentifierV1Schema,
  input: StrictJsonValueSchema.check(z.refine(value => BrokerRentalStartV1Schema.safeParse(value).success)),
}));
export type WorkflowBrokerEventRentalArmV1 = z.infer<typeof WorkflowBrokerEventRentalArmV1Schema>;
