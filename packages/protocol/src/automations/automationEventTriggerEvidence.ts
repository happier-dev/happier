import { exactAnswerPart } from '../json/storedReadSchema.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

import { ApprovalProfileIdV1Schema } from '../actions/approvalProfileIdV1.js';
import { computeAccountPqBindingDigestV1 } from '../auth/accountRecoveryRotation.js';
import {
  ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES,
  ACCOUNT_ML_DSA_65_SIGNATURE_BYTES,
  signAccountMlDsa65,
  verifyAccountMlDsa65,
} from '../crypto/accountMlDsa65.js';
import { AccountPqCurrentBindingProofSchema, type AccountPqCurrentBindingProof } from '../crypto/accountPqCurrentBinding.js';
import {
  deriveAutomationTriggerEvidenceEqualityKeyV1,
  isAccountScopedBlobCiphertextForKind,
  openAccountScopedJsonFrameV2,
  resolveAccountScopedCipherKeyV2,
  sealAccountScopedJsonFrameV2,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AccountScopedCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { deriveArmedWorkflowRunKeySeedV1 } from '../crypto/keyDerivation.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import {
  openMachineSecretGrantBoxV1,
  readTeamControllerArmingDelegationV1,
  sealMachineSecretGrantBoxV1,
  type RestrictedArmingDelegationV1,
} from '../deployments/machineSecretGrantV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import {
  MachineInstallationBindingPayloadV1Schema,
  MachineInstallationBindingV1Schema,
  MachineInstallationXWingPublicKeySchema,
  canonicalMachineInstallationKeySchema,
  type MachineInstallationBindingPayloadV1,
  type MachineInstallationBindingV1,
} from '../machines/identity/installationKeySchemas.js';
import { verifyMachineInstallationBindingV1 } from '../machines/identity/machineInstallationBindingV1.js';
import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { z } from '../zodRuntimePolicy.js';
import type { AdmittedE2eeAutomationAccountEncryptionV1 } from './automationAccountCurrentnessV1.js';
import { AccountArmedWorkflowGrantV1Schema, AutomationKeptStartGrantV1Schema, type AccountArmedWorkflowGrantV1 } from './automationApiV3.js';
import { AutomationOccurrenceKeyV1Schema } from './automationOccurrenceKeyV1.js';
import {
  deriveAutomationOccurrenceEvidenceEqualityTagV1,
  deriveAutomationOccurrenceKeyV1,
  AutomationOccurrenceEvidenceV1Schema,
  type AutomationConversationOccurrenceEvidenceV1,
  type AutomationOccurrenceEvidenceEqualityTagV1,
  type AutomationOccurrenceKeyV1,
  type AutomationOccurrenceEvidenceV1,
  type AutomationTriggerOccurrenceEvidenceV1,
} from './automationOccurrenceV1.js';
import {
  AutomationRunTriggerEvidenceV1Schema,
  type AutomationRunTriggerEvidenceV1,
} from './automationRunExecutionRecipeV1.js';
import {
  AutomationEncryptedTriggerEvidenceEnvelopeV1Schema,
  ENCRYPTED_STORED_CONTENT_SCHEMA,
  type AutomationEncryptedTriggerEvidenceEnvelopeV1,
} from './automationStoredContentEnvelopeV1.js';
import { AutomationTriggerDefinitionBindingV1Schema } from './automationTriggerDefinitionStoredContent.js';
import { AutomationMissedIssueEvidenceV1Schema, type AutomationMissedIssueEvidenceV1 } from './automationTriggerDispositionV1.js';
import { AutomationTriggerIdSchema, AutomationTriggerRevisionSchema } from './automationTriggerIdentity.js';

export const AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1 =
  'automation_trigger_evidence' as const;

export type AutomationTriggerEvidenceEnvelopeV1 = Readonly<AutomationEncryptedTriggerEvidenceEnvelopeV1>;

export const AutomationTriggerInstallationOccurrenceV1Schema = lazyZodSchema(() => z.strictObject({
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  occurrenceKey: AutomationOccurrenceKeyV1Schema,
}));

