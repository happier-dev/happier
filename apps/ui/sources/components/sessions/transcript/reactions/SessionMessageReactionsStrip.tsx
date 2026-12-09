import * as React from 'react';

import { serverFetch } from '@/sync/http/client';
import { getStorage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import {
    mutateSessionMessageReaction,
    useSessionMessageReactions,
} from '@/sync/api/session/sessionMessageReactions';

import { MessageReactions, type MessageReactionChange } from './MessageReactions';

/**
 * Mounted on committed Session transcript rows: subscribes narrowly to this exact message's reactions
 * and renders nothing when empty so sibling rows pay zero layout or render overhead.
 */
export function SessionMessageReactionsStrip(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    messageId: string;
}>): React.ReactElement | null {
    const reactions = useSessionMessageReactions(props.sessionId, props.messageId);
    const { sessionId, serverId, messageId } = props;
    const mutate = React.useCallback(async (change: MessageReactionChange) => {
        const state = getStorage().getState();
        const actorId = state.profileScope?.accountId ?? '';
        if (!actorId) return { kind: 'failed', errorCode: 'session_content_unavailable' };
        const session = state.sessions[sessionId];
        const encryptionMode = session?.encryptionMode === 'plain' ? 'plain' : 'e2ee';
        const encryption = encryptionMode === 'e2ee' ? sync.encryption.getSessionEncryption(sessionId) : null;
        return mutateSessionMessageReaction({
            sessionId,
            messageId,
            actorId,
            encryptionMode,
            encryption,
            request: (path, init) => serverFetch(path, init, { serverId: serverId ?? undefined }),
            change,
        });
    }, [messageId, serverId, sessionId]);
    if (reactions.length === 0) return null;
    const viewerAccountId = getStorage().getState().profileScope?.accountId ?? '';
    return (
        <MessageReactions
            testID={`session-message-reactions:${messageId}`}
            messageId={messageId}
            reactions={reactions}
            viewerAccountId={viewerAccountId}
            mutate={mutate}
        />
    );
}
