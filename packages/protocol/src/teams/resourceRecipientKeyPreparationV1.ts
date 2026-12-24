import { hexToBytes } from '@noble/hashes/utils.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { verifyAccountContentKeyBindingV1 } from '../crypto/accountContentKeyBindingV1.js';
import { AccountPqCurrentBindingProofSchema, createAccountPqCurrentBindingSigningInput, verifyAccountPqCurrentBinding,
  type AccountPqCurrentBinding } from '../crypto/accountPqCurrentBinding.js';
import type { AdmittedAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import type { ResourceDataKeyPurpose } from '../crypto/keyDerivation.js';
import type { XWingDraft11Kem } from '../crypto/xWingBoxV1.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import type { ResourceAccessRecipientCensusV1, ResourceCurrentAccountRecipientV1, ResourceRecipientCensusRowV1,
  ResourceRecipientKeyEnvelopeInputV1, ResourceRecipientKeyEnvelopeCommitInputV1,
  ResourceRecipientKeyEnvelopeCommitResponseV1, ResourceRecipientReadinessSummaryV1 } from './resourceGrantAccessV1.js';
import type { ItemRecipientAdmissionV1 } from './itemShareRecordV1.js';
import type { AccountEncryptionCurrentnessResponse, AccountRecipientEnvelopeUnavailableReason } from '../account/encryptionMode.js';

/** Translate the Account's public currentness projection for a resource writer. */
export function readResourceBirthRecipientStateV1(currentness: Pick<AccountEncryptionCurrentnessResponse,
  'pqEnrollmentAvailable' | 'rotatedContentKeyFingerprint' | 'signedXWingRecipient' | 'recipientEnvelopeReadiness'>) {
  if (currentness.pqEnrollmentAvailable || currentness.rotatedContentKeyFingerprint || currentness.signedXWingRecipient) {
    return 'current' as const;
  }
  const readiness = currentness.recipientEnvelopeReadiness;
  return readiness?.status === 'unavailable' && readiness.reason === 'encryption_inconsistent'
    ? 'unavailable' as const : 'predecessor' as const;
}

/**
 * Select the envelope representation for a fresh resource. Recipient proof and
 * installation readiness are admitted separately. Persisted keys dispatch by tag.
 */
export function resolveResourceBirthEnvelopeV1(input: Readonly<{
  mode: 'plain' | 'e2ee';
  accountRecipient: 'current' | 'predecessor' | 'unavailable';
  custody: 'local-root' | 'public-recipient';
}>) {
  if (input.mode === 'plain') return { kind: 'plain' } as const;
  if (input.accountRecipient === 'unavailable') return { kind: 'unavailable' } as const;
  if (input.accountRecipient === 'predecessor') {
    return { kind: 'legacy', tag: ENCRYPTED_DATA_KEY_LEGACY_TAG } as const;
  }
  return input.custody === 'local-root'
    ? { kind: 'self', tag: ENCRYPTED_DATA_KEY_SELF_TAG } as const
    : { kind: 'other', tag: ENCRYPTED_DATA_KEY_OTHER_TAG } as const;
}

export type VerifiedOtherResourceRecipientV1 = Readonly<{
  recipientAccountId: string;
  publicKey: Uint8Array;
  bindingFingerprint: string;
}>;

type PreparedOtherResourceRecipientEnvelopeV1 = Readonly<{
  recipientAccountId: string;
  recipientContentPublicKeyFingerprint: string;
  encryptedDataKey: string;
}>;

/** Project only a binding already verified against the admitted Home, Account and locator. */
export function projectVerifiedOtherResourceRecipientV1(binding: AccountPqCurrentBinding): VerifiedOtherResourceRecipientV1 {
  return {
    recipientAccountId: binding.accountId,
    publicKey: decodeBase64(binding.xWingDraft11Pk, 'base64url'),
    bindingFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(binding)),
  };
}

/**
 * For another Account (custodian or addressed audience member), bind the proof to independently admitted facts.
 * Sealing to the caller's own Account uses requireOwnAccountSealRecipientV1 instead.
 */
