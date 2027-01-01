import { computeCanonicalDomainSeparatedDigest, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineAccountCollection, type PluginAccountCollectionValue, type PluginCollectionPutMutation } from '@happier-dev/plugin-sdk/collections';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { TRIAGE_EVENT_CHECKPOINT_SOURCE_INDEX_V1 } from '@happier-dev/triage-sources/runtime';

export const TASK_EVENT_CHECKPOINTS = defineAccountCollection({
  id: 'task-event-checkpoints', schemaVersion: 1,
  schema: defineProtocolObject({
    id: defineProtocolString(), sourceInstanceId: defineProtocolString(), occurrenceId: defineProtocolString(),
  }, { policy: 'closed' }),
  rowIdField: 'id', serverReadable: ['sourceInstanceId', 'id'], identityFields: [],
  indexes: [{ id: TRIAGE_EVENT_CHECKPOINT_SOURCE_INDEX_V1, fields: [
    { field: 'sourceInstanceId', direction: 'asc' }, { field: 'id', direction: 'asc' },
  ] }],
});

export type TaskEventCheckpointPut = PluginCollectionPutMutation<PluginAccountCollectionValue<typeof TASK_EVENT_CHECKPOINTS>>;

export const taskEventCheckpointRowId = (sourceInstanceId: string, taskId: string): string =>
  computeCanonicalDomainSeparatedDigest('happier.triage.task-event-checkpoint.v1', [sourceInstanceId, taskId]);

export function taskEventCheckpointCollection(context: PluginInvocationContext) {
  const storage = context.services.storage.account;
  if (!storage) throw new PluginError({ code: 'triage_task_checkpoint_unavailable' });
  return storage.collection(TASK_EVENT_CHECKPOINTS);
}
