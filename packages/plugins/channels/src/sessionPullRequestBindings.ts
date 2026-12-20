import { PluginError, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, type PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import type { PluginAccountStorageConsumerContext } from '@happier-dev/plugin-sdk/storage';
import { SessionPullRequestLinksInputV1Schema, resolveDistinctPullRequestLinksV1, resolveSessionPullRequestLinksV1,
  formatConversationPullRequestUrlV1, RetainedSessionPullRequestRelationV1Schema,
  type ConversationBindingV1 } from '@happier-dev/channels-protocol/v1';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_INDEX_ID, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { isChannelStateJsonRecord, readConversationBindingUpdateRow,
  type ChannelStateRow } from './accountLocalBindingPolicy.js';
import { readSessionPullRequestProvider } from './providerContributions.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';

type SessionPullRequestLinksContext = PluginAccountStorageConsumerContext & Pick<PluginInvocationContext, 'signal'>
  & { services: Pick<PluginInvocationContext['services'], 'targetedContributions'> };

export async function readSessionPullRequestLinksForInvocation(input: JsonValue, context: SessionPullRequestLinksContext) {
  const { sessionId } = SessionPullRequestLinksInputV1Schema.parse(input);
  return readSessionPullRequestLinks(sessionId, context);
}

export function observeSessionPullRequestLinks(input: JsonValue, invalidate: () => void, context: SessionPullRequestLinksContext) {
  const { sessionId } = SessionPullRequestLinksInputV1Schema.parse(input);
  return requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION)
    .watch(sessionPullRequestBindingSelection({ sessionId, includeAccountRelations: true }), invalidate);
}

export async function readSessionPullRequestLinks(sessionId: string, context: SessionPullRequestLinksContext) {
  const collection = requireChannelsAccountStorage(context).collection(CHANNEL_STATE_COLLECTION);
  const { bindings, accountRelations } = await readSessionPullRequestMembership({ collection, sessionId,
    signal: context.signal, includeAccountRelations: true });
  if (bindings.length === 0 && accountRelations.length === 0) return { kind: 'links' as const, sessionId, pullRequestLinks: [] };
  const { contribution } = await readSessionPullRequestProvider({
    targetedContributions: context.services.targetedContributions,
    signal: context.signal,
  });
  const provider = contribution.descriptor.pullRequests!;
  const links = resolveSessionPullRequestLinksV1(bindings.map(({ binding }) => binding), provider)
    .find(group => group.sessionId === sessionId)?.pullRequestLinks ?? [];
  return { kind: 'links' as const, sessionId, pullRequestLinks: resolveDistinctPullRequestLinksV1([
    ...links, ...accountRelations.map(({ relation }) => ({ provider: provider.repositoryKind, ...relation.pullRequest,
      url: formatConversationPullRequestUrlV1(provider, relation.pullRequest) })),
  ]) };
}

/** One selector serves the relation read and its content-free membership observation. */
type MembershipSelection = Readonly<{ sessionId?: string; sessionIds?: ReadonlySet<string>; connectionId?: string; includeAccountRelations?: boolean }>;
export function sessionPullRequestBindingSelection(input: MembershipSelection) {
  if (input.includeAccountRelations && input.connectionId === undefined) {
    const kinds = [CHANNEL_STATE_RECORD_KIND.binding, CHANNEL_STATE_RECORD_KIND.pullRequestRelation];
    const sessions = input.sessionIds ?? (input.sessionId === undefined ? undefined : [input.sessionId]);
    return { index: CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1, prefixes: kinds.flatMap(kind =>
      sessions === undefined ? [[kind, true]] : [...sessions].map(id => [kind, true, id])), order: 'asc' as const };
  }
  if (input.sessionIds !== undefined) return { index: CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1,
    prefixes: [...input.sessionIds].map(id => [CHANNEL_STATE_RECORD_KIND.binding, true, id]), order: 'asc' as const };
  return input.sessionId !== undefined ? { index: CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1,
    prefix: [CHANNEL_STATE_RECORD_KIND.binding, true, input.sessionId], order: 'asc' as const }
    : input.connectionId !== undefined ? { index: CHANNEL_STATE_INDEX_ID.byConnectionBindingV2,
      prefix: [input.connectionId], order: 'asc' as const }
      : { index: CHANNEL_STATE_INDEX_ID.byPullRequestSessionBindingV1,
        prefix: [CHANNEL_STATE_RECORD_KIND.binding, true], order: 'asc' as const };
}