export async function resolveVerifiedResourceRecipientV1(input: Readonly<Partial<ResourceCurrentAccountRecipientV1>
  & { homeId: string; accountId: string }>): Promise<VerifiedOtherResourceRecipientV1 | null> {
  const { signedXWingRecipient, recipientEd25519Pk, homeId, accountId } = input;
  if (!signedXWingRecipient || !recipientEd25519Pk) return null;
  const proof = await verifyAccountPqCurrentBinding(signedXWingRecipient, { homeId, accountId, ed25519Pk: recipientEd25519Pk });
  return proof ? projectVerifiedOtherResourceRecipientV1(proof.binding) : null;
}

/** The X-Wing public key this device derives from its own Account content root. */
export type OwnAccountRecipientCustodyV1 = Readonly<{ accountId: string; xWingPublicKey: Uint8Array }>;

/** Read the Home's result before verifying the returned proof against local custody. */
export function requireAccountSealCurrentnessProofV1(currentness: Pick<AccountEncryptionCurrentnessResponse,
  'mode' | 'recipientEnvelopeReadiness' | 'signedXWingRecipient'>) {
  if (currentness.recipientEnvelopeReadiness?.status === 'unavailable') {
    throw new AccountRecipientKeyUnavailableError(currentness.recipientEnvelopeReadiness.reason);
  }
  if (currentness.mode !== 'e2ee' || !currentness.signedXWingRecipient) {
    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  }
  return currentness.signedXWingRecipient;
}

/**
 * The one admission path for sealing to the caller's own Account. Any Home can mint a well-formed
 * rotated proof for a key it chose, so neither that proof nor its locator decides the key: the
 * proof must name the key derived from local custody.
 */
export async function requireOwnAccountSealRecipientV1(input: Readonly<{
  signedXWingRecipient?: unknown;
  homeId: string;
  own: OwnAccountRecipientCustodyV1 | null | undefined;
}>): Promise<Readonly<{ kind: 'other'; recipient: VerifiedOtherResourceRecipientV1 }>> {
  const { own, homeId } = input;
  const proof = own ? AccountPqCurrentBindingProofSchema.safeParse(input.signedXWingRecipient) : null;
  const verified = own && proof?.success ? await verifyAccountPqCurrentBinding(proof.data, {
    homeId, accountId: own.accountId, ed25519Pk: proof.data.binding.ed25519Pk,
  }) : null;
  if (!own || !verified || verified.binding.xWingDraft11Pk !== encodeBase64(own.xWingPublicKey, 'base64url')) {
    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  }
  return { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(verified.binding) };
}

/** The Account that seals. Its own copy needs the key this device derives; without a reader its own copy is refused. */
export type OwnAccountSealActorV1 = Readonly<{
  accountId: string;
  readXWingPublicKey?: () => Promise<Uint8Array | null | undefined>;
}>;

/** One recipient's verified key: the actor's own from local custody, anybody else's from their signed proof. */
export async function resolveResourceSealRecipientV1(input: Readonly<Partial<ResourceCurrentAccountRecipientV1>
  & { homeId: string; accountId: string; actor: OwnAccountSealActorV1 | null }>): Promise<VerifiedOtherResourceRecipientV1 | null> {
  const { actor, ...row } = input;
  if (actor?.accountId !== row.accountId) return resolveVerifiedResourceRecipientV1(row);
  const xWingPublicKey = await actor.readXWingPublicKey?.();
  return (await requireOwnAccountSealRecipientV1({ signedXWingRecipient: row.signedXWingRecipient, homeId: row.homeId,
    own: xWingPublicKey ? { accountId: row.accountId, xWingPublicKey } : null })).recipient;
}

/** Only explicitly admitted recipients can produce a protected resource tuple. */
export function prepareVerifiedOtherResourceRecipientEnvelopeV1(params: Readonly<{
  recipient: VerifiedOtherResourceRecipientV1;
  dataKey: Uint8Array;
  purpose: ResourceDataKeyPurpose;
  kem: XWingDraft11Kem;
  randomBytes: (length: number) => Uint8Array;
}>): PreparedOtherResourceRecipientEnvelopeV1 {
  return {
    recipientAccountId: params.recipient.recipientAccountId,
    recipientContentPublicKeyFingerprint: params.recipient.bindingFingerprint,
    encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      suite: 'other', purpose: params.purpose, dataKey: params.dataKey,
      recipientPublicKey: params.recipient.publicKey, kem: params.kem, randomBytes: params.randomBytes,
    })),
  };
}

