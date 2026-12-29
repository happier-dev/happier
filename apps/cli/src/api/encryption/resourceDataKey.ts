import { createActionExecuteFailureError, SAVED_CONTENT_AUTHORSHIP_REQUIRED, type SavedContentAuthorshipKind } from '@happier-dev/protocol/actions/actionExecutionResult';
import { mayRecognizeOwnedSavedSecretIdV1, recognizesOwnedSavedSecretIdV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { AccountRecipientKeyUnavailableError, requireAccountSealCurrentnessProofV1, requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey, type AdmittedAccountSealRecipient } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import tweetnacl from 'tweetnacl';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1, deriveSavedSecretOwnerKeyV1, type DataKeySelfBindingV1, type ResourceDataKeyPurpose } from '@happier-dev/protocol/crypto/keyDerivation';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { accountDataKeyPredecessorsV1 } from '@happier-dev/protocol/crypto/accountDataKeyReadV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';

import { readAccountE2eeCustody, type Credentials, type StoredCredentials, type TokenOnlyCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { decodeBase64, encodeBase64, getRandomBytes } from '@/api/encryption';
import { withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';

import { createResourceDataKeyRootOpener, type ResourceDataKeyHistory } from './resourceDataKeyRead';

export type ResourceDataKey<Binding extends ResourceSelfBinding = ResourceSelfBinding> =
  | Readonly<{ mode: 'plain'; dataKey: null; dataEncryptionKey: null }>
  | Readonly<{ mode: 'e2ee'; dataKey: Uint8Array; dataEncryptionKey: string; recipientFingerprint?: string;
    /** The opened SELF envelope authenticated with this Account's current or predecessor root. */
    authoredBy?: 'account';
    ownCopyBinding?: Binding;
    /** Opened with a replaced recovery key's custody: readable, never sealed under again. */
    historical?: true }>;

const DO_IT_IN_YOUR_APP = 'Do it in your App.';

export class ResourceDataKeyUnavailableError extends Error {
  readonly code = 'resource_encryption_material_unavailable';
  readonly ok = false;
  readonly errorCode = this.code;
  get error(): string { return this.message; }
  constructor() {
    super(`Resource encryption material is unavailable. ${DO_IT_IN_YOUR_APP}`);
    this.name = 'ResourceDataKeyUnavailableError';
  }
}

const savedContentAuthorshipRecovery = {
  workflow: "Happier can't confirm that you saved this Workflow. Copy it (Copy to → Yours) and use the copy.",
  environment: "Happier can't confirm that you saved this Environment. Create it again.",
  domain: "Happier can't confirm that you saved this Domain. Add it again from Domains.",
  preset: "Happier can't confirm that you saved this Preset. Open it and save it once.",
  pluginArchive: "Happier can't confirm that you published this plugin archive. Publish it again from your updated device.",
} satisfies Record<SavedContentAuthorshipKind, string>;

export function requireSavedContentAuthorship(
  authoredBy: 'account' | undefined,
  kind: SavedContentAuthorshipKind,
  finishDeviceUpdate = false,
) {
  if (authoredBy === 'account') return;
  throw createActionExecuteFailureError({
    ok: false,
    errorCode: SAVED_CONTENT_AUTHORSHIP_REQUIRED,
    error: (finishDeviceUpdate ? 'Finish updating this device first. ' : '') + savedContentAuthorshipRecovery[kind],
    details: { savedContentKind: kind, ...(finishDeviceUpdate ? { finishDeviceUpdate: true } : {}) },
    effectAttempted: false,
  });
}

type ContentEncryption = Pick<StoredCredentials, 'encryption'> & Pick<TokenOnlyCredentials, 'encryptionUnavailable'>;
type ResourceSelfBinding = DataKeySelfBindingV1<ResourceDataKeyPurpose>;
type PredecessorOnlyRead = Readonly<{ purpose?: never; artifactId?: never }>;
export type ResourceKeyCustody =
  | Readonly<{ suite: 'legacy' | 'self'; accountRecipient?: never }>
  | Readonly<{ suite?: never; accountRecipient: AdmittedAccountSealRecipient }>;
/** One read operation's signed recovery history, fetched at most once and only when current custody can't open a record. */
export type { ResourceDataKeyHistory } from './resourceDataKeyRead';

/** Keys withheld from this call answer with their own cause, never as missing material. */
export function assertAccountContentKeysAvailable(credentials: Pick<TokenOnlyCredentials, 'encryptionUnavailable'> | undefined): void {
  if (credentials?.encryptionUnavailable) throw createActionExecuteFailureError(credentials.encryptionUnavailable);
}

function requireEncryption(credentials: ContentEncryption): Pick<Credentials, 'encryption'> {
  assertAccountContentKeysAvailable(credentials);
  if (!credentials.encryption) throw new ResourceDataKeyUnavailableError();
  return { encryption: credentials.encryption };
}

export function hasResourceContentRoot(encryption: StoredCredentials['encryption']): boolean {
  return encryption != null && (encryption.type === 'legacy' || encryption.contentRoot !== undefined);
}

/** The answer when an Action needs the Account key and this computer's sign-in doesn't hold it. */
export const ACCOUNT_KEY_NOT_HERE = { ok: false as const, errorCode: 'encryption_material_unavailable', effectAttempted: false as const,
  error: `This needs your encryption key, which isn't on this computer. ${DO_IT_IN_YOUR_APP}` };

export function withResourceContentRoot<T>(encryption: Credentials['encryption'], use: (root: Uint8Array) => T): T {
  if (encryption.type !== 'legacy') {
    if (!encryption.contentRoot) throw new PairingContentRelinkRequiredError();
    return use(encryption.contentRoot);
  }
  const root = deriveAccountContentRootV2(encryption.secret);
  try {
    return use(root);
  } finally {
    root.fill(0);
  }
}

export async function withSavedSecretOwnerKeys<T>(
  credentials: StoredCredentials,
  use: (ownerKeys: readonly Uint8Array[], readOwnerKeysForId: (resourceId: string) => Promise<readonly Uint8Array[]>) => Promise<T>,
): Promise<T> {
  assertAccountContentKeysAvailable(credentials);
  if (!credentials.encryption || !hasResourceContentRoot(credentials.encryption)) return await use([], async () => []);
  const current = withResourceContentRoot(credentials.encryption, deriveSavedSecretOwnerKeyV1);
  const keys = [current];
  const predecessors: Uint8Array[] = [];
  let historicalKeys: Promise<readonly Uint8Array[]> | undefined;
  try {
    return await use(keys, async resourceId => {
      if (!mayRecognizeOwnedSavedSecretIdV1(resourceId)) return [];
      if (recognizesOwnedSavedSecretIdV1(current, resourceId)) return keys;
      return await (historicalKeys ??= withStoredCredentialRecoveryHistory(credentials, async history => {
        const recovered = await history?.read().catch(() => null);
        for (const root of recovered?.predecessorContentRoots ?? []) {
          predecessors.push(deriveSavedSecretOwnerKeyV1(root));
        }
        return [current, ...predecessors];
      }));
    });
  } finally {
    current.fill(0);
    for (const key of predecessors) key.fill(0);
  }
}

export function sealOwnResourceDataKey(encryption: Credentials['encryption'], binding: ResourceSelfBinding | Exclude<ResourceDataKeyPurpose, 'library-item'>, dataKey: Uint8Array): string {
  const { purpose, artifactId } = typeof binding === 'string' ? { purpose: binding, artifactId: undefined } : binding;
  const envelope = withResourceContentRoot(encryption, contentRoot => sealOwnResourceDataKeyEnvelopeV1({
    ...(purpose === 'library-item' ? { purpose, artifactId } : { purpose }), dataKey, contentRoot, randomBytes: getRandomBytes,
  }));
  return encodeBase64(envelope, 'base64');
}

/** A new resource owns a fresh DEK; plain resources require no Account key. */
export async function createResourceDataKey(params: Readonly<{
  credentials: ContentEncryption;
  mode: 'plain' | 'e2ee';
  expectedContentPublicKeyFingerprint?: string;
  /** The resource's own derived key, sealed to `accountRecipient` in place of a random one. */
  dataKey?: Uint8Array;
}> & (
  | (DataKeySelfBindingV1<Exclude<ResourceDataKeyPurpose, 'library-item'>> & ResourceKeyCustody)
  | (DataKeySelfBindingV1<'library-item'> & Readonly<{ suite: 'self'; accountRecipient?: never }>)
)): Promise<ResourceDataKey> {
  if (params.mode === 'plain') return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  const { accountRecipient, suite, purpose, expectedContentPublicKeyFingerprint } = params;
  if (accountRecipient) {
    const dataKey = params.dataKey ?? getRandomBytes(32);
    try {
      const envelope = await sealAccountRecipientDataKey({ recipient: accountRecipient, purpose,
        dataKey, randomBytes: getRandomBytes });
      return { mode: 'e2ee', dataKey, dataEncryptionKey: envelope.encryptedDataKey,
        recipientFingerprint: envelope.recipientContentPublicKeyFingerprint };
    } catch (error) {
      dataKey.fill(0);
      throw error;
    }
  }
  const { encryption } = requireEncryption(params.credentials);
  const lacksLegacyKey = encryption.type === 'rotatedContent' || encryption.type === 'legacy' && encryption.recoveryLocator !== undefined;
  if (lacksLegacyKey && (suite === 'legacy' || expectedContentPublicKeyFingerprint !== undefined)) {
    throw new ResourceDataKeyUnavailableError();
  }
  const dataKey = getRandomBytes(32);
  if (suite === 'self' && expectedContentPublicKeyFingerprint === undefined) {
    return { mode: 'e2ee', dataKey, dataEncryptionKey: sealOwnResourceDataKey(encryption, params, dataKey) };
  }
  if (encryption.type === 'rotatedContent') throw new ResourceDataKeyUnavailableError();
  const publicKey = encryption.type === 'dataKey' ? encryption.publicKey
    : tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(encryption)).publicKey;
  if (expectedContentPublicKeyFingerprint !== undefined
    && computeContentPublicKeyFingerprint(publicKey) !== expectedContentPublicKeyFingerprint) {
    throw new ResourceDataKeyUnavailableError();
  }
  const dataEncryptionKey = suite === 'self' ? sealOwnResourceDataKey(encryption, params, dataKey)
    : encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose, dataKey, predecessorPublicKey: publicKey, randomBytes: getRandomBytes }), 'base64');
  return { mode: 'e2ee', dataKey, dataEncryptionKey };
}