/** Retained Session PR membership, shared by management and the Account/Session Resources. */
type MembershipRequest = MembershipSelection & Readonly<{
  collection: Pick<PluginAccountCollectionForDefinition<typeof CHANNEL_STATE_COLLECTION>, 'query'>;
  signal?: AbortSignal;
}>;
export async function readSessionPullRequestBindingRows(input: MembershipRequest): Promise<Array<Readonly<{ row: ChannelStateRow; binding: ConversationBindingV1 }>>> {
  return (await readSessionPullRequestMembership(input)).bindings;
}

export function readAccountSessionPullRequestRelation(row: Pick<ChannelStateRow, 'rowId' | 'value'>) {
  const parsed = RetainedSessionPullRequestRelationV1Schema.safeParse(row.value.payload);
  if (!parsed.success || row.value['session-id'] !== parsed.data.sessionId || row.value['binding-id'] !== row.rowId) {
    throw new PluginError({ code: 'channels_binding_update_row_invalid', message: 'The retained PR relationship is invalid.' });
  }
  return parsed.data;
}

export async function readSessionPullRequestMembership(input: MembershipRequest) {
  const rows: ChannelStateRow[] = [];
  const accountRelations: Array<{ row: ChannelStateRow; relation: ReturnType<typeof readAccountSessionPullRequestRelation> }> = [];
  let cursor: string | undefined;
  do {
    input.signal?.throwIfAborted();
    const page = await input.collection.query({ ...sessionPullRequestBindingSelection(input), limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      ...(cursor === undefined ? {} : { cursor }) }, { signal: input.signal });
    for (const row of page.rows) {
      if (!isChannelStateJsonRecord(row.value)) {
        throw new PluginError({ code: 'channels_binding_update_row_invalid', message: 'The retained binding selector returned an invalid row.' });
      }
      if (input.connectionId !== undefined && (row.value['record-kind'] !== CHANNEL_STATE_RECORD_KIND.binding || row.value['pr-binding'] !== true)) continue;
      if (row.value['record-kind'] === CHANNEL_STATE_RECORD_KIND.pullRequestRelation && input.includeAccountRelations) {
        const relation = readAccountSessionPullRequestRelation({ rowId: row.rowId, value: row.value });
        if ((input.sessionId === undefined || input.sessionId === relation.sessionId)
          && (input.sessionIds === undefined || input.sessionIds.has(relation.sessionId))) {
          accountRelations.push({ row: { rowId: row.rowId, revision: row.revision, value: row.value }, relation });
        }
        continue;
      }
      if (row.value['record-kind'] !== CHANNEL_STATE_RECORD_KIND.binding || row.value['pr-binding'] !== true) throw new PluginError({ code: 'channels_binding_update_row_invalid', message: 'The retained binding selector returned an invalid row.' });
      rows.push({ rowId: row.rowId, revision: row.revision, value: row.value });
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  input.signal?.throwIfAborted();
  const bindings = rows.flatMap(row => {
    const { binding } = readConversationBindingUpdateRow({ row, bindingId: row.rowId });
    const sessionId = binding.target.kind === 'session' ? binding.target.sessionId
      : binding.target.kind === 'automation' ? binding.target.scopedTrigger?.sessionId : undefined;
    const pullRequest = binding.target.kind === 'session' ? binding.target.pullRequestLink
      : binding.target.kind === 'automation' ? binding.target.scopedTrigger?.pullRequest : undefined;
    return sessionId !== undefined && pullRequest !== undefined && binding.deletionState === 'none'
      && (input.sessionId === undefined || input.sessionId === sessionId)
      && (input.sessionIds === undefined || input.sessionIds.has(sessionId))
      && (input.connectionId === undefined || input.connectionId === binding.connectionId) ? [{ row, binding }] : [];
  });
  return { bindings, accountRelations };
}
