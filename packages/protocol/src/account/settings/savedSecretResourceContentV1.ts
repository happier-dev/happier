import { yieldToEventLoop } from '../../crypto/yieldToEventLoop.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import tweetnacl from 'tweetnacl';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { makeOwnedResourceIdV1, mayRecognizeOwnedResourceIdV1, recognizesOwnedResourceIdV1 } from '../../crypto/keyDerivation.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema, replaceStoredObject } from '../../json/storedReadSchema.js';
import { sameStrictJsonValue } from '../../json/sameStrictJsonValue.js';
export { parseSavedSecretPasskeyImportV1, type SavedSecretPasskeyImportResultV1 } from './savedSecretPasskeyImportV1.js';
export { SavedSecretPasskeySourceV1Schema, type SavedSecretPasskeySourceV1 } from './savedSecretPasskeySourceV1.js';
export {
  HostedWorkerSecretServiceV1Schema,
  HostedWorkerSecretPurposeV1Schema,
  HostedWorkerSecretConsentV1Schema,
  HostedWorkerSecretPinV1Schema,
  isHostedWorkerConsentAllowedOnE2eeAccount,
  isHomeCloudSessionConsent,
  HOSTED_DEPLOYMENT_SAVED_SECRET_CONSENT_V1,
  isHostedDeploymentSavedSecretConsentV1,
  isBrokerHostedSavedSecretConsentV1,
  readBrokerSavedSecretConsentV1,
  type BrokerHostedSavedSecretConsentV1,
  type SavedSecretBrokerEntryV1,
  type HomeCloudSessionCredentialCopyV1,
  type HostedWorkerSecretServiceV1,
  type HostedWorkerSecretPurposeV1,
  type HostedWorkerSecretConsentV1,
  type HostedWorkerSecretPinV1,
} from './savedSecretResourceContentSchemaV1.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import type { PluginWebhookEndpointIdV1 } from '../../plugins/webhooks/endpointV1.js';
import type { HomeCloudSessionEmailEndpointV1 } from './savedSecretResourceContentSchemaV1.js';
export type { HomeCloudSessionEmailEndpointV1 } from './savedSecretResourceContentSchemaV1.js';
import {
  AccountRecipientKeyUnavailableError,
  resolveResourceSealRecipientV1,
  type VerifyResourceRecipientV1,
  sealAccountRecipientDataKey,
  type OwnAccountSealActorV1,
} from '../../teams/resourceRecipientKeyPreparationV1.js';
import type { ItemRecipientAdmissionV1 } from '../../teams/itemShareRecordV1.js';
import type { SavedSecretResourceEnvelopeCensusRecipientV1 } from './savedSecretCatalogV1.js';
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
  projectSavedSecretBrokerMarkerV1,
  matchesSavedSecretBrokerMarkerV1,
  type HomeCloudSessionCredentialCopyV1,
  type HostedWorkerSecretConsentV1,
  SavedSecretResourceSourceV1Schema,
  type SavedSecretResourceSourceV1,
  SavedSecretResourceStoredContentV1Schema,
  describeSavedSecretResourceContentV1,
  type SavedSecretResourceContentV1,
  type SavedSecretResourceStoredContentV1,
  StoredSavedSecretResourceValueV1Schema, SavedSecretResourceExistingEnvelopeV1Schema,
} from './savedSecretResourceContentSchemaV1.js';

