import {
    BrokerEventWorkflowTriggerV1Schema, BrokerPermissionRefV1Schema, BrokerWebhookVerifierEndpointV1Schema,
    StoredWebhookEventPermissionV1Schema,
} from '../../broker/brokerPermissionReferenceV1.js';
import { BrokerRentalEventProofV1Schema } from '../../broker/brokerPermissionV1.js';
import { brokerDigestSchemaV1, brokerScopeFieldsV1, SignedBrokerEntryV1Schema } from '../../broker/brokerEntryV1.js';
import { PluginWebhookSignedVerifierKindV1Schema } from '../contributions/webhooks.js';
import { AutomationEventFilterRuleIndexV1Schema } from '../../automations/automationEventFilterV1.js';
import { AutomationOccurrenceKeyV1Schema } from '../../automations/automationOccurrenceKeyV1.js';
import { ActionExecuteFailureSchema } from '../../actions/actionExecutionResult.js';
import { encodeBase64 } from '../../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { PrivateBrokerCredentialBindingV1Schema } from '../../deployments/deploymentBrokerScopeV1.js';
import { DeploymentTargetLinkProviderContentV1Schema } from '../contributions/deploymentTargetRolesV1.js';
import { ScmCommitOidSchema } from '../../scm/commitPublication.js';
import { ScmBranchSourceRefSchema } from '../../scm/remoteNormalization.js';
import { DeploymentHostedCredentialPinV1Schema, PrivateBrokerCredentialEnvelopeV1Schema, SignedPrivateBrokerOperationV1Schema } from '../../deployments/deploymentActionsV1.js';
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
    repositoryOrigin: z.optional(z.string().check(z.url())),
    homeToken: z.optional(z.literal(true)),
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
export const BrokerRepositoryPushFactsV1Schema = lazyZodSchema(() => z.strictObject({
    repository: z.strictObject({ repositoryId: DeploymentIdentifierV1Schema, nameWithOwner: z.string(),
        baseUrl: z.string().check(z.url()), kind: z.string() }),
    ref: z.string(), after: ScmCommitOidSchema,
}));
/** A Home may request approvals for a token-only endpoint explicitly pinned by the Account. */
export const BrokerHomeVerifiedPushV1Schema = lazyZodSchema(() => z.extend(BrokerWebhookVerifierReferenceV1Schema, {
    homeVerifiedOccurrence: z.string().check(z.regex(/^[A-Za-z0-9._:-]{1,128}$/u)),
    push: BrokerRepositoryPushFactsV1Schema,
    eventPermissions: BrokerWebhookEventSubmissionV1Schema.shape.eventPermissions,
}));
export const OperatorSlackWebhookVerificationV1Schema = lazyZodSchema(() => z.strictObject({
    operator: z.literal('slack'),
    opaqueRouteId: DeploymentIdentifierV1Schema,
    rawBodyBase64: z.string().check(z.maxLength(PLUGIN_WEBHOOK_MAX_ENCODED_RAW_BODY_CHARS_V1)),
    headers: z.record(z.string(), z.string()),
}));
export const SharedGitHubWebhookVerifierReferenceV1Schema = lazyZodSchema(() => z.strictObject({
    ...brokerScopeFieldsV1(), operator: z.literal('github'), entryDigest: brokerDigestSchemaV1,
}));
export type SharedGitHubWebhookVerifierReferenceV1 = z.output<typeof SharedGitHubWebhookVerifierReferenceV1Schema>;
export const SharedGitHubWebhookVerificationV1Schema = lazyZodSchema(() => z.extend(SharedGitHubWebhookVerifierReferenceV1Schema, {
    rawBodyBase64: BrokerWebhookVerificationV1Schema.shape.rawBodyBase64,
    headers: BrokerWebhookVerificationV1Schema.shape.headers,
    event: z.optional(z.strictObject({
        accountId: DeploymentIdentifierV1Schema,
        endpoint: BrokerWebhookVerifierEndpointV1Schema,
        eventPermissions: BrokerWebhookEventSubmissionV1Schema.shape.eventPermissions,
    })),
}));
export const StoredSharedGitHubWebhookBindingV1Schema = lazyZodSchema(() => z.strictObject({
    reference: SharedGitHubWebhookVerifierReferenceV1Schema,
}));
/** One Account's permissions for the shared App, kept on that Account's endpoint. */
export const StoredEndpointEventPermissionsV1Schema = lazyZodSchema(() => z.array(StoredWebhookEventPermissionV1Schema));
export const BrokerWebhookVerificationResultV1Schema = z.strictObject({
    ok: z.literal(true), occurrenceId: z.string().check(z.regex(/^[A-Za-z0-9._:-]{1,128}$/u)),
    signedAt: z.optional(DeploymentTimestampV1Schema),
});

