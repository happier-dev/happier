import type { ActionId } from '../actionIds.js';
import { ArtifactAccessActionInputSchemasV1 } from '../../artifacts/artifactAccessV1.js';
import { ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1, type ArtifactSharedFolderPersonV1 } from '../../artifacts/artifactSharedFolderV1.js';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 as folderAction } from '../../prompts/library/artifactFolderActionIdsV1.js';
import type { ArtifactAccessRecipientCensusResponseV1 } from '../../artifacts/artifactAccessV1.js';
import type { ArtifactSealedForV1 } from '../../artifacts/artifactSealedForV1.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '../../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import type { PrincipalRefV1 } from '../../teams/principal.js';
import { admitItemRecipientsV1, admitSharedFolderRecipientsV1, editItemShareV1, editSharedFolderV1, itemShareAudienceOfV1, type ItemRecipientAdmissionV1,
  type ItemShareAudienceV1, type ItemSharesV1 } from '../../teams/itemShareRecordV1.js';

type Edit = (document: ItemSharesV1) => ItemSharesV1;
/** `narrow` takes people away before the Home is asked, `widen` is the record once the Home accepted.
 * `gained`: the people this placement or move names as new, which is all it adds besides the link itself.
 * `createdId`: the folder the Home made for this press. `preview`: nothing changes, so the record is only read. */
export type ItemShareEditV1 = Readonly<{ narrow: Edit; widen: (document: ItemSharesV1, gained: readonly string[], createdId?: string) => ItemSharesV1; adds: boolean; preview?: true }>;

const without = (audience: ItemShareAudienceV1, removed: ItemShareAudienceV1): ItemShareAudienceV1 => ({
  accountIds: audience.accountIds.filter(id => !removed.accountIds.includes(id)),
  teamIds: audience.teamIds.filter(id => !removed.teamIds.includes(id)),
  groupIds: audience.groupIds.filter(id => !removed.groupIds.includes(id)),
});
const together = (left: ItemShareAudienceV1, right: ItemShareAudienceV1): ItemShareAudienceV1 => ({
  accountIds: [...left.accountIds, ...right.accountIds], teamIds: [...left.teamIds, ...right.teamIds], groupIds: [...left.groupIds, ...right.groupIds],
});

const same: Edit = document => document;
const add = (principal: PrincipalRefV1) => <E extends Readonly<{ audience: ItemShareAudienceV1 }>>(entry: E): E =>
  ({ ...entry, audience: together(entry.audience, itemShareAudienceOfV1([principal])) });
const drop = (principal: PrincipalRefV1) => <E extends Readonly<{ audience: ItemShareAudienceV1 }>>(entry: E): E =>
  ({ ...entry, audience: without(entry.audience, itemShareAudienceOfV1([principal])) });
const removal = (edit: Edit): ItemShareEditV1 => ({ narrow: edit, widen: edit, adds: false });

/** The record of one share alone, for a delivery to exactly the person or Team chosen now. */
export const shareArtifactWithV1 = (document: ItemSharesV1, artifactId: string, principal: PrincipalRefV1): ItemSharesV1 =>
  editItemShareV1(document, artifactId, add(principal));

/** One person, Team or Group enters an item's entry, or leaves it. */
export const shareItemEditV1 = (id: string, principal: PrincipalRefV1): ItemShareEditV1 =>
  ({ narrow: same, widen: document => editItemShareV1(document, id, add(principal)), adds: true });
export const unshareItemEditV1 = (id: string, principal: PrincipalRefV1): ItemShareEditV1 =>
  removal(document => editItemShareV1(document, id, drop(principal)));

/** Whom a placement names, beside the ones already recorded with it. The folder's own record names the others. */
const shownWithLink = (document: ItemSharesV1, folderId: string, before: readonly string[] | undefined, gained: readonly string[]) => {
  const recorded = admitSharedFolderRecipientsV1(document, folderId);
  return [...before ?? [], ...gained.filter(accountId => !recorded(accountId))];
};

/** A new folder is one the record doesn't know yet, so an answer that names a known one links nothing. */
const linkCreatedFolder = (document: ItemSharesV1, id: string | undefined, parentId: string): ItemSharesV1 => {
  const known = [parentId, ...document.items.flatMap(item => [item.id, item.folderId]), ...(document.folders ?? []).flatMap(folder => [folder.id, folder.parentId])];
  return !id || known.includes(id) ? document : editSharedFolderV1(document, id, entry => ({ ...entry, parentId }));
};

/** Takes somebody out of a folder's own record and out of every placement below it that named them. */
function dropFromFolder(document: ItemSharesV1, folderId: string, principal: PrincipalRefV1): ItemSharesV1 {
  const own = editSharedFolderV1(document, folderId, drop(principal));
  if (principal.kind !== 'account') return own;
  const below = new Set([folderId]);
  // A set takes in the folders added while it is walked.
  for (const id of below) for (const folder of own.folders ?? []) if (folder.parentId === id) below.add(folder.id);
  const forget = <E extends Readonly<{ shown?: string[] }>>(entry: E): E => ({ ...entry, shown: entry.shown?.filter(id => id !== principal.accountId) });
  const items = own.items.filter(item => below.has(item.folderId ?? '')).reduce((current, { id }) => editItemShareV1(current, id, forget), own);
  return (own.folders ?? []).filter(folder => below.has(folder.parentId ?? '')).reduce((current, { id }) => editSharedFolderV1(current, id, forget), items);
}

