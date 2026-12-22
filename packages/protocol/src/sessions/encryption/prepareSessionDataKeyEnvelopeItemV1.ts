import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { verifyAccountContentKeyBindingV1 } from '../../crypto/accountContentKeyBindingV1.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import { loadXWingDraft11 } from '../../crypto/xWingDraft11.js';
import { createSessionEmbedRecipientContextV1 } from './sessionDataKeyEnvelopes.js';
import type {
  PatchSessionDataKeyEnvelopesV1,
  SessionDataKeyEnvelopeItemV1,
  SessionDataKeyRecipientUnavailableReasonV1,
} from './sessionDataKeyEnvelopes.js';
import type { ResourceCurrentAccountRecipientV1 } from '../../teams/resourceGrantAccessV1.js';

export type PreparedSessionDataKeyEnvelopeItemV1 =
  | Readonly<{ kind: 'prepared'; entry: PatchSessionDataKeyEnvelopesV1['entries'][number] }>
  | Readonly<{ kind: 'setup_required'; reason: SessionDataKeyRecipientUnavailableReasonV1 }>
  | Readonly<{ kind: 'invalid_binding' }>;

/** Use the same Session and parent binding at birth and during due delivery. */
export async function sealSessionEmbedRecipientEnvelopeV1(input: Readonly<{
  serverIdentityId: string;
  accountId: string;
  sessionId: string;
  embedTokenId: string;
  recipientPublicKey: string;
  sessionDataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>) {
  const { embedTokenId, recipientPublicKey, sessionDataKey, randomBytes } = input;
  return { embedTokenId, encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
    purpose: 'session', suite: 'other', dataKey: sessionDataKey, randomBytes,
    recipientPublicKey: decodeBase64(recipientPublicKey, 'base64url'), kem: await loadXWingDraft11(),
    context: createSessionEmbedRecipientContextV1({ ...input, tokenId: embedTokenId }),
  })) };
}

/** Consumes an authorized resource worklist; key verification never grants access. */
export function prepareResourceDataKeyEnvelopeItemV1(params: Readonly<{
  item: SessionDataKeyEnvelopeItemV1;
  resourceDataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): PreparedSessionDataKeyEnvelopeItemV1 {
  const { item } = params;
  if (item.contentKey.status === 'unavailable') {
    return { kind: 'setup_required', reason: item.contentKey.reason };
  }
  let verified: ReturnType<typeof verifyAccountContentKeyBindingV1>;
  try {
    verified = verifyAccountContentKeyBindingV1({
      accountSigningPublicKey: hexToBytes(item.contentKey.accountSigningPublicKey),
      contentPublicKey: decodeBase64(item.contentKey.contentPublicKey),
      signature: decodeBase64(item.contentKey.contentPublicKeySignature),
    });
  } catch {
    return { kind: 'invalid_binding' };
  }
  if (!verified) return { kind: 'invalid_binding' };
  return { kind: 'prepared', entry: {
    recipientAccountId: item.recipientAccountId,
    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: params.resourceDataKey,
      recipientPublicKey: verified.contentPublicKey,
      randomBytes: params.randomBytes,
    })),
  } };
}

/** Retained Session caller contract; both resource flows share binding verification and sealing. */
export function prepareSessionDataKeyEnvelopeItemV1(params: Readonly<{
  item: SessionDataKeyEnvelopeItemV1;
  sessionDataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): PreparedSessionDataKeyEnvelopeItemV1 {
  return prepareResourceDataKeyEnvelopeItemV1({
    item: params.item, resourceDataKey: params.sessionDataKey, randomBytes: params.randomBytes,
  });
}


/** Resolve the page's signed Account recipient against the independently captured Home. */
export async function sealSessionDataKeyEnvelopeItemV1(params: Readonly<{
  item: SessionDataKeyEnvelopeItemV1;
  sessionDataKey: Uint8Array;
  homeId?: string;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<PreparedSessionDataKeyEnvelopeItemV1> {
  const { item, homeId, sessionDataKey, randomBytes } = params;
  if (!item.currentRecipient) return { kind: 'setup_required',
    reason: item.contentKey.status === 'unavailable' ? item.contentKey.reason : 'encryption_setup_required' };
  return await sealCurrentSessionAccountRecipientV1({
    currentRecipient: item.currentRecipient, accountId: item.recipientAccountId, homeId, sessionDataKey, randomBytes,
  });
}

/** Use the same signed recipient for ordinary Session preparation and due-grant delivery. */
export async function sealCurrentSessionAccountRecipientV1(params: Readonly<{
  currentRecipient: ResourceCurrentAccountRecipientV1;
  accountId: string;
  homeId?: string | undefined;
  sessionDataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): Promise<Exclude<PreparedSessionDataKeyEnvelopeItemV1, { kind: 'setup_required' }>> {
  const { currentRecipient, accountId, homeId, sessionDataKey, randomBytes } = params;
  if (!homeId) return { kind: 'invalid_binding' };
  const recipient = await resolveVerifiedResourceRecipientV1({
    ...currentRecipient, homeId, accountId,
  });
  if (!recipient) return { kind: 'invalid_binding' };
  return { kind: 'prepared', entry: await sealAccountRecipientDataKey({
    purpose: 'session', dataKey: sessionDataKey, recipient: { kind: 'other', recipient }, randomBytes,
  }) };
}
