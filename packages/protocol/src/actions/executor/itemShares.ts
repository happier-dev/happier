import type { ActionId } from '../actionIds.js';
import { isActionOutcomeUnknownErrorCodeV1, type ActionExecuteFailure } from '../actionExecutionResult.js';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretGrantsSetInputV1Schema, SharedSavedSecretPromoteInputV1Schema,
  type SharedSavedSecretCreateInputV1 } from '../../account/settings/savedSecretResourceActionsV1.js';
import { isEmptyItemShareAudienceV1, ItemSharesUnreadableError, type ItemShareAudienceV1, type ItemShareChangeV1, type ItemShareKindV1, type ItemSharesV1,
  type ItemShareStoreV1 } from '../../teams/itemShareRecordV1.js';
import { AccountKvCipherError } from '../../crypto/accountKvCipher.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';

/** The person's own record for one kind of item. `needs_key`: this host can't hold it, so the share stays unrecorded. */
export type ItemShareRecordHost =
  | Readonly<{ mode: 'plain' | 'needs_key' }>
  | Readonly<{ mode: 'e2ee'; store: ItemShareStoreV1 }>;

type ItemShares = Readonly<{ itemKind: ItemShareKindV1; changes: readonly ItemShareChangeV1[] }>;

const grantsOf = (input: Readonly<{ accountGrants?: string[]; teamGrants?: string[]; groupGrants?: string[] }>): ItemShareAudienceV1 =>
  ({ accountIds: input.accountGrants ?? [], teamIds: input.teamGrants ?? [], groupIds: input.groupGrants ?? [] });
const created = (resources: readonly SharedSavedSecretCreateInputV1[]) => resources.flatMap(resource => {
  const audience = grantsOf(resource);
  return isEmptyItemShareAudienceV1(audience) ? [] : [{ id: resource.resourceId, audience }];
});

/** Whom this Action's own input shares an item with. Null when it shares nothing. */
export function readItemSharesOfActionV1(actionId: ActionId, input: unknown): ItemShares | null {
  let changes: readonly ItemShareChangeV1[] = [];
  if (actionId === 'secrets.shared.create') changes = created([SharedSavedSecretCreateInputV1Schema.parse(input)]);
  else if (actionId === 'secrets.shared.promote') {
    const promoted = SharedSavedSecretPromoteInputV1Schema.parse(input);
    changes = created([promoted, ...(promoted.additionalSavedSecretResources ?? [])]);
  } else if (actionId === 'secrets.shared.grants.set') {
    const grants = SharedSavedSecretGrantsSetInputV1Schema.parse(input);
    // A scope-only write names nobody and keeps the audience.
    if (!grants.automationScope) changes = [{ id: grants.resourceId, audience: grantsOf(grants) }];
  }
  return changes.length ? { itemKind: 'saved_secret', changes } : null;
}

export const itemShareRecordUnavailableV1 = (): ActionExecuteFailure => ({ ok: false, errorCode: 'share_record_unavailable',
  error: 'Your record of what you shared could not be read or saved. Nothing changed. Try again.' });

const isDamagedRecord = (error: unknown) => error instanceof ItemSharesUnreadableError
  || error instanceof AccountKvCipherError && error.code === 'account_kv_content_unreadable';

const audienceOf = (document: ItemSharesV1, id: string): ItemShareAudienceV1 =>
  document.items.find(item => item.id === id)?.audience ?? { accountIds: [], teamIds: [], groupIds: [] };

/**
 * Shares an item and keeps the sharer's own record of it. A person leaves the record before the Home is
 * asked and enters it after the Home accepted, so an interruption never leaves somebody recorded who isn't
 * chosen. What is recorded comes from the person's input, never from the Home's answer.
 */
export async function executeItemShareActionV1(input: Readonly<{
  actionId: ActionId;
  input: unknown;
  openRecord(itemKind: ItemShareKindV1): Promise<ItemShareRecordHost>;
  callHome(): Promise<unknown>;
}>): Promise<unknown> {
  const shares = readItemSharesOfActionV1(input.actionId, input.input);
  if (!shares) return await input.callHome();
  let host: ItemShareRecordHost;
  try { host = await input.openRecord(shares.itemKind); } catch { return itemShareRecordUnavailableV1(); }
  if (host.mode !== 'e2ee') return await input.callHome();
  const { store } = host;
  let previous: ItemSharesV1;
  let narrowed: ItemSharesV1;
  try {
    previous = await store.read();
    const kept = shares.changes.map(({ id, audience }) => {
      const before = audienceOf(previous, id);
      return { id, audience: { accountIds: before.accountIds.filter(account => audience.accountIds.includes(account)),
        teamIds: before.teamIds.filter(team => audience.teamIds.includes(team)), groupIds: before.groupIds.filter(group => audience.groupIds.includes(group)) } };
    });
    await store.set(kept);
    narrowed = { ...previous, items: kept.filter(change => !isEmptyItemShareAudienceV1(change.audience)) };
  } catch (error) {
    // This device can't read the record, so it admits nobody here, and ending a share needs nothing from it. An entry
    // another device can still read stays; then the Home alone keeps the share ended.
    if (isDamagedRecord(error) && shares.changes.every(change => isEmptyItemShareAudienceV1(change.audience))) return await input.callHome();
    return itemShareRecordUnavailableV1();
  }
  const result = await input.callHome();
  const failure = readActionFailureEnvelope(result);
  // An unknown outcome keeps the narrower record: the item then waits for a share instead of reaching somebody.
  if (failure && isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) return result;
  const settled = failure ? shares.changes.map(({ id }) => ({ id, audience: audienceOf(previous, id) })) : shares.changes;
  // The Home already answered. A share that couldn't be recorded shows as waiting and can be finished by its owner.
  await store.set(settled, failure ? narrowed : undefined).catch(() => undefined);
  return result;
}
