import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { PrivateBrokerCredentialBindingV1Schema } from '../../deployments/deploymentBrokerScopeV1.js';
import { PrivateBrokerCredentialEnvelopeV1Schema, SignedPrivateBrokerOperationV1Schema } from '../../deployments/deploymentActionsV1.js';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PLUGIN_WEBHOOK_MAX_ENCODED_RAW_BODY_CHARS_V1 } from './deliveryV1.js';

export const HOME_PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1 = '/v1/plugins/webhooks/private-credential';
export const PRIVATE_WEBHOOK_CREDENTIAL_PATH_V1 = '/v1/private/webhooks/credential';
export const PRIVATE_WEBHOOK_VERIFICATION_PATH_V1 = '/v1/private/webhooks/verify';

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
    reference: PrivateWebhookBrokerReferenceV1Schema, active: z.boolean(),
}));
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
