import {
    BrokerEventWorkflowTriggerV1Schema, BrokerPermissionRefV1Schema, BrokerWebhookVerifierEndpointV1Schema,
    StoredWebhookEventPermissionV1Schema,
} from '../../broker/brokerPermissionReferenceV1.js';
import { brokerDigestSchemaV1, brokerScopeFieldsV1, SignedBrokerEntryV1Schema } from '../../broker/brokerEntryV1.js';
import { PluginWebhookSignedVerifierKindV1Schema } from '../contributions/webhooks.js';
import { encodeBase64 } from '../../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { PrivateBrokerCredentialBindingV1Schema } from '../../deployments/deploymentBrokerScopeV1.js';
import { PrivateBrokerCredentialEnvelopeV1Schema, SignedPrivateBrokerOperationV1Schema } from '../../deployments/deploymentActionsV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PLUGIN_WEBHOOK_MAX_ENCODED_RAW_BODY_CHARS_V1, PluginWebhookDeliveryContentV1Schema } from './deliveryV1.js';

export const HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1 = '/v1/plugins/webhooks/private-credential';
export const PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1 = '/v1/private/webhooks/credential';
export const PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 = '/v1/private/webhooks/verify';

export const BROKER_WEBHOOK_VERIFIER_AUTHENTICATION_MODE_V1 = 'webhook';
export const BrokerWebhookVerifierSettingsV1Schema = lazyZodSchema(() => z.extend(BrokerWebhookVerifierEndpointV1Schema, {
    kind: PluginWebhookSignedVerifierKindV1Schema,
    // A retry can target the Broker successor while Home still names this original pin.
    homeEntryDigest: z.optional(brokerDigestSchemaV1),
}));
export function encodeWebhookSigningSecretV1(kind: string | undefined, bytes: Uint8Array): string {
    if (bytes.byteLength !== 32) throw new TypeError('Plugin webhook signing secret requires exactly 32 bytes');
    return kind === 'standard_webhooks_v1' ? `whsec_${encodeBase64(bytes, 'base64')}` : encodeBase64(bytes, 'base64url');
}

export const BrokerWebhookVerifierReferenceV1Schema = lazyZodSchema(() => z.strictObject({
    ...brokerScopeFieldsV1(), accountId: DeploymentIdentifierV1Schema,
    endpoint: BrokerWebhookVerifierEndpointV1Schema, verifierEntryDigest: brokerDigestSchemaV1,
}));
export type BrokerWebhookVerifierReferenceV1 = z.output<typeof BrokerWebhookVerifierReferenceV1Schema>;
export const BrokerWebhookVerificationV1Schema = lazyZodSchema(() => z.extend(BrokerWebhookVerifierReferenceV1Schema, {
    rawBodyBase64: z.string().check(z.maxLength(PLUGIN_WEBHOOK_MAX_ENCODED_RAW_BODY_CHARS_V1)),
    headers: z.record(z.string(), z.string()),
}));
export const BrokerWebhookEventSubmissionV1Schema = lazyZodSchema(() => z.extend(BrokerWebhookVerificationV1Schema, {
    eventPermissions: z.array(BrokerPermissionRefV1Schema).check(z.minLength(1)),
}));
export const OperatorSlackWebhookVerificationV1Schema = lazyZodSchema(() => z.strictObject({
    operator: z.literal('slack'),
    opaqueRouteId: DeploymentIdentifierV1Schema,
    rawBodyBase64: z.string().check(z.maxLength(PLUGIN_WEBHOOK_MAX_ENCODED_RAW_BODY_CHARS_V1)),
    headers: z.record(z.string(), z.string()),
}));
export const BrokerWebhookVerificationResultV1Schema = z.strictObject({
    ok: z.literal(true), occurrenceId: z.string().check(z.regex(/^[A-Za-z0-9._:-]{1,128}$/u)),
    signedAt: z.optional(DeploymentTimestampV1Schema),
});

export const BrokerWebhookEventResultV1Schema = lazyZodSchema(() => z.extend(BrokerWebhookVerificationResultV1Schema, {
    workflowTriggers: z.array(BrokerEventWorkflowTriggerV1Schema),
}));