const readFolderPressAddress = (input: unknown): Readonly<Record<string, unknown>> =>
  input && typeof input === 'object' ? input as Readonly<Record<string, unknown>> : {};

/** Whom a person's own press on an Artifact or a shared folder names. Null when it shares nothing. */
export function readArtifactSharesOfActionV1(actionId: ActionId, input: unknown): ItemShareEditV1 | null {
  if (actionId === 'artifact.access.grants.set') {
    const grant = ArtifactAccessActionInputSchemasV1[actionId].parse(input);
    return shareItemEditV1(grant.artifactId, grant.principal);
  }
  if (actionId === 'artifact.access.grants.remove') {
    const grant = ArtifactAccessActionInputSchemasV1[actionId].parse(input);
    return unshareItemEditV1(grant.artifactId, grant.principal);
  }
  if (actionId === folderAction.create) {
    const { parentId } = ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
    // An empty folder gives nobody anything yet, so a damaged record doesn't stop this.
    return parentId ? { narrow: same, adds: false, widen: (document, _gained, createdId) => linkCreatedFolder(document, createdId, parentId) } : null;
  }
  if (actionId === folderAction.setGrant) {
    const grant = ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
    return { narrow: same, widen: document => editSharedFolderV1(document, grant.folderId, add(grant.principal)), adds: true };
  }
  if (actionId === folderAction.removeGrant) {
    const grant = ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
    return removal(document => dropFromFolder(document, grant.folderId, grant.principal));
  }
  if (actionId === folderAction.setPlacement || actionId === folderAction.previewPlacement) {
    const { artifactId, folderId } = ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
    const leave = (kept: string | null): Edit => document => editItemShareV1(document, artifactId, ({ folderId: current, shown, ...entry }) =>
      current === kept ? { ...entry, folderId: current, shown } : entry);
    const preview = actionId === folderAction.previewPlacement;
    if (folderId === null) return preview ? null : removal(leave(null));
    return { narrow: leave(folderId), adds: true, ...(preview ? { preview } : {}), widen: (document, gained) => editItemShareV1(document, artifactId, entry =>
      ({ ...entry, folderId, shown: shownWithLink(document, folderId, entry.shown, gained) })) };
  }
  if (actionId === folderAction.reparent) {
    const { folderId, parentId } = ARTIFACT_SHARED_FOLDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
    const leave = (kept: string | null): Edit => document => editSharedFolderV1(document, folderId, ({ parentId: current, shown, ...entry }) =>
      current === kept ? { ...entry, parentId: current, shown } : entry);
    if (parentId === null) return removal(leave(null));
    return { narrow: leave(parentId), adds: true, widen: (document, gained) => editSharedFolderV1(document, folderId, entry =>
      ({ ...entry, parentId, shown: shownWithLink(document, parentId, entry.shown, gained) })) };
  }
  return null;
}

/**
 * Whom a placement, a folder move or its preview brings along. In the owner's own folders that is whoever their record
 * names, and everybody else the Home lists there waits. A folder of somebody else further up has its own owner, so there
 * the Home's answer stands, as it does where no record is kept.
 */
export function splitFolderAudienceV1<T extends object>(value: T, input: unknown, shares: ItemSharesV1 | undefined): T & { accessWaiting?: ArtifactSharedFolderPersonV1[] } {
  const result: T & { insideOthersFolder?: boolean; accessGained?: ArtifactSharedFolderPersonV1[]; accessWaiting?: ArtifactSharedFolderPersonV1[] } = { ...value };
  const { insideOthersFolder, accessGained } = result;
  delete result.insideOthersFolder;
  const { folderId, artifactId } = readFolderPressAddress(input);
  if (!shares || insideOthersFolder || !accessGained || typeof folderId !== 'string') return result;
  const recorded = typeof artifactId === 'string' ? admitItemRecipientsV1(shares, artifactId) : admitSharedFolderRecipientsV1(shares, folderId);
  const waiting = accessGained.filter(person => !recorded(person.accountId));
  result.accessGained = accessGained.filter(person => recorded(person.accountId));
  if (waiting.length) result.accessWaiting = waiting;
  return result;
}

/**
 * For whom a folder press delivers keys. An own item follows its own entry. Somebody else's item in the folder is in that
 * person's record, so there the folder decides. The item says whose it is, never the Home, and a key this Account sealed
 * for itself belongs to an own item. An item that names no owner counts as an own one.
 */
export function admitFolderPressRecipientsV1(shares: ItemSharesV1 | undefined, press: Readonly<{ actionId: ActionId; input: unknown; gained: readonly string[] }>,
  accountId: string | undefined): (census: Pick<ArtifactAccessRecipientCensusResponseV1, 'artifactId' | 'callerDataEncryptionKey'>, sealedFor: ArtifactSealedForV1) => ItemRecipientAdmissionV1 {
  const document = (shares && readArtifactSharesOfActionV1(press.actionId, press.input)?.widen(shares, press.gained)) ?? null;
  const { folderId, artifactId } = readFolderPressAddress(press.input);
  return (census, { ownerAccountId }) => typeof folderId === 'string' && artifactId !== census.artifactId
    && accountId !== undefined && ownerAccountId !== undefined && ownerAccountId !== accountId
    && readEncryptedDataKeyEnvelopeV1Base64Tag(census.callerDataEncryptionKey ?? '') !== ENCRYPTED_DATA_KEY_SELF_TAG
    ? admitSharedFolderRecipientsV1(document, folderId)
    : admitItemRecipientsV1(document, census.artifactId);
}