export const AutomationTriggerRecipientContextV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
  grant: AccountArmedWorkflowGrantV1Schema,
  presetId: z.string().check(z.minLength(1)),
  requesterBinding: AccountPqCurrentBindingProofSchema,
  installationBinding: MachineInstallationBindingV1Schema,
  controllerAccountMlDsa65Pk: canonicalMachineInstallationKeySchema(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
  triggerDefinition: z.strictObject({
    binding: AutomationTriggerDefinitionBindingV1Schema,
    envelope: ENCRYPTED_STORED_CONTENT_SCHEMA,
  }),
})));

const keptRecipientScope = () => {
  const { homeId, accountId, automationId, machineId, installationId, armingGrantId } = AutomationKeptStartGrantV1Schema.shape;
  return { homeId, accountId, automationId, machineId, installationId, armingGrantId };
};

export const AutomationKeptConversationRecipientContextV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
  ...keptRecipientScope(),
  conversationRecipient: ENCRYPTED_STORED_CONTENT_SCHEMA.shape.c,
})));

const keptRecipientPayloadSchema = lazyZodSchema(() => z.strictObject({
  ...keptRecipientScope(),
  installationXWingPublicKey: MachineInstallationXWingPublicKeySchema,
}));

type KeptRecipientPayload = z.infer<typeof keptRecipientPayloadSchema>;
type KeptRecipientContext = z.infer<typeof AutomationKeptConversationRecipientContextV1Schema>;
type KeptConversationPlacement = Omit<KeptRecipientPayload, 'armingGrantId' | 'installationXWingPublicKey'>;

const KEPT_RECIPIENT_BLOB_KIND = 'automation_template_payload' as const;

/** The saved Workflow's recipient is authenticated with the requester's own content root. */
export function sealAutomationKeptConversationRecipientV1(input: Readonly<{
  placement: KeptRecipientPayload; contentRoot: Uint8Array; randomBytes: (length: number) => Uint8Array;
}>): string {
  const key = resolveAccountScopedCipherKeyV2({ type: 'contentRoot', contentRoot: input.contentRoot }, KEPT_RECIPIENT_BLOB_KIND);
  try {
    return sealAccountScopedJsonFrameV2({ key, kind: KEPT_RECIPIENT_BLOB_KIND,
      serialized: JSON.stringify(keptRecipientPayloadSchema.parse(input.placement)), randomBytes: input.randomBytes });
  } finally { key.fill(0); }
}

export function openAutomationKeptConversationRecipientV1(
  context: KeptRecipientContext, contentRoot: Uint8Array,
): KeptRecipientPayload | null {
  const { conversationRecipient, ...scope } = context;
  const key = resolveAccountScopedCipherKeyV2({ type: 'contentRoot', contentRoot }, KEPT_RECIPIENT_BLOB_KIND);
  try {
    const opened = openAccountScopedJsonFrameV2(KEPT_RECIPIENT_BLOB_KIND, conversationRecipient, () => key);
    const parsed = keptRecipientPayloadSchema.safeParse(opened?.value);
    if (!parsed.success) return null;
    const { installationXWingPublicKey: _publicKey, ...authenticated } = parsed.data;
    return createCanonicalJsonSigningInput(scope) === createCanonicalJsonSigningInput(authenticated) ? parsed.data : null;
  } finally { key.fill(0); }
}

const triggerApprovalSchema = lazyZodSchema(() => z.strictObject({
  defaultApprovalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
}));

const triggerInstallationContentSchema = lazyZodSchema(() => z.strictObject({
  evidence: AutomationRunTriggerEvidenceV1Schema,
  triggerApproval: triggerApprovalSchema,
}));

export type AutomationTriggerApprovalSelectionV1 = z.infer<typeof triggerApprovalSchema>;

export type AutomationTriggerInstallationOccurrenceV1 = z.input<typeof AutomationTriggerInstallationOccurrenceV1Schema>;
type TriggerInstallationArm = Readonly<{
  installation: MachineInstallationBindingPayloadV1;
  /** Current arm and independently pinned requester proof from the same admission. */
  grant: AccountArmedWorkflowGrantV1;
  requesterBinding: AccountPqCurrentBindingProof;
  presetId: string;
}>;

type InstallationRecipient = TriggerInstallationArm & Readonly<{
  occurrence: AutomationTriggerInstallationOccurrenceV1;
  installationBinding: MachineInstallationBindingV1;
  /** Pinned controller Account key from admission of the current installation. */
  controllerAccountMlDsa65Pk: string;
  accountSigningSeed: Uint8Array;
  triggerApproval: AutomationTriggerApprovalSelectionV1;
  /** Conversation rejoin retains its original Account occurrence ciphertext. */
  accountEnvelope?: AutomationTriggerEvidenceEnvelopeV1;
}>;

