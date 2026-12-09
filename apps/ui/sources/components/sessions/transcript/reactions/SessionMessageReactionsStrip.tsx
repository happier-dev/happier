import * as React from 'react';
import type { View } from 'react-native';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import { SESSION_QUICK_REACTIONS } from '@/components/expressions/quickReactions';
import { serverFetch } from '@/sync/http/client';
import { getStorage } from '@/sync/domains/state/storageStore';
import { sync } from '@/sync/sync';
import {
    mutateSessionMessageReaction,
    useSessionMessageReactions,
} from '@/sync/api/session/sessionMessageReactions';

import {
    MessageReactionPills,
    useMessageReactionToggle,
    type MessageReactionChange,
} from './MessageReactions';
import {
    MessageQuickReactionPopover,
    MessageReactionPickerPopover,
} from './MessageReactionPopovers';

/**
 * Mounted on committed Session transcript rows: subscribes narrowly to this exact message's reactions
 * and renders nothing when empty and popovers are closed so sibling rows pay zero layout or render overhead.
 */
export function SessionMessageReactionsStrip(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    messageId: string;
    quote?: string;
    quickReactOpen?: boolean;
    onCloseQuickReact?: () => void;
    reactPickerOpen?: boolean;
    onOpenReactPicker?: () => void;
    onCloseReactPicker?: () => void;
    reactionAnchorRef?: React.RefObject<View | null>;
}>): React.ReactElement | null {
    const reactions = useSessionMessageReactions(props.sessionId, props.messageId);
    const {
        sessionId,
        serverId,
        messageId,
        quote,
        quickReactOpen = false,
        onCloseQuickReact,
        reactPickerOpen = false,
        onOpenReactPicker,
        onCloseReactPicker,
        reactionAnchorRef,
    } = props;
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
            ...(quote ? { quote } : {}),
        });
    }, [messageId, quote, serverId, sessionId]);
    const viewerAccountId = getStorage().getState().profileScope?.accountId ?? '';
    const { pills, toggle, busy } = useMessageReactionToggle({
        messageId,
        reactions,
        viewerAccountId,
        mutate,
    });
    const pickReaction = React.useCallback((reaction: MessageReactionV1) => {
        void toggle(reaction);
    }, [toggle]);
    const showQuickPopover = quickReactOpen && reactionAnchorRef !== undefined && onCloseQuickReact !== undefined;
    const showPickerPopover = reactPickerOpen && reactionAnchorRef !== undefined && onCloseReactPicker !== undefined;
    if (pills.length === 0 && !showQuickPopover && !showPickerPopover) return null;
    return (
        <>
            {pills.length > 0 ? (
                <MessageReactionPills
                    testID={`session-message-reactions:${messageId}`}
                    pills={pills}
                    disabled={busy}
                    onToggle={toggle}
                />
            ) : null}
            {showQuickPopover ? (
                <MessageQuickReactionPopover
                    testID={`session-message-quick-react:${messageId}`}
                    open
                    anchorRef={reactionAnchorRef}
                    quickReactions={SESSION_QUICK_REACTIONS}
                    onClose={onCloseQuickReact}
                    onPick={pickReaction}
                    onMore={onOpenReactPicker}
                />
            ) : null}
            {showPickerPopover ? (
                <MessageReactionPickerPopover
                    testID={`session-message-react-picker:${messageId}`}
                    open
                    anchorRef={reactionAnchorRef}
                    onClose={onCloseReactPicker}
                    onPick={pickReaction}
                />
            ) : null}
        </>
    );
}
