import { listActionSpecMcpToolBindings } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_IDS, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
    readHappierActionExecuteActionId,
    readHappierActionId,
} from '@happier-dev/protocol/actions/happierActionToolResult';

let cachedKnownActionIds: ReadonlySet<string> | null = null;
function isKnownActionId(id: string): id is ActionId {
    if (cachedKnownActionIds === null) {
        cachedKnownActionIds = new Set<string>(ACTION_IDS);
    }
    return cachedKnownActionIds.has(id);
}

let cachedAllActionToolNames: ReadonlyMap<string, ActionId> | null = null;
function readAllActionToolNames(): ReadonlyMap<string, ActionId> {
    if (cachedAllActionToolNames === null) {
        cachedAllActionToolNames = new Map<string, ActionId>(listActionSpecMcpToolBindings());
    }
    return cachedAllActionToolNames;
}

/**
 * Existing authenticated host consumers project bindings from the complete catalog.
 * Read the pre-generated static MCP binding table lazily on first lookup so transcript
 * grouping and reference checks never materialize Protocol's lazy ActionSpec proxies or
 * Zod schemas just to recognize or reject an MCP tool name.
 */
export function createHappierActionToolNameIndex<T extends string>(ids: readonly T[]): ReadonlyMap<string, T> {
    let resolved: ReadonlyMap<string, T> | null = null;
    const ensure = (): ReadonlyMap<string, T> => {
        if (resolved === null) {
            const idSet = new Set<string>(ids);
            const map = new Map<string, T>();
            for (const [name, actionId] of listActionSpecMcpToolBindings()) {
                if (idSet.has(actionId)) {
                    map.set(name, actionId as unknown as T);
                }
            }
            resolved = map;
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

/**
 * The Happier Action a first-party tool call runs: the `action_execute` operand, else
 * the Action's own binding from Protocol's static MCP tool binding table (0 ActionSpec
 * materializations).
 */
export function readHappierActionCallId(toolName: string, input: unknown): ActionId | null {
    const executed = readHappierActionExecuteActionId(toolName, input, isKnownActionId);
    if (executed) return executed;
    return readHappierActionId(toolName, readAllActionToolNames());
}

export { readHappierActionCallInput } from '@happier-dev/protocol/actions/happierActionCall';

export {
    isRecord,
    readHappierActionId,
    readHappierActionToolPayload,
    readHappierActionExecuteActionId,
    readHappierActionToolResultCandidates,
} from '@happier-dev/protocol/actions/happierActionToolResult';