export {
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BASE64_LENGTH_V1,
  SAVED_SECRET_RESOURCE_MAX_CIPHERTEXT_BYTES_V1,
  SAVED_SECRET_RESOURCE_MAX_CONTENT_JSON_UTF8_BYTES_V1,
  SAVED_SECRET_RESOURCE_MAX_ENCRYPTED_PAYLOAD_UTF8_BYTES_V1,
  SavedSecretResourceContentV1Schema,
  SavedSecretExternalSourceV1Schema,
  SavedSecretResourceSourceV1Schema,
  SavedSecretResourceStoredContentV1Schema, SavedSecretResourceExistingEnvelopeV1Schema,
};
export type {
  SavedSecretResourceContentV1,
  SavedSecretExternalSourceV1,
  SavedSecretResourceSourceV1,
  SavedSecretResourceStoredContentV1,
};
export { describeSavedSecretResourceContentV1, SavedSecretStorageDescriptorV1Schema,
  type SavedSecretStorageDescriptorV1 } from './savedSecretResourceContentSchemaV1.js';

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
  verifyRecipient?: VerifyResourceRecipientV1;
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
    if (prepared.length > 0) await yieldToEventLoop();
    const recipient = await resolveResourceSealRecipientV1({ ...row, homeId: params.homeId, accountId, actor: params.actor }, params.verifyRecipient);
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

export function makeOwnedSavedSecretIdV1(ownKey: Uint8Array, randomBytes: (length: number) => Uint8Array): string {
  return makeOwnedResourceIdV1('saved-secret', ownKey, randomBytes);
}

export const mayRecognizeOwnedSavedSecretIdV1 = mayRecognizeOwnedResourceIdV1;

export function recognizesOwnedSavedSecretIdV1(ownKey: Uint8Array, resourceId: string): boolean {
  return recognizesOwnedResourceIdV1('saved-secret', ownKey, resourceId);
}

function savedSecretOwnerProofInput(resourceId: string, content: unknown): Uint8Array {
  return new TextEncoder().encode(createCanonicalJsonSigningInput(['happier:saved-secret:content:v1', resourceId, content]));
}

function validSavedSecretOwnerProof(
  resourceId: string, content: unknown, ownerProof: unknown, ownerKeys: readonly Uint8Array[],
): boolean {
  if (typeof ownerProof !== 'string') return false;
  try {
    const proof = decodeBase64(ownerProof, 'base64url');
    const input = savedSecretOwnerProofInput(resourceId, content);
    return ownerKeys.some(key => tweetnacl.verify(proof, hmac(sha256, key, input)));
  } catch {
    return false;
  }
}

type SavedSecretOwnerKeys = Readonly<{
  /** Current Account key first, followed by authenticated predecessor keys. */
  ownerKeys?: readonly Uint8Array[];
}>;

const EncryptedSavedSecretResourcePayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  resourceId: z.string(),
  mode: z.literal('e2ee'),
  content: SavedSecretResourceContentV1Schema,
  ownerProof: z.optional(z.unknown()),
}));

type SavedSecretRenameBasis = Readonly<{
  resourceId: string;
  mode: 'plain' | 'e2ee';
  content: SavedSecretResourceContentV1;
  rawContent: SavedSecretResourceContentV1;
  ownerProof: unknown;
}>;

type SealSavedSecretResourceStoredContentV1Params = (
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
    }>) & SavedSecretOwnerKeys & Readonly<{ renameBasis?: SavedSecretRenameBasis }>;

