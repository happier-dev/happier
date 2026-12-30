import { lazyZodSchema } from '../lazyZodSchema.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { z } from '../zodRuntimePolicy.js';
import type { PrincipalRefV1 } from './principal.js';
import { editShareRecordV1, type ShareRecordTransportV1 } from './shareRecordStoreV1.js';

/** Items whose key goes to other people without anybody pressing something at that moment. */
export const ItemShareKindV1Schema = lazyZodSchema(() => z.enum(['saved_secret', 'artifact', 'task', 'discussion', 'collection', 'machine_preset']));
export type ItemShareKindV1 = z.infer<typeof ItemShareKindV1Schema>;

/** One document per kind. The `workspace:` namespace follows the persisted Account mode and its conversion. */
export const buildItemSharesKvKeyV1 = (itemKind: ItemShareKindV1) => `workspace:item-shares:${itemKind}:v1`;

const ids = lazyZodSchema(() => z.array(z.string().check(z.minLength(1))));

const itemSharesKey = /^workspace:item-shares:(.+):v1$/;
/** The empty record for one of these keys, whatever its kind; null for any other key. */
export function emptyItemSharesForKvKeyV1(key: string) {
  const itemKind = itemSharesKey.exec(key)?.[1];
  return itemKind ? { v: 1 as const, kind: 'item_shares' as const, itemKind, items: [] } : null;
}

/** Whom the person chose for one item. The Home owns the rosters of the Teams and Groups named here. */
export const ItemShareAudienceV1Schema = lazyZodSchema(() => z.strictObject({ accountIds: ids, teamIds: ids, groupIds: ids }));
export type ItemShareAudienceV1 = z.infer<typeof ItemShareAudienceV1Schema>;

const recordId = lazyZodSchema(() => z.string().check(z.minLength(1)));

/** Raw KV ciphertext names no domain, so the document names its own. An item placed in a folder also reaches whom the
 * folder, and each folder above it, names. `shown` are the people the placement itself named to the person who chose it;
 * they belong to that placement and leave with it. */
export const ItemSharesV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.literal('item_shares'), itemKind: ItemShareKindV1Schema,
  items: z.array(z.strictObject({ id: recordId, folderId: z.optional(recordId), shown: z.optional(ids), audience: ItemShareAudienceV1Schema })),
  folders: z.optional(z.array(z.strictObject({ id: recordId, parentId: z.optional(recordId), shown: z.optional(ids), audience: ItemShareAudienceV1Schema }))),
}));
export type ItemSharesV1 = z.infer<typeof ItemSharesV1Schema>;
/** What one press names. `unread`: this device couldn't read the record, so another device may know more. Never saved. */
export type PressedItemSharesV1 = ItemSharesV1 & Readonly<{ unread?: true }>;
export type ItemShareEntryV1 = Omit<ItemSharesV1['items'][number], 'id'>;
export type SharedFolderEntryV1 = Omit<NonNullable<ItemSharesV1['folders']>[number], 'id'>;

/** May this device hand the item's key to this Account without somebody choosing it now? Its own Account never asks. */
export type ItemRecipientAdmissionV1 = (accountId: string) => boolean;

type AdmittedCollectiveMembers = (kind: 'team' | 'group', id: string) => readonly string[] | undefined;

function admitAudiences(audiences: readonly ItemShareAudienceV1[], membersOf?: AdmittedCollectiveMembers): ItemRecipientAdmissionV1 {
  if (membersOf) {
    const accounts = new Set(audiences.flatMap(audience => audience.accountIds));
    for (const audience of audiences) {
      for (const teamId of audience.teamIds) {
        for (const accountId of membersOf('team', teamId) ?? []) accounts.add(accountId);
      }
      for (const groupId of audience.groupIds) {
        for (const accountId of membersOf('group', groupId) ?? []) accounts.add(accountId);
      }
    }
    return accountId => accounts.has(accountId);
  }
  const collective = audiences.some(audience => audience.teamIds.length > 0 || audience.groupIds.length > 0);
  return accountId => collective || audiences.some(audience => audience.accountIds.includes(accountId));
}

const shownWith = (shown: readonly string[] | undefined): ItemShareAudienceV1 => ({ ...EMPTY_ITEM_SHARE_AUDIENCE_V1, accountIds: [...shown ?? []] });

function folderAudiences(document: ItemSharesV1 | null, folderId: string | undefined): ItemShareAudienceV1[] {
  const folders = new Map(document?.folders?.map(folder => [folder.id, folder]));
  const audiences: ItemShareAudienceV1[] = [];
  for (let folder = folders.get(folderId ?? ''); folder; folder = folders.get(folder.parentId ?? '')) {
    audiences.push(folder.audience, shownWith(folder.shown));
    folders.delete(folder.id);
  }
  return audiences;
}

