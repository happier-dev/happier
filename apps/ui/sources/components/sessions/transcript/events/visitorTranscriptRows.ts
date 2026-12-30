import { classifyVisitorTranscriptEvent, type AgentEvent } from '@happier-dev/session-core/raw';
export { isOwnerOnlyEvent } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';

import { isRuntimeIssueMessageMeta } from './runtimeIssueMessage';

export const isOwnerWaitEvent = (event: AgentEvent): boolean => classifyVisitorTranscriptEvent(event) === 'waiting';

/** A pool that has no account left: its row says why, which no other line does. */
export function isExhaustedPoolRetryEvent(event: AgentEvent): boolean {
    return isUsageLimitRetryEvent(event) && Boolean(event.groupId) && event.reason === 'no_eligible_member';
}

/** The notice that a used-up limit is tried again later. */
export function isUsageLimitRetryEvent(event: AgentEvent): event is Extract<AgentEvent, { type: 'connected-service-runtime-auth-recovery' }> {
    return event.type === 'connected-service-runtime-auth-recovery' && event.status === 'retry_scheduled'
        && event.diagnostic?.diagnostics?.runtimeFailureKind === 'usage_limit';
}

/**
 * The rows a visitor's frame draws. The owner's rows are left out, except the newest wait while nothing but the
 * visitor's own messages came after it: it then says that nobody can answer. A failed answer already says so itself.
 */
export function filterVisitorTranscriptMessageIds(
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
): readonly string[] {
    const visibility = (message: Message | undefined) => message?.kind === 'agent-event'
        ? classifyVisitorTranscriptEvent(message.event, message.localId) : 'visible';
    let standingWaitId: string | null = null;
    let settled = false;
    for (let index = messageIdsOldestFirst.length - 1; index >= 0; index -= 1) {
        const id = messageIdsOldestFirst[index]!;
        const message = messagesById[id];
        if (!message || message.kind === 'user-text') continue;
        const state = visibility(message);
        if (state !== 'visible') {
            if (standingWaitId !== null || settled) continue;
            if (state === 'waiting') standingWaitId = id;
            else if (state === 'settled') settled = true;
            continue;
        }
        if (message.kind === 'agent-text' && isRuntimeIssueMessageMeta(message.meta)) standingWaitId = null;
        break;
    }
    return messageIdsOldestFirst.filter(id => id === standingWaitId || visibility(messagesById[id]) === 'visible');
}