export function sealSavedSecretResourceStoredContentV1(
  params: SealSavedSecretResourceStoredContentV1Params,
): SavedSecretResourceStoredContentV1 {
  formatSharedSavedSecretRefV1(params.resourceId);
  const content = SavedSecretResourceContentV1Schema.parse(params.content);
  const entry = content.v === 1 || content.v === 4 ? content.brokerEntry : undefined;
  const ref = entry?.signedEntry.entry.ref;
  if (ref && (!('savedSecret' in ref) || ref.savedSecret !== params.resourceId)) {
    throw new Error('Broker entry is for another Saved Secret');
  }
  const broker = entry ? { broker: projectSavedSecretBrokerMarkerV1(entry) } : {};
  const ownerKey = params.ownerKeys?.[0];
  const basis = params.renameBasis;
  const schema = basis && SavedSecretResourceContentV1Schema._zod.def.options.find(option => option.safeParse(content).success);
  const rawContent = params.mode === 'plain' && basis && schema && basis.resourceId === params.resourceId && basis.mode === params.mode
    && sameStrictJsonValue({ ...basis.content, name: content.name }, content)
    && (!ownerKey || validSavedSecretOwnerProof(params.resourceId, basis.rawContent, basis.ownerProof, params.ownerKeys ?? []))
    ? StoredSavedSecretResourceValueV1Schema.parse(replaceStoredObject(schema.shape, basis.rawContent, content))
    : content;
  const ownerProof = ownerKey
    ? encodeBase64(hmac(sha256, ownerKey, savedSecretOwnerProofInput(params.resourceId, JSON.parse(JSON.stringify(rawContent)))), 'base64url')
    : undefined;

  if (params.mode === 'plain') {
    return SavedSecretResourceExistingEnvelopeV1Schema.parse({ t: 'plain', v: rawContent,
      ...(ownerProof ? { ownerProof } : {}), storage: describeSavedSecretResourceContentV1(content), ...broker });
  }
  if (content.v === 4 || (entry && params.allowHomeUse)) throw new Error('Invalid Broker Saved Secret storage');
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
    ownerProof,
  }));
  if (plaintext.byteLength > SAVED_SECRET_RESOURCE_MAX_ENCRYPTED_PAYLOAD_UTF8_BYTES_V1) {
    throw new Error('Saved Secret resource encrypted payload exceeds the maximum size');
  }
  const boxed = tweetnacl.secretbox(plaintext, nonce, params.resourceDataKey);
  const combined = new Uint8Array(nonce.length + boxed.length);
  combined.set(nonce);
  combined.set(boxed, nonce.length);
  if (params.allowHomeUse && content.v !== 1) throw new Error('Only a key that is saved here can be allowed for the Home');
  return { t: 'encrypted', c: encodeBase64(combined, 'base64'), storage: describeSavedSecretResourceContentV1(content), ...broker,
    ...(params.allowHomeUse && content.v === 1 ? { homeCopy: {
      consent: { service: 'always_on' as const, purpose: 'cloud_session' as const }, value: content.value } } : {}) };
}

type OpenSavedSecretResourceStoredContentV1Params = (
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
    }>) & SavedSecretOwnerKeys;

export function openSavedSecretResourceStoredContentV1(
  params: OpenSavedSecretResourceStoredContentV1Params,
): SavedSecretResourceContentV1 | null {
  return openSavedSecretValue(params)?.content ?? null;
}