function itemAudiences(document: ItemSharesV1 | null, id: string): ItemShareAudienceV1[] {
  const item = document?.items.find(entry => entry.id === id);
  return item ? [item.audience, shownWith(item.shown), ...folderAudiences(document, item.folderId)] : [];
}

/** Admits nobody, like a missing entry, but the record may hold one that this device couldn't read. */
export const UNREAD_ITEM_ENTRY_V1: ItemRecipientAdmissionV1 = () => false;

/** The one decision: a person named the Account, or a Team or Group whose roster the Home owns, for the item or for a
 * folder they placed it in. No entry admits nobody. */
export function admitItemRecipientsV1(document: PressedItemSharesV1 | null, id: string, membersOf?: AdmittedCollectiveMembers): ItemRecipientAdmissionV1 {
  const audiences = itemAudiences(document, id);
  return document?.unread && !audiences.length ? UNREAD_ITEM_ENTRY_V1 : admitAudiences(audiences, membersOf);
}

/** Whether the person named exactly this Team for the item or for a folder that holds it. A Group names no Team. */
export const isItemSharedWithTeamV1 = (document: ItemSharesV1 | null, id: string, teamId: string): boolean =>
  itemAudiences(document, id).some(audience => audience.teamIds.includes(teamId));

/** The same decision for a folder itself, for somebody else's item that the folder holds. */
export const admitSharedFolderRecipientsV1 = (document: ItemSharesV1 | null, folderId: string): ItemRecipientAdmissionV1 =>
  admitAudiences(folderAudiences(document, folderId));

/** The Home could read this content until now, so its own list decides: labels it writes itself, and an item its owner turns from Plain to encrypted. */
export const HOME_READABLE_ITEM_RECIPIENTS_V1: ItemRecipientAdmissionV1 = () => true;

export const isEmptyItemShareAudienceV1 = (audience: ItemShareAudienceV1) =>
  !audience.accountIds.length && !audience.teamIds.length && !audience.groupIds.length;

const normalize = (audience: ItemShareAudienceV1): ItemShareAudienceV1 => ({
  accountIds: [...new Set(audience.accountIds)].sort(), teamIds: [...new Set(audience.teamIds)].sort(), groupIds: [...new Set(audience.groupIds)].sort() });

const listed = (shown: readonly string[] | undefined) => shown?.length ? { shown: [...new Set(shown)].sort() } : {};

export const EMPTY_ITEM_SHARE_AUDIENCE_V1: ItemShareAudienceV1 = { accountIds: [], teamIds: [], groupIds: [] };

export const itemShareAudienceOfV1 = (principals: readonly PrincipalRefV1[]): ItemShareAudienceV1 => ({
  accountIds: principals.flatMap(principal => principal.kind === 'account' ? [principal.accountId] : []),
  teamIds: principals.flatMap(principal => principal.kind === 'team' ? [principal.teamId] : []),
  groupIds: principals.flatMap(principal => principal.kind === 'group' ? [principal.groupId] : []),
});

/** Whoever is in both. */
export const narrowItemShareAudienceV1 = (before: ItemShareAudienceV1, next: ItemShareAudienceV1): ItemShareAudienceV1 => ({
  accountIds: before.accountIds.filter(id => next.accountIds.includes(id)), teamIds: before.teamIds.filter(id => next.teamIds.includes(id)),
  groupIds: before.groupIds.filter(id => next.groupIds.includes(id)) });

export const emptyItemSharesV1 = (itemKind: ItemShareKindV1): ItemSharesV1 => ({ v: 1, kind: 'item_shares', itemKind, items: [] });

/** Replaces one entry and keeps the others in place. An entry that names nobody and no folder is dropped. */
function editEntry<E extends Readonly<{ id: string; audience: ItemShareAudienceV1 }>>(entries: readonly E[], next: E, keep: boolean): E[] {
  const entry = { ...next, audience: normalize(next.audience) };
  const at = entries.findIndex(existing => existing.id === entry.id);
  if (!keep && isEmptyItemShareAudienceV1(entry.audience)) return entries.filter(existing => existing.id !== entry.id);
  return at < 0 ? [...entries, entry] : entries.map((existing, index) => index === at ? entry : existing);
}