async function readTriggerInstallationArm(input: TriggerInstallationArm) {
  const { grant, requesterBinding } = input;
  const installation = MachineInstallationBindingPayloadV1Schema.safeParse(input.installation);
  if (!installation.success || installation.data.homeId !== grant.homeId
    || requesterBinding.binding.accountId !== grant.accountId || requesterBinding.binding.homeId !== grant.homeId
    || computeAccountPqBindingDigestV1(requesterBinding) !== grant.recipientBindingDigest) return null;
  const accountMlDsa65Pk = requesterBinding.binding.mlDsa65Pk;
  const accountKey = decodeCanonicalBase64UrlFixedLength(accountMlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  if (!accountKey) return null;
  const delegation = await readTeamControllerArmingDelegationV1({ grant, presetId: input.presetId,
    machineId: installation.data.machineId, installationId: installation.data.installationId, accountMlDsa65Pk });
  if (!delegation || delegation.delegate.accountId !== installation.data.accountId) return null;
  return { installation: installation.data, delegation, accountKey };
}

function triggerInstallationBinding(input: Readonly<{
  occurrence: AutomationTriggerInstallationOccurrenceV1;
  delegation: RestrictedArmingDelegationV1;
  accountCiphertext: string;
  recipientFingerprint: string;
}>) {
  return {
    occurrence: AutomationTriggerInstallationOccurrenceV1Schema.parse(input.occurrence),
    armDigest: computeSha256HexDigest(createCanonicalJsonSigningInput(input.delegation)),
    accountCiphertextDigest: computeSha256HexDigest(input.accountCiphertext),
    recipientFingerprint: input.recipientFingerprint,
  };
}

function triggerInstallationProof(binding: ReturnType<typeof triggerInstallationBinding> | KeptEvidenceBinding, sealedContent: string): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput({
    domain: 'happier:automation-trigger-installation-origin:v1',
    ...binding,
    sealedContentDigest: computeSha256HexDigest(sealedContent),
  }));
}

function triggerInstallationBoxContext(binding: ReturnType<typeof triggerInstallationBinding> | KeptEvidenceBinding): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput({
    domain: 'happier:automation-trigger-installation-box:v1', ...binding,
  }));
}

