import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import type { ConversationBindingV1, ConversationPollInputV1 } from '@happier-dev/channels-protocol/v1';

import { asChannelStateRow as readStateRow, isChannelStateJsonRecord as isJsonRecord, ownChannelStateValue as own,
  readConversationBindingUpdateRow, type ChannelStateRow as StateRow } from './accountLocalBindingPolicy.js';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_INDEX_ID, CHANNEL_STATE_RECORD_KIND } from './collections.js';
import { requireChannelsAccountStorage } from './requiredAccountStorage.js';
import { readSessionPullRequestWatchPolicy } from './sessionPullRequestWatchPolicy.js';

export type ChannelBindingRecord = Readonly<{
  id: string;
  'record-kind': typeof CHANNEL_STATE_RECORD_KIND.binding;
  'connection-id': string;
  'binding-id': string;
  payload: ConversationBindingV1;
}>;

export function asBinding(row: StateRow | undefined): Readonly<{ row: StateRow; value: ChannelBindingRecord }> | undefined {
  if (row === undefined) return undefined;
  if (own(row.value, CHANNEL_STATE_FIELD.recordKind) !== CHANNEL_STATE_RECORD_KIND.binding) return undefined;
  const { binding } = readConversationBindingUpdateRow({
    row,
    bindingId: row.rowId,
  });
  return {
    row,
    value: {
      id: row.rowId,
      'record-kind': CHANNEL_STATE_RECORD_KIND.binding,
      'connection-id': binding.connectionId,
      'binding-id': row.rowId,
      payload: binding,
    },
  };
}

export async function readBindingsForConnection(input: Readonly<{
  context: PluginInvocationContext;
  connectionId: string;
}>): Promise<readonly Readonly<{ row: StateRow; value: ChannelBindingRecord }>[]> {
  const collection = requireChannelsAccountStorage(input.context).collection(CHANNEL_STATE_COLLECTION);
  const bindings: Array<Readonly<{ row: StateRow; value: ChannelBindingRecord }>> = [];
  let cursor: string | undefined;
  do {
    const page = await collection.query({
      index: CHANNEL_STATE_INDEX_ID.byConnectionKindV1,
      prefix: [input.connectionId, CHANNEL_STATE_RECORD_KIND.binding],
      order: 'asc',
      limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
      ...(cursor === undefined ? {} : { cursor }),
    }, { signal: input.context.signal });
    for (const candidate of page.rows) {
      const row = readStateRow(candidate);
      if (row === undefined) continue;
      const binding = asBinding(row);
      if (binding !== undefined && binding.value['connection-id'] === input.connectionId) {
        bindings.push(binding);
      }
    }
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return bindings;
}

/** Current endpoint/birth context needs only the already-admitted bindings. */
export function projectInboundObservationBindings(input: Readonly<{
  bindingRows: Awaited<ReturnType<typeof readBindingsForConnection>>;
}>): NonNullable<ConversationPollInputV1['bindings']> {
  const bindings = input.bindingRows.flatMap(({ row, value: binding }) => {
    if (binding.payload.deletionState !== 'none') return [];
    const target = binding.payload.target;
    const scoped = binding.payload.enabled && target.kind === 'automation' ? target.scopedTrigger : undefined;
    const linked = target.kind === 'session' ? target.pullRequestLink !== undefined
      : target.kind === 'automation' && target.scopedTrigger !== undefined;
    const thread = binding.payload.endpoint.kind === 'thread' && target.kind !== 'threadRouter';
    const directSession = binding.payload.enabled && target.kind === 'session'
      && binding.payload.endpoint.kind === 'direct' && binding.payload.endpoint.audience === 'direct';
    const payload = own(row.value, 'payload');
    const birthMessageId = isJsonRecord(payload) ? own(payload, 'inboundBirthMessageId') : undefined;
    return scoped === undefined && !linked && !thread && !directSession ? [] : [{ endpoint: binding.payload.endpoint,
      ...(thread && typeof birthMessageId === 'string' ? { excludedMessageIds: [birthMessageId] } : {}),
      ...(binding.payload.enabled && target.kind === 'session' && target.pullRequestLink !== undefined
        && readSessionPullRequestWatchPolicy(binding.payload).mode !== 'off' ? { pullRequestUpdates: true as const } : {}),
      ...(scoped === undefined ? {} : { scopedTriggerKind: scoped.triggerKind }) }];
  });
  // A birth message preserves its initial full-history presentation; later
  // messages use the currently retained thread context.
  return bindings;
}
