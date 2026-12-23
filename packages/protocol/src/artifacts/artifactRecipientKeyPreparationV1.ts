import type { ArtifactSharedFolderKeyPreparationV1, SharedFolderKeyPreparationOutcome } from './artifactSharedFolderV1.js';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { AccountRecipientKeyUnavailableError, resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey, isResourceRecipientEnvelopeOwedV1, prepareOwedResourceRecipientKeysV1, prepareVerifiedResourceRecipientEnvelopesV1, runResourceRecipientKeyPreparationV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import type {
  ArtifactAccessRecipientCensusResponseV1,
  ArtifactAccessGrantMutationResponseV1,
  ArtifactRecipientKeyEnvelopeInputV1,
  ArtifactRecipientKeyEnvelopeCommitInputV1,
  ArtifactRecipientKeyEnvelopeCommitResponseV1,
  ArtifactOwedRecipientCensusPageV1,
} from './artifactAccessV1.js';

/** Causes a later read by the same owner device cannot clear by itself. */
const ARTIFACT_KEY_REFUSAL_CODES: ReadonlySet<unknown> = new Set(['recipient_key_unavailable', 'artifact_data_key_changed',
  'artifact_encryption_material_unavailable']);

/** The grant is already committed. When its key could not be prepared, the caller chooses: a share fails with the
 * key's cause, because the person can't open the item, and sharing again retries it; a removal, or a grant that is
 * only a side effect, keeps its receipt with preparation pending. Any other failure keeps the receipt, and an
 * ordinary fresh read retries preparation. */
export async function completeArtifactAccessMutationPreparationV1(params: Readonly<{
  result: ArtifactAccessGrantMutationResponseV1;
  onKeyRefusal: 'fail' | 'keep_receipt';
  prepare: () => Promise<unknown>;
}>): Promise<ArtifactAccessGrantMutationResponseV1> {
  if (params.result.access === null) return params.result;
  try {
    await params.prepare();
    return params.result;
  } catch (error) {
    if (params.onKeyRefusal === 'fail' && error instanceof Error && 'code' in error && ARTIFACT_KEY_REFUSAL_CODES.has(error.code)) {
      const code = String(error.code);
      throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: true,
        ...('reason' in error ? { details: { reason: error.reason } } : {}) }), { cause: error });
    }
    return { ...params.result, preparation: { status: 'pending' } };
  }
}

/** Consumes an authorized audience; binding verification never grants access. */
export function prepareArtifactRecipientKeyEnvelopesV1(params: Readonly<{
  dataKey: Uint8Array;
  /** Independent owner/grant key; never included in public-share key custody. */
  provenanceDataKey?: Uint8Array | null;
  recipients: readonly ArtifactAccessRecipientCensusResponseV1['recipients'][number][];
  randomBytes: (length: number) => Uint8Array;
  /** Account transitions replace the resource key, invalidating even current wraps. */
  replaceExisting?: boolean;
}>): ArtifactRecipientKeyEnvelopeInputV1[] {
  return prepareVerifiedResourceRecipientEnvelopesV1(params, (recipient, current, seal) => {
    const needsProvenance = params.provenanceDataKey != null;
    if (!params.replaceExisting && !isResourceRecipientEnvelopeOwedV1(recipient, { provenance: needsProvenance })) return null;
    return {
      encryptedDataKey: current && recipient.encryptedDataKey ? recipient.encryptedDataKey : seal(params.dataKey, 'artifact'),
      ...(params.provenanceDataKey && recipient.canReadProvenance !== false ? { encryptedProvenanceDataKey: current && recipient.encryptedProvenanceDataKey
        ? recipient.encryptedProvenanceDataKey : seal(params.provenanceDataKey, 'artifact-provenance') } : {}),
    };
  });
}