async function addTriggerInstallationRecipient(input: Readonly<{
  envelope: AutomationTriggerEvidenceEnvelopeV1;
  evidence: AutomationRunTriggerEvidenceV1;
  recipient: InstallationRecipient;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<AutomationTriggerEvidenceEnvelopeV1> {
  const { occurrence, installationBinding, controllerAccountMlDsa65Pk, accountSigningSeed } = input.recipient;
  const authority = await readTriggerInstallationArm(input.recipient);
  if (!authority || !await verifyMachineInstallationBindingV1({ binding: installationBinding,
    expected: authority.installation, accountMlDsa65Pk: controllerAccountMlDsa65Pk })) {
    throw new Error('Invalid Automation trigger installation recipient');
  }
  const { installation, delegation, accountKey } = authority;
  const recipientXWingPublicKey = decodeBase64(installation.installationXWingPk, 'base64url');
  const recipientFingerprint = computeContentPublicKeyFingerprint(recipientXWingPublicKey);
  const binding = triggerInstallationBinding({ occurrence, delegation, recipientFingerprint,
    accountCiphertext: input.envelope.c });
  const content = triggerInstallationContentSchema.parse({
    evidence: input.evidence, triggerApproval: input.recipient.triggerApproval,
  });
  const sealedContent = await sealTriggerInstallationBox(content, recipientXWingPublicKey, binding, input.randomBytes);
  const message = triggerInstallationProof(binding, sealedContent);
  const signature = await signAccountMlDsa65(message, accountSigningSeed, input.randomBytes);
  if (!await verifyAccountMlDsa65(message, signature, accountKey)) throw new Error('Invalid Automation trigger signature');
  return AutomationEncryptedTriggerEvidenceEnvelopeV1Schema.parse({
    ...input.envelope, installationRecipient: { recipientFingerprint, sealedContent, signature: encodeBase64(signature, 'base64url') },
  });
}

type KeptEvidenceBinding = Readonly<{
  keptStart: KeptConversationPlacement;
  occurrenceKey: AutomationOccurrenceKeyV1;
  accountCiphertextDigest: string;
  recipientFingerprint: string;
}>;

async function sealTriggerInstallationBox(
  content: z.infer<typeof triggerInstallationContentSchema>,
  recipientXWingPublicKey: Uint8Array,
  binding: ReturnType<typeof triggerInstallationBinding> | KeptEvidenceBinding,
  randomBytes: (length: number) => Uint8Array,
): Promise<string> {
  const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput(content));
  try {
    return await sealMachineSecretGrantBoxV1({ plaintext, recipientXWingPublicKey,
      context: triggerInstallationBoxContext(binding), randomBytes });
  } finally { plaintext.fill(0); }
}

export async function sealAutomationKeptConversationEvidenceV1(input: Readonly<{
  recipient: KeptRecipientPayload;
  contentRoot: Uint8Array;
  occurrenceKey: AutomationOccurrenceKeyV1;
  accountEnvelope: AutomationTriggerEvidenceEnvelopeV1;
  evidence: AutomationRunTriggerEvidenceV1;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<AutomationTriggerEvidenceEnvelopeV1> {
  const { armingGrantId: _grant, installationXWingPublicKey, ...keptStart } = input.recipient;
  const recipientXWingPublicKey = decodeBase64(installationXWingPublicKey, 'base64url');
  const recipientFingerprint = computeContentPublicKeyFingerprint(recipientXWingPublicKey);
  const binding: KeptEvidenceBinding = { keptStart, occurrenceKey: input.occurrenceKey, recipientFingerprint,
    accountCiphertextDigest: computeSha256HexDigest(input.accountEnvelope.c) };
  const content = triggerInstallationContentSchema.parse({ evidence: input.evidence, triggerApproval: {} });
  const sealedContent = await sealTriggerInstallationBox(content, recipientXWingPublicKey, binding, input.randomBytes);
  const seed = deriveArmedWorkflowRunKeySeedV1(input.contentRoot, keptStart);
  try {
    const keptTag = encodeBase64(hmac(sha256, seed, triggerInstallationProof(binding, sealedContent)), 'base64url');
    return AutomationEncryptedTriggerEvidenceEnvelopeV1Schema.parse({
      ...input.accountEnvelope, installationRecipient: { recipientFingerprint, sealedContent, keptTag },
    });
  } finally { seed.fill(0); }
}

/** Open the copy carried for the exact saved installation and occurrence. */
export async function openAutomationKeptConversationEvidenceV1(input: Readonly<{
  envelope: unknown;
  placement: KeptConversationPlacement;
  occurrenceKey: AutomationOccurrenceKeyV1;
  runKeySeed: string;
  installationXWingSeed: Uint8Array;
}>): Promise<z.infer<typeof triggerInstallationContentSchema> | null> {
  const envelope = AutomationEncryptedTriggerEvidenceEnvelopeV1Schema.safeParse(input.envelope);
  const recipient = envelope.data?.installationRecipient;
  if (!recipient || !('keptTag' in recipient) || !envelope.success) return null;
  const { recipientFingerprint, sealedContent, keptTag } = recipient;
  const binding: KeptEvidenceBinding = { keptStart: input.placement, occurrenceKey: input.occurrenceKey, recipientFingerprint,
    accountCiphertextDigest: computeSha256HexDigest(envelope.data.c) };
  const seed = decodeBase64(input.runKeySeed);
  try {
    if (!tweetnacl.verify(decodeBase64(keptTag, 'base64url'), hmac(sha256, seed, triggerInstallationProof(binding, sealedContent)))) return null;
  } finally { seed.fill(0); }
  return readTriggerInstallationBox(await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: input.installationXWingSeed,
    context: triggerInstallationBoxContext(binding) }));
}

/** The trusted Run owner supplies current arm, placement and occurrence from one admitted start. */
export async function openAutomationRunTriggerEvidenceForInstallationV1(input: TriggerInstallationArm & Readonly<{
  envelope: unknown;
  occurrence: AutomationTriggerInstallationOccurrenceV1;
  installationXWingSeed: Uint8Array;
}>): Promise<z.infer<typeof triggerInstallationContentSchema> | null> {
  const envelope = AutomationEncryptedTriggerEvidenceEnvelopeV1Schema.safeParse(input.envelope);
  const occurrence = AutomationTriggerInstallationOccurrenceV1Schema.safeParse(input.occurrence);
  if (!envelope.success || !envelope.data.installationRecipient || !occurrence.success) return null;
  const recipient = envelope.data.installationRecipient;
  if (!('signature' in recipient)) return null;
  const { recipientFingerprint, sealedContent, signature } = recipient;
  const authority = await readTriggerInstallationArm(input);
  if (!authority || computeContentPublicKeyFingerprint(authority.installation.installationXWingPk) !== recipientFingerprint) return null;
  const { installation, delegation, accountKey } = authority;
  const proof = decodeCanonicalBase64UrlFixedLength(signature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const binding = triggerInstallationBinding({ occurrence: occurrence.data, delegation, recipientFingerprint,
    accountCiphertext: envelope.data.c });
  if (!proof || !await verifyAccountMlDsa65(triggerInstallationProof(binding, sealedContent), proof, accountKey)) return null;
  return readTriggerInstallationBox(await openMachineSecretGrantBoxV1({ sealedContent, recipientXWingSeed: input.installationXWingSeed,
    expectedRecipientXWingPk: installation.installationXWingPk, context: triggerInstallationBoxContext(binding) }));
}

function readTriggerInstallationBox(opened: Uint8Array | null): z.infer<typeof triggerInstallationContentSchema> | null {
  if (!opened) return null;
  try {
    const parsed = triggerInstallationContentSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(opened)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    opened.fill(0);
  }
}

/**
 * Seals one host-derived occurrence evidence payload — Event or Conversation —
 * for durable E2EE Automation rejoin. Plugin Action input never supplies this
 * envelope.
 */
export function sealAutomationOccurrenceTriggerEvidenceEnvelopeV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  writePolicy: AdmittedAccountWritePolicy;
  evidence: AutomationOccurrenceEvidenceV1;
  randomBytes: (length: number) => Uint8Array;
}>): AutomationTriggerEvidenceEnvelopeV1 {
  const evidence = AutomationOccurrenceEvidenceV1Schema.parse(params.evidence);
  return {
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      payload: evidence,
      randomBytes: params.randomBytes,
    }),
  };
}