export type AdmittedAccountSealRecipient =
  | Readonly<{ kind: 'other'; recipient: VerifiedOtherResourceRecipientV1 }>
  | Readonly<{ kind: 'legacy'; recipientAccountId: string; contentPublicKey: Uint8Array; contentPublicKeyFingerprint: string }>
  | Readonly<{ kind: 'unavailable'; reason: AccountRecipientEnvelopeUnavailableReason }>;

export class AccountRecipientKeyUnavailableError extends Error {
  readonly code = 'recipient_key_unavailable';

  constructor(readonly reason: AccountRecipientEnvelopeUnavailableReason | 'update_required') {
    super('recipient_key_unavailable');
  }
}

/** Seal an Account-owned or shared key to the binding admitted by its Account recipient owner. */
export async function sealAccountRecipientDataKey(params: Readonly<{
  recipient: AdmittedAccountSealRecipient;
  purpose: ResourceDataKeyPurpose;
  dataKey: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
  writePolicy?: AdmittedAccountWritePolicy;
}>): Promise<ResourceRecipientKeyEnvelopeInputV1> {
  const { recipient, dataKey, purpose, randomBytes } = params;
  if (recipient.kind === 'unavailable') throw new AccountRecipientKeyUnavailableError(recipient.reason);
  if (recipient.kind === 'other') {
    const { loadXWingDraft11 } = await import('../crypto/xWingDraft11.js');
    return prepareVerifiedOtherResourceRecipientEnvelopeV1({
      recipient: recipient.recipient, dataKey, purpose, randomBytes, kem: await loadXWingDraft11(),
    });
  }
  throw new AccountRecipientKeyUnavailableError('update_required');
}

export type { ResourceRecipientReadinessSummaryV1 } from './resourceGrantAccessV1.js';

/** Summarize already projected census facts; the caller selects the audience and excludes its implicit owner. */
export function summarizeResourceRecipientReadinessV1(encryptionMode: ResourceAccessRecipientCensusV1['encryptionMode'],
  recipients: readonly ResourceRecipientCensusRowV1[]): ResourceRecipientReadinessSummaryV1 {
  const unavailableCounts = { plain_account: 0, encryption_setup_required: 0, encryption_inconsistent: 0 };
  if (encryptionMode === 'plain') return { readyCount: recipients.length, pendingCount: 0, unavailableCounts };
  let readyCount = 0, pendingCount = 0;
  for (const recipient of recipients) {
    if (recipient.contentKey.status === 'unavailable' && !recipient.signedXWingRecipient) {
      unavailableCounts[recipient.contentKey.reason]++;
    }
    else if (recipient.encryptedDataKey !== null) readyCount++;
    else pendingCount++;
  }
  return { readyCount, pendingCount, unavailableCounts };
}

/**
 * The one "owed" decision, shared by each server owed census and the client seal step so they cannot drift:
 * a recipient whose content key is available but lacks a wrap for its current binding on every key channel
 * the resource carries. Unavailable recipients (Plain, setup required, inconsistent) are never owed.
 */
export function isResourceRecipientEnvelopeOwedV1(
  recipient: Pick<ResourceRecipientCensusRowV1, 'contentPublicKeyFingerprint' | 'recipientContentPublicKeyFingerprint' | 'signedXWingRecipient'>
    & Readonly<{ contentKey: Pick<ResourceRecipientCensusRowV1['contentKey'], 'status'>;
      encryptedDataKey: Uint8Array | string | null; encryptedProvenanceDataKey?: string | null; canReadProvenance?: boolean }>,
  channels: Readonly<{ provenance?: boolean }> = {},
): boolean {
  if (!recipient.contentPublicKeyFingerprint
    || (recipient.contentKey.status !== 'available' && !recipient.signedXWingRecipient)) return false;
  return recipient.recipientContentPublicKeyFingerprint !== recipient.contentPublicKeyFingerprint || !recipient.encryptedDataKey?.length
    || (channels.provenance === true && recipient.canReadProvenance !== false && !recipient.encryptedProvenanceDataKey);
}

/**
 * The owner's own copy is owed only where the resource stores its key fingerprint and that key was since replaced.
 * Only the owner refreshes it, through refreshOwnResourceKeyCopyV1; without a fingerprint their own opening decides.
 */