export function openOwnResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  envelope: Uint8Array;
  openAtRoot?: ResourceDataKeyHistory['openAtRoot'];
}> & (ResourceSelfBinding | PredecessorOnlyRead)): Uint8Array | null {
  const { encryption } = params.credentials;
  if (!encryption) return null;
  const { envelope } = params;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    if (encryption.type === 'rotatedContent' || encryption.type === 'legacy' && encryption.recoveryLocator) return null;
    const recipientSecretKeyOrSeed = resolveAccountContentSecretKey(encryption);
    try {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed });
    } finally {
      recipientSecretKeyOrSeed.fill(0);
    }
  }
  if (!params.purpose || (tag !== ENCRYPTED_DATA_KEY_SELF_TAG && tag !== ENCRYPTED_DATA_KEY_OTHER_TAG)) return null;
  return withResourceContentRoot(encryption, contentRoot => {
    if (params.openAtRoot) return params.openAtRoot(envelope, params, contentRoot, encryption);
    const roots = createResourceDataKeyRootOpener();
    try { return roots.open(envelope, params, contentRoot); }
    finally { roots.dispose(); }
  });
}

/**
 * Opens a key sealed before a recovery-key replacement, after current custody could not: the original content key for
 * BOX, then each predecessor root for SELF and OTHER, as the UI does. A sign-in that recovered the original key uses
 * it without another history read. The result is for reading; nothing new is sealed under it.
 */