export function sealAutomationMissedIssueEvidenceEnvelopeV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  writePolicy: AdmittedAccountWritePolicy;
  evidence: AutomationMissedIssueEvidenceV1;
  randomBytes: (length: number) => Uint8Array;
}>): z.infer<typeof ENCRYPTED_STORED_CONTENT_SCHEMA> {
  return {
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      payload: AutomationMissedIssueEvidenceV1Schema.parse(params.evidence),
      randomBytes: params.randomBytes,
    }),
  };
}

/**
 * Seals the complete immutable occurrence evidence retained by a frozen Run
 * recipe, for either cause arm. The base occurrence helper remains the
 * equality-tag input owner; this keeps source/filter and Conversation
 * correspondence in the same Account-scoped trigger-evidence ciphertext domain.
 */
type RunEvidenceSealInput = Readonly<{
  material: AccountScopedContentCryptoMaterial;
  writePolicy: AdmittedAccountWritePolicy;
  evidence: AutomationRunTriggerEvidenceV1;
  randomBytes: (length: number) => Uint8Array;
}>;
export function sealAutomationRunTriggerEvidenceEnvelopeV1(
  params: RunEvidenceSealInput & Readonly<{ installationRecipient: InstallationRecipient }>,
): Promise<AutomationTriggerEvidenceEnvelopeV1>;
export function sealAutomationRunTriggerEvidenceEnvelopeV1(params: RunEvidenceSealInput): AutomationTriggerEvidenceEnvelopeV1;
export function sealAutomationRunTriggerEvidenceEnvelopeV1(
  params: RunEvidenceSealInput & Readonly<{ installationRecipient?: InstallationRecipient }>,
): AutomationTriggerEvidenceEnvelopeV1 | Promise<AutomationTriggerEvidenceEnvelopeV1> {
  const evidence = AutomationRunTriggerEvidenceV1Schema.parse(params.evidence);
  const envelope: AutomationTriggerEvidenceEnvelopeV1 = params.installationRecipient?.accountEnvelope ?? {
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      payload: evidence,
      randomBytes: params.randomBytes,
    }),
  };
  return params.installationRecipient
    ? addTriggerInstallationRecipient({ envelope, evidence, recipient: params.installationRecipient, randomBytes: params.randomBytes })
    : envelope;
}

