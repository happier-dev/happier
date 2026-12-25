import { lazyZodSchema } from '../../lazyZodSchema.js';
import tweetnacl from 'tweetnacl';
import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
export { parseSavedSecretPasskeyImportV1, type SavedSecretPasskeyImportResultV1 } from './savedSecretPasskeyImportV1.js';
export { SavedSecretPasskeySourceV1Schema, type SavedSecretPasskeySourceV1 } from './savedSecretPasskeySourceV1.js';
export {
  HostedWorkerSecretServiceV1Schema,
  HostedWorkerSecretPurposeV1Schema,
  HostedWorkerSecretConsentV1Schema,
  HostedWorkerSecretPinV1Schema,
  isHostedWorkerConsentAllowedOnE2eeAccount,
  isHomeCloudSessionConsent,
  type HomeCloudSessionCredentialCopyV1,
  type HostedWorkerSecretServiceV1,
  type HostedWorkerSecretPurposeV1,
  type HostedWorkerSecretConsentV1,
  type HostedWorkerSecretPinV1,
} from './savedSecretResourceContentSchemaV1.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import {
  AccountRecipientKeyUnavailableError,
  resolveResourceSealRecipientV1,
  sealAccountRecipientDataKey,
  type OwnAccountSealActorV1,
} from '../../teams/resourceRecipientKeyPreparationV1.js';
import type { ItemRecipientAdmissionV1 } from '../../teams/itemShareRecordV1.js';
import { computeContentPublicKeyFingerprint } from '../../machines/identity/contentPublicKeyFingerprint.js';
import type {
  SavedSecretResourceEnvelopeCensusRecipientV1,
  SavedSecretResourceRecipientEnvelopeV1,
} from './savedSecretCatalogV1.js';
import {
  formatSharedSavedSecretRefV1,
} from './savedSecretReferenceV1.js';
import {
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BASE64_LENGTH_V1,
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1,
  SAVED_SECRET_RESOURCE_MAX_CONTENT_JSON_UTF8_BYTES_V1,
  SAVED_SECRET_RESOURCE_MAX_ENCRYPTED_PAYLOAD_UTF8_BYTES_V1,
  SavedSecretResourceContentV1Schema,
  SavedSecretExternalSourceV1Schema,
  type SavedSecretExternalSourceV1,
  isHomeCloudSessionConsent,
  type HomeCloudSessionCredentialCopyV1,
  type HostedWorkerSecretConsentV1,
  SavedSecretResourceSourceV1Schema,
  type SavedSecretResourceSourceV1,
  SavedSecretResourceStoredContentV1Schema,
  describeSavedSecretResourceContentV1,
  type SavedSecretResourceContentV1,
  type SavedSecretResourceStoredContentV1,
} from './savedSecretResourceContentSchemaV1.js';

export {
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BASE64_LENGTH_V1,
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1,
  SAVED_SECRET_RESOURCE_MAX_CONTENT_JSON_UTF8_BYTES_V1,
  SAVED_SECRET_RESOURCE_MAX_ENCRYPTED_PAYLOAD_UTF8_BYTES_V1,
  SavedSecretResourceContentV1Schema,
  SavedSecretExternalSourceV1Schema,
  SavedSecretResourceSourceV1Schema,
  SavedSecretResourceStoredContentV1Schema,
};
export type {
  SavedSecretResourceContentV1,
  SavedSecretExternalSourceV1,
  SavedSecretResourceSourceV1,
  SavedSecretResourceStoredContentV1,
};
export { describeSavedSecretResourceContentV1, SavedSecretStorageDescriptorV1Schema,
  type SavedSecretStorageDescriptorV1 } from './savedSecretResourceContentSchemaV1.js';

/**
 * Seal one verified recipient's existing resource DEK. Audience/census policy
 * remains with the caller that owns it; this is the canonical envelope codec.
 */
export function sealSavedSecretResourceRecipientEnvelopeV1(params: Readonly<{
  resourceDataKey: Uint8Array;
  recipientContentPublicKey: Uint8Array;
  /** A verified census may retain its authoritative binding rather than recomputing it. */
  recipientContentPublicKeyFingerprint?: string;
  randomBytes: (length: number) => Uint8Array;
}>): SavedSecretResourceRecipientEnvelopeV1 {
  if (!(params.recipientContentPublicKey instanceof Uint8Array)
    || params.recipientContentPublicKey.length !== tweetnacl.box.publicKeyLength) {
    throw new Error('saved_secret_recipient_content_public_key_unavailable');
  }
  return {
    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'saved-secret',
      suite: 'legacy',
      dataKey: params.resourceDataKey,
      recipientPublicKey: params.recipientContentPublicKey,
      randomBytes: params.randomBytes,
    }), 'base64'),
    recipientContentPublicKeyFingerprint: params.recipientContentPublicKeyFingerprint
      ?? computeContentPublicKeyFingerprint(params.recipientContentPublicKey),
  };
}