function isResourceOwnerEnvelopeOwedV1(recipient: Parameters<typeof isResourceRecipientEnvelopeOwedV1>[0]): boolean {
  return recipient.recipientContentPublicKeyFingerprint !== null && isResourceRecipientEnvelopeOwedV1(recipient);
}

/** Delivery owes only recipient envelopes. The owner repair census may also request its own stale copy. */
export function listOwedResourceRecipientsV1<Recipient extends ResourceRecipientCensusRowV1 & Readonly<{ encryptedProvenanceDataKey?: string | null }>>(
  census: Readonly<{ ownerAccountId: string | null; encryptionMode: ResourceAccessRecipientCensusV1['encryptionMode'];
    dataEncryptionKey: string | null; recipients: readonly Recipient[] }>,
  channels: Readonly<{ provenance?: boolean; includeOwnerRefresh?: boolean }> = {},
): Recipient[] {
  if (census.encryptionMode !== 'e2ee' || !census.dataEncryptionKey) return [];
  return census.recipients.filter(recipient => recipient.recipientAccountId === census.ownerAccountId
    ? channels.includeOwnerRefresh === true && isResourceOwnerEnvelopeOwedV1(recipient)
    : isResourceRecipientEnvelopeOwedV1(recipient, channels));
}

/**
 * The one later-member repair loop for every resource owner: page the censuses the server says are owed,
 * then run that resource's seal and fenced commit for each. The resource owner decides page
 * boundaries, so an empty page can carry a continuation cursor.
 * One resource's refusal does not hold back the others; the first failure still reaches the caller.
 */
export async function prepareOwedResourceRecipientKeysV1<Census>(params: Readonly<{
  readOwedPage: (cursor: string | null) => Promise<Readonly<{ items: readonly Census[]; nextCursor: string | null }>>;
  prepare: (census: Census) => Promise<unknown>;
  signal?: AbortSignal;
}>): Promise<void> {
  let cursor: string | null = null;
  let firstFailure: unknown = null;
  do {
    params.signal?.throwIfAborted();
    const page: Readonly<{ items: readonly Census[]; nextCursor: string | null }> = await params.readOwedPage(cursor);
    for (const census of page.items) {
      try { await params.prepare(census); }
      catch (error) {
        params.signal?.throwIfAborted();
        firstFailure ??= error;
      }
    }
    cursor = page.nextCursor;
  } while (cursor !== null);
  if (firstFailure) throw firstFailure;
}

/**
 * Verify a recipient's key binding only when sealing to it, so an unchanged audience
 * costs no signature check. A current wrap reaches `prepare` for its other key channels;
 * any seal it asks for verifies first, and a binding that fails leaves that recipient out.
 * This never grants access.
 */
export function prepareVerifiedResourceRecipientEnvelopesV1<Recipient extends ResourceRecipientCensusRowV1, Keys extends { encryptedDataKey: string }>(
  params: Readonly<{ recipients: readonly Recipient[]; randomBytes: (length: number) => Uint8Array; replaceExisting?: boolean }>,
  prepare: (recipient: Recipient, current: boolean,
    seal: (dataKey: Uint8Array, purpose: ResourceDataKeyPurpose) => string) => Keys | null,
): (Keys & Pick<ResourceRecipientKeyEnvelopeInputV1, 'recipientAccountId' | 'recipientContentPublicKeyFingerprint'>)[] {
  const prepared: (Keys & Pick<ResourceRecipientKeyEnvelopeInputV1, 'recipientAccountId' | 'recipientContentPublicKeyFingerprint'>)[] = [];
  for (const recipient of params.recipients) {
    if (recipient.contentKey.status !== 'available') continue;
    const contentKey = recipient.contentKey;
    const verifyBinding = () => {
      let verified: ReturnType<typeof verifyAccountContentKeyBindingV1>;
      try {
        verified = verifyAccountContentKeyBindingV1({
          accountSigningPublicKey: hexToBytes(contentKey.accountSigningPublicKey),
          contentPublicKey: decodeBase64(contentKey.contentPublicKey),
          signature: decodeBase64(contentKey.contentPublicKeySignature),
        });
      } catch { return null; }
      return verified?.contentPublicKeyFingerprint === recipient.contentPublicKeyFingerprint ? verified : null;
    };
    const current = !params.replaceExisting && recipient.recipientContentPublicKeyFingerprint === recipient.contentPublicKeyFingerprint;
    let binding = current ? null : verifyBinding();
    if (!current && !binding) continue;
    let unverifiable = false;
    const keys = prepare(recipient, current, (dataKey, purpose) => {
      binding ??= verifyBinding();
      if (!binding) { unverifiable = true; return ''; }
      return encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose, dataKey, recipientPublicKey: binding.contentPublicKey, randomBytes: params.randomBytes }));
    });
    if (keys && !unverifiable) prepared.push({ ...keys, recipientAccountId: recipient.recipientAccountId,
      recipientContentPublicKeyFingerprint: recipient.contentPublicKeyFingerprint! });
  }
  return prepared;
}

