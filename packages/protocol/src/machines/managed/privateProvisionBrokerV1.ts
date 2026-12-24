import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { AutomationScheduleOccurrenceEvidenceV1Schema } from '../../automations/automationOccurrenceV1.js';
import { AutomationScheduleTriggerInputSchema } from '../../automations/automationTriggerDefinition.js';
import { AutomationTriggerIdSchema } from '../../automations/automationTriggerIdentity.js';
import { ArmedWorkflowRunMaterialV1Schema } from '../../automations/automationArmedWorkflowMaterialV1.js';
import { HostedRestrictedRunDeliveryV2Schema } from '../../automations/automationApiV3.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';
import { openXWingBoxV1WithPortableKem, sealXWingBoxV1, type PrivateBrokerPublicKeyV1 } from '../../crypto/xWingBoxV1.js';
import { loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, verifyAccountMlDsa65 } from '../../crypto/accountMlDsa65.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { PrivateBrokerCredentialEnvelopeV1Schema } from '../../deployments/deploymentActionsV1.js';
import { DeploymentDigestV1Schema, DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema, DeploymentTimestampV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
import { RestrictedArmingDelegationV1Schema } from '../../deployments/machineSecretGrantV1.js';
import { MachineInstallationBindingV2Schema } from '../identity/machineInstallationBindingV1.js';
import { MachineInstallationPublicFactsV1Schema } from '../identity/installationKeySchemas.js';
import { decodeCanonicalBase64UrlFixedLength } from '../peer/mediation/strictBase64Url.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { HomeComputeSizeV1Schema } from './homeComputeV1.js';
import { AcquireResultV1Schema } from './providerFactsV1.js';

export const PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1 = '/v1/private/managed-machines/arm';
export const PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1 = '/v1/private/managed-machines/provision';
export const PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1 = '/v3/automations/private-provision-arm/withdraw';

const canonicalKey = (length: number) => z.string().check(z.refine(value =>
  decodeCanonicalBase64UrlFixedLength(value, length) !== null));

const enrollmentAudience = () => ({
  brokerId: DeploymentIdentifierV1Schema,
  homeId: DeploymentIdentifierV1Schema,
  accountId: DeploymentIdentifierV1Schema,
  fundingGrantId: DeploymentIdentifierV1Schema,
});

export const PrivateProvisionBrokerEnrollmentPackageV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  ...enrollmentAudience(),
  wrappingKey: z.strictObject({
    keyId: DeploymentIdentifierV1Schema,
    publicKey: canonicalKey(XWING_DRAFT11_PUBLIC_KEY_BYTES),
  }),
  accountSigningPublicKey: canonicalKey(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
  /** The longest time the operator lets one computer run; the person signs it with each Workflow. */
  maxLeaseSeconds: DeploymentRevisionV1Schema,
}));
export type PrivateProvisionBrokerEnrollmentPackageV1 = z.infer<typeof PrivateProvisionBrokerEnrollmentPackageV1Schema>;

const armScope = () => ({
  v: z.literal(1),
  ...enrollmentAudience(),
  armId: DeploymentIdentifierV1Schema,
  automationId: RestrictedArmingDelegationV1Schema.shape.automationId,
  templateVersion: RestrictedArmingDelegationV1Schema.shape.templateVersion,
  presetId: RestrictedArmingDelegationV1Schema.shape.presetId,
  runId: z.uuid(),
  operationId: z.uuid(),
  managedId: z.uuid(),
  triggerId: AutomationTriggerIdSchema,
  trigger: AutomationScheduleTriggerInputSchema.check(z.refine(trigger =>
    trigger.enabled && trigger.schedule.kind === 'once')),
  /** The computer the person allows, readable by the Home: one it provides, its size, and who pays (a Team, or the person's own plan). */
  funding: z.strictObject({ kind: z.literal('home'), size: HomeComputeSizeV1Schema, teamId: z.optional(DeploymentIdentifierV1Schema) }),
  maxLeaseSeconds: DeploymentRevisionV1Schema,
  setupDigest: DeploymentDigestV1Schema,
  issuedAt: DeploymentTimestampV1Schema,
  armingDelegation: RestrictedArmingDelegationV1Schema,
});

