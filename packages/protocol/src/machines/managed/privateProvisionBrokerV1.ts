import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { HomeConnectionDescriptorV1Schema } from '../../auth/homeConnectionDescriptorV1.js';
import { AutomationScheduleTriggerInputSchema } from '../../automations/automationTriggerDefinition.js';
import { AutomationOccurredAtV1Schema } from '../../automations/automationOccurredAtV1.js';
import { AutomationTriggerIdSchema } from '../../automations/automationTriggerIdentity.js';
import { ArmedWorkflowRunMaterialV1Schema } from '../../automations/automationArmedWorkflowMaterialV1.js';
import { HostedRestrictedRunDeliveryV2Schema } from '../../automations/automationApiV3.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';
import { openXWingBoxV1WithPortableKem, sealXWingBoxV1, type PrivateBrokerPublicKeyV1 } from '../../crypto/xWingBoxV1.js';
import { loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, signAccountMlDsa65, verifyAccountMlDsa65 } from '../../crypto/accountMlDsa65.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { PrivateBrokerCredentialEnvelopeV1Schema } from '../../deployments/deploymentActionsV1.js';
import { DeploymentDigestV1Schema, DeploymentIdentifierV1Schema, DeploymentTimestampV1Schema, DeploymentRevisionV1Schema } from '../../deployments/deploymentIdentifiersV1.js';
import { derivePrivateBrokerOccurrenceIdV1 } from '../../deployments/privateBrokerOccurrenceIdV1.js';
import { RestrictedArmingDelegationV1Schema } from '../../deployments/machineSecretGrantV1.js';
import { MachineInstallationBindingV2Schema } from '../identity/machineInstallationBindingV1.js';
import { MachineInstallationPublicFactsV1Schema } from '../identity/installationKeySchemas.js';
import { decodeCanonicalBase64UrlFixedLength } from '../peer/mediation/strictBase64Url.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';
import { HomeComputeSizeV1Schema } from './homeComputeV1.js';
import { AcquireResultV1Schema } from './providerFactsV1.js';

export const PRIVATE_PROVISION_BROKER_ARM_HTTP_PATH_V1 = '/v1/private/managed-machines/arm';
export const PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1 = '/v1/private/managed-machines/provision';
export const PRIVATE_PROVISION_BROKER_KEY_HTTP_PATH_V1 = '/v1/private/managed-machines/key';
export const PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1 = '/v3/automations/private-provision-broker/key';
export const PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1 = '/v3/automations/private-provision-arm';
export const PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1 = '/v3/automations/private-provision-arm/withdraw';

const canonicalKey = (length: number) => z.string().check(z.refine(value =>
  decodeCanonicalBase64UrlFixedLength(value, length) !== null));

const audience = () => ({
  brokerId: DeploymentIdentifierV1Schema,
  homeId: DeploymentIdentifierV1Schema,
  accountId: DeploymentIdentifierV1Schema,
});

/** The Broker's own public key. Whoever chooses it decides who can read what is sealed to it. */
export const PrivateProvisionBrokerPublicKeyV1Schema = lazyZodSchema(() => z.strictObject({
  brokerId: DeploymentIdentifierV1Schema,
  keyId: DeploymentIdentifierV1Schema,
  publicKey: canonicalKey(XWING_DRAFT11_PUBLIC_KEY_BYTES),
}));
export type PrivateProvisionBrokerPublicKeyV1 = z.infer<typeof PrivateProvisionBrokerPublicKeyV1Schema>;

/** What an Account remembers of a Broker's key, and what a person can compare. */
export function digestPrivateProvisionBrokerPublicKeyV1(key: PrivateProvisionBrokerPublicKeyV1): string {
  return `sha256:${computeSha256HexDigest(createCanonicalJsonSigningInput(key))}`;
}

/**
 * The longest one computer of a signed Workflow may exist. The provider ends it then, so a Home that stops
 * looking after it can cost its operator one day at most.
 */
export const PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 = 24 * 60 * 60;

