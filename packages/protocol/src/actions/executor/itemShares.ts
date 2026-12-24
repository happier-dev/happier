import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { ActionId } from '../actionIds.js';
import type { ActionExecuteFailure } from '../actionExecutionResult.js';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretGrantsSetInputV1Schema, SharedSavedSecretPromoteInputV1Schema,
  type SharedSavedSecretCreateInputV1 } from '../../account/settings/savedSecretResourceActionsV1.js';
import { InternalTaskShareInputSchema, InternalTaskUnshareInputSchema, type InternalTaskScope } from '../internalTaskActions.js';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1 } from '../../discussions/actions.js';
import { recordDiscussionParticipantsV1 } from '../../discussions/sealedIdentityV1.js';
import { buildTaskAddressKeyV1 } from '../../todos/taskResourceV1.js';
import { isEmptyItemShareAudienceV1, setItemShareAudiencesV1, type ItemShareAudienceV1, type ItemShareChangeV1, type ItemShareKindV1,
  type ItemSharesV1 } from '../../teams/itemShareRecordV1.js';
import { pressItemShareV1, shareItemEditV1, unshareItemEditV1, type ItemShareEditV1, type ItemShareRecordHost } from '../../teams/itemSharePressV1.js';
import { ArtifactSharedFolderV1Schema, readGainedAccessV1 } from '../../artifacts/artifactSharedFolderV1.js';
import { readArtifactSharesOfActionV1 } from './artifactShares.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';

export { itemShareRecordUnavailableV1, type ItemShareRecordHost } from '../../teams/itemSharePressV1.js';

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

const CreatedDiscussionSchema = lazyZodSchema(() => z.object({ discussion: z.object({ id: z.string() }) }));
/** The new folder or Discussion that this press made. */
const readCreatedId = (result: unknown): string | undefined =>
  ArtifactSharedFolderV1Schema.safeParse(result).data?.id ?? CreatedDiscussionSchema.safeParse(result).data?.discussion.id;

/** An Action that shares an item keeps the sharer's own record through the press owner. Every other Action only runs. */
export async function executeItemShareActionV1<Result>(input: Readonly<{
  actionId: ActionId;
  input: unknown;
  openRecord(itemKind: ItemShareKindV1): Promise<ItemShareRecordHost>;
  callHome(shares?: ItemSharesV1): Promise<Result>;
}>): Promise<Result | ActionExecuteFailure> {
  const shares = readItemSharesOfAction(input.actionId, input.input);
  if (!shares) return await input.callHome();
  return await pressItemShareV1(shares, { openRecord: input.openRecord, callHome: input.callHome,
    readFailure: shares.readFailure ?? readActionFailureEnvelope,
    readAdded: result => ({ gained: readGainedAccessV1(result), createdId: readCreatedId(result) }) });
}