export async function openPredecessorResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  history?: ResourceDataKeyHistory;
}> & ResourceSelfBinding): Promise<Uint8Array | null> {
  const { credentials: { encryption } } = params;
  const tag = readPredecessorEnvelopeTag(params.dataEncryptionKey);
  // History is read only for an envelope it can open: BOX without a recovered original key, SELF, or OTHER.
  const needsHistory = !!encryption && (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG
    ? !(encryption.type !== 'dataKey' && encryption.legacyContentKey)
    : tag === ENCRYPTED_DATA_KEY_SELF_TAG || tag === ENCRYPTED_DATA_KEY_OTHER_TAG);
  return openPredecessorResourceDataKeyEnvelopeFromHistory({ ...params,
    history: needsHistory ? await params.history?.read() ?? null : null, openAtRoot: params.history?.openAtRoot });
}

/** The same opening from a history this read already holds; synchronous readers of a whole page use it. */
export function openPredecessorResourceDataKeyEnvelopeFromHistory(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  history: RecoverySelectedResealHistory | null;
  openAtRoot?: ResourceDataKeyHistory['openAtRoot'];
}> & ResourceSelfBinding): Uint8Array | null {
  const { credentials: { encryption }, history } = params;
  const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(params.dataEncryptionKey);
  if (!encryption || !envelope) return null;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    const recovered = encryption.type === 'dataKey' ? undefined : encryption.legacyContentKey;
    const recipientSecretKeyOrSeed = recovered ?? history?.legacyContentKey;
    return recipientSecretKeyOrSeed ? openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed }) : null;
  }
  if (!history || (tag !== ENCRYPTED_DATA_KEY_SELF_TAG && tag !== ENCRYPTED_DATA_KEY_OTHER_TAG)) return null;
  let roots: ReturnType<typeof createResourceDataKeyRootOpener> | undefined;
  const openAtRoot = params.openAtRoot ?? (roots = createResourceDataKeyRootOpener()).open;
  try {
    return openPredecessorRootBindings(openAtRoot, envelope, [params], history)?.dataKey ?? null;
  } finally { roots?.dispose(); }
}