export const PrivateProvisionBrokerArmV1Schema = lazyZodSchema(() => z.strictObject({
  ...armScope(),
  envelope: PrivateBrokerCredentialEnvelopeV1Schema,
  accountSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}).check(z.refine(({ armingDelegation, armId, homeId, accountId, automationId, templateVersion, presetId }) =>
  armingDelegation.armingGrantId === armId && armingDelegation.homeId === homeId
  && armingDelegation.accountId === accountId && armingDelegation.automationId === automationId
  && armingDelegation.templateVersion === templateVersion && armingDelegation.presetId === presetId
  && armingDelegation.delegate.kind === 'home' && armingDelegation.delegate.keyId === armId)));
export type PrivateProvisionBrokerArmV1 = z.infer<typeof PrivateProvisionBrokerArmV1Schema>;
type ArmScope = Omit<PrivateProvisionBrokerArmV1, 'envelope' | 'accountSignature'>;

export const PrivateProvisionBrokerArmAcceptedV1Schema = lazyZodSchema(() => z.strictObject({ state: z.literal('armed') }));

const privateMaterial = lazyZodSchema(() => z.strictObject({
  material: ArmedWorkflowRunMaterialV1Schema,
  delegateSigningSeed: canonicalKey(32),
}));
type PrivateMaterial = z.infer<typeof privateMaterial>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const purpose = 'private-provision-broker';

function envelopeContext(scope: ArmScope, keyId: string): Uint8Array {
  return textEncoder.encode(createCanonicalJsonSigningInput({ scope, keyId }));
}

export function createPrivateProvisionBrokerArmSigningInputV1(arm: Omit<PrivateProvisionBrokerArmV1, 'accountSignature'>): Uint8Array {
  return textEncoder.encode(`happier:private-provision-broker:arm:v1\0${createCanonicalJsonSigningInput(arm)}`);
}

export async function verifyPrivateProvisionBrokerArmV1(
  arm: PrivateProvisionBrokerArmV1, accountSigningPublicKey: string,
): Promise<boolean> {
  const { accountSignature, ...unsigned } = arm;
  const signature = decodeCanonicalBase64UrlFixedLength(accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const key = decodeCanonicalBase64UrlFixedLength(accountSigningPublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  return signature !== null && key !== null && await verifyAccountMlDsa65(
    createPrivateProvisionBrokerArmSigningInputV1(unsigned), signature, key,
  );
}

const withdrawalScope = () => ({
  v: z.literal(1),
  brokerId: DeploymentIdentifierV1Schema,
  homeId: DeploymentIdentifierV1Schema,
  accountId: DeploymentIdentifierV1Schema,
  armId: DeploymentIdentifierV1Schema,
  automationId: RestrictedArmingDelegationV1Schema.shape.automationId,
  templateVersion: RestrictedArmingDelegationV1Schema.shape.templateVersion,
  triggerId: AutomationTriggerIdSchema,
});

/** Encrypted Workflow definition metadata retained by the installed Account for withdrawal. */
export const PrivateProvisionBrokerArmReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...withdrawalScope(),
  delegatePublicKey: canonicalKey(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
}));
export type PrivateProvisionBrokerArmReferenceV1 = z.infer<typeof PrivateProvisionBrokerArmReferenceV1Schema>;

export const PrivateProvisionBrokerArmWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
  ...withdrawalScope(),
  operation: z.literal('withdraw'),
  issuedAt: DeploymentTimestampV1Schema,
  accountSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}));
export type PrivateProvisionBrokerArmWithdrawalV1 = z.infer<typeof PrivateProvisionBrokerArmWithdrawalV1Schema>;

export function createPrivateProvisionBrokerArmWithdrawalSigningInputV1(
  withdrawal: Omit<PrivateProvisionBrokerArmWithdrawalV1, 'accountSignature'>,
): Uint8Array {
  return textEncoder.encode(`happier:private-provision-broker:withdraw:v1\0${createCanonicalJsonSigningInput(withdrawal)}`);
}

export const PrivateProvisionBrokerArmWithdrawalReceiptV1Schema = lazyZodSchema(() => z.strictObject({
  ...withdrawalScope(),
  state: z.literal('withdrawn'),
  receiptSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}));
export type PrivateProvisionBrokerArmWithdrawalReceiptV1 = z.infer<typeof PrivateProvisionBrokerArmWithdrawalReceiptV1Schema>;

export function createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1(
  receipt: Omit<PrivateProvisionBrokerArmWithdrawalReceiptV1, 'receiptSignature'>,
): Uint8Array {
  return textEncoder.encode(`happier:private-provision-broker:withdrawal-receipt:v1\0${createCanonicalJsonSigningInput(receipt)}`);
}

