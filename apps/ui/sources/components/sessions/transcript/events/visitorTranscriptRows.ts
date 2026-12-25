import type { AgentEvent } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';
import { readSessionStopTranscriptRecordV1 } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { readMultiProviderPoolSwitchV1, readSessionTransitionDivider } from '@happier-dev/protocol/sessions/agentTransitionDivider';
import { SESSION_FOLLOW_WAKE_EVENT_MESSAGE } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { readSessionMessageInvocationV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageInvocationV1';

import { isRuntimeIssueMessageMeta } from './runtimeIssueMessage';

/** Rows about the owner's accounts, limits and tools: only the owner can act on them. */
const OWNER_EVENT_TYPES: ReadonlySet<AgentEvent['type']> = new Set<AgentEvent['type']>([
    'connected-service-account-switch', 'connected-service-account-switch-attempt', 'connected-service-account-switch-deferral',
    'connected-service-account-switch-deferral-completed', 'connected-service-account-switch-deferral-superseded',
    'connected-service-runtime-auth-recovery', 'agent-quota-wait', 'agent-quota-recovered', 'limit-reached', 'agent-state-sharing-degraded',
    'terminal-composer-draft-blocked',
]);

/** A wait before one of these is over: the limit or sign-in is back, or another account took over. */
const SETTLES_WAIT: ReadonlySet<AgentEvent['type']> = new Set<AgentEvent['type']>([
    'agent-quota-recovered', 'connected-service-runtime-auth-recovery', 'connected-service-account-switch',
]);

/**
 * Whether an event row is the owner's alone, so that a visitor's frame doesn't draw it. The computer's own sentences
 * (a missing plugin, a terminal that didn't open, a link to billing) can name anything of the owner's; only the
 * records among them that the App words by itself stay.
 */
export function isOwnerOnlyEvent(event: AgentEvent, localId: string | null | undefined): boolean {
    // Without a value for every change the row falls back to the computer's sentence; a launch option can hold a folder.
    if (event.type === 'runtime-config-outcome') return !event.changes?.length
        || event.changes.some(change => change.key === 'launchOption' || (change.effective ?? change.requested ?? null) === null);
    if (event.type !== 'message') return OWNER_EVENT_TYPES.has(event.type);
    const row = { localId: localId ?? null, event };
    if (readSessionTransitionDivider(row)) return readMultiProviderPoolSwitchV1(row) !== null;
    return event.message !== SESSION_FOLLOW_WAKE_EVENT_MESSAGE
        && readSessionStopTranscriptRecordV1(event) === null && readSessionMessageInvocationV1(event) === null;
}

/** The chat stands still until the owner's limit, sign-in or terminal is free again. */
export function isOwnerWaitEvent(event: AgentEvent): boolean {
    return event.type === 'agent-quota-wait' || event.type === 'limit-reached'
        || (event.type === 'terminal-composer-draft-blocked' && event.reason === 'idle_draft_guard')
        || (event.type === 'connected-service-runtime-auth-recovery' && event.status !== 'recovered');
}

/**
 * The rows a visitor's frame draws. The owner's rows are left out, except the newest wait while nothing but the
 * visitor's own messages came after it: it then says that nobody can answer. A failed answer already says so itself.
 */
export function filterVisitorTranscriptMessageIds(
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
): readonly string[] {
    const isOwnerOnly = (message: Message | undefined) => message?.kind === 'agent-event' && isOwnerOnlyEvent(message.event, message.localId);
    let standingWaitId: string | null = null;
    let settled = false;
    for (let index = messageIdsOldestFirst.length - 1; index >= 0; index -= 1) {
        const id = messageIdsOldestFirst[index]!;
        const message = messagesById[id];
        // The visitor's own messages and the accounting record that is never drawn end no wait.
        if (!message || message.kind === 'user-text' || (message.kind === 'agent-event' && message.event.type === 'mcp-binding-usage')) continue;
        if (message.kind === 'agent-event' && isOwnerOnly(message)) {
            if (standingWaitId !== null || settled) continue;
            if (isOwnerWaitEvent(message.event)) standingWaitId = id;
            else if (SETTLES_WAIT.has(message.event.type)) settled = true;
            continue;
        }
        if (message.kind === 'agent-text' && isRuntimeIssueMessageMeta(message.meta)) standingWaitId = null;
        break;
    }
    return messageIdsOldestFirst.filter(id => id === standingWaitId || !isOwnerOnly(messagesById[id]));
}
