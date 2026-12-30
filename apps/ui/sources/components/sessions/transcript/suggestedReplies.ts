import * as React from 'react';

import type { Message } from '@happier-dev/session-core/messages';
import { isFollowedByUserTextMessage } from '@/sync/domains/messages/latestUserTextMessage';
import { getStorage, useSessionLatestUserTextMessageId, useSetting } from '@/sync/domains/state/storage';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';

/** Undefined inherits ordinary Session behavior; null renders options as read-only text. */
export const SuggestedReplySubmitContext = React.createContext<((text: string) => void) | null | undefined>(undefined);

/**
 * Cheap gate for rows that can carry suggested-reply buttons. Over-matching is harmless: it only
 * subscribes a row or splits a height key that the real options parse would not use.
 */
export function mayHaveSuggestedReplies(message: Message): boolean {
    return message.kind === 'agent-text' && message.text.includes('<option>');
}

/**
 * Row-height resolver for "these suggested replies were answered and are hidden". Its identity
 * changes only when the setting or the session's latest user message changes, so ordinary streaming
 * does not churn every row's height signature.
 */
export function useSuggestedRepliesAnsweredResolver(sessionId: string): (message: Message) => boolean {
    const hideAfterReply = useSetting('transcriptHideSuggestedRepliesAfterReply') !== false;
    const latestUserTextMessageId = useSessionLatestUserTextMessageId(sessionId, hideAfterReply);
    return React.useCallback((message: Message) => {
        if (latestUserTextMessageId === null || !mayHaveSuggestedReplies(message)) return false;
        const latest = getStorage().getState().sessionMessages[normalizeSessionId(sessionId)]?.messagesById[latestUserTextMessageId] ?? null;
        return isFollowedByUserTextMessage(message, latest);
    }, [latestUserTextMessageId, sessionId]);
}
