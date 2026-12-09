import { getActionSpec } from '@happier-dev/protocol/actions';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createHappierActionToolNameIndex as createBindingIndex } from '@happier-dev/protocol/actions/happierActionToolResult';

/**
 * Existing authenticated host consumers project bindings from the complete catalog.
 * Resolve specs lazily on first lookup so importing transcript reference modules never
 * eagerly materializes Protocol's lazy ActionSpec proxies on cold boot.
 */
export function createHappierActionToolNameIndex<T extends string>(ids: readonly T[]): ReadonlyMap<string, T> {
    let resolved: ReadonlyMap<string, T> | null = null;
    const ensure = (): ReadonlyMap<string, T> => {
        if (resolved === null) {
            resolved = createBindingIndex(
                ids.map(actionId => ({ actionId, name: getActionSpec(actionId as ActionId).bindings?.mcpToolName })),
            );
        }
        return resolved;
    };
    return {
        get size() { return ensure().size; },
        get: (key: string) => ensure().get(key),
        has: (key: string) => ensure().has(key),
        forEach: (callbackfn, thisArg) => ensure().forEach(callbackfn, thisArg),
        entries: () => ensure().entries(),
        keys: () => ensure().keys(),
        values: () => ensure().values(),
        [Symbol.iterator]: () => ensure()[Symbol.iterator](),
    };
}

export { readHappierActionCallId, readHappierActionCallInput } from '@happier-dev/protocol/actions/happierActionCall';

export {
    isRecord,
    readHappierActionId,
    readHappierActionToolPayload,
    readHappierActionExecuteActionId,
    readHappierActionToolResultCandidates,
} from '@happier-dev/protocol/actions/happierActionToolResult';
