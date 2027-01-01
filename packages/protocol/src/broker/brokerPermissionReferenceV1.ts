import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } from '../automations/automationTriggerIdentity.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '../crypto/accountMlDsa65WireSizes.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';
import { brokerDigestSchemaV1, brokerIdentifierSchemaV1 } from './brokerEntryV1.js';

// Home reads these coordinates without loading the signed Broker operation schemas.
export const BrokerPermissionRefV1Schema = lazyZodSchema(() => z.strictObject({
    permissionId: z.uuid(),
    permissionDigest: brokerDigestSchemaV1,
}));
export type BrokerPermissionRefV1 = z.output<typeof BrokerPermissionRefV1Schema>;

export const BrokerPermissionPublicKeyV1Schema = lazyZodSchema(() => z.string().check(z.refine(
    value => decodeCanonicalBase64UrlFixedLength(value, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) !== null,
)));

export const BrokerWebhookVerifierEndpointV1Schema = z.strictObject({
    routeId: DeploymentIdentifierV1Schema,
    endpointId: DeploymentIdentifierV1Schema,
    endpointRevision: DeploymentRevisionV1Schema,
});

export const BrokerEventWorkflowTriggerV1Schema = lazyZodSchema(() => z.strictObject({
    automationId: brokerIdentifierSchemaV1,
    triggerId: AutomationTriggerIdSchema,
    triggerRevision: AutomationTriggerRevisionSchema,
    automationTemplateVersion: z.optional(DeploymentRevisionV1Schema),
}));
export type BrokerEventWorkflowTriggerV1 = z.output<typeof BrokerEventWorkflowTriggerV1Schema>;

export const StoredWebhookEventPermissionV1Schema = lazyZodSchema(() => z.extend(BrokerPermissionRefV1Schema, {
    trigger: z.optional(BrokerEventWorkflowTriggerV1Schema),
    receiptPublicKey: z.optional(BrokerPermissionPublicKeyV1Schema),
}));