function readPredecessorEnvelopeTag(dataEncryptionKey: string) {
  const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(dataEncryptionKey);
  return envelope ? readEncryptedDataKeyEnvelopeV1Tag(envelope) : null;
}

type OwnAccountRecipientSource = ContentEncryption & Readonly<{ accountXWingPublicKey?: Uint8Array }>;

/**
 * Whether these credentials can name their own Account's X-Wing key: from the content root,
 * or the public key a requester's own custody derived and carried to this Machine.
 */
export function hasOwnAccountXWingPublicKey(credentials: OwnAccountRecipientSource): boolean {
  const { encryption } = credentials;
  return !!credentials.accountXWingPublicKey || !!encryption && (encryption.type === 'legacy' || !!encryption.contentRoot);
}

/**
 * The X-Wing public key of the local Account content root, the key OTHER envelopes above open with.
 * Projected requester credentials carry it instead of the root. Either way a seal uses it only
 * when the Home's signed proof names this exact key (requireOwnAccountSealRecipientV1).
 */
export async function readOwnAccountXWingPublicKey(credentials: OwnAccountRecipientSource): Promise<Uint8Array | null> {
  const { encryption } = credentials;
  if (!encryption || encryption.type === 'dataKey' && !encryption.contentRoot) return credentials.accountXWingPublicKey?.slice() ?? null;
  const seed = withResourceContentRoot(encryption, deriveAccountXWingSeedV1);
  try {
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    return recipient.publicKey;
  } finally {
    seed.fill(0);
  }
}

/** Seal to the caller's own Account only at the key its local custody holds; the Home supplies the proof. */
export async function requireOwnAccountSealRecipient(params: Readonly<{
  credentials: OwnAccountRecipientSource;
  signedXWingRecipient: unknown;
  homeId: string;
  accountId: string;
}>) {
  const xWingPublicKey = await readOwnAccountXWingPublicKey(params.credentials);
  return requireOwnAccountSealRecipientV1({ signedXWingRecipient: params.signedXWingRecipient, homeId: params.homeId,
    own: xWingPublicKey ? { accountId: params.accountId, xWingPublicKey } : null });
}

/** Proves the active local root belongs to the birth's Account at this Home. */
export async function requireOwnAccountSelfBirthRoot(params: Readonly<{
  credentials: StoredCredentials;
  currentness: AccountEncryptionCurrentnessResponse;
  homeId: string | null | undefined;
}>) {
  const { credentials, currentness, homeId } = params;
  assertAccountContentKeysAvailable(credentials);
  const accountId = readAccountIdFromToken(credentials.token);
  if (!homeId || !accountId || readAccountE2eeCustody(credentials) !== 'active') {
    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  }
  return requireOwnAccountSealRecipient({
    credentials, homeId, accountId, signedXWingRecipient: requireAccountSealCurrentnessProofV1(currentness),
  });
}

/** An authenticated slot supplies its purpose and custody. Omitted purpose is a predecessor-only read. */
export async function openResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  openAtRoot?: ResourceDataKeyHistory['openAtRoot'];
}> & (ResourceSelfBinding | PredecessorOnlyRead)): Promise<Uint8Array | null> {
  if (!params.credentials.encryption) return null;
  const envelope = params.purpose ? decodeEncryptedDataKeyEnvelopeV1Base64(params.dataEncryptionKey) : decodeBase64(params.dataEncryptionKey);
  return envelope ? openOwnResourceDataKeyEnvelope({ ...params, envelope }) : null;
}

