import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/plugin-sdk';
import {
  defineAccountCollection,
  type PluginAccountCollectionForDefinition, type PluginCollectionPutMutation,
} from '@happier-dev/plugin-sdk/collections';
import {
  defineProtocolLiteral, defineProtocolNumber, defineProtocolObject,
  defineProtocolString, defineProtocolUnion,
} from '@happier-dev/plugin-sdk/protocol';

import {
  TRIAGE_EVENT_CHECKPOINT_SOURCE_INDEX_V1,
  readTriageEventCheckpointsV1,
  writeTriageEventCheckpointsV1,
} from './eventCheckpointRows.js';

const checkpointFields = {
  v: defineProtocolLiteral(1), signature: defineProtocolString(),
  ordinal: defineProtocolNumber({ integer: true, minimum: 0 }),
  state: defineProtocolUnion([defineProtocolLiteral('active'), defineProtocolLiteral('resolved')]),
};
const pendingSchema = defineProtocolObject({
  signature: checkpointFields.signature, ordinal: checkpointFields.ordinal, state: checkpointFields.state,
  occurredAt: defineProtocolNumber({ integer: true, minimum: 0 }),
  phase: defineProtocolUnion([defineProtocolLiteral('open'), defineProtocolLiteral('updated'), defineProtocolLiteral('resolved')]),
}, { policy: 'closed' });

// Pending is durable first-observation custody, never the effective cursor.
const recordSchema = defineProtocolUnion([
  defineProtocolObject({ ...checkpointFields, pending: pendingSchema.optional() }, { policy: 'closed' }),
  defineProtocolObject({ v: defineProtocolLiteral(1), pending: pendingSchema }, { policy: 'closed' }),
]);
export type IssueCheckpointRecord = ReturnType<typeof recordSchema.parse>;
export type IssueCheckpoint = Omit<Extract<IssueCheckpointRecord, { signature: string }>, 'pending'>;

/** Declared by each source plugin; only opaque identities are server-readable. */
export const TRIAGE_ISSUE_CHECKPOINT_COLLECTION_V1 = defineAccountCollection({
  id: 'issue-observer-checkpoints', schemaVersion: 1,
  schema: defineProtocolObject({
    id: defineProtocolString(), sourceInstanceId: defineProtocolString(), checkpoint: recordSchema,
  }, { policy: 'closed' }),
  rowIdField: 'id', serverReadable: ['sourceInstanceId', 'id'], identityFields: [],
  indexes: [{ id: TRIAGE_EVENT_CHECKPOINT_SOURCE_INDEX_V1, fields: [
    { field: 'sourceInstanceId', direction: 'asc' }, { field: 'id', direction: 'asc' },
  ] }],
});
type Collection = PluginAccountCollectionForDefinition<typeof TRIAGE_ISSUE_CHECKPOINT_COLLECTION_V1>;
export type IssueCheckpointPut = PluginCollectionPutMutation<NonNullable<Awaited<ReturnType<Collection['get']>>>['value']>;

export function issueCheckpointRowId(sourceInstanceId: string, issueFingerprint: string): string {
  return computeCanonicalDomainSeparatedDigest('happier.triage.issue-checkpoint.v1', [sourceInstanceId, issueFingerprint]);
}

export const readIssueCheckpoints = readTriageEventCheckpointsV1;
export const writeIssueCheckpoints = (collection: Collection, operations: readonly IssueCheckpointPut[], signal: AbortSignal) =>
  writeTriageEventCheckpointsV1(collection, operations, signal, 'issue');
