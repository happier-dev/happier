import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ActionId } from '../actionIds.js';
import { isActionOutcomeUnknownErrorCodeV1, parseActionExecuteFailure, type ActionExecuteFailure } from '../actionExecutionResult.js';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretGrantsSetInputV1Schema, SharedSavedSecretPromoteInputV1Schema,
  type SharedSavedSecretCreateInputV1 } from '../../account/settings/savedSecretResourceActionsV1.js';
import { InternalTaskShareInputSchema, InternalTaskUnshareInputSchema, type InternalTaskScope } from '../internalTaskActions.js';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1 } from '../../discussions/actions.js';
import { recordDiscussionParticipantsV1 } from '../../discussions/sealedIdentityV1.js';
import { buildTaskAddressKeyV1 } from '../../todos/taskResourceV1.js';
import { emptyItemSharesV1, isEmptyItemShareAudienceV1, ItemSharesUnreadableError, restoreItemSharesV1, setItemShareAudiencesV1, type ItemShareAudienceV1,
  type ItemShareChangeV1, type ItemShareKindV1, type ItemSharesV1, type ItemShareStoreV1 } from '../../teams/itemShareRecordV1.js';
import { ArtifactSharedFolderV1Schema, readGainedAccessV1 } from '../../artifacts/artifactSharedFolderV1.js';
import { readArtifactSharesOfActionV1, shareItemEditV1, unshareItemEditV1, type ItemShareEditV1 } from './artifactShares.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { AccountKvCipherError } from '../../crypto/accountKvCipher.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';

/** The person's own record for one kind of item. `needs_key`: this host can't hold it, so the share stays unrecorded. */
export type ItemShareRecordHost =
  | Readonly<{ mode: 'plain' | 'needs_key' }>
  | Readonly<{ mode: 'e2ee'; store: ItemShareStoreV1 }>;

type ItemShares = ItemShareEditV1 & Readonly<{
  itemKind: ItemShareKindV1;
  /** How this Action's result says that nothing was shared. Omitted for the usual failure envelope. */
  readFailure?: (result: unknown) => ActionExecuteFailure | null;
}>;

/** A Task Action answers with a status. An uncertain one may have reached the Home. */
function readTaskFailure(result: unknown): ActionExecuteFailure | null {
  const { status, reason } = readRecord(result);
  if (status !== 'refused' && status !== 'failed' && status !== 'unavailable' && status !== 'uncertain') return null;
  const errorCode = status === 'uncertain' ? 'outcome_unknown' : typeof reason === 'string' ? reason : status;
  return { ok: false, errorCode, error: errorCode };
}

function readTaskSharesOfAction(actionId: ActionId, input: unknown): ItemShareEditV1 | null {
  const recordId = ({ scope, ownerAccountId = scope.accountId, taskId }: Readonly<{ scope: InternalTaskScope; ownerAccountId?: string; taskId: string }>) => buildTaskAddressKeyV1({ ownerAccountId, taskId });
  if (actionId === 'tasks.internal.share') {
    const share = InternalTaskShareInputSchema.parse(input);
    return shareItemEditV1(recordId(share), share.principal);
  }
  if (actionId === 'tasks.internal.unshare') {
    const share = InternalTaskUnshareInputSchema.parse(input);
    return unshareItemEditV1(recordId(share), share.principal);
  }
  // Sending the keys again chooses nobody, so the record is only read.
  return actionId === 'tasks.internal.prepare' ? { narrow: document => document, widen: document => document, adds: true, preview: true } : null;
}

/** Whom a press on a Discussion names. Sessions and models hold no key of their own, so inviting one records nothing. */
function readDiscussionSharesOfAction(actionId: ActionId, input: unknown): ItemShareEditV1 | null {
  switch (actionId) {
    case 'discussion.create': {
      const { participants } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
      if (!participants?.some(participant => participant.kind === 'account')) return null;
      return { narrow: document => document, adds: true,
        widen: (document, _gained, createdId) => createdId ? recordDiscussionParticipantsV1(document, createdId, participants) : document };
    }
    case 'discussion.invite': {
      const { discussionId, participant } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
      return participant.kind === 'account' ? shareItemEditV1(discussionId, participant) : null;
    }
    case 'discussion.participant.remove': {
      const { discussionId, participant } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
      return participant.kind === 'account' ? unshareItemEditV1(discussionId, participant) : null;
    }
    case 'discussion.access.grants.set': {
      const { discussionId, principal } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
      return shareItemEditV1(discussionId, principal);
    }
    case 'discussion.access.grants.remove': {
      const { discussionId, principal } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
      return unshareItemEditV1(discussionId, principal);
    }
    default: return null;
  }
}

const grantsOf = (input: Readonly<{ accountGrants?: string[]; teamGrants?: string[]; groupGrants?: string[] }>): ItemShareAudienceV1 =>
  ({ accountIds: input.accountGrants ?? [], teamIds: input.teamGrants ?? [], groupIds: input.groupGrants ?? [] });
const created = (resources: readonly SharedSavedSecretCreateInputV1[]) => resources.flatMap(resource => {
  const audience = grantsOf(resource);
  return isEmptyItemShareAudienceV1(audience) ? [] : [{ id: resource.resourceId, audience }];
});