export async function verifyPrivateProvisionBrokerArmWithdrawalReceiptV1(
  receipt: PrivateProvisionBrokerArmWithdrawalReceiptV1, arm: PrivateProvisionBrokerArmReferenceV1,
): Promise<boolean> {
  if (receipt.brokerId !== arm.brokerId || receipt.homeId !== arm.homeId || receipt.accountId !== arm.accountId
    || receipt.armId !== arm.armId || receipt.automationId !== arm.automationId
    || receipt.templateVersion !== arm.templateVersion || receipt.triggerId !== arm.triggerId) return false;
  const { receiptSignature, ...received } = receipt;
  const signature = decodeCanonicalBase64UrlFixedLength(receiptSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const key = decodeCanonicalBase64UrlFixedLength(arm.delegatePublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  return signature !== null && key !== null && await verifyAccountMlDsa65(
    createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1(received), signature, key,
  );
}

/** Covers the sealed setup with its random copy key, so the Home can't tell which setup a digest belongs to. */
export function digestPrivateProvisionBrokerSetupV1(
  scopedPreset: NonNullable<z.infer<typeof ArmedWorkflowRunMaterialV1Schema>['scopedPreset']>,
): string {
  return `sha256:${computeSha256HexDigest(createCanonicalJsonSigningInput(scopedPreset))}`;
}

export async function sealPrivateProvisionBrokerArmV1(
  key: PrivateBrokerPublicKeyV1, scope: ArmScope, input: PrivateMaterial, randomBytes: (length: number) => Uint8Array,
) {
  const plaintext = textEncoder.encode(createCanonicalJsonSigningInput(input));
  try {
    const sealed = sealXWingBoxV1({ plaintext, recipientPublicKey: key.publicKey,
      purpose, context: envelopeContext(scope, key.keyId), kem: await loadXWingDraft11(), randomBytes });
    return { keyId: key.keyId, ciphertext: encodeBase64(sealed, 'base64url') };
  } finally {
    plaintext.fill(0);
  }
}

export async function openPrivateProvisionBrokerArmV1(
  key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>, arm: PrivateProvisionBrokerArmV1,
): Promise<PrivateMaterial | null> {
  const { envelope, accountSignature: _signature, ...scope } = arm;
  if (key.keyId !== envelope.keyId) return null;
  try {
    const bytes = decodeBase64(envelope.ciphertext, 'base64url');
    if (encodeBase64(bytes, 'base64url') !== envelope.ciphertext) return null;
    const plaintext = await openXWingBoxV1WithPortableKem({
      envelope: bytes, recipient: { publicKey: key.publicKey, secretKey: key.privateKey },
      purpose, context: envelopeContext(scope, key.keyId),
    });
    if (!plaintext) return null;
    try {
      const parsed = privateMaterial.safeParse(JSON.parse(textDecoder.decode(plaintext)));
      return parsed.success ? parsed.data : null;
    } finally {
      plaintext.fill(0);
    }
  } catch {
    return null;
  }
}

const operationCorrelation = () => ({
  v: z.literal(1),
  brokerId: DeploymentIdentifierV1Schema,
  operationId: z.uuid(),
  armId: DeploymentIdentifierV1Schema,
  triggerId: AutomationTriggerIdSchema,
  occurrence: AutomationScheduleOccurrenceEvidenceV1Schema,
  runId: DeploymentIdentifierV1Schema,
  managedId: DeploymentIdentifierV1Schema,
});

export const PrivateProvisionBrokerOperationRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...operationCorrelation(), operation: z.literal('managed.provision'),
  /** An entry of the Home's provider list, by name only: the Broker takes everything else from its own list. */
  provider: DeploymentIdentifierV1Schema,
  leaseExpiresAt: z.number().check(z.int(), z.positive()),
}));
export type PrivateProvisionBrokerOperationRequestV1 = z.infer<typeof PrivateProvisionBrokerOperationRequestV1Schema>;

/**
 * Home returns only the existing restricted-enrollment bearer after it has
 * consumed the broker-signed receipt. The broker reloads every other fact
 * from its protected operation record before using its fixed native executor.
 */
export const PrivateProvisionBrokerOperationCompletionV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  operation: z.literal('managed.provision.complete'),
  brokerId: DeploymentIdentifierV1Schema,
  armId: DeploymentIdentifierV1Schema,
  operationId: z.uuid(),
  runId: DeploymentIdentifierV1Schema,
  managedId: z.uuid(),
  token: z.string().check(z.minLength(1)),
  intentRevision: DeploymentRevisionV1Schema,
}));
export type PrivateProvisionBrokerOperationCompletionV1 = z.infer<typeof PrivateProvisionBrokerOperationCompletionV1Schema>;

