import * as React from 'react';
import type { TodoClaimAttemptBindingV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { subscribeSessionAccessChange } from '@/components/sessions/access/subscribeSessionAccessChange';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';

import { readVisibleTaskWorker, TASK_WORKER_RESPONSIBILITY_MISMATCH } from './visibleTaskWorker';

/** `unread`: the Session couldn't be read just now. Of a Task given to a person, only that person is told so: it may still be shared. */
export type TaskWorker = { kind: 'reading' } | { kind: 'open' | 'locked' | 'unread'; session: SessionAddress } | { kind: 'closed' };

const READING = { kind: 'reading' } as const;
const CLOSED = { kind: 'closed' } as const;

export function useTaskWorker(input: Readonly<{
    scope: ServerAccountScope | null;
    claim?: TodoClaimAttemptBindingV1;
    /** The person the Task was given to. */
    responsibleAccountId?: string;
}>): TaskWorker {
    const { serverId, accountId } = input.scope ?? {};
    const { sessionId, runId } = input.claim ?? {};
    const { responsibleAccountId } = input;
    const active = useLayoutPresentationActive();
    const target = React.useMemo(() => active && serverId && accountId && sessionId
        ? { scope: { serverId, accountId }, claim: { sessionId, runId }, responsibleAccountId }
        : null, [accountId, active, responsibleAccountId, runId, serverId, sessionId]);
    const [settled, setSettled] = React.useState<{ target: typeof target; worker: TaskWorker }>();

    React.useEffect(() => {
        if (!target) return;
        let pending: AbortController | undefined;
        const read = async () => {
            pending?.abort();
            const request = new AbortController();
            pending = request;
            const observed = await readVisibleTaskWorker({ ...target, signal: request.signal });
            if (request.signal.aborted) return;
            const { scope, claim } = target;
            const worker: TaskWorker = observed.kind === 'open' || observed.kind === 'locked'
                ? { kind: observed.kind, session: observed.session }
                : observed.kind === 'unavailable' && (target.responsibleAccountId === undefined ? observed.retryable === true
                    : scope.accountId === target.responsibleAccountId && observed.reason !== TASK_WORKER_RESPONSIBILITY_MISMATCH)
                    ? { kind: 'unread', session: { serverId: scope.serverId, sessionId: claim.sessionId } } : CLOSED;
            setSettled(previous => previous?.target === target
                ? retainIfEqual(previous, { target, worker })
                : { target, worker });
        };
        const unsubscribe = subscribeSessionAccessChange(target.scope.serverId, target.claim.sessionId, () => { void read(); });
        void read();
        return () => { unsubscribe(); pending?.abort(); };
    }, [target]);

    if (!target) return CLOSED;
    return settled?.target === target ? settled.worker : READING;
}