/** The resource census owns recipient authority/readiness; only owed ready envelopes are sealed. */
export function prepareSavedSecretResourceRecipientEnvelopesV1(params: Readonly<{
  recipients: readonly SavedSecretResourceEnvelopeCensusRecipientV1[];
  resourceDataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>): readonly Readonly<{ recipientAccountId: string; encryptedDataKey: string; recipientContentPublicKeyFingerprint: string }>[] {
  return params.recipients.flatMap(recipient => recipient.readiness.status !== 'available'
    || recipient.envelopeStatus === 'prepared' ? [] : [{
      recipientAccountId: recipient.account.accountId,
      ...sealSavedSecretResourceRecipientEnvelopeV1({
        resourceDataKey: params.resourceDataKey,
        recipientContentPublicKey: decodeBase64(recipient.readiness.contentPublicKey, 'base64'),
        recipientContentPublicKeyFingerprint: recipient.readiness.contentPublicKeyFingerprint,
        randomBytes: params.randomBytes,
      }),
    }]);
}

/** Client custody identifies the actor even when it cannot supply a current key. */
export type AccountResourceSealActorV1 = OwnAccountSealActorV1 & Readonly<{
  sealOwnDataKey?: (dataKey: Uint8Array) => Promise<string | undefined>;
}>;

/**
 * Saved Secret-shaped audiences already carry the Home's owed decision. For
 * a fresh data key all addressed recipients must receive a new envelope.
 * A client actor's own row requires its local key. Home-originated writers pass null.
 */
export async function sealSavedSecretResourceRecipientEnvelopesV1(params: Readonly<{
  recipients: readonly SavedSecretResourceEnvelopeCensusRecipientV1[];
  resourceDataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
  purpose: 'saved-secret' | 'private-label' | 'machine-preset';
  homeId?: string | null;
  freshKey?: boolean;
  actor: AccountResourceSealActorV1 | null;
  /** The Home names who is owed a key. This decides who may have it, so an unrecorded recipient stays owed. */
  admits: ItemRecipientAdmissionV1;
}>): Promise<readonly Readonly<{ recipientAccountId: string; encryptedDataKey: string; recipientContentPublicKeyFingerprint: string }>[]> {
  const prepared = [];
  for (const row of params.recipients) {
    const accountId = row.account.accountId;
    const isOwnAccount = params.actor?.accountId === accountId;
    if (!isOwnAccount && !params.admits(accountId)) continue;
    if (!params.freshKey && row.envelopeStatus === 'prepared') continue;
    if (!row.signedXWingRecipient && row.readiness.status !== 'available' && !params.freshKey) continue;
    if (!params.homeId || !row.signedXWingRecipient) {
      throw new AccountRecipientKeyUnavailableError(!row.signedXWingRecipient && row.readiness.status === 'unavailable'
        ? row.readiness.reason : 'encryption_setup_required');
    }
    const recipient = await resolveResourceSealRecipientV1({ ...row, homeId: params.homeId, accountId, actor: params.actor });
    if (!recipient) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    const ownEnvelope = isOwnAccount && params.freshKey && params.purpose === 'machine-preset'
      ? await params.actor?.sealOwnDataKey?.(params.resourceDataKey) : undefined;
    if (ownEnvelope !== undefined) {
      prepared.push({ recipientAccountId: accountId, encryptedDataKey: ownEnvelope,
        recipientContentPublicKeyFingerprint: recipient.bindingFingerprint });
      continue;
    }
    prepared.push(await sealAccountRecipientDataKey({
      recipient: { kind: 'other', recipient },
      dataKey: params.resourceDataKey, purpose: params.purpose, randomBytes: params.randomBytes,
    }));
  }
  return prepared;
}

const EncryptedSavedSecretResourcePayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  resourceId: z.string(),
  mode: z.literal('e2ee'),
  content: SavedSecretResourceContentV1Schema,
}));

type SealSavedSecretResourceStoredContentV1Params =
  | Readonly<{
      resourceId: string;
      mode: 'plain';
      content: SavedSecretResourceContentV1;
    }>
  | Readonly<{
      resourceId: string;
      mode: 'e2ee';
      content: SavedSecretResourceContentV1;
      resourceDataKey: Uint8Array;
      randomBytes: (length: number) => Uint8Array;
      /** The person allows this one key for scheduled and Cloud starts, so their Home gets a copy it can read. */
      allowHomeUse?: boolean;
    }>;