export const PrivateWebhookBrokerPinSchema = z.strictObject({
    provider: z.literal('github-hmac'), routeId: DeploymentIdentifierV1Schema,
    endpointId: DeploymentIdentifierV1Schema, endpointRevision: DeploymentRevisionV1Schema,
});
export type PrivateWebhookBrokerPin = z.output<typeof PrivateWebhookBrokerPinSchema>;

const scope = () => ({ ...PrivateBrokerCredentialBindingV1Schema.shape, ...PrivateWebhookBrokerPinSchema.shape });
const signedScope = () => ({ ...scope(), issuedAt: DeploymentTimestampV1Schema, expiresAt: DeploymentTimestampV1Schema });
export const SignedPrivateWebhookCredentialV1Schema = lazyZodSchema(() => z.strictObject({
    request: z.discriminatedUnion('operation', [
        z.strictObject({ ...signedScope(), operation: z.literal('webhook.enroll'), envelope: PrivateBrokerCredentialEnvelopeV1Schema }),
        z.strictObject({ ...signedScope(), operation: z.literal('webhook.rotate'), envelope: PrivateBrokerCredentialEnvelopeV1Schema }),
        z.strictObject({ ...signedScope(), operation: z.literal('webhook.withdraw') }),
    ]),
    signature: SignedPrivateBrokerOperationV1Schema.shape.signature,
}));
export const PrivateWebhookVerificationV1Schema = lazyZodSchema(() => z.strictObject({ ...scope(),
    rawBodyBase64: z.string().check(z.maxLength(PLUGIN_WEBHOOK_MAX_ENCODED_RAW_BODY_CHARS_V1)),
    signature: z.string().check(z.regex(/^sha256=[0-9a-f]{64}$/u)),
}));

export const PrivateWebhookBrokerReferenceV1Schema = lazyZodSchema(() => z.strictObject(scope()));
export type PrivateWebhookBrokerReferenceV1 = z.output<typeof PrivateWebhookBrokerReferenceV1Schema>;
export const StoredPrivateWebhookBindingV1Schema = lazyZodSchema(() => z.strictObject({
    reference: z.union([PrivateWebhookBrokerReferenceV1Schema, BrokerWebhookVerifierReferenceV1Schema]), active: z.boolean(),
    signedVerifierEntry: z.optional(SignedBrokerEntryV1Schema),
    eventPermissions: z.optional(z.array(StoredWebhookEventPermissionV1Schema)),
}));
export type StoredPrivateWebhookReferenceV1 = z.output<typeof StoredPrivateWebhookBindingV1Schema>['reference'];
export const PrivateWebhookCredentialResultV1Schema = z.strictObject({ ok: z.literal(true) });

export const PrivateWebhookVerificationResultV1Schema = z.strictObject({
    ok: z.literal(true), occurrenceId: z.string().check(z.regex(/^[0-9a-f]{64}$/u)),
});

export const PrivateWebhookEnrollmentPackageV1Schema = z.strictObject({
    v: z.literal(1), binding: PrivateBrokerCredentialBindingV1Schema, target: PrivateWebhookBrokerPinSchema,
    wrappingKey: z.strictObject({ keyId: DeploymentIdentifierV1Schema, publicKey: z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u)) }),
    proofLifetimeMs: DeploymentRevisionV1Schema,
    accountSigningPublicKey: z.string().check(z.regex(/^[A-Za-z0-9_-]+$/u)),
});

export function createPrivateWebhookSigningInputV1(request: z.output<typeof SignedPrivateWebhookCredentialV1Schema>['request']) {
    return new TextEncoder().encode(`happier:private-deployment-broker:webhook:v1\0${createCanonicalJsonSigningInput(request)}`);
}

/**
 * The original inner delivery version remains readable by deployed Machines.
 * An older Machine must refuse a Broker-selected delivery rather than drop
 * an unfamiliar field and open it to every trigger on the endpoint.
 */
export const PluginWebhookBrokerSealedContentV2Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  v: z.literal(2),
  delivery: PluginWebhookDeliveryContentV1Schema,
  brokerWorkflowTriggers: z.readonly(z.array(BrokerEventWorkflowTriggerV1Schema).check(z.minLength(1))),
})));
export type PluginWebhookBrokerSealedContentV2 = z.infer<typeof PluginWebhookBrokerSealedContentV2Schema>;