/** Whom this Action's own input shares an item with. Null when it shares nothing. */
function readItemSharesOfAction(actionId: ActionId, input: unknown): ItemShares | null {
  const artifact = readArtifactSharesOfActionV1(actionId, input);
  if (artifact) return { itemKind: 'artifact', ...artifact };
  const task = readTaskSharesOfAction(actionId, input);
  if (task) return { itemKind: 'task', readFailure: readTaskFailure, ...task };
  const discussion = readDiscussionSharesOfAction(actionId, input);
  if (discussion) return { itemKind: 'discussion', ...discussion };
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
  return changes.length ? { itemKind: 'saved_secret', adds: changes.some(change => !isEmptyItemShareAudienceV1(change.audience)),
    narrow: document => setItemShareAudiencesV1(document, changes.map(({ id, audience }) => {
      const before = document.items.find(item => item.id === id)?.audience;
      return { id, audience: { accountIds: before?.accountIds.filter(account => audience.accountIds.includes(account)) ?? [],
        teamIds: before?.teamIds.filter(team => audience.teamIds.includes(team)) ?? [],
        groupIds: before?.groupIds.filter(group => audience.groupIds.includes(group)) ?? [] } };
    })),
    widen: document => setItemShareAudiencesV1(document, changes) } : null;
}

export const itemShareRecordUnavailableV1 = (): ActionExecuteFailure => ({ ok: false, errorCode: 'share_record_unavailable',
  error: 'Your record of what you shared could not be read or saved. Nothing changed. Try again.' });

const CreatedDiscussionSchema = lazyZodSchema(() => z.object({ discussion: z.object({ id: z.string() }) }));
/** The new folder or Discussion that this press made. */
const readCreatedId = (result: unknown): string | undefined =>
  ArtifactSharedFolderV1Schema.safeParse(result).data?.id ?? CreatedDiscussionSchema.safeParse(result).data?.discussion.id;

const isDamagedRecord = (error: unknown) => error instanceof ItemSharesUnreadableError
  || error instanceof AccountKvCipherError && error.code === 'account_kv_content_unreadable';

/**
 * Shares an item and keeps the sharer's own record of it. A person leaves the record before the Home is
 * asked and enters it after the Home accepted, so an interruption never leaves somebody recorded who isn't
 * chosen. What is recorded comes from the person's input; for a placement in a folder also from the people the
 * result names as new. `callHome` gets the record as it will be, so a delivery inside the same press needs no
 * second read.
 */
export async function executeItemShareActionV1<Result>(input: Readonly<{
  actionId: ActionId;
  input: unknown;
  openRecord(itemKind: ItemShareKindV1): Promise<ItemShareRecordHost>;
  callHome(shares?: ItemSharesV1): Promise<Result>;
}>): Promise<Result | ActionExecuteFailure> {
  const shares = readItemSharesOfAction(input.actionId, input.input);
  if (!shares) return await input.callHome();
  let host: ItemShareRecordHost;
  try { host = await input.openRecord(shares.itemKind); }
  catch { return itemShareRecordUnavailableV1(); }
  if (host.mode === 'plain') return await input.callHome();
  const { narrow, widen } = shares;
  const unrecorded = widen(emptyItemSharesV1(shares.itemKind), []);
  if (host.mode !== 'e2ee') return await input.callHome(unrecorded);
  const { store } = host;
  let previous: ItemSharesV1;
  let narrowed: ItemSharesV1;
  try {
    previous = await store.read();
    narrowed = narrow(previous);
    if (!shares.preview && !sameStrictJsonValue(previous, narrowed)) await store.edit(narrow);
  } catch (error) {
    // This device can't read the record, so it admits nobody here, and ending a share needs nothing from it. An entry
    // another device can still read stays; then the Home alone keeps the share ended.
    if (isDamagedRecord(error) && !shares.adds) return await input.callHome(unrecorded);
    return itemShareRecordUnavailableV1();
  }
  if (shares.preview) return await input.callHome(widen(narrowed, []));
  const settle = async (failure: ActionExecuteFailure | null, gained: readonly string[] = [], createdId?: string) => {
    // An unknown outcome keeps the narrower record: the item then waits for a share instead of reaching somebody.
    if (failure && isActionOutcomeUnknownErrorCodeV1(failure.errorCode)) return;
    // The Home can save a share and only its key be refused; then the person's choice stands.
    const refused = failure !== null && failure.effectAttempted !== true;
    // The Home already answered. A share that couldn't be recorded shows as waiting and can be finished by its owner.
    await store.edit(current => refused ? restoreItemSharesV1(current, previous, narrowed) : widen(current, gained, createdId)).catch(() => undefined);
  };
  let result: Result;
  try { result = await input.callHome(widen(narrowed, [])); }
  catch (error) {
    const failure = parseActionExecuteFailure(error);
    if (failure) await settle(failure);
    throw error;
  }
  await settle((shares.readFailure ?? readActionFailureEnvelope)(result), readGainedAccessV1(result), readCreatedId(result));
  return result;
}