export function sealSavedSecretResourceStoredContentV1(
  params: SealSavedSecretResourceStoredContentV1Params,
): SavedSecretResourceStoredContentV1 {
  formatSharedSavedSecretRefV1(params.resourceId);
  const content = SavedSecretResourceContentV1Schema.parse(params.content);

  if (params.mode === 'plain') {
    return { t: 'plain', v: content, storage: describeSavedSecretResourceContentV1(content) };
  }
  if (params.resourceDataKey.length !== tweetnacl.secretbox.keyLength) {
    throw new Error(`Invalid resource DEK length: ${params.resourceDataKey.length}`);
  }

  const nonce = params.randomBytes(tweetnacl.secretbox.nonceLength);
  if (nonce.length !== tweetnacl.secretbox.nonceLength) {
    throw new Error(`Invalid nonce length: ${nonce.length}`);
  }
  const plaintext = new TextEncoder().encode(JSON.stringify({
    v: 1,
    resourceId: params.resourceId,
    mode: 'e2ee',
    content,
  }));
  if (plaintext.byteLength > SAVED_SECRET_RESOURCE_MAX_ENCRYPTED_PAYLOAD_UTF8_BYTES_V1) {
    throw new Error('Saved Secret resource encrypted payload exceeds the maximum size');
  }
  const boxed = tweetnacl.secretbox(plaintext, nonce, params.resourceDataKey);
  const combined = new Uint8Array(nonce.length + boxed.length);
  combined.set(nonce);
  combined.set(boxed, nonce.length);
  if (params.allowHomeUse && content.v !== 1) throw new Error('Only a key that is saved here can be allowed for the Home');
  return { t: 'encrypted', c: encodeBase64(combined, 'base64'), storage: describeSavedSecretResourceContentV1(content),
    ...(params.allowHomeUse && content.v === 1 ? { homeCopy: {
      consent: { service: 'always_on' as const, purpose: 'cloud_session' as const }, value: content.value } } : {}) };
}

type OpenSavedSecretResourceStoredContentV1Params =
  | Readonly<{
      resourceId: string;
      mode: 'plain';
      storedContent: unknown;
    }>
  | Readonly<{
      resourceId: string;
      mode: 'e2ee';
      storedContent: unknown;
      resourceDataKey: Uint8Array;
    }>;

export function openSavedSecretResourceStoredContentV1(
  params: OpenSavedSecretResourceStoredContentV1Params,
): SavedSecretResourceContentV1 | null {
  try {
    formatSharedSavedSecretRefV1(params.resourceId);
    const storedContent = createStoredReadSchema(SavedSecretResourceStoredContentV1Schema).safeParse(params.storedContent);
    if (!storedContent.success) return null;

    if (params.mode === 'plain') {
      return storedContent.data.t === 'plain' ? storedContent.data.v : null;
    }
    if (
      storedContent.data.t !== 'encrypted'
      || params.resourceDataKey.length !== tweetnacl.secretbox.keyLength
    ) {
      return null;
    }

    const combined = decodeBase64(storedContent.data.c, 'base64');
    if (combined.length < tweetnacl.secretbox.nonceLength + tweetnacl.secretbox.overheadLength) {
      return null;
    }
    const nonce = combined.subarray(0, tweetnacl.secretbox.nonceLength);
    const boxed = combined.subarray(tweetnacl.secretbox.nonceLength);
    const opened = tweetnacl.secretbox.open(boxed, nonce, params.resourceDataKey);
    if (!opened) return null;

    const decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(opened));
    const payload = createStoredReadSchema(EncryptedSavedSecretResourcePayloadV1Schema).safeParse(decoded);
    if (
      !payload.success
      || payload.data.resourceId !== params.resourceId
      || payload.data.mode !== params.mode
    ) {
      return null;
    }
    return payload.data.content;
  } catch {
    return null;
  }
}

export type SavedSecretStorageRefusalV1 = 'saved_secret_storage_choice_required' | 'saved_secret_encrypted';

/** A resource opens in its persisted mode; Account policy decides only the next write.
 * An explicit owner directive (including keeping Home-managed Plain content) is retained.
 * Hosts keep their existing key-envelope and mutation custody around this preparation.
 */