function openRootBindings<Binding extends ResourceSelfBinding>(
  open: NonNullable<ResourceDataKeyHistory['openAtRoot']>, envelope: Uint8Array, bindings: readonly Binding[],
  root: Uint8Array, identity?: object,
): { dataKey: Uint8Array; binding: Binding } | null {
  for (const binding of bindings) {
    // OTHER has no library-item purpose.
    if (binding.purpose === 'library-item' && envelope[0] === ENCRYPTED_DATA_KEY_OTHER_TAG) continue;
    const dataKey = open(envelope, binding, root, identity);
    if (dataKey) return { dataKey, binding };
  }
  return null;
}

function openPredecessorRootBindings<Binding extends ResourceSelfBinding>(
  open: NonNullable<ResourceDataKeyHistory['openAtRoot']>, envelope: Uint8Array, bindings: readonly Binding[],
  history: RecoverySelectedResealHistory | null | undefined,
): { dataKey: Uint8Array; binding: Binding } | null {
  for (const predecessor of accountDataKeyPredecessorsV1(history)) {
    if (predecessor.kind !== 'root') continue;
    const opened = openRootBindings(open, envelope, bindings, predecessor.key);
    if (opened) return opened;
  }
  return null;
}

/** Open the admitted resource envelope. An admitted Account read can use the installed sign-in's history. */
export async function openResourceDataKey<Binding extends ResourceSelfBinding>(params: Readonly<{
  credentials: ContentEncryption & Readonly<{ token?: string }>;
  mode: 'plain' | 'e2ee';
  dataEncryptionKey: string | null;
  history?: ResourceDataKeyHistory;
  access?: 'owner-read';
  openAtRoot?: ResourceDataKeyHistory['openAtRoot'];
}> & (Binding | Readonly<{ bindings: readonly Binding[]; purpose?: never; artifactId?: never }>)): Promise<ResourceDataKey<Binding>> {
  if (params.mode === 'plain') {
    if (params.dataEncryptionKey !== null) throw new ResourceDataKeyUnavailableError();
    return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  }
  const { credentials, dataEncryptionKey, history } = params;
  assertAccountContentKeysAvailable(credentials);
  if (!dataEncryptionKey || !credentials.encryption) throw new ResourceDataKeyUnavailableError();
  const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(dataEncryptionKey);
  if (!envelope) throw new ResourceDataKeyUnavailableError();
  const { encryption } = credentials;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  const readOlder = <T>(use: (history?: ResourceDataKeyHistory) => Promise<T>): Promise<T> =>
    history || params.access !== 'owner-read' ? use(history) : withStoredCredentialRecoveryHistory(credentials, use);

  if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    const current = openOwnResourceDataKeyEnvelope({ credentials, envelope });
    if (current) return { mode: 'e2ee', dataKey: current, dataEncryptionKey };
    const recovered = encryption.type === 'dataKey' ? undefined : encryption.legacyContentKey;
    // Keep recovery on the same admitted path as the previous single-binding read.
    const older = await readOlder(async scope => {
      if (!scope) return null;
      const key = recovered ?? (await scope.read())?.legacyContentKey;
      return key ? openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: key }) : null;
    });
    if (!older) throw new ResourceDataKeyUnavailableError();
    return { mode: 'e2ee', dataKey: older, dataEncryptionKey, historical: true };
  }
  const bindings: readonly Binding[] = 'bindings' in params ? params.bindings : [params];
  if (bindings.length === 0 || (tag !== ENCRYPTED_DATA_KEY_SELF_TAG && tag !== ENCRYPTED_DATA_KEY_OTHER_TAG)) {
    throw new ResourceDataKeyUnavailableError();
  }
  let roots: ReturnType<typeof createResourceDataKeyRootOpener> | undefined;
  const localOpen = () => (roots ??= createResourceDataKeyRootOpener()).open;
  try {
    const current = withResourceContentRoot(encryption, root =>
      openRootBindings(params.openAtRoot ?? history?.openAtRoot ?? localOpen(), envelope, bindings, root, encryption));
    const older = current ? null : await readOlder(async scope => {
      const recovered = await scope?.read();
      return recovered ? openPredecessorRootBindings(scope?.openAtRoot ?? params.openAtRoot ?? localOpen(),
        envelope, bindings, recovered) : null;
    });
    const opened = current ?? older;
    if (!opened) throw new ResourceDataKeyUnavailableError();
    return { mode: 'e2ee', dataKey: opened.dataKey, dataEncryptionKey,
      ...(tag === ENCRYPTED_DATA_KEY_SELF_TAG
        ? { authoredBy: 'account', ...('bindings' in params ? { ownCopyBinding: opened.binding } : {}) } : {}),
      ...(older ? { historical: true } : {}) };
  } finally { roots?.dispose(); }
}