/** Prepare both Artifact channels from one verified, admitted recipient. */
export async function sealArtifactRecipientKeyEnvelopesV1(params: Parameters<typeof prepareArtifactRecipientKeyEnvelopesV1>[0]
  & Readonly<{ homeId?: string; contentPurpose?: 'artifact' | 'account-notice' }>): Promise<ArtifactRecipientKeyEnvelopeInputV1[]> {
  const prepared: ArtifactRecipientKeyEnvelopeInputV1[] = [];
  for (const row of params.recipients) {
    if (row.contentKey.status === 'unavailable' && !row.signedXWingRecipient) continue;
    // A row that owes no envelope emits nothing. Missing or inconsistent proofs are detected when it next owes one.
    if (!params.replaceExisting && !isResourceRecipientEnvelopeOwedV1(row, { provenance: !!params.provenanceDataKey })) continue;
    if (!params.homeId || !row.signedXWingRecipient || !row.recipientEd25519Pk) {
      throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
    }
    const recipient = await resolveVerifiedResourceRecipientV1({ ...row, homeId: params.homeId, accountId: row.recipientAccountId });
    if (!recipient || recipient.bindingFingerprint !== row.contentPublicKeyFingerprint) {
      throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    const seal = (dataKey: Uint8Array, purpose: 'artifact' | 'account-notice' | 'artifact-provenance') =>
      sealAccountRecipientDataKey({ dataKey, purpose, randomBytes: params.randomBytes, recipient: { kind: 'other', recipient } });
    const current = !params.replaceExisting && row.recipientContentPublicKeyFingerprint === recipient.bindingFingerprint;
    const encryptedDataKey = current && row.encryptedDataKey ? row.encryptedDataKey : (await seal(params.dataKey, params.contentPurpose ?? 'artifact')).encryptedDataKey;
    prepared.push({ recipientAccountId: recipient.recipientAccountId, recipientContentPublicKeyFingerprint: recipient.bindingFingerprint, encryptedDataKey,
      ...(params.provenanceDataKey && row.canReadProvenance !== false ? { encryptedProvenanceDataKey: current && row.encryptedProvenanceDataKey
        ? row.encryptedProvenanceDataKey : (await seal(params.provenanceDataKey, 'artifact-provenance')).encryptedDataKey } : {}),
    });
  }
  return prepared;
}

/** Process-local census → verified seal → fenced commit, shared by key-holding hosts. */
export async function runArtifactRecipientKeyPreparationV1(params: Readonly<{
  artifactId: string;
  dataKey: Uint8Array | null;
  openedDataEncryptionKey: string | null;
  /** Folder mutations schedule only newly admitted pairs. The current census still owns authorization. */
  recipientAccountIds?: readonly string[];
  provenanceDataKey?: Uint8Array | null;
  openedProvenanceDataEncryptionKey?: string | null;
  randomBytes: (length: number) => Uint8Array;
  homeId?: string;
  readCensus: () => Promise<ArtifactAccessRecipientCensusResponseV1>;
  commit: (input: ArtifactRecipientKeyEnvelopeCommitInputV1) => Promise<ArtifactRecipientKeyEnvelopeCommitResponseV1>;
  signal?: AbortSignal;
}>): Promise<ArtifactRecipientKeyEnvelopeCommitResponseV1> {
  const selectedRecipients = params.recipientAccountIds === undefined ? undefined : new Set(params.recipientAccountIds);
  return runResourceRecipientKeyPreparationV1<ArtifactAccessRecipientCensusResponseV1>({ purpose: 'artifact', ...params,
    validateIdentity: census => {
      if (census.artifactId !== params.artifactId) throw Object.assign(new Error('artifact_not_found'), { code: 'artifact_not_found' });
    },
    dataKeyChangedError: () => Object.assign(new Error('artifact_data_key_changed'), { code: 'artifact_data_key_changed' }),
    prepare: (input, census) => {
      if (params.provenanceDataKey && (!census.provenanceDataEncryptionKey || !census.callerProvenanceDataEncryptionKey
        || census.callerProvenanceDataEncryptionKey !== params.openedProvenanceDataEncryptionKey)) {
        throw Object.assign(new Error('artifact_data_key_changed'), { code: 'artifact_data_key_changed' });
      }
      const recipients = selectedRecipients === undefined ? input.recipients
        : input.recipients.filter(recipient => selectedRecipients.has(recipient.recipientAccountId));
      return sealArtifactRecipientKeyEnvelopesV1({ ...input, recipients,
        provenanceDataKey: params.provenanceDataKey, randomBytes: params.randomBytes, homeId: params.homeId });
    },
    commit: (input, census) => params.commit({ artifactId: params.artifactId, ...input,
      ...(census.provenanceDataEncryptionKey ? { expectedProvenanceDataEncryptionKey: census.provenanceDataEncryptionKey } : {}) }),
  });
}

/**
 * The owner's later-member Artifact repair on the Team-change wake. A Team or Group grant follows live
 * membership, so a member who joins later is owed an envelope only a keyholder can write. The server's
 * owed census returns only Artifacts that owe an envelope. Follow the cursor even when the current
 * page has no items. The server query decides ownership and the commit's expected-key fence checks
 * currentness. The app seals the keys from each returned census without opening Artifact content.
 */
export async function prepareOwedArtifactRecipientKeysV1(params: Readonly<{
  homeId?: string;
  readOwedPage: (cursor: string | null) => Promise<ArtifactOwedRecipientCensusPageV1>;
  openKeys: (census: ArtifactAccessRecipientCensusResponseV1) => Promise<Readonly<{ dataKey: Uint8Array; provenanceDataKey: Uint8Array | null }> | null>;
  randomBytes: (length: number) => Uint8Array;
  commit: (input: ArtifactRecipientKeyEnvelopeCommitInputV1) => Promise<ArtifactRecipientKeyEnvelopeCommitResponseV1>;
  signal?: AbortSignal;
}>): Promise<void> {
  await prepareOwedResourceRecipientKeysV1({ readOwedPage: params.readOwedPage, signal: params.signal,
    prepare: async census => {
      const keys = await params.openKeys(census);
      if (!keys) return;
      await runArtifactRecipientKeyPreparationV1({ artifactId: census.artifactId, dataKey: keys.dataKey,
        openedDataEncryptionKey: census.callerDataEncryptionKey, provenanceDataKey: keys.provenanceDataKey,
        openedProvenanceDataEncryptionKey: census.callerProvenanceDataEncryptionKey ?? null,
        randomBytes: params.randomBytes, homeId: params.homeId, readCensus: async () => census, commit: params.commit, signal: params.signal });
    } });
}


export type SharedFolderKeyPreparationProgress = Readonly<{ completed: number; total: number }>;

/** The mutation already committed. Deliver keys only for the pairs Home returned. */
export async function prepareChangedSharedFolderArtifactKeysV1(params: Readonly<{
  changes: readonly ArtifactSharedFolderKeyPreparationV1[];
  readCensus: (artifactId: string) => Promise<ArtifactAccessRecipientCensusResponseV1>;
  openKeys: (census: ArtifactAccessRecipientCensusResponseV1) => Promise<Readonly<{ dataKey: Uint8Array; provenanceDataKey?: Uint8Array }> | null>;
  commit: (input: ArtifactRecipientKeyEnvelopeCommitInputV1) => Promise<ArtifactRecipientKeyEnvelopeCommitResponseV1>;
  randomBytes: (length: number) => Uint8Array;
  homeId?: string;
  signal?: AbortSignal;
  onProgress?: (progress: SharedFolderKeyPreparationProgress) => void;
}>): Promise<SharedFolderKeyPreparationOutcome> {
  const byArtifact = new Map<string, Set<string>>();
  for (const { artifactId, recipientAccountIds } of params.changes) {
    if (recipientAccountIds.length === 0) continue;
    const recipients = byArtifact.get(artifactId) ?? new Set<string>();
    for (const accountId of recipientAccountIds) recipients.add(accountId);
    byArtifact.set(artifactId, recipients);
  }
  const entries = [...byArtifact.entries()];
  let preparedPairs = 0;
  let skippedPlain = 0;
  const failedArtifactIds: string[] = [];
  let nextIndex = 0;
  let completed = 0;
  if (entries.length > 0) params.onProgress?.({ completed, total: entries.length });
  // Keep the existing folder delivery concurrency at its owner.
  await Promise.all(Array.from({ length: Math.min(6, entries.length) }, async () => {
    for (;;) {
      const entry = entries[nextIndex++];
      if (!entry) return;
      const [artifactId, recipientAccountIds] = entry;
      try {
        params.signal?.throwIfAborted();
        const census = await params.readCensus(artifactId);
        if (census.artifactId !== artifactId) throw new Error('artifact_not_found');
        if (census.encryptionMode === 'plain') {
          skippedPlain += 1;
          continue;
        }
        const keys = await params.openKeys(census);
        if (!keys) {
          failedArtifactIds.push(artifactId);
          continue;
        }
        const result = await runArtifactRecipientKeyPreparationV1({
          ...keys, artifactId, homeId: params.homeId, randomBytes: params.randomBytes,
          recipientAccountIds: [...recipientAccountIds],
          openedDataEncryptionKey: census.callerDataEncryptionKey ?? census.dataEncryptionKey,
          openedProvenanceDataEncryptionKey: census.callerProvenanceDataEncryptionKey ?? census.provenanceDataEncryptionKey,
          readCensus: () => Promise.resolve(census), commit: params.commit, signal: params.signal,
        });
        preparedPairs += result.appliedRecipientAccountIds.length;
      } catch {
        failedArtifactIds.push(artifactId);
      } finally {
        completed += 1;
        params.onProgress?.({ completed, total: entries.length });
      }
    }
  }));
  return { preparedPairs, skippedPlain, failedArtifactIds };
}

export async function completeSharedFolderMutationV1<T extends Readonly<{ prepare: readonly ArtifactSharedFolderKeyPreparationV1[] }>>(
  { prepare, ...value }: T,
  deliverKeys: (changes: T['prepare']) => Promise<SharedFolderKeyPreparationOutcome>,
): Promise<Omit<T, 'prepare'> & Readonly<{ keyPreparation: SharedFolderKeyPreparationOutcome }>> {
  try {
    return { ...value, keyPreparation: await deliverKeys(prepare) };
  } catch {
    const failed = prepare.filter(change => change.recipientAccountIds.length > 0).map(change => change.artifactId);
    return { ...value, keyPreparation: { preparedPairs: 0, skippedPlain: 0, failedArtifactIds: [...new Set(failed)] } };
  }
}
