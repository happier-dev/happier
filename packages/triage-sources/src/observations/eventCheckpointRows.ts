import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import {
  PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1,
  type PluginAccountCollection,
  type PluginCollectionPutMutation,
  type PluginCollectionRow,
} from '@happier-dev/plugin-sdk/collections';

export const TRIAGE_EVENT_CHECKPOINT_SOURCE_INDEX_V1 = 'by-source';
type CheckpointValue = Readonly<Record<string, JsonValue>>;
type Collection<T extends CheckpointValue> = PluginAccountCollection<T, readonly [{
  id: typeof TRIAGE_EVENT_CHECKPOINT_SOURCE_INDEX_V1;
  fields: [{ field: 'sourceInstanceId'; direction: 'asc' }, { field: 'id'; direction: 'asc' }];
}]>;

/** Select only this scan's demanded identities, never a retained inventory. */
export async function readTriageEventCheckpointsV1<T extends CheckpointValue>(collection: Collection<T>, sourceInstanceId: string,
  rowIds: readonly string[], signal: AbortSignal): Promise<Map<string, PluginCollectionRow<T>>> {
  const rows = new Map<string, PluginCollectionRow<T>>();
  if (rowIds.length === 0) return rows;
  signal.throwIfAborted();
  // Each exact prefix selects at most one row. Fit each chunk to one protocol
  // page and issue disjoint chunk queries concurrently rather than serially.
  const chunks: Array<readonly string[]> = [];
  for (let offset = 0; offset < rowIds.length; offset += PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) {
    chunks.push(rowIds.slice(offset, offset + PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1));
  }
  const chunkResults = await Promise.all(chunks.map(async chunk => {
    const prefixes = chunk.map(id => [sourceInstanceId, id]);
    const collected: PluginCollectionRow<T>[] = [];
    let cursor: string | undefined;
    do {
      signal.throwIfAborted();
      const page = await collection.query({ index: TRIAGE_EVENT_CHECKPOINT_SOURCE_INDEX_V1, prefixes, order: 'asc',
        limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, ...(cursor === undefined ? {} : { cursor }) }, { signal });
      signal.throwIfAborted();
      for (const row of page.rows) collected.push(row);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return collected;
  }));
  for (const collected of chunkResults) {
    for (const row of collected) rows.set(row.rowId, row);
  }
  return rows;
}

/** Use the existing Collection owner's row/encoded-byte budgets for each atomic set. */
export async function writeTriageEventCheckpointsV1<T extends CheckpointValue>(collection: Collection<T>, operations: readonly PluginCollectionPutMutation<T>[],
  signal: AbortSignal, source: 'issue' | 'task'): Promise<Map<string, number>> {
  const revisions = new Map<string, number>();
  if (operations.length === 0) return revisions;
  const [limits, measurement] = await Promise.all([
    collection.limits({ signal }),
    collection.measureBatch(operations, { signal }),
  ]);
  let offset = 0;
  while (offset < operations.length) {
    let end = offset;
    let bytes = measurement.overheadEncodedBytes;
    while (end < operations.length && end - offset < limits.maxBatchRows
      && bytes + measurement.operationEncodedBytes[end]! <= limits.maxBatchBytes) {
      bytes += measurement.operationEncodedBytes[end]!;
      end++;
    }
    if (end === offset) throw new PluginError({ code: `triage_${source}_checkpoint_unavailable`,
      message: 'The event checkpoint exceeds the Account Collection deployment limits.' });
    signal.throwIfAborted();
    const result = await collection.batch(operations.slice(offset, end), { signal });
    signal.throwIfAborted();
    if (result.status === 'conflict') throw new PluginError({ code: `triage_${source}_checkpoint_conflict`,
      message: 'The event checkpoints changed during this scan.' });
    for (const row of result.results) revisions.set(row.rowId, row.revision);
    offset = end;
  }
  return revisions;
}
