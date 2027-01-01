import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import { executeBulkSessionChanges, type BulkChangeTarget } from '@/components/sessions/authoring/bulk/executeBulkSessionChanges';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { executeSelectedWorkStop } from './selectedWorkStop';
import type { WorkItem } from './workProjection';

const execute = createFrontDoorActionExecute();

export function readFolderWorkRecipients(items: readonly WorkItem[], selectedKeys: ReadonlySet<string>, serverId: string) {
    return items.flatMap(item => item.open.kind === 'session' && item.folderSession?.canSend && selectedKeys.has(item.key)
        ? [{ sessionId: item.open.sessionId, serverId, title: item.title }]
        : []);
}

export function sendFolderWorkMessage(
    binding: ServerAccountScopeLifetime,
    targets: readonly BulkChangeTarget[],
    message: string,
) {
    if (!binding.isCurrent() || targets.length === 0 || !message.trim()) return null;
    const { serverId, accountId } = binding.scope;
    return executeBulkSessionChanges({
        plan: {
            stages: [{ actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: { message, localId: randomUUID() }, targets }],
            skippedTargets: [], unsupportedFields: [],
        },
        executeConfirmed: execute.confirmed,
        context: { surface: 'ui', serverId, expectedAccountId: accountId },
    });
}

export function stopFolderWorkSession(binding: ServerAccountScopeLifetime, item: WorkItem) {
    if (!binding.isCurrent() || item.open.kind !== 'session' || !item.folderSession?.canStop) return null;
    const { serverId, accountId } = binding.scope;
    return executeSelectedWorkStop({
        targets: [{ kind: 'session', key: item.key, sessionId: item.open.sessionId, serverId, expectedAccountId: accountId }],
    });
}
