import { lazyZodSchema } from '../lazyZodSchema.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { z } from '../zodRuntimePolicy.js';
import { editShareRecordV1, type ShareRecordTransportV1 } from './shareRecordStoreV1.js';

/** Items whose key goes to other people without anybody pressing something at that moment. */
export const ItemShareKindV1Schema = lazyZodSchema(() => z.enum(['saved_secret']));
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

/** Raw KV ciphertext names no domain, so the document names its own. */
export const ItemSharesV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.literal('item_shares'), itemKind: ItemShareKindV1Schema,
  items: z.array(z.strictObject({ id: z.string().check(z.minLength(1)), audience: ItemShareAudienceV1Schema })),
}));
export type ItemSharesV1 = z.infer<typeof ItemSharesV1Schema>;

/** May this device hand the item's key to this Account without somebody choosing it now? Its own Account never asks. */
export type ItemRecipientAdmissionV1 = (accountId: string) => boolean;

/** The one decision: a person named the Account, or a Team or Group whose roster the Home owns. No entry admits nobody. */
export function admitItemRecipientsV1(document: ItemSharesV1 | null, id: string): ItemRecipientAdmissionV1 {
  const audience = document?.items.find(item => item.id === id)?.audience;
  if (!audience) return () => false;
  const collective = audience.teamIds.length > 0 || audience.groupIds.length > 0;
  return accountId => collective || audience.accountIds.includes(accountId);
}

/** The Home writes this content itself, so its own list decides. A person's device never passes this. */
export const HOME_READABLE_ITEM_RECIPIENTS_V1: ItemRecipientAdmissionV1 = () => true;
/** This kind of item has no share record yet, so the Home's list still decides. */
export const UNRECORDED_ITEM_RECIPIENTS_V1: ItemRecipientAdmissionV1 = () => true;

export const isEmptyItemShareAudienceV1 = (audience: ItemShareAudienceV1) =>
  !audience.accountIds.length && !audience.teamIds.length && !audience.groupIds.length;

const normalize = (audience: ItemShareAudienceV1): ItemShareAudienceV1 => ({
  accountIds: [...new Set(audience.accountIds)].sort(), teamIds: [...new Set(audience.teamIds)].sort(), groupIds: [...new Set(audience.groupIds)].sort() });

export class ItemSharesUnreadableError extends Error {
  readonly code = 'item_shares_unreadable';
  constructor() {
    super('The record of shared items could not be read');
    this.name = 'ItemSharesUnreadableError';
  }
}

export type ItemShareChangeV1 = Readonly<{ id: string; audience: ItemShareAudienceV1 }>;

/** Each change replaces one item's audience; an empty audience removes the entry. */
export function createItemShareStoreV1(itemKind: ItemShareKindV1, transport: ShareRecordTransportV1) {
  const parse = (value: unknown): ItemSharesV1 => {
    if (value === null) return { v: 1, kind: 'item_shares', itemKind, items: [] };
    const parsed = ItemSharesV1Schema.safeParse(value);
    if (!parsed.success || parsed.data.itemKind !== itemKind) throw new ItemSharesUnreadableError();
    return parsed.data;
  };
  return {
    read: async () => parse((await transport.read()).value),
    /** `seen` limits the write to items no other device has changed since. */
    set: async (changes: readonly ItemShareChangeV1[], seen?: ItemSharesV1): Promise<void> => {
      await editShareRecordV1(transport, parse, current => {
        const items = new Map(current.items.map(item => [item.id, item.audience]));
        let changed = false;
        for (const { id, audience } of changes) {
          const existing = items.get(id);
          if (seen && !sameStrictJsonValue(existing ?? null, seen.items.find(item => item.id === id)?.audience ?? null)) continue;
          const next = isEmptyItemShareAudienceV1(audience) ? undefined : normalize(audience);
          if (sameStrictJsonValue(existing ?? null, next ?? null)) continue;
          changed = true;
          if (next) items.set(id, next); else items.delete(id);
        }
        return changed ? { ...current, items: [...items].map(([id, audience]) => ({ id, audience })) } : true;
      });
    },
  };
}
export type ItemShareStoreV1 = ReturnType<typeof createItemShareStoreV1>;
