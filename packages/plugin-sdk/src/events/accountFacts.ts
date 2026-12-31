export { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1 } from '@happier-dev/protocol/mcp/servers/catalogIdentityV1';
import { ACCOUNT_JSON_KV_PREFIXES, classifyAccountJsonKvKey } from '@happier-dev/protocol/account/accountJsonKv';
export { buildTaskResourceChangeEntityIdV1, readTaskBlockerAddressV1, readTaskResourceChangeEntityIdV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

export {
    TASK_LIFECYCLE_EVENTS_V1, TASK_RETURNED_EVENT_REF_V1, TaskLifecycleEventPayloadV1Schema,
    TaskLifecycleFactsV1Schema, TaskSubjectIdentityV1Schema, type TaskLifecycleEventPayloadV1,
} from '@happier-dev/protocol/tasks/entryRefV1';

export function readTaskIdFromAccountKvKeyV1(key: string): string | null {
    if (key === 'todo.index' || classifyAccountJsonKvKey(key) !== 'todo') return null;
    return key.slice(ACCOUNT_JSON_KV_PREFIXES.todo.length);
}