/** The minimum receipt coordinates Home needs after Broker admission of a signed push. */
export const BrokerHostedPushAdmissionV1Schema = lazyZodSchema(() => z.strictObject({
    operationId: DeploymentIdentifierV1Schema,
    accountId: DeploymentIdentifierV1Schema,
    teamId: z.optional(DeploymentIdentifierV1Schema),
    environmentId: DeploymentIdentifierV1Schema,
    targetLinkId: DeploymentIdentifierV1Schema,
    claim: DeploymentTargetLinkProviderContentV1Schema,
    source: z.strictObject({ id: DeploymentIdentifierV1Schema }),
    branch: ScmBranchSourceRefSchema,
    commitSha: ScmCommitOidSchema,
    credential: DeploymentHostedCredentialPinV1Schema,
}));
export type BrokerHostedPushAdmissionV1 = z.output<typeof BrokerHostedPushAdmissionV1Schema>;

const BrokerHostedPushEventAdmissionV1Schema = lazyZodSchema(() => z.extend(BrokerHostedPushAdmissionV1Schema, {
    trigger: BrokerEventWorkflowTriggerV1Schema,
}));
export type BrokerHostedPushEventAdmissionV1 = z.output<typeof BrokerHostedPushEventAdmissionV1Schema>;

export const BrokerHostedPushApprovalV1Schema = lazyZodSchema(() => z.strictObject({
    operationId: DeploymentIdentifierV1Schema,
    accountId: DeploymentIdentifierV1Schema,
    repositoryId: DeploymentIdentifierV1Schema,
    endpointId: DeploymentIdentifierV1Schema,
    trigger: BrokerEventWorkflowTriggerV1Schema,
    environmentId: DeploymentIdentifierV1Schema,
    targetLinkId: DeploymentIdentifierV1Schema,
    targetArtifactId: DeploymentIdentifierV1Schema,
    branch: ScmBranchSourceRefSchema,
    commitSha: ScmCommitOidSchema,
    credential: DeploymentHostedCredentialPinV1Schema,
    credentialDigest: brokerDigestSchemaV1,
}));
export type BrokerHostedPushApprovalV1 = z.output<typeof BrokerHostedPushApprovalV1Schema>;

export const BrokerHostedPushJobV1Schema = lazyZodSchema(() => z.strictObject({
    kind: z.literal('deployment.push'),
    operationId: DeploymentIdentifierV1Schema,
    observe: z.optional(z.literal(true)),
    cancel: z.optional(z.literal(true)),
}).check(z.refine(job => !job.observe || !job.cancel)));
export type BrokerHostedPushJobV1 = z.output<typeof BrokerHostedPushJobV1Schema>;

const BrokerWebhookFilterRejectedTriggerV1Schema = lazyZodSchema(() => z.extend(z.pick(BrokerEventWorkflowTriggerV1Schema, {
    automationId: true, triggerId: true, triggerRevision: true,
}), {
    filterRuleIndex: z.optional(AutomationEventFilterRuleIndexV1Schema),
}));
export type BrokerWebhookFilterRejectedTriggerV1 = z.output<typeof BrokerWebhookFilterRejectedTriggerV1Schema>;

/** The key one trigger keeps for this event on every computer. It names the source only as a digest. */
const BrokerWebhookTriggerOccurrenceV1Schema = lazyZodSchema(() => z.extend(z.pick(BrokerEventWorkflowTriggerV1Schema, {
    triggerId: true,
}), { occurrenceKey: AutomationOccurrenceKeyV1Schema }));
export type BrokerWebhookTriggerOccurrenceV1 = z.output<typeof BrokerWebhookTriggerOccurrenceV1Schema>;

const BrokerHostedPushRefusalV1Schema = lazyZodSchema(() => z.strictObject({
    trigger: BrokerEventWorkflowTriggerV1Schema,
    accountId: DeploymentIdentifierV1Schema,
    endpointId: DeploymentIdentifierV1Schema,
    failure: ActionExecuteFailureSchema,
}));
export type BrokerHostedPushRefusalV1 = z.output<typeof BrokerHostedPushRefusalV1Schema>;

export const BrokerWebhookEventResultV1Schema = lazyZodSchema(() => z.extend(BrokerWebhookVerificationResultV1Schema, {
    workflowTriggers: z.array(BrokerEventWorkflowTriggerV1Schema),
    rentalEvents: z.optional(z.array(BrokerRentalEventProofV1Schema)),
    filterRejectedTriggers: z.optional(z.array(BrokerWebhookFilterRejectedTriggerV1Schema)),
    triggerOccurrences: z.optional(z.array(BrokerWebhookTriggerOccurrenceV1Schema)),
    hostedPush: z.optional(z.array(BrokerHostedPushEventAdmissionV1Schema)),
    hostedPushRefusals: z.optional(z.array(BrokerHostedPushRefusalV1Schema)),
    hostedPushApprovals: z.optional(z.array(BrokerHostedPushApprovalV1Schema)),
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
export const StoredPrivateWebhookBindingV1Schema = lazyZodSchema(() => z.strictObject({
    reference: z.union([PrivateWebhookBrokerReferenceV1Schema, BrokerWebhookVerifierReferenceV1Schema]), active: z.boolean(),
    signedVerifierEntry: z.optional(SignedBrokerEntryV1Schema),
    eventPermissions: z.optional(z.array(StoredWebhookEventPermissionV1Schema)),
    repositoryRegistration: z.optional(z.strictObject({ operationId: z.uuid(), confirmed: z.boolean() })),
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