export function prepareResourceRecipientKeyEnvelopesV1(params: Readonly<{
  dataKey: Uint8Array; recipients: readonly ResourceRecipientCensusRowV1[];
  purpose: ResourceDataKeyPurpose;
  randomBytes: (length: number) => Uint8Array; replaceExisting?: boolean;
}>): ResourceRecipientKeyEnvelopeInputV1[] {
  return prepareVerifiedResourceRecipientEnvelopesV1(params, (recipient, _current, seal) =>
    !params.replaceExisting && !isResourceRecipientEnvelopeOwedV1(recipient) ? null : { encryptedDataKey: seal(params.dataKey, params.purpose) });
}

/**
 * Seal the missing or replacement key channel for the recipients that `admits` allows. The census only says who is owed
 * a key; anybody the owner didn't choose is left out and keeps waiting. The actor's own copy only goes to its own key.
 */
export async function sealResourceRecipientKeyEnvelopesV1(params: Readonly<{
  dataKey: Uint8Array;
  actor: OwnAccountSealActorV1;
  admits: ItemRecipientAdmissionV1;
  recipients: readonly ResourceRecipientCensusRowV1[];
  purpose: ResourceDataKeyPurpose;
  randomBytes: (length: number) => Uint8Array;
  replaceExisting?: boolean;
  homeId?: string;
}>): Promise<ResourceRecipientKeyEnvelopeInputV1[]> {
  const prepared: ResourceRecipientKeyEnvelopeInputV1[] = [];
  for (const row of params.recipients) {
    if (row.contentKey.status === 'unavailable' && !row.signedXWingRecipient) continue;
    // A row that owes no envelope emits nothing. Missing or inconsistent proofs are detected when it next owes one.
    if (!params.replaceExisting && !isResourceRecipientEnvelopeOwedV1(row)) continue;
    if (!params.admits(row.recipientAccountId)) continue;
    if (!row.signedXWingRecipient || !row.recipientEd25519Pk || !params.homeId) {
      throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
    }
    const recipient = await resolveResourceSealRecipientV1({ ...row, homeId: params.homeId, accountId: row.recipientAccountId, actor: params.actor });
    if (!recipient || recipient.bindingFingerprint !== row.contentPublicKeyFingerprint) {
      throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    prepared.push(await sealAccountRecipientDataKey({
      dataKey: params.dataKey, purpose: params.purpose, randomBytes: params.randomBytes, recipient: { kind: 'other', recipient },
    }));
  }
  return prepared;
}

/**
 * Reseal an owner's own copy of a resource key to their current recovery key, before a write.
 * Call it only when the stored copy opened through recovery history. The data key stays the same, `ownRecipient` is
 * the Home's signed proof matched to this device's own key, and the Home replaces the copy only while it is still the
 * one that was opened. Returns the new copy.
 */
export async function refreshOwnResourceKeyCopyV1(params: Readonly<{
  purpose: ResourceDataKeyPurpose;
  dataKey: Uint8Array;
  openedDataEncryptionKey: string;
  /**
   * Whether this key opens this item's stored content. Required, because an old
   * envelope doesn't name the item it belongs to.
   */
  opensContent: (dataKey: Uint8Array) => boolean | Promise<boolean>;
  ownRecipient: Awaited<ReturnType<typeof requireOwnAccountSealRecipientV1>>;
  randomBytes: (length: number) => Uint8Array;
  commit: (input: ResourceRecipientKeyEnvelopeCommitInputV1) => Promise<ResourceRecipientKeyEnvelopeCommitResponseV1>;
  signal?: AbortSignal;
} & ({ authoredBy: 'account'; sealOwnDataKey: (dataKey: Uint8Array) => Promise<string> }
  | { authoredBy?: undefined; sealOwnDataKey?: never })>): Promise<string> {
  params.signal?.throwIfAborted();
  if (!await params.opensContent(params.dataKey)) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  const recipient = params.ownRecipient.recipient;
  const own = params.authoredBy === 'account' ? {
    recipientAccountId: recipient.recipientAccountId,
    recipientContentPublicKeyFingerprint: recipient.bindingFingerprint,
    encryptedDataKey: await params.sealOwnDataKey(params.dataKey),
  } : await sealAccountRecipientDataKey({ recipient: params.ownRecipient, purpose: params.purpose,
    dataKey: params.dataKey, randomBytes: params.randomBytes });
  params.signal?.throwIfAborted();
  const result = await params.commit({ expectedDataEncryptionKey: params.openedDataEncryptionKey, recipientKeyEnvelopes: [own] });
  // The Home leaves a copy out when the Account's key moved on after it was read.
  if (!result.appliedRecipientAccountIds.includes(own.recipientAccountId)) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  return own.encryptedDataKey;
}

/** Resource address validation and additional key channels remain in the resource adapter. */
export async function runResourceRecipientKeyPreparationV1<Census extends Omit<ResourceAccessRecipientCensusV1, 'ownerAccountId'> & Readonly<{ ownerAccountId: string | null }>>(params: Readonly<{
  dataKey: Uint8Array | null;
  openedDataEncryptionKey: string | null;
  purpose: ResourceDataKeyPurpose;
  randomBytes: (length: number) => Uint8Array;
  readCensus: () => Promise<Census>;
  validateIdentity: (census: Census) => void;
  dataKeyChangedError?: () => Error;
  homeId?: string;
  commit: (input: ResourceRecipientKeyEnvelopeCommitInputV1, census: Census) => Promise<ResourceRecipientKeyEnvelopeCommitResponseV1>;
  signal?: AbortSignal;
} & (
  | { actor: OwnAccountSealActorV1; admits: ItemRecipientAdmissionV1; prepare?: undefined }
  /** A resource with its own sealer decides there who is admitted. */
  | { actor?: undefined; admits?: undefined; prepare: (input: Readonly<{ dataKey: Uint8Array; recipients: readonly ResourceRecipientCensusRowV1[] }>, census: Census) =>
    ResourceRecipientKeyEnvelopeInputV1[] | Promise<ResourceRecipientKeyEnvelopeInputV1[]> }
)>): Promise<ResourceRecipientKeyEnvelopeCommitResponseV1> {
  params.signal?.throwIfAborted();
  const census = await params.readCensus();
  params.signal?.throwIfAborted();
  params.validateIdentity(census);
  const empty = { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] };
  if (census.encryptionMode === 'plain') return empty;
  if (!params.dataKey) {
    // Without the key nobody who is owed it can receive it, so an owed recipient is a refusal rather than nothing to do.
    if (!listOwedResourceRecipientsV1(census).length) return empty;
    throw Object.assign(new Error('resource_encryption_material_unavailable'), { code: 'resource_encryption_material_unavailable' });
  }
  if (!census.dataEncryptionKey || !census.callerDataEncryptionKey
    || census.callerDataEncryptionKey !== params.openedDataEncryptionKey) {
    throw params.dataKeyChangedError?.() ?? Object.assign(new Error('resource_data_key_changed'), { code: 'resource_data_key_changed' });
  }
  const input = { dataKey: params.dataKey, recipients: census.recipients.filter(recipient => recipient.recipientAccountId !== census.ownerAccountId) };
  const recipientKeyEnvelopes = params.prepare ? await params.prepare(input, census)
    : await sealResourceRecipientKeyEnvelopesV1({ ...input, actor: params.actor, admits: params.admits, purpose: params.purpose, randomBytes: params.randomBytes, homeId: params.homeId });
  if (!recipientKeyEnvelopes.length) return empty;
  params.signal?.throwIfAborted();
  return params.commit({ expectedDataEncryptionKey: census.dataEncryptionKey, recipientKeyEnvelopes }, census);
}
