import type { ArtifactSharedFolderKeyPreparationV1, SharedFolderKeyPreparationOutcome } from './artifactSharedFolderV1.js';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { UNREAD_ITEM_ENTRY_V1, type ItemRecipientAdmissionV1 } from '../teams/itemShareRecordV1.js';
import { projectSourceOwnerShareIdV1, projectSourceShareIdV1, readArtifactProjectSourceV1 } from './artifactProjectSourceV1.js';
import { environmentDeployersShareIdV1, PROJECT_MEMBERS_DEPLOY_V1 } from '../deployments/deploymentEnvironmentDeployerV1.js';
import { ArtifactPrivateRevisionMetadataV1StoredSchema } from './artifactBinaryV1.js';
import { resolveArtifactDataKeyPurposeV1, type ArtifactDataKeyPurposeV1 } from './artifactKindV1.js';
import type { ArtifactHeaderRecordV1, ArtifactSealedForV1 } from './artifactSealedForV1.js';
import { AccountRecipientKeyUnavailableError, resolveResourceSealRecipientV1, sealAccountRecipientDataKey, isResourceRecipientEnvelopeOwedV1, prepareOwedResourceRecipientKeysV1, prepareVerifiedResourceRecipientEnvelopesV1, runResourceRecipientKeyPreparationV1, type OwnAccountSealActorV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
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

/**
 * Prepare both Artifact channels from one verified, admitted recipient. Somebody the owner didn't choose stays owed.
 * The actor's own copy only goes to its own key, never to one the Home names, so an unknown actor seals nothing. A
 * sign-in that can't derive that key couldn't open the copy either: its own row waits and everybody else is served.
 */
export async function sealArtifactRecipientKeyEnvelopesV1(params: Parameters<typeof prepareArtifactRecipientKeyEnvelopesV1>[0]
  & Readonly<{ actor: OwnAccountSealActorV1 | null; admits: ItemRecipientAdmissionV1; homeId?: string; contentPurpose: ArtifactDataKeyPurposeV1 }>): Promise<ArtifactRecipientKeyEnvelopeInputV1[]> {
  const prepared: ArtifactRecipientKeyEnvelopeInputV1[] = [];
  for (const row of params.recipients) {
    if (row.contentKey.status === 'unavailable' && !row.signedXWingRecipient) continue;
    // A row that owes no envelope emits nothing. Missing or inconsistent proofs are detected when it next owes one.
    if (!params.replaceExisting && !isResourceRecipientEnvelopeOwedV1(row, { provenance: !!params.provenanceDataKey })) continue;
    if (!params.admits(row.recipientAccountId)) continue;
    let actor = params.actor;
    if (actor?.accountId === row.recipientAccountId) {
      const ownKey = await actor.readXWingPublicKey?.();
      if (!ownKey) continue;
      actor = { accountId: actor.accountId, readXWingPublicKey: async () => ownKey };
    }
    if (!params.homeId || !row.signedXWingRecipient || !row.recipientEd25519Pk) {
      throw new AccountRecipientKeyUnavailableError('encryption_setup_required');
    }
    if (!actor) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    const recipient = await resolveResourceSealRecipientV1({ ...row, homeId: params.homeId, accountId: row.recipientAccountId, actor });
    if (!recipient || recipient.bindingFingerprint !== row.contentPublicKeyFingerprint) {
      throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    }
    const seal = (dataKey: Uint8Array, purpose: ArtifactDataKeyPurposeV1 | 'artifact-provenance') =>
      sealAccountRecipientDataKey({ dataKey, purpose, randomBytes: params.randomBytes, recipient: { kind: 'other', recipient } });
    const current = !params.replaceExisting && row.recipientContentPublicKeyFingerprint === recipient.bindingFingerprint;
    const encryptedDataKey = current && row.encryptedDataKey ? row.encryptedDataKey : (await seal(params.dataKey, params.contentPurpose)).encryptedDataKey;
    prepared.push({ recipientAccountId: recipient.recipientAccountId, recipientContentPublicKeyFingerprint: recipient.bindingFingerprint, encryptedDataKey,
      ...(params.provenanceDataKey && row.canReadProvenance !== false ? { encryptedProvenanceDataKey: current && row.encryptedProvenanceDataKey
        ? row.encryptedProvenanceDataKey : (await seal(params.provenanceDataKey, 'artifact-provenance')).encryptedDataKey } : {}),
    });
  }
  return prepared;
}

/** For whom this device may seal an item's key now, for what, and whether the key of its private save details may go along. */
export type ArtifactRecipientAdmissionV1 = Readonly<{ admits: ItemRecipientAdmissionV1; contentPurpose: ArtifactDataKeyPurposeV1; privateDetails: boolean }>;

/** Asked at most once per item, and only when somebody is owed a key. */
export type ReadArtifactRecipientAdmissionV1 = (census: ArtifactAccessRecipientCensusResponseV1) =>
  ArtifactRecipientAdmissionV1 | Promise<ArtifactRecipientAdmissionV1>;

const NOBODY: ArtifactRecipientAdmissionV1 = { admits: () => false, contentPurpose: 'artifact', privateDetails: false };

/** What the item says about itself, opened with exactly the keys that would be sealed. */
export type OpenedArtifactForSealingV1 = Readonly<{
  header: ArtifactHeaderRecordV1;
  sealedFor: ArtifactSealedForV1 | null;
  /** The stored private save details, opened with their own key; null when there are none or they can't be opened. */
  privateDetails: unknown;
}>;

/** An envelope names no item, so the private save details have to name the one their key belongs to. */
export const artifactPrivateDetailsNameItemV1 = (opened: unknown, artifactId: string): boolean => {
  const parsed = ArtifactPrivateRevisionMetadataV1StoredSchema.safeParse(opened);
  return parsed.success && parsed.data.artifactId === artifactId;
};

/** Somebody created this item for a Team. The Home owns the Team's roster. */
const TEAM_ARTIFACT_RECIPIENTS: ItemRecipientAdmissionV1 = () => true;

/** Who may get this item's key without an entry for the item: what this Account recorded about whose Project it is, or
 * else what the sealed header says. Null means the record's other entries decide. A record that can't be read may hold
 * an entry, so then nobody gets a Project's key from this device. */
async function admitSealedArtifactRecipientsV1(opened: Readonly<{ header: ArtifactHeaderRecordV1; sealedFor: ArtifactSealedForV1 }>, accountId: string | undefined,
  readRecorded: () => Promise<((id: string) => ItemRecipientAdmissionV1) | null>): Promise<ItemRecipientAdmissionV1 | null> {
  if (opened.sealedFor.teamId) return TEAM_ARTIFACT_RECIPIENTS;
  const project = readArtifactProjectSourceV1(opened.header);
  const projectOwner = project?.owner;
  // A device wrote the Home's word into the header. The person's own choice comes first.
  const record = project && accountId ? await readRecorded() : undefined;
  const recorded = project && record?.(projectSourceOwnerShareIdV1(project.id));
  if (record === null || recorded === UNREAD_ITEM_ENTRY_V1) return NOBODY.admits;
  // No Account has an empty id, so only a Team or Group admits one.
  if (accountId && recorded?.(accountId)) return recorded('') ? TEAM_ARTIFACT_RECIPIENTS : null;
  if (projectOwner?.kind === 'team') return TEAM_ARTIFACT_RECIPIENTS;
  // Somebody else's Project: that person's own record knows its readers, and their device passes the content on.
  return projectOwner && projectOwner.accountId !== accountId ? recipient => recipient === projectOwner.accountId : null;
}

/** Every entry of the owner's record that shares this item: its own, its deployment target's and its Project's. */
function readArtifactShareIds(artifactId: string, header: ArtifactHeaderRecordV1, publishedTo: string | undefined): string[] {
  const { targetLinkArtifactId } = header;
  const project = readArtifactProjectSourceV1(header);
  const projects = new Set([...project?.owner ? [project.id] : [], ...publishedTo ? [publishedTo] : []]);
  return [artifactId, ...typeof targetLinkArtifactId === 'string' ? [targetLinkArtifactId] : [],
    ...[...projects].flatMap(id => [projectSourceShareIdV1(id), projectSourceOwnerShareIdV1(id)])];
}

/**
 * The one decision before an Artifact's key is sealed for somebody else. A key envelope doesn't say which item it
 * belongs to, so the item is opened with that key first: its header has to name this item. Then the header's Team
 * or Project decides, or else the owner's record. An item that can't be opened, belongs elsewhere or carries no name
 * yet is sealed for nobody.
 */
export async function admitArtifactRecipientsV1(census: ArtifactAccessRecipientCensusResponseV1, source: Readonly<{
  /** Whose record `readRecorded` reads. */
  accountId: string | undefined;
  /** The Project this Account attaches the item to right now. */
  publishedTo?: string;
  /** Null when the item can't be opened with this key or names another item. A failed read rejects. */
  readOpenedItem(): Promise<OpenedArtifactForSealingV1 | null>;
  /** Null when this device can't read the record; without a record it names nobody. */
  readRecorded(): Promise<((census: ArtifactAccessRecipientCensusResponseV1, sealedFor: ArtifactSealedForV1) => ItemRecipientAdmissionV1) | null>;
}>): Promise<ArtifactRecipientAdmissionV1> {
  if (!census.recipients.some(row => isResourceRecipientEnvelopeOwedV1(row, { provenance: !!census.provenanceDataEncryptionKey }))) return NOBODY;
  const opened = await source.readOpenedItem();
  if (!opened?.sealedFor) return NOBODY;
  const { header, sealedFor } = opened;
  let record: Promise<((id: string) => ItemRecipientAdmissionV1) | null> | undefined;
  const readRecorded = () => record ??= source.readRecorded().then(recorded => recorded && (artifactId => recorded({ ...census, artifactId }, sealedFor)));
  const sealed = await admitSealedArtifactRecipientsV1({ header, sealedFor }, source.accountId, readRecorded);
  const readAdmits = async (): Promise<ItemRecipientAdmissionV1> => {
    const recorded = await readRecorded();
    const admissions = recorded ? readArtifactShareIds(census.artifactId, header, source.publishedTo).map(recorded) : [];
    // In somebody else's Project, whoever this Account chose itself comes on top of the Project's owner.
    return accountId => !!sealed?.(accountId) || admissions.some(admits => admits(accountId));
  };
  return { admits: sealed === TEAM_ARTIFACT_RECIPIENTS ? sealed : await readAdmits(), contentPurpose: resolveArtifactDataKeyPurposeV1(header.kind),
    privateDetails: artifactPrivateDetailsNameItemV1(opened.privateDetails, census.artifactId) };
}

/**
 * For whom the owner's computer may open an Environment, or one of its targets, to deploy it while the owner is away.
 * The sealed header has to name exactly the admitted Environment. Then the Team of a Team Project decides, or the
 * other person whose Project it is, unless this Account recorded the Project as its own, or else the owner's record of deployers. The Home still admits every deployment by itself.
 */
export async function admitEnvironmentDeployersV1(source: Readonly<{
  /** The Account this computer belongs to, whose record `readRecorded` reads. */
  accountId: string;
  environmentId: string;
  opened: Pick<OpenedArtifactForSealingV1, 'header' | 'sealedFor'>;
  /** Null when this computer can't read the record; without a record it names nobody. */
  readRecorded(): Promise<((id: string) => ItemRecipientAdmissionV1) | null>;
}>): Promise<ItemRecipientAdmissionV1> {
  const { header, sealedFor } = source.opened;
  if (!sealedFor || header.environmentId !== source.environmentId) return NOBODY.admits;
  const sealed = await admitSealedArtifactRecipientsV1({ header, sealedFor }, source.accountId, source.readRecorded);
  if (sealed) return sealed;
  const project = readArtifactProjectSourceV1(header);
  if (!project?.owner && sealedFor.ownerAccountId !== source.accountId) return NOBODY.admits;
  const recorded = await source.readRecorded();
  if (!recorded) return NOBODY.admits;
  const deployers = recorded(environmentDeployersShareIdV1(source.environmentId));
  const members = project && deployers(PROJECT_MEMBERS_DEPLOY_V1)
    ? [projectSourceShareIdV1(project.id), projectSourceOwnerShareIdV1(project.id)].map(recorded) : [];
  return accountId => accountId !== PROJECT_MEMBERS_DEPLOY_V1 && (deployers(accountId) || members.some(admits => admits(accountId)));
}

type OpenedDeploymentShareItem = Pick<OpenedArtifactForSealingV1, 'header' | 'sealedFor'>;

/** The Home admits the request and its Links. The owner's record decides whose content this computer may disclose. */
export async function admitEnvironmentDatabaseReadersV1(source: Readonly<{
  accountId: string;
  readerAccountId: string;
  environment: Readonly<{ id: string; contentArtifactId: string | null; projectSourceId?: string }>;
  opened: OpenedDeploymentShareItem;
  links?: readonly OpenedDeploymentShareItem[];
  readLinks?: (names: (artifactId: string) => boolean) => Promise<readonly OpenedDeploymentShareItem[]>;
  readRecorded(): Promise<((id: string) => ItemRecipientAdmissionV1) | null>;
}>): Promise<boolean> {
  const { accountId, readerAccountId, environment, opened } = source;
  const { header, sealedFor } = opened;
  if (!sealedFor || header.environmentId !== environment.id) return false;
  const recorded = await source.readRecorded();
  if (!recorded) return false;
  const project = readArtifactProjectSourceV1(header);
  if (sealedFor.ownerAccountId !== accountId
    && !(await admitSealedArtifactRecipientsV1({ header, sealedFor }, accountId, async () => recorded))?.(readerAccountId)
    && !(project?.owner?.kind === 'account' && project.owner.accountId === accountId)) return false;
  const names = (artifactId: string) => recorded(artifactId)(readerAccountId);
  if (project && (environment.projectSourceId === undefined || project.id === environment.projectSourceId)
    && (names(projectSourceShareIdV1(project.id)) || names(projectSourceOwnerShareIdV1(project.id)))) return true;
  if (environment.contentArtifactId !== null && names(environment.contentArtifactId)) return true;
  const links = source.links ?? await source.readLinks?.(names) ?? [];
  return links.some(link => link.sealedFor && link.header.environmentId === environment.id && names(link.sealedFor.artifactId));
}

/** Process-local census → verified seal → fenced commit, shared by key-holding hosts. */
export async function runArtifactRecipientKeyPreparationV1(params: Readonly<{
  artifactId: string;
  dataKey: Uint8Array | null;
  openedDataEncryptionKey: string | null;
  actor: OwnAccountSealActorV1 | null;
  readAdmission: ReadArtifactRecipientAdmissionV1;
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
  const { actor, ...preparation } = params;
  return runResourceRecipientKeyPreparationV1<ArtifactAccessRecipientCensusResponseV1>({ purpose: 'artifact', ...preparation,
    validateIdentity: census => {
      if (census.artifactId !== params.artifactId) throw Object.assign(new Error('artifact_not_found'), { code: 'artifact_not_found' });
    },
    dataKeyChangedError: () => Object.assign(new Error('artifact_data_key_changed'), { code: 'artifact_data_key_changed' }),
    prepare: async (input, census) => {
      if (params.provenanceDataKey && (!census.provenanceDataEncryptionKey || !census.callerProvenanceDataEncryptionKey
        || census.callerProvenanceDataEncryptionKey !== params.openedProvenanceDataEncryptionKey)) {
        throw Object.assign(new Error('artifact_data_key_changed'), { code: 'artifact_data_key_changed' });
      }
      const recipients = selectedRecipients === undefined ? input.recipients
        : input.recipients.filter(recipient => selectedRecipients.has(recipient.recipientAccountId));
      if (!recipients.some(row => isResourceRecipientEnvelopeOwedV1(row, { provenance: !!params.provenanceDataKey }))) return [];
      const { admits, contentPurpose, privateDetails } = await params.readAdmission(census);
      return sealArtifactRecipientKeyEnvelopesV1({ ...input, recipients, actor, admits, contentPurpose,
        provenanceDataKey: privateDetails ? params.provenanceDataKey : null, randomBytes: params.randomBytes, homeId: params.homeId });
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
  actor: OwnAccountSealActorV1 | null;
  readAdmission: ReadArtifactRecipientAdmissionV1;
  commit: (input: ArtifactRecipientKeyEnvelopeCommitInputV1) => Promise<ArtifactRecipientKeyEnvelopeCommitResponseV1>;
  signal?: AbortSignal;
}>): Promise<void> {
  await prepareOwedResourceRecipientKeysV1({ readOwedPage: params.readOwedPage, signal: params.signal,
    prepare: async census => {
      const keys = await params.openKeys(census);
      if (!keys) return;
      await runArtifactRecipientKeyPreparationV1({ artifactId: census.artifactId, dataKey: keys.dataKey,
        openedDataEncryptionKey: census.callerDataEncryptionKey, provenanceDataKey: keys.provenanceDataKey,
        openedProvenanceDataEncryptionKey: census.callerProvenanceDataEncryptionKey ?? null, actor: params.actor, readAdmission: params.readAdmission,
        randomBytes: params.randomBytes, homeId: params.homeId, readCensus: async () => census, commit: params.commit, signal: params.signal });
    } });
}


export type SharedFolderKeyPreparationProgress = Readonly<{ completed: number; total: number }>;

/** The mutation already committed. Deliver keys only for the pairs Home returned and the owner chose. */
export async function prepareChangedSharedFolderArtifactKeysV1(params: Readonly<{
  changes: readonly ArtifactSharedFolderKeyPreparationV1[];
  readCensus: (artifactId: string) => Promise<ArtifactAccessRecipientCensusResponseV1>;
  openKeys: (census: ArtifactAccessRecipientCensusResponseV1) => Promise<Readonly<{ dataKey: Uint8Array; provenanceDataKey?: Uint8Array }> | null>;
  actor: OwnAccountSealActorV1 | null;
  readAdmission: ReadArtifactRecipientAdmissionV1;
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
  const waitingArtifactIds: string[] = [];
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
        const admission = await params.readAdmission({ ...census, recipients: census.recipients.filter(row => recipientAccountIds.has(row.recipientAccountId)) });
        const result = await runArtifactRecipientKeyPreparationV1({
          ...keys, actor: params.actor, readAdmission: () => admission, artifactId, homeId: params.homeId, randomBytes: params.randomBytes,
          recipientAccountIds: [...recipientAccountIds],
          openedDataEncryptionKey: census.callerDataEncryptionKey ?? census.dataEncryptionKey,
          openedProvenanceDataEncryptionKey: census.callerProvenanceDataEncryptionKey ?? census.provenanceDataEncryptionKey,
          readCensus: () => Promise.resolve(census), commit: params.commit, signal: params.signal,
        });
        preparedPairs += result.appliedRecipientAccountIds.length;
        // Trying again gives nothing to somebody the owner didn't choose. Only the owner's own share does.
        if (census.recipients.some(row => recipientAccountIds.has(row.recipientAccountId) && isResourceRecipientEnvelopeOwedV1(row)
          && !admission.admits(row.recipientAccountId))) waitingArtifactIds.push(artifactId);
      } catch {
        failedArtifactIds.push(artifactId);
      } finally {
        completed += 1;
        params.onProgress?.({ completed, total: entries.length });
      }
    }
  }));
  return { preparedPairs, skippedPlain, failedArtifactIds, ...(waitingArtifactIds.length ? { waitingArtifactIds } : {}) };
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
