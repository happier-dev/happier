import { buildAgentTargetKeyV2 } from '@happier-dev/plugin-sdk/agents';
import { SessionStatusActionResultV1Schema } from '@happier-dev/plugin-sdk/sessions';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import {
    normalizeTriageSourceSessionLinksCoverageV1,
    TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1,
    TriageReadSourceSessionLinksResultV1Schema,
    type TriageEntryRefV1,
} from '@happier-dev/triage-protocol/v1';

import { readInternalTaskList } from '../internalTasks/source.js';
import { readTriageInvestigationAgentV1 } from './agentTarget.js';
import { resolveTriageFailedCheckSession, type TriageFailedCheckFixTarget } from './failedCheckFix.js';

/** `unread`: who made the change couldn't be read, which is not the same as nobody (`null`). */
export type TriageFailedCheckTargetRead = TriageFailedCheckFixTarget
    | Readonly<{ unread: true }>
    | Readonly<{ refusal: 'session_input_archived' | 'session_input_unauthorized' }>
    | null;

export async function readTriageFailedCheckTarget(
    host: Pick<PluginUiHostApi, 'executeAction'>,
    input: Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: string; pullRequestUrl?: string; serverId?: string }>,
    signal: AbortSignal,
): Promise<TriageFailedCheckTargetRead> {
    signal.throwIfAborted();
    const taskAttemptSessionIds: string[] = [];
    if (input.pullRequestUrl !== undefined) {
        const inventory = await readInternalTaskList({
            signal, services: { actions: { execute: (action, value, options) => host.executeAction(action, value, options) } },
        });
        signal.throwIfAborted();
        if (inventory === null) return { unread: true };
        for (const task of inventory.todos) {
            if (task.handoff?.prRef.url === input.pullRequestUrl) taskAttemptSessionIds.push(task.handoff.attempt.sessionId);
        }
    }

    let linkedSessionIds: string[] | null = null;
    if (taskAttemptSessionIds.length === 0) {
        const result = await host.executeAction(TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1,
            { v: 1, entryRef: input.entryRef, sourceInstanceId: input.sourceInstanceId }, { signal });
        signal.throwIfAborted();
        const relations = normalizeTriageSourceSessionLinksCoverageV1(TriageReadSourceSessionLinksResultV1Schema.parse(result));
        if (relations.kind === 'complete' && relations.nextCursor === undefined) {
            linkedSessionIds = relations.links.map(link => link.sessionId);
        }
    }

    const sessionId = resolveTriageFailedCheckSession({ taskAttemptSessionIds, linkedSessionIds });
    if (sessionId === null) return null;
    const response = await host.executeAction('session.status.get', { sessionId, readiness: true, operation: 'conversation' },
        { signal, ...(input.serverId === undefined ? {} : { sessionAddress: { serverId: input.serverId, sessionId } }) });
    signal.throwIfAborted();
    const status = SessionStatusActionResultV1Schema.safeParse(response);
    if (!status.success || !('session' in status.data) || status.data.session.id !== sessionId) return null;
    const { session, awareness, readiness, agentTarget, modelSelection } = status.data;
    const access = readiness?.invocation ?? session.effectiveAccess;
    // A refused target carries no Session identity or Agent name into the chooser.
    if (session.archivedAt != null || awareness?.lifecycle === 'archived') return { refusal: 'session_input_archived' };
    if (access?.capabilities.submitAgentInput === false) return { refusal: 'session_input_unauthorized' };
    if (readiness?.status === 'unavailable') return null;

    const targetKey = agentTarget ? buildAgentTargetKeyV2(agentTarget) : modelSelection?.ref.agentTargetKey;
    const agent = targetKey === undefined ? undefined : await readTriageInvestigationAgentV1(host, targetKey, { signal });
    signal.throwIfAborted();
    const label = agent?.selected?.label;
    const agentId = agent?.candidates.find(candidate => candidate.targetKey === targetKey)?.agentId;
    return { sessionId, working: awareness?.runtime === 'working',
        ...(label !== undefined && label !== targetKey ? { agentLabel: label } : {}),
        ...(agentId === undefined ? {} : { agentId }) };
}
