import type { ActionExecutorContext } from '../actions/executor/types.js';
import { ArtifactBlobReferenceV1Schema } from './artifactBinaryV1.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { pqcWriterActivationEnabled } from '../crypto/pqcWriterActivation.js';
import { loadXWingDraft11, readXWingDraft11PublicKeyBase64 } from '../crypto/xWingDraft11.js';
import { AutomationCloudGrowthMediaHandoffSchema, AutomationCloudGrowthMediaKeyHandoffSchema } from '../automations/automationApiV3.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { z } from '../zodRuntimePolicy.js';

export const ScheduledMediaWorkerRecipientSchema = z.strictObject({
  workerIdentity: z.literal('growth_worker'), recipientKeyId: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  publicKey: z.string().check(z.minLength(1)),
});

export const ScheduledArtifactKeyHandoffSchema = AutomationCloudGrowthMediaKeyHandoffSchema;
export const ScheduledArtifactMediaHandoffSchema = AutomationCloudGrowthMediaHandoffSchema;
export type ScheduledArtifactKeyHandoff = z.infer<typeof ScheduledArtifactKeyHandoffSchema>;
export type ScheduledArtifactMediaHandoff = z.infer<typeof ScheduledArtifactMediaHandoffSchema>;
export type ScheduledArtifactBinding = ScheduledArtifactKeyHandoff['binding'];
export type ScheduledMediaWorkerRecipientTag = typeof ENCRYPTED_DATA_KEY_LEGACY_TAG | typeof ENCRYPTED_DATA_KEY_OTHER_TAG;
export const scheduledMediaWorkerRecipientTag: ScheduledMediaWorkerRecipientTag =
  pqcWriterActivationEnabled ? ENCRYPTED_DATA_KEY_OTHER_TAG : ENCRYPTED_DATA_KEY_LEGACY_TAG;

const bindingBytes = (binding: ScheduledArtifactBinding) => new TextEncoder().encode(JSON.stringify([
  'happier/social/scheduled-artifact/v1', binding.requesterAccountId, binding.teamId,
  binding.scheduledPostId, binding.scheduledAt, binding.artifactId, binding.revision,
  binding.blobId, binding.recipientKeyId, binding.provider,
]));

export function computeScheduledArtifactBindingTag(dataKey: Uint8Array, binding: ScheduledArtifactBinding): string {
  return encodeBase64(hmac(sha256, dataKey, bindingBytes(binding)));
}

export function verifyScheduledArtifactBindingTag(dataKey: Uint8Array, binding: ScheduledArtifactBinding, bindingTag: string): boolean {
  let actual: Uint8Array;
  try { actual = decodeBase64(bindingTag); }
  catch { return false; }
  const expected = hmac(sha256, dataKey, bindingBytes(binding));
  if (actual.byteLength !== expected.byteLength) return false;
  let difference = 0;
  for (let i = 0; i < expected.byteLength; i++) difference |= actual[i]! ^ expected[i]!;
  return difference === 0;
}

type Handoff = NonNullable<NonNullable<ActionExecutorContext['artifactBinaryTransfer']>['scheduledMediaHandoff']>;

/** Host-only preparation. The Artifact read and Home recipient response are the two input authorities. */
export async function prepareScheduledMediaKeyHandoff(input: Readonly<{
  handoff: Handoff;
  accountId: string;
  artifact: Readonly<{ artifactId: string; body: unknown; revision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    encryptionMode: 'plain' | 'e2ee'; dataKey: Uint8Array | null }>;
  recipient?: Readonly<{ workerIdentity: string; recipientKeyId: string; publicKey: string }>;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<ScheduledArtifactMediaHandoff> {
  const { request } = input.handoff;
  const blob = ArtifactBlobReferenceV1Schema.safeParse(input.artifact.body);
  const dataKey = input.artifact.dataKey;
  if (request.requesterAccountId !== input.accountId || request.artifactId !== input.artifact.artifactId
    || !input.artifact.revision || request.revision.headerVersion !== input.artifact.revision.headerVersion
    || request.revision.bodyVersion !== input.artifact.revision.bodyVersion || !blob.success) {
    throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
  }
  if (input.artifact.encryptionMode === 'plain') {
    if (dataKey !== null) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
    return ScheduledArtifactMediaHandoffSchema.parse({ custody: 'plain', binding: {
      requesterAccountId: request.requesterAccountId, teamId: request.teamId,
      scheduledPostId: request.scheduledPostId, scheduledAt: request.scheduledAt,
      artifactId: request.artifactId, revision: request.revision.bodyVersion,
      blobId: blob.data.blobId, recipientKeyId: null, provider: request.provider,
    } });
  }
  const useXWing = scheduledMediaWorkerRecipientTag === ENCRYPTED_DATA_KEY_OTHER_TAG;
  const recipient = input.recipient;
  let publicKey: Uint8Array | null;
  try {
    publicKey = useXWing
      ? readXWingDraft11PublicKeyBase64(recipient?.publicKey ?? '')
      : decodeBase64(recipient?.publicKey ?? '');
  } catch {
    publicKey = null;
  }
  if (!recipient || !publicKey) {
    throw Object.assign(new Error('growth_worker_recipient_unavailable'), { code: 'growth_worker_recipient_unavailable' });
  }
  if (input.artifact.encryptionMode !== 'e2ee' || !dataKey || dataKey.byteLength !== 32
    || (!useXWing && publicKey.byteLength !== 32) || recipient.workerIdentity !== 'growth_worker'
    || recipient.recipientKeyId !== computeSha256HexDigest(publicKey)) {
    throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
  }
  const binding: ScheduledArtifactBinding = { requesterAccountId: request.requesterAccountId, teamId: request.teamId,
      scheduledPostId: request.scheduledPostId, scheduledAt: request.scheduledAt,
      artifactId: request.artifactId, revision: request.revision.bodyVersion,
      blobId: blob.data.blobId, recipientKeyId: recipient.recipientKeyId, provider: request.provider };
  const sealInput = { purpose: 'artifact' as const, dataKey, recipientPublicKey: publicKey, randomBytes: input.randomBytes };
  const keyEnvelope = useXWing
    ? sealEncryptedDataKeyEnvelopeV1({ ...sealInput, suite: 'other', kem: await loadXWingDraft11() })
    : sealEncryptedDataKeyEnvelopeV1({ ...sealInput, suite: 'legacy' });
  return ScheduledArtifactKeyHandoffSchema.parse({
    binding,
    keyEnvelope: encodeBase64(keyEnvelope),
    bindingTag: computeScheduledArtifactBindingTag(dataKey, binding),
  });
}
