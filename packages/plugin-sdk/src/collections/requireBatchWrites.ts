import type { PluginCollectionBatchResult } from '../collections.js';
import { PluginError } from '../errors.js';

/** Require a committed batch to acknowledge each expected write in submission order. */
export function requirePluginCollectionBatchWrites(
    result: PluginCollectionBatchResult<never>,
    expected: readonly Readonly<{ rowId: string; deleted: boolean }>[],
): void {
    if (result.status === 'conflict') {
        throw new PluginError({ code: 'plugin_collection_conflict' });
    }
    if (result.results.length !== expected.length || expected.some(({ rowId, deleted }, index) => {
        const applied = result.results[index];
        return applied?.rowId !== rowId || applied.deleted !== deleted;
    })) {
        throw new PluginError({ code: 'plugin_collection_protocol_invalid' });
    }
}
