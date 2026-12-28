import * as React from 'react';
import { isBundledAgentId, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { useCurrentProjectedAgentCapabilities } from '@/agents/hooks/useCurrentProjectedAgentCapabilities';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import type { Message } from "@happier-dev/session-core/messages";
import { readPublishedRollbackModes, resolveTranscriptRollbackActions } from '@/sync/domains/sessionRollback/rollbackUiSupport';
import { hasNativeWorkspaceRewindScope } from '@/sync/domains/sessionRollback/rewindScopeChoices';
import { deriveTurnChangeSetsFromMessages } from '@/sync/domains/session/changes/derivation/deriveTurnChangeSetsFromMessages';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import type { ChatListProps } from '@/components/sessions/transcript/chatListTypes';
import type { ForkAwareMessageMetadata } from '@/components/sessions/transcript/forkContext/buildForkAwareMessageDescriptors';
import { buildRollbackActionsInputSignature } from '@/components/sessions/transcript/items/rollbackActionsSignature';

type TurnChangeToolMessage = Extract<Message, { kind: 'tool-call' }>;

const EMPTY_TURN_CHANGE_TOOL_MESSAGES: readonly TurnChangeToolMessage[] = Object.freeze([]);

function listTurnChangeToolMessages(params: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
}>): readonly TurnChangeToolMessage[] {
    let messages: TurnChangeToolMessage[] | null = null;
    for (let index = 0; index < params.messageIdsOldestFirst.length; index += 1) {
        const message = params.messagesById[params.messageIdsOldestFirst[index]!];
        if (message?.kind !== 'tool-call') continue;
        if (message.tool?.name !== 'Diff' && message.tool?.name !== 'Patch') continue;
        if (messages === null) messages = [message];
        else messages.push(message);
    }
    return messages ?? EMPTY_TURN_CHANGE_TOOL_MESSAGES;
}

function areSameMessages(
    previous: readonly TurnChangeToolMessage[],
    next: readonly TurnChangeToolMessage[],
): boolean {
    return previous === next || (previous.length === next.length && previous.every((message, index) => message === next[index]));
}

export function useTranscriptRootRollbackActions(params: Readonly<{
    messageIdsOldestFirst: readonly string[];
    forkMessageMetadataById: Readonly<Record<string, ForkAwareMessageMetadata>> | null;
    messagesById: Readonly<Record<string, Message>>;
    session: ChatListProps['session'];
    sessionMetadataSignature: string;
}>) {
    const {
        forkMessageMetadataById,
        messagesById,
        session,
        sessionMetadataSignature,
    } = params;
    // A fork also lists its ancestors' messages. A rewind acts on this Session, so only its own messages offer one.
    const ownIdsRef = React.useRef<readonly string[] | undefined>(undefined);
    const messageIdsOldestFirst = React.useMemo(() => ownIdsRef.current = forkMessageMetadataById
        ? retainShallow(ownIdsRef.current, params.messageIdsOldestFirst.filter(id => !forkMessageMetadataById[id]?.isReadOnlyContext))
        : params.messageIdsOldestFirst, [params.messageIdsOldestFirst, forkMessageMetadataById]);
    const ownerMetadata = React.useMemo(
        () => readSessionOwnerMetadataView(session),
        [session],
    );
    const declaredAgentId = resolveAgentIdFromSessionMetadata(ownerMetadata);
    const externalAgentId = declaredAgentId !== null && !isBundledAgentId(declaredAgentId)
        ? declaredAgentId
        : null;
    const sessionServerId = usePreferredServerIdForSession({
        serverId: session.serverId ?? null,
        sessionId: session.id,
    });
    const currentAgentCapabilities = useCurrentProjectedAgentCapabilities({
        agentId: externalAgentId,
        machineId: ownerMetadata?.machineId ?? null,
        serverId: sessionServerId,
        enabled: externalAgentId !== null,
    });
    const rollbackActionsInputSignature = React.useMemo(() => buildRollbackActionsInputSignature({
        messageIdsOldestFirst,
        messagesById,
    }), [messageIdsOldestFirst, messagesById]);
    const rollbackModes = React.useMemo(() => readPublishedRollbackModes(session), [session.access, sessionMetadataSignature]);
    const usesNativeWorkspaceRewind = hasNativeWorkspaceRewindScope(rollbackModes);
    const turnChangeSetsCacheRef = React.useRef<Readonly<{
        sourceMessages: readonly TurnChangeToolMessage[];
        sessionTurns?: typeof session.sessionTurns;
        turnChangeSets: ReturnType<typeof deriveTurnChangeSetsFromMessages>;
    }>>({ sourceMessages: [], turnChangeSets: [] });
    const turnChangeToolMessages = React.useMemo(
        () => usesNativeWorkspaceRewind
            ? EMPTY_TURN_CHANGE_TOOL_MESSAGES
            : listTurnChangeToolMessages({ messageIdsOldestFirst, messagesById }),
        [usesNativeWorkspaceRewind, messageIdsOldestFirst, messagesById],
    );
    const sessionTurns = turnChangeToolMessages.length === 0 ? undefined : session.sessionTurns;
    if (turnChangeSetsCacheRef.current.sessionTurns !== sessionTurns
        || !areSameMessages(turnChangeSetsCacheRef.current.sourceMessages, turnChangeToolMessages)) {
        turnChangeSetsCacheRef.current = {
            sourceMessages: turnChangeToolMessages,
            sessionTurns,
            turnChangeSets: turnChangeToolMessages.length === 0
                ? []
                : deriveTurnChangeSetsFromMessages(turnChangeToolMessages, null, sessionTurns),
        };
    }
    const turnChangeSets = turnChangeSetsCacheRef.current.turnChangeSets;
    const rollbackActionsByMessageId = React.useMemo(
        () => resolveTranscriptRollbackActions({
            session,
            messageIdsOldestFirst,
            messagesById,
            turnChangeSets,
            rollbackModes,
            currentAgentCapabilities,
        }),
        [
            session.access,
            session.active,
            session.rollbackEligibleTurnStarts,
            sessionMetadataSignature,
            rollbackActionsInputSignature,
            turnChangeSets,
            rollbackModes,
            currentAgentCapabilities,
        ],
    );

    return {
        rollbackActionsByMessageId,
    };
}