export function prepareSavedSecretResourceUpdateContentV1(params: Readonly<{
  resourceId: string;
  resourceMode: 'plain' | 'e2ee';
  accountMode: 'plain' | 'e2ee';
  storedContent: unknown;
  resourceDataKey?: Uint8Array | null;
  nextName?: string;
  nextValue?: string;
  nextSource?: SavedSecretExternalSourceV1;
  cloudSessionCredential?: HomeCloudSessionCredentialCopyV1;
  withdrawHostedWorkerConsent?: HostedWorkerSecretConsentV1;
  /**
   * The person allows this encrypted key for scheduled and Cloud starts, in this save. Every save without it ends that
   * Allow, a rename too. Never set it because the Home says the key was allowed before: a dishonest Home could then get
   * any key by claiming so. Only the person's own answer sets it.
   */
  allowHomeUse?: boolean;
  toMode?: 'plain' | 'e2ee';
  /** The update Action stops here: it neither encrypts a Home-managed value unasked nor hands an encrypted one to the Home. */
  refuseStorage?: (reason: SavedSecretStorageRefusalV1) => never;
}>): Readonly<{
  content: SavedSecretResourceContentV1;
  mode: 'plain' | 'e2ee';
  toMode?: 'plain' | 'e2ee';
  allowHomeUse?: true;
}> | null {
  const current = params.resourceMode === 'plain'
    ? openSavedSecretResourceStoredContentV1({ resourceId: params.resourceId, mode: 'plain', storedContent: params.storedContent })
    : params.resourceDataKey ? openSavedSecretResourceStoredContentV1({ resourceId: params.resourceId, mode: 'e2ee',
        storedContent: params.storedContent, resourceDataKey: params.resourceDataKey }) : null;
  if (!current) return null;
  // Imported RP/credential identity belongs to the source export. Ordinary
  // edits may rename it or convert custody, never remap or flatten the key.
  if (current.v === 2 && current.source.kind === 'passkey'
    && (params.nextSource !== undefined || params.nextValue !== undefined)) return null;
  if (current.v === 3 && (params.nextSource !== undefined || params.nextValue !== undefined)) return null;
  if (params.nextValue !== undefined && params.nextSource !== undefined) return null;
  const updated = params.nextSource !== undefined
    ? { v: 2 as const, name: current.name, kind: current.kind, source: params.nextSource,
        ...('createdByPlugin' in current && current.createdByPlugin ? { createdByPlugin: current.createdByPlugin } : {}) }
    : params.nextValue !== undefined
      ? current.v === 1
        ? { ...current, value: params.nextValue }
        : { v: 1 as const, name: current.name, kind: current.kind, value: params.nextValue,
            ...(current.createdByPlugin ? { createdByPlugin: current.createdByPlugin } : {}) }
      : current;
  const withdrawal = params.withdrawHostedWorkerConsent;
  // An encrypted key loses its Allow with any save, so withdrawing it changes nothing else.
  if (withdrawal && updated.v !== 3 && !(updated.v === 1 && params.resourceMode === 'e2ee' && isHomeCloudSessionConsent(withdrawal))) return null;
  if (params.cloudSessionCredential && (updated.v !== 3 || params.accountMode !== 'e2ee' || withdrawal)) return null;
  const next = updated.v === 3 ? { ...updated,
    ...(withdrawal ? { hostedWorkerConsents: updated.hostedWorkerConsents.filter(consent =>
      consent.service !== withdrawal.service || consent.purpose !== withdrawal.purpose) } : {}),
    ...(params.cloudSessionCredential ? { cloudSessionCredential: params.cloudSessionCredential } : {}),
  } : updated;
  if (next.v === 3 && withdrawal && isHomeCloudSessionConsent(withdrawal)) delete next.cloudSessionCredential;
  const content = SavedSecretResourceContentV1Schema.safeParse({ ...next,
    ...(params.nextName === undefined ? {} : { name: params.nextName }),
  });
  if (!content.success) return null;
  // A rename sends nothing the Home doesn't have already, so the form stays.
  const renameOnly = params.nextName !== undefined && params.nextValue === undefined && params.nextSource === undefined;
  const mode = params.toMode ?? (current.v === 3 || renameOnly ? params.resourceMode
    : params.accountMode === 'e2ee' ? 'e2ee' : params.resourceMode);
  if (params.toMode === undefined && params.nextValue !== undefined && mode !== params.resourceMode) params.refuseStorage?.('saved_secret_storage_choice_required');
  if (params.resourceMode === 'e2ee' && mode === 'plain') params.refuseStorage?.('saved_secret_encrypted');
  if (params.allowHomeUse && (mode !== 'e2ee' || content.data.v !== 1 || withdrawal)) return null;
  return { content: content.data, mode,
    ...(params.toMode !== undefined || mode !== params.resourceMode || params.cloudSessionCredential
      || (params.accountMode === 'e2ee' && (withdrawal ? isHomeCloudSessionConsent(withdrawal) : renameOnly && mode === 'plain')) ? { toMode: mode } : {}),
    ...(params.allowHomeUse ? { allowHomeUse: true as const } : {}),
  };
}
