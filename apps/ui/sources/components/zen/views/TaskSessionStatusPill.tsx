import * as React from 'react';
import { shallow } from 'zustand/shallow';
import { hasTodoEarlierWorkV1, readTodoClaimedSessionIdV1, readTodoLeadSessionIdV1, selectTodoStatusSessionsV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { StatusPill } from '@/components/ui/status/StatusPill';
import { WORK_STATUS_PILL_VARIANT } from '@/components/work/status/resolveWorkStatusTone';
import { sessionWorkStatusFactsFromStatus } from '@/components/work/status/sessionWorkStatusFacts';
import { useServerCredentialAccountScopes } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useSessionListRenderableWithServerScope, useStoragePathsSelector } from '@/sync/domains/state/storage';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { projectTaskSessionLinks, type TaskSessionLink } from '@/sync/domains/todos/taskSessionLink';
import { useSessionStatus } from '@/utils/sessions/sessionUtils';
import { resolveTaskSessionStatus } from '@/components/zen/model/taskSessionStatus';

function SessionStatusPill({ session }: Readonly<{ session: SessionListRenderableSession }>) {
    // The input is already Home-qualified; never join it to an ambient same-id transcript.
    const awareness = useSessionStatus(session, { subscribeToSession: false, subscribeToTranscript: false });
    const status = resolveTaskSessionStatus({ session, facts: sessionWorkStatusFactsFromStatus(session, awareness) });
    return status ? <StatusPill
        testID="zen-task-session-status"
        label={status.presentation.word}
        variant={WORK_STATUS_PILL_VARIANT[status.presentation.tone]}
        hideDot
        labelVariant="phrase"
        labelNumberOfLines={1}
        style={{ maxWidth: 160, flexShrink: 1 }}
    /> : null;
}

type TaskSessionAddress = Pick<TaskSessionLink, 'serverId' | 'accountId' | 'sessionId'>;

export function TaskSessionStatusPill({ link }: Readonly<{ link: TaskSessionAddress }>) {
    const bindings = useServerCredentialAccountScopes([link.serverId]);
    const binding = bindings.get(link.serverId);
    const session = useSessionListRenderableWithServerScope(link.serverId, link.sessionId);
    return session && binding?.isCurrent() && areServerAccountScopesEqual(binding.scope, link)
        ? <SessionStatusPill session={session} />
        : null;
}

/** A Task row reads only its own status inputs and the scope that qualifies its Sessions. */
export function TaskStatusPill({ taskId }: Readonly<{ taskId: string }>) {
    const { claimed, hasEarlierWork, savedJobLeadSessionId, linkedSessions, scope } = useStoragePathsSelector(
        [['state', 'todoState', 'todos', taskId], ['state', 'profileScope']],
        state => {
            const todo = state.todoState?.todos[taskId];
            return {
                claimed: readTodoClaimedSessionIdV1(todo),
                hasEarlierWork: todo !== undefined && hasTodoEarlierWorkV1(todo),
                savedJobLeadSessionId: todo?.group === true && todo.planOrigin !== undefined
                    ? readTodoLeadSessionIdV1(todo) ?? undefined : undefined,
                linkedSessions: todo?.linkedSessions,
                scope: state.profileScope,
            };
        },
        shallow,
    );
    const link = React.useMemo(() => selectTodoStatusSessionsV1<TaskSessionAddress>(
        claimed === undefined ? undefined : scope ? { ...scope, sessionId: claimed } : null,
        () => projectTaskSessionLinks({ linkedSessions }, scope),
        hasEarlierWork,
        savedJobLeadSessionId === undefined ? undefined : scope ? { ...scope, sessionId: savedJobLeadSessionId } : null,
    )[0], [claimed, hasEarlierWork, savedJobLeadSessionId, linkedSessions, scope]);
    return link ? <TaskSessionStatusPill link={link} /> : null;
}
