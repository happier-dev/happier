import tweetnacl from 'tweetnacl';

import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { encodeBase64 } from '../crypto/base64.js';
import {
  deriveChildSessionDataKeyV1, deriveChildSessionOwnerFactsRootV1,
  deriveArmedWorkflowRunKeyV1, deriveArmedWorkflowRunKeySeedV1,
} from '../crypto/keyDerivation.js';
import type { XWingDraft11Kem } from '../crypto/xWingBoxV1.js';
import type { RestrictedSessionBirthV1 } from '../sessions/creation/sessionRequesterBootstrapV1.js';
import { nameSessionInOwnerMetadataV1, openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '../sessions/metadata/sessionMetadataEnvelopesV1.js';
import type { SessionOwnerMetadataV1 } from '../sessions/metadata/sessionMetadataSchemasV1.js';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, type VerifiedOtherResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';

/**
 * A step Session another person's computer starts for an encrypted Run. Its key and the key of its owner facts
 * come from the Run key, so the owner's device can tell it from any other Session sealed to their public key.
 */
export function sealWorkflowStepSessionBirthV1(input: Readonly<{
  runDataKey: Uint8Array;
  sessionId: string;
  ownerMetadata: SessionOwnerMetadataV1;
  recipient: VerifiedOtherResourceRecipientV1;
  kem: XWingDraft11Kem;
  randomBytes: (length: number) => Uint8Array;
}>): RestrictedSessionBirthV1 {
  const { runDataKey, sessionId, randomBytes } = input;
  const dataKey = deriveChildSessionDataKeyV1(runDataKey, sessionId);
  try {
    return { sessionId, sessionDataKey: encodeBase64(dataKey),
      dataEncryptionKey: prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: input.recipient, dataKey, purpose: 'session',
        kem: input.kem, randomBytes }).encryptedDataKey,
      ownerMetadata: sealWorkflowStepSessionOwnerFactsV1({ ...input, dataKey }) };
  } finally {
    dataKey.fill(0);
  }
}

export function sealWorkflowStepSessionOwnerFactsV1(input: Readonly<{
  runDataKey: Uint8Array;
  sessionId: string;
  dataKey: Uint8Array;
  ownerMetadata: SessionOwnerMetadataV1;
  randomBytes: (length: number) => Uint8Array;
}>): RestrictedSessionBirthV1['ownerMetadata'] {
  const { runDataKey, sessionId, dataKey, ownerMetadata, randomBytes } = input;
  const contentRoot = deriveChildSessionOwnerFactsRootV1(runDataKey, sessionId);
  try {
    // Nobody else ever reads this key, so its frame doesn't follow the Account's own write rule.
    return sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'contentRoot', contentRoot }, randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
      ownerMetadata: { ...ownerMetadata, ...nameSessionInOwnerMetadataV1(sessionId, dataKey) } });
  } finally {
    contentRoot.fill(0);
  }
}

export function matchesArmedWorkflowRunKeyV1(
  contentRoot: Uint8Array,
  scope: Parameters<typeof deriveArmedWorkflowRunKeySeedV1>[1] & Parameters<typeof deriveArmedWorkflowRunKeyV1>[1],
  runDataKey: Uint8Array,
): boolean {
  const seed = deriveArmedWorkflowRunKeySeedV1(contentRoot, scope);
  try {
    const expected = deriveArmedWorkflowRunKeyV1(seed, scope);
    const matches = tweetnacl.verify(expected, runDataKey);
    expected.fill(0);
    return matches;
  } finally {
    seed.fill(0);
  }
}

/** The owner facts of the Run's own step Session, or `null` for a Session whose key this Run key doesn't produce. */
export function openWorkflowStepSessionOwnerFactsV1(input: Readonly<{
  runDataKey: Uint8Array;
  sessionId: string;
  /** What the owner's device opened from the Session's key envelope. */
  sessionDataKey: Uint8Array;
  ownerMetadata: unknown;
}>): SessionOwnerMetadataV1 | null {
  const expected = deriveChildSessionDataKeyV1(input.runDataKey, input.sessionId);
  const genuine = tweetnacl.verify(expected, input.sessionDataKey);
  expected.fill(0);
  if (!genuine) return null;
  const contentRoot = deriveChildSessionOwnerFactsRootV1(input.runDataKey, input.sessionId);
  try {
    const opened = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', envelope: input.ownerMetadata,
      material: { type: 'contentRoot', contentRoot } });
    return opened.ok ? opened.ownerMetadata : null;
  } finally {
    contentRoot.fill(0);
  }
}