/**
 * Lets the ciphertext-blind server reject an otherwise valid Account-scoped
 * envelope whose authenticated domain is not occurrence trigger evidence.
 */
export function isAutomationTriggerEvidenceCiphertextV1(
  ciphertext: string,
): boolean {
  return isAccountScopedBlobCiphertextForKind({
    kind: AUTOMATION_TRIGGER_EVIDENCE_ACCOUNT_SCOPED_BLOB_KIND_V1,
    ciphertext,
  });
}

type OccurrenceEqualityBinding = Readonly<{
  accountId: string;
  automationId: string;
  occurrenceKey?: AutomationOccurrenceKeyV1;
}> & (Readonly<{
  triggerId: string;
  evidence: AutomationTriggerOccurrenceEvidenceV1;
}> | Readonly<{
  evidence: AutomationConversationOccurrenceEvidenceV1;
}>);

function deriveOccurrenceEqualityTag(
  params: OccurrenceEqualityBinding,
  purposeSeparatedAccountKey: Uint8Array,
): AutomationOccurrenceEvidenceEqualityTagV1 {
  if ('triggerId' in params) {
    const occurrenceKey = params.occurrenceKey ?? deriveAutomationOccurrenceKeyV1({
      triggerId: params.triggerId,
      evidence: params.evidence,
    });
    return deriveAutomationOccurrenceEvidenceEqualityTagV1({
      purposeSeparatedAccountKey,
      accountId: params.accountId,
      automationId: params.automationId,
      triggerId: params.triggerId,
      occurrenceKey,
      evidence: params.evidence,
    });
  }

  const occurrenceKey = params.occurrenceKey ?? deriveAutomationOccurrenceKeyV1(params.evidence);
  return deriveAutomationOccurrenceEvidenceEqualityTagV1({
    purposeSeparatedAccountKey,
    accountId: params.accountId,
    automationId: params.automationId,
    occurrenceKey,
    evidence: params.evidence,
  });
}

/** Derives an occurrence tag in the Account key domain selected for this write. */
export function deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1(
  params: OccurrenceEqualityBinding & Readonly<
    { material: AccountScopedCryptoMaterial; writeRule?: 'predecessor' }
    | { material: AccountScopedContentCryptoMaterial; writeRule: 'current' }
  >,
): AutomationOccurrenceEvidenceEqualityTagV1 {
  return deriveOccurrenceEqualityTag(params, deriveAutomationTriggerEvidenceEqualityKeyV1(params));
}

/** New writes use the admitted root. The optional old tag is only for rejoin. */
export function deriveAdmittedAutomationOccurrenceTriggerEvidenceEqualityTagsV1(
  params: OccurrenceEqualityBinding & Readonly<{ encryption: AdmittedE2eeAutomationAccountEncryptionV1 }>,
): Readonly<{
  occurrenceEvidenceEqualityTag: AutomationOccurrenceEvidenceEqualityTagV1;
  predecessorOccurrenceEvidenceEqualityTag?: AutomationOccurrenceEvidenceEqualityTagV1;
}> {
  const { material } = params.encryption.material;
  const { writeRule } = params.encryption.writePolicy;
  const predecessorTag = material.type === 'contentRoot' ? undefined
    : deriveAutomationOccurrenceTriggerEvidenceEqualityTagV1({ ...params, material });
  if (writeRule === 'predecessor') {
    if (predecessorTag === undefined) throw new Error('Automation predecessor custody is unavailable');
    return { occurrenceEvidenceEqualityTag: predecessorTag };
  }
  const currentKey = deriveAutomationTriggerEvidenceEqualityKeyV1({ material, writeRule });
  return {
    occurrenceEvidenceEqualityTag: deriveOccurrenceEqualityTag(params, currentKey),
    ...(predecessorTag === undefined ? {} : { predecessorOccurrenceEvidenceEqualityTag: predecessorTag }),
  };
}