/** Durable broker acknowledgement after its fixed native registration completes. */
export const PrivateProvisionBrokerOperationCompletionAcceptedV1Schema = lazyZodSchema(() => z.strictObject({
  state: z.literal('completed'),
}));
export type PrivateProvisionBrokerOperationCompletionAcceptedV1 = z.infer<typeof PrivateProvisionBrokerOperationCompletionAcceptedV1Schema>;

const lifecycleCorrelation = () => ({
  v: z.literal(1),
  brokerId: DeploymentIdentifierV1Schema,
  operationId: z.uuid(),
  armId: DeploymentIdentifierV1Schema,
  runId: DeploymentIdentifierV1Schema,
  managedId: z.uuid(),
});

/**
 * Home can name an admitted operation, but cannot select a native resource,
 * deadline, credential, or provider action. The broker reloads those facts.
 */
export const PrivateProvisionBrokerLifecycleRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...lifecycleCorrelation(),
  operation: z.literal('managed.lifecycle'),
  intent: z.enum(['start', 'stop', 'cleanup']),
  erasureAccountId: z.optional(DeploymentIdentifierV1Schema),
}).check(z.refine(request => request.erasureAccountId === undefined || request.intent === 'cleanup')));
export type PrivateProvisionBrokerLifecycleRequestV1 = z.infer<typeof PrivateProvisionBrokerLifecycleRequestV1Schema>;

export const PrivateProvisionBrokerLifecycleResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ state: z.literal('started') }),
  z.strictObject({ state: z.literal('stopped') }),
  z.strictObject({ state: z.literal('cleaned'), providerResource: z.optional(StrictJsonValueSchema) }),
  z.strictObject({ state: z.literal('cleanup_pending'), reason: z.literal('private_allocation_active') }),
]));
export type PrivateProvisionBrokerLifecycleResultV1 = z.infer<typeof PrivateProvisionBrokerLifecycleResultV1Schema>;

export const PrivateProvisionBrokerOperationReceiptV1Schema = lazyZodSchema(() => z.strictObject({
  ...operationCorrelation(),
  // Broker-clock deadline. Home may schedule a sweep from this signed fact but
  // cannot authorize expiry or extend the allocation.
  expiresAt: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  allocationCorrelationDigest: DeploymentDigestV1Schema,
  nativeResult: AcquireResultV1Schema,
  installation: MachineInstallationPublicFactsV1Schema,
  installationBinding: MachineInstallationBindingV2Schema,
  hostedRunDelivery: HostedRestrictedRunDeliveryV2Schema,
  receiptSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}));
export type PrivateProvisionBrokerOperationReceiptV1 = z.infer<typeof PrivateProvisionBrokerOperationReceiptV1Schema>;

/** Only the Broker says that a provider certainly made nothing; the Home then names the next entry for the same operation. */
export const PrivateProvisionBrokerOperationResultV1Schema = lazyZodSchema(() => z.union([
  PrivateProvisionBrokerOperationReceiptV1Schema,
  z.strictObject({ state: z.literal('nothing_made'), code: z.string().check(z.minLength(1)) }),
]));

export function createPrivateProvisionBrokerReceiptSigningInputV1(
  receipt: Omit<PrivateProvisionBrokerOperationReceiptV1, 'receiptSignature'>,
): Uint8Array {
  return textEncoder.encode(`happier:private-provision-broker:receipt:v1\0${createCanonicalJsonSigningInput(receipt)}`);
}

export async function verifyPrivateProvisionBrokerOperationReceiptV1(
  receipt: PrivateProvisionBrokerOperationReceiptV1, arm: PrivateProvisionBrokerArmV1,
): Promise<boolean> {
  if (receipt.brokerId !== arm.brokerId || receipt.armId !== arm.armId || receipt.triggerId !== arm.triggerId
    || receipt.runId !== arm.runId || receipt.operationId !== arm.operationId || receipt.managedId !== arm.managedId
    || arm.trigger.schedule.kind !== 'once' || receipt.occurrence.scheduledFor !== arm.trigger.schedule.scheduledAt) return false;
  const { receiptSignature, ...received } = receipt;
  const signature = decodeCanonicalBase64UrlFixedLength(receiptSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const key = decodeCanonicalBase64UrlFixedLength(arm.armingDelegation.delegate.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  return signature !== null && key !== null && await verifyAccountMlDsa65(
    createPrivateProvisionBrokerReceiptSigningInputV1(received), signature, key,
  );
}
