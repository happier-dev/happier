import * as React from 'react';
import type { View } from 'react-native';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import { SESSION_QUICK_REACTIONS } from '@/components/expressions/quickReactions';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '@/sync/domains/state/storage';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import {
    reactToSessionMessageOnHome,
    useSessionMessageReactions,
} from '@/sync/api/session/sessionMessageReactions';
import { resolveTranscriptMessageServerId } from '../source/resolveTranscriptMessageServerId';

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
    const showQuickPopover = quickReactOpen && reactionAnchorRef !== undefined && onCloseQuickReact !== undefined;
    const showPickerPopover = reactPickerOpen && reactionAnchorRef !== undefined && onCloseReactPicker !== undefined;
    const homeServerId = resolveTranscriptMessageServerId(sessionId, serverId, getAppliedActiveServerSnapshot().serverId);
    // Only a row showing reactions or a picker binds its Home's credential; empty rows stay inert.
    const { binding } = useServerCredentialAccountScopeBinding(
        reactions.length > 0 || showQuickPopover || showPickerPopover ? homeServerId : null);
    // The viewer is the Account this device holds on the Session's Home: its pills are the ones it can remove.
    const viewerAccountId = (homeServerId
        ? selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), homeServerId)?.accountId
        : undefined) ?? binding?.scope.accountId ?? '';
    // The actor, Session key and write all come from this Home's captured authority, never the focused Home.
    const mutate = React.useCallback(async (change: MessageReactionChange) => {
        if (!homeServerId) return { kind: 'failed', errorCode: 'session_content_unavailable' };
        const loadedSession = selectHomeQualifiedSession(
            storage.getState(),
            sessionId,
            homeServerId,
            getAppliedActiveServerSnapshot().serverId,
        );
        const encryptionMode = loadedSession?.encryptionMode === 'plain' || loadedSession?.encryptionMode === 'e2ee'
            ? loadedSession.encryptionMode
            : undefined;
        return reactToSessionMessageOnHome({
            home: { serverId: homeServerId, ...(viewerAccountId ? { accountId: viewerAccountId } : {}) },
            sessionId,
            messageId,
            change,
            ...(encryptionMode ? { encryptionMode } : {}),
            ...(quote ? { quote } : {}),
        });
    }, [homeServerId, messageId, quote, sessionId, viewerAccountId]);
    const { pills, toggle, busy } = useMessageReactionToggle({
        messageId,
        reactions,
        viewerAccountId,
        mutate,
    });
    const pickReaction = React.useCallback((reaction: MessageReactionV1) => {
        void toggle(reaction);
    }, [toggle]);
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