function openSavedSecretValue(params: OpenSavedSecretResourceStoredContentV1Params): SavedSecretRenameBasis | null {
  try {
    formatSharedSavedSecretRefV1(params.resourceId);
    const ownerKeys = params.ownerKeys ?? [];
    const recognized = ownerKeys.some(key => recognizesOwnedSavedSecretIdV1(key, params.resourceId));
    const storedContent = SavedSecretResourceExistingEnvelopeV1Schema.safeParse(params.storedContent);
    if (!storedContent.success) return null;

    if (params.mode === 'plain') {
      if (storedContent.data.t !== 'plain') return null;
      const raw = params.storedContent;
      const { ownerProof, v: rawContent } = storedContent.data;
      if (recognized && !(raw && typeof raw === 'object' && 'v' in raw
        && validSavedSecretOwnerProof(params.resourceId, raw.v, ownerProof, ownerKeys))) return null;
      return { resourceId: params.resourceId, mode: params.mode, ownerProof,
        rawContent: (raw as { v: SavedSecretResourceContentV1 }).v,
        content: createStoredReadSchema(SavedSecretResourceContentV1Schema).parse(rawContent) };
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
    if (recognized && !validSavedSecretOwnerProof(params.resourceId, decoded.content, payload.data.ownerProof, ownerKeys)) return null;
    const content = payload.data.content;
    if (content.v === 4 || !matchesSavedSecretBrokerMarkerV1(storedContent.data.broker, content.v === 1 ? content.brokerEntry : undefined)) {
      return null;
    }
    return { resourceId: params.resourceId, mode: params.mode, ownerProof: payload.data.ownerProof,
      rawContent: content, content };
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
  /** Owner row identity for replacing an unavailable plain value with a newly supplied value. */
  replacement?: Pick<SavedSecretResourceContentV1, 'name' | 'kind'>;
  nextName?: string;
  nextValue?: string;
  nextSource?: SavedSecretExternalSourceV1;
  cloudSessionCredential?: HomeCloudSessionCredentialCopyV1;
  cloudSessionEmailEndpoint?: HomeCloudSessionEmailEndpointV1 & Readonly<{ endpointId: PluginWebhookEndpointIdV1 }>;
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
}> & SavedSecretOwnerKeys): Readonly<{
  content: SavedSecretResourceContentV1;
  mode: 'plain' | 'e2ee';
  toMode?: 'plain' | 'e2ee';
  allowHomeUse?: true;
  renameBasis?: SavedSecretRenameBasis;
}> | null {
  const ownerKeys = params.accountMode === 'e2ee' ? params.ownerKeys : undefined;
  const common = { resourceId: params.resourceId, storedContent: params.storedContent, ownerKeys };
  const opened = params.resourceMode === 'plain'
    ? openSavedSecretValue({ ...common, mode: 'plain' })
    : params.resourceDataKey ? openSavedSecretValue({ ...common, mode: 'e2ee',
        resourceDataKey: params.resourceDataKey }) : null;
  const current = opened?.content ?? (
    params.replacement && params.resourceMode === 'plain' && params.nextValue !== undefined
    && ownerKeys?.some(key => recognizesOwnedSavedSecretIdV1(key, params.resourceId))
      ? { v: 1 as const, ...params.replacement, value: params.nextValue }
      : null
  );
  if (!current) return null;
  if ((current.v === 4 || (current.v === 1 && current.brokerEntry))
    && (params.nextValue !== undefined || params.nextSource !== undefined
      || params.allowHomeUse || (params.toMode && params.toMode !== params.resourceMode))) return null;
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
  const email = params.cloudSessionEmailEndpoint;
  if (email && (updated.v !== 3 || params.resourceMode !== 'plain' || withdrawal)) return null;
  const next = updated.v === 3 ? { ...updated,
    ...(withdrawal ? { hostedWorkerConsents: updated.hostedWorkerConsents.filter(consent =>
      consent.service !== withdrawal.service || consent.purpose !== withdrawal.purpose) } : {}),
    ...(params.cloudSessionCredential ? { cloudSessionCredential: params.cloudSessionCredential } : {}),
    ...(email ? { cloudSessionEmailEndpoints: { ...updated.cloudSessionEmailEndpoints,
      [email.endpointId]: { mailbox: email.mailbox, receivingAddress: email.receivingAddress },
    } } : {}),
  } : updated;
  if (next.v === 3 && withdrawal && isHomeCloudSessionConsent(withdrawal)) {
    delete next.cloudSessionCredential;
    delete next.cloudSessionEmailEndpoints;
  }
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
  const renameBasis = opened && renameOnly && mode === 'plain' && mode === opened.mode && !withdrawal && !params.cloudSessionCredential && !email
    && (opened.content.v === 1 || opened.content.v === 2)
    && !sameStrictJsonValue(opened.rawContent, opened.content) ? opened : undefined;
  return { content: content.data, mode, ...(renameBasis ? { renameBasis } : {}),
    ...(params.toMode !== undefined || mode !== params.resourceMode || params.cloudSessionCredential
      || (email && params.accountMode === 'e2ee')
      || (params.accountMode === 'e2ee' && (withdrawal ? isHomeCloudSessionConsent(withdrawal) : renameOnly && mode === 'plain')) ? { toMode: mode } : {}),
    ...(params.allowHomeUse ? { allowHomeUse: true as const } : {}),
  };
}