const armScope = () => ({
  v: z.literal(1),
  ...audience(),
  armId: DeploymentIdentifierV1Schema,
  automationId: RestrictedArmingDelegationV1Schema.shape.automationId,
  templateVersion: RestrictedArmingDelegationV1Schema.shape.templateVersion,
  presetId: RestrictedArmingDelegationV1Schema.shape.presetId,
  triggerId: AutomationTriggerIdSchema,
  trigger: AutomationScheduleTriggerInputSchema.check(z.refine(trigger => trigger.enabled)),
  /** No due time lies before this one. The times of an interval are counted from it. */
  startsAt: DeploymentTimestampV1Schema,
  /** Where the computer finds its Home. */
  home: HomeConnectionDescriptorV1Schema,
  accountSigningPublicKey: canonicalKey(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
  /** Only the matching secret, kept with the encrypted Workflow, can turn this arm off. It outlives a new Account key. */
  withdrawalPublicKey: canonicalKey(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
  /** The computer the person allows, readable by the Home: one it provides, its size, and who pays (a Team, or the person's own plan). */
  funding: z.strictObject({ kind: z.literal('home'), size: HomeComputeSizeV1Schema, teamId: z.optional(DeploymentIdentifierV1Schema) }),
  maxLeaseSeconds: DeploymentRevisionV1Schema.check(z.maximum(PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1)),
  setupDigest: DeploymentDigestV1Schema,
  issuedAt: DeploymentTimestampV1Schema,
  armingDelegation: RestrictedArmingDelegationV1Schema,
});

export const PrivateProvisionBrokerArmV1Schema = lazyZodSchema(() => z.strictObject({
  ...armScope(),
  envelope: PrivateBrokerCredentialEnvelopeV1Schema,
  accountSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}).check(z.refine(({ armingDelegation, armId, homeId, accountId, automationId, templateVersion, presetId, home }) =>
  home.homeServerIdentityId === homeId && armingDelegation.armingGrantId === armId && armingDelegation.homeId === homeId
  && armingDelegation.accountId === accountId && armingDelegation.automationId === automationId
  && armingDelegation.templateVersion === templateVersion && armingDelegation.presetId === presetId
  && armingDelegation.delegate.kind === 'home' && armingDelegation.delegate.keyId === armId)));
export type PrivateProvisionBrokerArmV1 = z.infer<typeof PrivateProvisionBrokerArmV1Schema>;
type ArmScope = Omit<PrivateProvisionBrokerArmV1, 'envelope' | 'accountSignature'>;

export const PrivateProvisionBrokerArmAcceptedV1Schema = lazyZodSchema(() => z.strictObject({ state: z.literal('armed') }));

const privateMaterialEnvelope = lazyZodSchema(() => z.strictObject({
  material: z.unknown(),
  delegateSigningSeed: canonicalKey(32),
}));
type PrivateMaterial = Readonly<{
  material: z.infer<typeof ArmedWorkflowRunMaterialV1Schema>;
  delegateSigningSeed: string;
}>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });
const purpose = 'private-provision-broker';

function envelopeContext(scope: ArmScope, keyId: string): Uint8Array {
  return textEncoder.encode(createCanonicalJsonSigningInput({ scope, keyId }));
}

export function createPrivateProvisionBrokerArmSigningInputV1(arm: Omit<PrivateProvisionBrokerArmV1, 'accountSignature'>): Uint8Array {
  return textEncoder.encode(`happier:private-provision-broker:arm:v1\0${createCanonicalJsonSigningInput(arm)}`);
}

/**
 * The signature is checked with the key the arm itself names. That proves the arm is whole, not who the person is:
 * a Home compares that key with the Account's current one, and a Broker has no other word on it.
 */
