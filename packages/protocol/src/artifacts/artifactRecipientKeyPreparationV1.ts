import { pqcWriterActivationEnabled } from '../crypto/pqcWriterActivation.js';
import { AccountRecipientKeyUnavailableError, resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey, isResourceRecipientEnvelopeOwedV1, prepareOwedResourceRecipientKeysV1, prepareVerifiedResourceRecipientEnvelopesV1, runResourceRecipientKeyPreparationV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import type {
  ArtifactAccessRecipientCensusResponseV1,
  ArtifactAccessGrantMutationResponseV1,
  ArtifactRecipientKeyEnvelopeInputV1,
  ArtifactRecipientKeyEnvelopeCommitInputV1,
  ArtifactRecipientKeyEnvelopeCommitResponseV1,
  ArtifactOwedRecipientCensusPageV1,
} from './artifactAccessV1.js';

/** Preparation cannot erase an acknowledged grant mutation or certify current content.
 * The ordinary fresh-read path retains all access/key checks and retries preparation. */
export async function completeArtifactAccessMutationPreparationV1(params: Readonly<{
  result: ArtifactAccessGrantMutationResponseV1;
  prepare: () => Promise<unknown>;
}>): Promise<ArtifactAccessGrantMutationResponseV1> {
  if (params.result.access === null) return params.result;
  try {
    await params.prepare();
    return params.result;
  } catch {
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
    if (!params.replaceExisting && !isResourceRecipientEnvelopeOwedV1(recipient, { provenance: !!params.provenanceDataKey })) return null;
    return {
      encryptedDataKey: current && recipient.encryptedDataKey ? recipient.encryptedDataKey : seal(params.dataKey, 'artifact'),
      ...(params.provenanceDataKey ? { encryptedProvenanceDataKey: current && recipient.encryptedProvenanceDataKey
        ? recipient.encryptedProvenanceDataKey : seal(params.provenanceDataKey, 'artifact-provenance') } : {}),
    };
  });
}

/** Prepare both Artifact channels from one verified, admitted recipient. */
export async function sealArtifactRecipientKeyEnvelopesV1(params: Parameters<typeof prepareArtifactRecipientKeyEnvelopesV1>[0]
  & Readonly<{ homeId?: string; contentPurpose?: 'artifact' | 'account-notice' }>): Promise<ArtifactRecipientKeyEnvelopeInputV1[]> {
  if (!pqcWriterActivationEnabled) return prepareArtifactRecipientKeyEnvelopesV1(params);
  const prepared: ArtifactRecipientKeyEnvelopeInputV1[] = [];
  for (const row of params.recipients) {
    if (row.contentKey.status === 'unavailable' && !row.signedXWingRecipient) continue;
    if (!params.homeId || !row.signedXWingRecipient || !row.recipientEd25519Pk) {
      throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
    }
    const recipient = await resolveVerifiedResourceRecipientV1({ ...row, homeId: params.homeId, accountId: row.recipientAccountId });
    if (!recipient || recipient.bindingFingerprint !== row.contentPublicKeyFingerprint) {
      throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    if (!params.replaceExisting && !isResourceRecipientEnvelopeOwedV1(row, { provenance: !!params.provenanceDataKey })) continue;
    const seal = (dataKey: Uint8Array, purpose: 'artifact' | 'account-notice' | 'artifact-provenance') =>
      sealAccountRecipientDataKey({ dataKey, purpose, randomBytes: params.randomBytes, recipient: { kind: 'other', recipient } });
    const current = !params.replaceExisting && row.recipientContentPublicKeyFingerprint === recipient.bindingFingerprint;
    const encryptedDataKey = current && row.encryptedDataKey ? row.encryptedDataKey : (await seal(params.dataKey, params.contentPurpose ?? 'artifact')).encryptedDataKey;
    prepared.push({ recipientAccountId: recipient.recipientAccountId, recipientContentPublicKeyFingerprint: recipient.bindingFingerprint, encryptedDataKey,
      ...(params.provenanceDataKey ? { encryptedProvenanceDataKey: current && row.encryptedProvenanceDataKey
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
 * owed census pages only Artifacts that owe one; each runs the census → seal → fenced commit above on
 * that census, so nothing owed costs one request. The server query decides ownership; the commit's
 * expected-key fence stays the currentness check. Content is never opened.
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
