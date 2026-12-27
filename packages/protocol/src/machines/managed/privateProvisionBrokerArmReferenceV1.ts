import { AutomationTriggerIdSchema } from '../../automations/automationTriggerIdentity.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../crypto/accountMlDsa65.js';
import { DeploymentIdentifierV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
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