export async function verifyPrivateProvisionBrokerArmV1(arm: PrivateProvisionBrokerArmV1): Promise<boolean> {
  const { accountSignature, ...unsigned } = arm;
  const signature = decodeCanonicalBase64UrlFixedLength(accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const key = decodeCanonicalBase64UrlFixedLength(arm.accountSigningPublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  return signature !== null && key !== null && await verifyAccountMlDsa65(
    createPrivateProvisionBrokerArmSigningInputV1(unsigned), signature, key,
  );
}

const armAuthorizationScope = () => ({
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

export const PrivateProvisionBrokerArmWithdrawalV1Schema = lazyZodSchema(() => z.strictObject({
  ...armAuthorizationScope(),
  operation: z.literal('withdraw'),
  issuedAt: DeploymentTimestampV1Schema,
  withdrawalSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}));
export type PrivateProvisionBrokerArmWithdrawalV1 = z.infer<typeof PrivateProvisionBrokerArmWithdrawalV1Schema>;

export const PrivateProvisionBrokerPressV1Schema = lazyZodSchema(() => z.strictObject({
  ...armAuthorizationScope(),
  pressedAt: AutomationOccurredAtV1Schema,
  pressSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}));
export type PrivateProvisionBrokerPressV1 = z.infer<typeof PrivateProvisionBrokerPressV1Schema>;

function armAuthorizationInput(purpose: 'withdraw' | 'press', payload: ArmAuthorizationScope): Uint8Array {
  return textEncoder.encode(`happier:private-provision-broker:${purpose}:v1\0${createCanonicalJsonSigningInput(payload)}`);
}

async function signArmAuthorization<T extends object>(
  { delegatePublicKey: _delegate, withdrawalSigningSeed, withdrawalPending: _pending, ...scope }: PrivateProvisionBrokerArmReferenceV1,
  purpose: 'withdraw' | 'press', fields: T, randomBytes: (length: number) => Uint8Array,
) {
  const payload = { ...scope, ...fields };
  const seed = decodeBase64(withdrawalSigningSeed, 'base64url');
  try {
    const signature = await signAccountMlDsa65(armAuthorizationInput(purpose, payload), seed, randomBytes);
    return { payload, signature: encodeBase64(signature, 'base64url') };
  } finally {
    seed.fill(0);
  }
}

async function verifyArmAuthorization(
  purpose: 'withdraw' | 'press', payload: ArmAuthorizationScope, signatureBase64: string, arm: PrivateProvisionBrokerArmV1,
): Promise<boolean> {
  if (!namesPrivateProvisionBrokerArmV1(payload, arm)) return false;
  const signature = decodeCanonicalBase64UrlFixedLength(signatureBase64, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const key = decodeCanonicalBase64UrlFixedLength(arm.withdrawalPublicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  return signature !== null && key !== null && await verifyAccountMlDsa65(armAuthorizationInput(purpose, payload), signature, key);
}

/** A paired computer can turn off the Workflow using its encrypted arm reference. */
export async function signPrivateProvisionBrokerArmWithdrawalV1(
  arm: PrivateProvisionBrokerArmReferenceV1, issuedAt: number, randomBytes: (length: number) => Uint8Array,
): Promise<PrivateProvisionBrokerArmWithdrawalV1> {
  const { payload, signature } = await signArmAuthorization(arm, 'withdraw', { operation: 'withdraw' as const, issuedAt }, randomBytes);
  return { ...payload, withdrawalSignature: signature };
}

export async function verifyPrivateProvisionBrokerArmWithdrawalV1(
  { withdrawalSignature, ...withdrawal }: PrivateProvisionBrokerArmWithdrawalV1, arm: PrivateProvisionBrokerArmV1,
): Promise<boolean> {
  return verifyArmAuthorization('withdraw', withdrawal, withdrawalSignature, arm);
}

/** The encrypted arm reference authorizes one press independently of its schedule. */
export async function signPrivateProvisionBrokerPressV1(
  arm: PrivateProvisionBrokerArmReferenceV1, pressedAt: number, randomBytes: (length: number) => Uint8Array,
): Promise<PrivateProvisionBrokerPressV1> {
  const { payload, signature } = await signArmAuthorization(arm, 'press', { pressedAt }, randomBytes);
  return { ...payload, pressSignature: signature };
}

export async function verifyPrivateProvisionBrokerPressV1(
  { pressSignature, ...press }: PrivateProvisionBrokerPressV1, arm: PrivateProvisionBrokerArmV1, scheduledFor: number,
): Promise<boolean> {
  return press.pressedAt === scheduledFor && await verifyArmAuthorization('press', press, pressSignature, arm);
}

type ArmAuthorizationScope = Pick<PrivateProvisionBrokerArmV1,
  'brokerId' | 'homeId' | 'accountId' | 'armId' | 'automationId' | 'templateVersion' | 'triggerId'>;
export function namesPrivateProvisionBrokerArmV1(left: ArmAuthorizationScope, right: ArmAuthorizationScope): boolean {
  return left.brokerId === right.brokerId && left.homeId === right.homeId && left.accountId === right.accountId
    && left.armId === right.armId && left.automationId === right.automationId
    && left.templateVersion === right.templateVersion && left.triggerId === right.triggerId;
}

export const PrivateProvisionBrokerArmWithdrawalReceiptV1Schema = lazyZodSchema(() => z.strictObject({
  ...armAuthorizationScope(),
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
  receipt: PrivateProvisionBrokerArmWithdrawalReceiptV1, arm: ArmAuthorizationScope & Readonly<{ delegatePublicKey: string }>,
): Promise<boolean> {
  if (!namesPrivateProvisionBrokerArmV1(receipt, arm)) return false;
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

async function openPrivateProvisionBrokerArmEnvelope(
  key: PrivateBrokerPublicKeyV1 & Readonly<{ privateKey: Uint8Array }>, arm: PrivateProvisionBrokerArmV1,
) {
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
      const parsed = privateMaterialEnvelope.safeParse(JSON.parse(textDecoder.decode(plaintext)));
      return parsed.success ? parsed.data : null;
    } finally {
      plaintext.fill(0);
    }
  } catch {
    return null;
  }
}

/** Old arms can still be turned off and their admitted resources can be settled. */
export async function readPrivateProvisionBrokerArmDelegateV1(
  ...input: Parameters<typeof openPrivateProvisionBrokerArmEnvelope>
): Promise<string | null> {
  return (await openPrivateProvisionBrokerArmEnvelope(...input))?.delegateSigningSeed ?? null;
}

export async function readPrivateProvisionBrokerArmForStartV1(
  ...input: Parameters<typeof openPrivateProvisionBrokerArmEnvelope>
): Promise<PrivateMaterial | 'automation_rearm_required' | null> {
  const opened = await openPrivateProvisionBrokerArmEnvelope(...input);
  if (!opened) return null;
  const material = ArmedWorkflowRunMaterialV1Schema.safeParse(opened.material);
  if (material.success) return { material: material.data, delegateSigningSeed: opened.delegateSigningSeed };
  if (opened.material && typeof opened.material === 'object' && !Object.hasOwn(opened.material, 'runKeySeed')) {
    return 'automation_rearm_required';
  }
  return null;
}

export async function openPrivateProvisionBrokerArmV1(
  ...input: Parameters<typeof openPrivateProvisionBrokerArmEnvelope>
): Promise<PrivateMaterial | null> {
  const opened = await readPrivateProvisionBrokerArmForStartV1(...input);
  return opened === 'automation_rearm_required' ? null : opened;
}

/** One time of one arm names the Run, its computer, and the Broker operation. */
export type PrivateProvisionBrokerOccurrenceV1 = Readonly<{ arm: PrivateProvisionBrokerArmV1; scheduledFor: number }>;

/** The one place that names them, for the Home, the Broker and the App. */
export function derivePrivateProvisionBrokerIdsV1(
  { homeId, accountId, armId }: Pick<PrivateProvisionBrokerArmV1, 'homeId' | 'accountId' | 'armId'>, scheduledFor: number,
): Readonly<{ runId: string; operationId: string; managedId: string }> {
  const id = (kind: string) => derivePrivateBrokerOccurrenceIdV1(`managed.provision.${kind}`, homeId, accountId, armId, scheduledFor);
  return { runId: id('run'), operationId: id('operation'), managedId: id('machine') };
}

/** No computer of this due time may exist any later, however often its time is renewed. */
export function readPrivateProvisionLatestEndV1({ arm, scheduledFor }: PrivateProvisionBrokerOccurrenceV1): number {
  return scheduledFor + arm.maxLeaseSeconds * 1_000;
}

const occurrenceSelector = () => ({
  v: z.literal(1),
  brokerId: DeploymentIdentifierV1Schema,
  armId: DeploymentIdentifierV1Schema,
  scheduledFor: DeploymentTimestampV1Schema,
});

export const PrivateProvisionBrokerOperationRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...occurrenceSelector(), operation: z.literal('managed.provision'),
  press: z.optional(PrivateProvisionBrokerPressV1Schema),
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
  ...occurrenceSelector(),
  operation: z.literal('managed.provision.complete'),
  token: z.string().check(z.minLength(1)),
  intentRevision: DeploymentRevisionV1Schema,
}));
export type PrivateProvisionBrokerOperationCompletionV1 = z.infer<typeof PrivateProvisionBrokerOperationCompletionV1Schema>;

/** Durable broker acknowledgement after its fixed native registration completes. */
export const PrivateProvisionBrokerOperationCompletionAcceptedV1Schema = lazyZodSchema(() => z.strictObject({
  state: z.literal('completed'),
}));
export type PrivateProvisionBrokerOperationCompletionAcceptedV1 = z.infer<typeof PrivateProvisionBrokerOperationCompletionAcceptedV1Schema>;

/**
 * Home can name an admitted operation, but cannot select a native resource,
 * deadline, credential, or provider action. The broker reloads those facts.
 */
export const PrivateProvisionBrokerLifecycleRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...occurrenceSelector(),
  operation: z.literal('managed.lifecycle'),
  intent: z.enum(['start', 'stop', 'renew', 'cleanup']),
  erasureAccountId: z.optional(DeploymentIdentifierV1Schema),
  /** Until when the Home holds hours for a renewed computer. The Broker never goes past the signed longest time. */
  leaseExpiresAt: z.optional(DeploymentTimestampV1Schema),
}).check(z.refine(request => (request.erasureAccountId === undefined || request.intent === 'cleanup')
  && (request.leaseExpiresAt !== undefined) === (request.intent === 'renew'))));
export type PrivateProvisionBrokerLifecycleRequestV1 = z.infer<typeof PrivateProvisionBrokerLifecycleRequestV1Schema>;

export const PrivateProvisionBrokerOperationReceiptV1Schema = lazyZodSchema(() => z.strictObject({
  ...occurrenceSelector(),
  // Broker-clock deadline. Home may schedule a sweep from this signed fact and ask
  // for a later one, but only the Broker signs it.
  expiresAt: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  nativeResult: AcquireResultV1Schema,
  installation: MachineInstallationPublicFactsV1Schema,
  installationBinding: MachineInstallationBindingV2Schema,
  hostedRunDelivery: HostedRestrictedRunDeliveryV2Schema,
  receiptSignature: RestrictedArmingDelegationV1Schema.shape.accountSignature,
}));
export type PrivateProvisionBrokerOperationReceiptV1 = z.infer<typeof PrivateProvisionBrokerOperationReceiptV1Schema>;

export const PrivateProvisionBrokerLifecycleResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ state: z.literal('started') }),
  z.strictObject({ state: z.literal('stopped') }),
  /** The same receipt with its present deadline, which is the old one when nothing more was possible. */
  z.strictObject({ state: z.literal('renewed'), receipt: PrivateProvisionBrokerOperationReceiptV1Schema }),
  z.strictObject({ state: z.literal('cleaned'), providerResource: z.optional(StrictJsonValueSchema) }),
  z.strictObject({ state: z.literal('cleanup_pending'), reason: z.literal('private_allocation_active') }),
]));
export type PrivateProvisionBrokerLifecycleResultV1 = z.infer<typeof PrivateProvisionBrokerLifecycleResultV1Schema>;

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
  receipt: PrivateProvisionBrokerOperationReceiptV1, { arm, scheduledFor }: PrivateProvisionBrokerOccurrenceV1,
): Promise<boolean> {
  const { runId, managedId } = derivePrivateProvisionBrokerIdsV1(arm, scheduledFor);
  const { hostedRunDelivery: delivery } = receipt;
  if (receipt.brokerId !== arm.brokerId || receipt.armId !== arm.armId || receipt.scheduledFor !== scheduledFor
    || delivery.runId !== runId || delivery.automationRunId !== runId || delivery.managedId !== managedId) return false;
  const { receiptSignature, ...received } = receipt;
  const signature = decodeCanonicalBase64UrlFixedLength(receiptSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const key = decodeCanonicalBase64UrlFixedLength(arm.armingDelegation.delegate.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  return signature !== null && key !== null && await verifyAccountMlDsa65(
    createPrivateProvisionBrokerReceiptSigningInputV1(received), signature, key,
  );
}
