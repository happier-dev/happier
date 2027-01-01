import * as React from 'react';
import { matchTodoFormerWorkerSessionsV1, readTodoLeadSessionIdV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { digestTodoWorkerSessionIdV1 } from '@happier-dev/protocol/todos/todoWorkerSessionDigestV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createUiTaskResourceClient } from '@/sync/domains/todos/taskResourceTransport';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type TaskRef = TaskResourceAddressV1 & { scope: ServerAccountScope };
const NONE: readonly string[] = [];

/** The stored Task is the only place that says which Sessions worked on it before; what the Tasks page gets leaves that out. */
async function readPreviousWorkers({ scope, ownerAccountId, taskId }: TaskRef, signal: AbortSignal): Promise<readonly string[]> {
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const { todo } = await createUiTaskResourceClient({
            ...scope, credentials: account.credentials, request: account.request, signal, requireCurrent: () => account.assertCurrent(),
            resolveEncryption: async () => (await account.resolveAccountEncryption(signal)).encryption,
        }).read({ ownerAccountId, taskId });
        const lead = todo.group ? readTodoLeadSessionIdV1(todo) : null;
        if (lead === null || !todo.formerWorkers) return todo.formerWorkers ?? NONE;
        const current = digestTodoWorkerSessionIdV1(lead);
        return todo.formerWorkers.filter(digest => digest !== current);
    } finally { account.dispose(); }
}

/**
 * The viewer's linked Sessions that worked on the Task before. Read once per opened page, and only while a Session is
 * linked that isn't the one working now. Empty until read, and after a failed read.
 */
export function useFormerTaskSessions({ taskRef, linkedSessionIds = NONE, claimSessionId }: Readonly<{
    taskRef: TaskRef; linkedSessionIds?: readonly string[]; claimSessionId?: string;
}>): readonly string[] {
    const { scope: { serverId, accountId }, ownerAccountId, taskId } = taskRef;
    const target = React.useMemo(() => ({ scope: { serverId, accountId }, ownerAccountId, taskId }), [accountId, ownerAccountId, serverId, taskId]);
    const [read, setRead] = React.useState<{ target: TaskRef; workers: readonly string[] }>();
    const others = linkedSessionIds.filter(id => id !== claimSessionId);
    const wanted = others.length > 0;
    const known = read?.target === target;
    React.useEffect(() => {
        if (!wanted || known) return;
        const request = new AbortController();
        void readPreviousWorkers(target, request.signal).catch(() => NONE).then(workers => {
            if (!request.signal.aborted) setRead({ target, workers });
        });
        return () => request.abort();
    }, [known, target, wanted]);
    if (!known) return NONE;
    const former = new Set(matchTodoFormerWorkerSessionsV1({ formerWorkers: [...read.workers] }, others));
    return others.filter(id => former.has(id));
}