export function editItemShareV1(document: ItemSharesV1, id: string, change: (entry: ItemShareEntryV1) => ItemShareEntryV1): ItemSharesV1 {
  const { id: _id, ...entry } = document.items.find(item => item.id === id) ?? { id, audience: EMPTY_ITEM_SHARE_AUDIENCE_V1 };
  const { folderId, shown, audience } = change(entry);
  return { ...document, items: editEntry(document.items, { id, ...(folderId ? { folderId, ...listed(shown) } : {}), audience }, !!folderId) };
}

export function removeItemTeamAudiencesV1(document: ItemSharesV1, ids: ReadonlySet<string>): ItemSharesV1 {
  return { ...document, items: document.items.flatMap(item => {
    if (!ids.has(item.id) || (!item.audience.teamIds.length && !item.audience.groupIds.length)) return [item];
    const audience = { ...item.audience, teamIds: [], groupIds: [] };
    return item.folderId || !isEmptyItemShareAudienceV1(audience) ? [{ ...item, audience }] : [];
  }) };
}

export function editSharedFolderV1(document: ItemSharesV1, id: string, change: (entry: SharedFolderEntryV1) => SharedFolderEntryV1): ItemSharesV1 {
  const { id: _id, ...entry } = document.folders?.find(folder => folder.id === id) ?? { id, audience: EMPTY_ITEM_SHARE_AUDIENCE_V1 };
  const { parentId, shown, audience } = change(entry);
  const folders = editEntry(document.folders ?? [], { id, ...(parentId ? { parentId, ...listed(shown) } : {}), audience }, !!parentId);
  if (folders.length) return { ...document, folders };
  const { folders: _folders, ...rest } = document;
  return rest;
}

/** Lists the people who can open a placed item and whom no recorded audience names yet, as a placement does. */
export const nameShownItemRecipientsV1 = (document: ItemSharesV1, id: string, accountIds: readonly string[]): ItemSharesV1 => {
  const recorded = admitItemRecipientsV1(document, id);
  return editItemShareV1(document, id, entry => ({ ...entry, shown: [...entry.shown ?? [], ...accountIds.filter(accountId => !recorded(accountId))] }));
};

export class ItemSharesUnreadableError extends Error {
  readonly code = 'item_shares_unreadable';
  constructor() {
    super('The record of shared items could not be read');
    this.name = 'ItemSharesUnreadableError';
  }
}

export type ItemShareChangeV1 = Readonly<{ id: string; audience: ItemShareAudienceV1 }>;

export const setItemShareAudiencesV1 = (document: ItemSharesV1, changes: readonly ItemShareChangeV1[]): ItemSharesV1 =>
  changes.reduce((current, { id, audience }) => editItemShareV1(current, id, entry => ({ ...entry, audience })), document);

/** Puts back the entries an earlier edit changed, except the ones another device has changed since. */
export function restoreItemSharesV1(current: ItemSharesV1, previous: ItemSharesV1, edited: ItemSharesV1): ItemSharesV1 {
  const same = (left: unknown, right: unknown) => sameStrictJsonValue(left ?? null, right ?? null);
  const restorable = <E extends Readonly<{ id: string }>>(read: (document: ItemSharesV1) => readonly E[] | undefined) =>
    (read(previous) ?? []).filter(entry => {
      const find = (document: ItemSharesV1) => read(document)?.find(other => other.id === entry.id);
      return !same(entry, find(edited)) && same(find(current), find(edited));
    });
  const items = restorable(document => document.items).reduce((document, { id, ...entry }) => editItemShareV1(document, id, () => entry), current);
  return restorable(document => document.folders).reduce((document, { id, ...entry }) => editSharedFolderV1(document, id, () => entry), items);
}

/** Each change replaces one item's audience; an empty audience removes the entry. */
export function createItemShareStoreV1(itemKind: ItemShareKindV1, transport: ShareRecordTransportV1) {
  const parse = (value: unknown): ItemSharesV1 => {
    if (value === null) return emptyItemSharesV1(itemKind);
    const parsed = ItemSharesV1Schema.safeParse(value);
    if (!parsed.success || parsed.data.itemKind !== itemKind) throw new ItemSharesUnreadableError();
    return parsed.data;
  };
  /** Applies to what the record holds when it is written, so another device's change stays. */
  const edit = async (change: (current: ItemSharesV1) => ItemSharesV1): Promise<void> => {
    await editShareRecordV1(transport, parse, current => {
      const next = change(current);
      return sameStrictJsonValue(current, next) ? true : next;
    });
  };
  return {
    read: async () => parse((await transport.read()).value),
    edit,
    set: (changes: readonly ItemShareChangeV1[]) => edit(current => setItemShareAudiencesV1(current, changes)),
  };
}
export type ItemShareStoreV1 = ReturnType<typeof createItemShareStoreV1>;
