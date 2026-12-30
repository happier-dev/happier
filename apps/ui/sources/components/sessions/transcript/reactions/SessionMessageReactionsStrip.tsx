import * as React from 'react';
import { View } from 'react-native';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import { StatusPill } from '@/components/ui/status/StatusPill';
import { t } from '@/text';
import { SESSION_QUICK_REACTIONS } from '@/components/expressions/quickReactions';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import { resolveAccountActorPresentation } from '@/sync/domains/account/accountActorPresentation';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    useServerCredentialAccountScopeBinding,
    type ServerCredentialAccountScopeBinding,
} from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useSessionMessageReactions } from '@/sync/api/session/sessionMessageReactions';

import {
    MessageReactionPills,
    useMessageReactionToggle,
    useResolvedReactionAssetUris,
    type ReactionAssetUriResolver,
    type MessageReactionChange,
} from './MessageReactions';
import {
    MessageQuickReactionPopover,
    MessageReactionPickerPopover,
    MessageReactorListPopover,
    type MessageReactorPresentation,
} from './MessageReactionPopovers';
import type { MessageReactionPillModel } from './messageReactionSummary';
import { resolveMessageReactorPresentation } from './messageReactorPresentation';

import type { SessionReactionTargetPositionV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { executeSessionMessageReactionAction } from './executeSessionMessageReactionAction';

/**
 * Mounted on committed Session transcript rows: subscribes narrowly to this exact message's reactions
 * and renders nothing when empty and popovers are closed so sibling rows pay zero layout or render overhead.
 */
export function SessionMessageReactionsStrip(props: Readonly<{
    sessionId: string;
    viewerScope: ServerAccountScope | null;
    messageId: string;
    quote?: string;
    targetPosition?: SessionReactionTargetPositionV1;
    readOnly?: boolean;
    quickReactOpen?: boolean;
    onCloseQuickReact?: () => void;
    reactPickerOpen?: boolean;
    onOpenReactPicker?: () => void;
    onCloseReactPicker?: () => void;
    reactionAnchorRef?: React.RefObject<View | null>;
    onReactorsActionChange?: (action: Readonly<{ open: () => void }> | null) => void;
}>): React.ReactElement | null {
    const { reactions, availability } = useSessionMessageReactions(props.viewerScope, props.sessionId, props.messageId);
    const {
        sessionId,
        messageId,
        quote,
        targetPosition,
        readOnly = false,
        quickReactOpen = false,
        onCloseQuickReact,
        reactPickerOpen = false,
        onOpenReactPicker,
        onCloseReactPicker,
        reactionAnchorRef,
        onReactorsActionChange,
    } = props;
    const [replacementToken, setReplacementToken] = React.useState<string | null>(null);
    const showQuickPopover = quickReactOpen && reactionAnchorRef !== undefined && onCloseQuickReact !== undefined;
    const showPickerPopover = reactPickerOpen && reactionAnchorRef !== undefined && onCloseReactPicker !== undefined;
    const homeServerId = props.viewerScope?.serverId ?? null;
    // Only a row showing reactions or a picker binds its Home's credential; empty rows stay inert.
    const { binding } = useServerCredentialAccountScopeBinding(
        reactions.length > 0 || showQuickPopover || showPickerPopover ? homeServerId : null);
    // The viewer is the Account this device holds on the Session's Home: its pills are the ones it can remove.
    const viewerAccountId = props.viewerScope?.accountId ?? '';
    const pickerLifetime = binding && areServerAccountScopesEqual(binding.scope, props.viewerScope) ? binding : null;
    // The actor, Session key and write all come from this Home's captured authority, never the focused Home.
    const mutate = React.useCallback(async (change: MessageReactionChange) => {
        if (!homeServerId || !viewerAccountId) return { kind: 'failed', errorCode: 'session_content_unavailable' };
        return executeSessionMessageReactionAction({ serverId: homeServerId, accountId: viewerAccountId,
            sessionId, messageId, change, quote, targetPosition });
    }, [homeServerId, messageId, quote, sessionId, targetPosition, viewerAccountId]);
    const { pills, toggle, replace, busy } = useMessageReactionToggle({
        messageId,
        reactions,
        viewerAccountId,
        mutate,
    });
    const resolveAssetUri = useResolvedReactionAssetUris(pills, pickerLifetime ?? undefined);
    const pickReaction = React.useCallback((reaction: MessageReactionV1) => {
        if (!readOnly) void toggle(reaction);
    }, [readOnly, toggle]);
    // Pills and the message menu open the same list. Its profile reads mount only while open.
    const [reactorsTab, setReactorsTab] = React.useState<Readonly<{ key: string | null }> | null>(null);
    const reactorsAnchorRef = React.useRef<View | null>(null);
    const openReactors = React.useCallback((key: string | null) => setReactorsTab({ key }), []);
    const reactorsLifetime = pills.length > 0 ? pickerLifetime : null;
    const canOpenReactors = reactorsLifetime !== null;
    React.useLayoutEffect(() => {
        if (!canOpenReactors || !onReactorsActionChange) return;
        onReactorsActionChange({ open: () => openReactors(null) });
        return () => onReactorsActionChange(null);
    }, [canOpenReactors, onReactorsActionChange, openReactors]);
    const closeReactors = React.useCallback(() => setReactorsTab(null), []);
    const openReplacementPicker = React.useCallback((token: string) => {
        setReactorsTab(null);
        setReplacementToken(token);
    }, []);
    const closeReplacementPicker = React.useCallback(() => setReplacementToken(null), []);
    const pickReplacement = React.useCallback((reaction: MessageReactionV1) => {
        if (!readOnly && replacementToken) void replace(replacementToken, reaction);
    }, [readOnly, replace, replacementToken]);
    const replacing = !readOnly && replacementToken !== null
        && pills.some((pill) => pill.viewerToken === replacementToken);
    const unavailable = availability === 'encrypted_content_unavailable';
    if (pills.length === 0 && !showQuickPopover && !showPickerPopover && !unavailable) return null;
    return (
        <>
            {pills.length > 0 ? (
                <View ref={reactorsAnchorRef} collapsable={false}>
                    <MessageReactionPills
                        testID={`session-message-reactions:${messageId}`}
                        pills={pills}
                        disabled={busy}
                        resolveAssetUri={resolveAssetUri}
                        onToggle={readOnly ? undefined : pickReaction}
                        onOpenReactors={openReactors}
                    />
                </View>
            ) : null}
            {unavailable ? <StatusPill variant="neutral" labelVariant="phrase" label={t('session.access.unavailable')} /> : null}
            {reactorsTab && reactorsLifetime ? (
                <SessionMessageReactorList
                    testID={`session-message-reactors:${messageId}`}
                    anchorRef={reactorsAnchorRef}
                    pills={pills}
                    initialKey={reactorsTab.key}
                    viewerAccountId={viewerAccountId}
                    binding={reactorsLifetime}
                    resolveAssetUri={resolveAssetUri}
                    onToggle={readOnly ? undefined : pickReaction}
                    onReplace={readOnly || busy ? undefined : openReplacementPicker}
                    onClose={closeReactors}
                />
            ) : null}
            {showQuickPopover ? (
                <MessageQuickReactionPopover
                    testID={`session-message-quick-react:${messageId}`}
                    open
                    anchorRef={reactionAnchorRef}
                    quickReactions={SESSION_QUICK_REACTIONS}
                    accountLifetime={pickerLifetime}
                    onClose={onCloseQuickReact}
                    onPick={pickReaction}
                    onMore={onOpenReactPicker}
                />
            ) : null}
            {replacing || showPickerPopover ? (
                <MessageReactionPickerPopover
                    testID={`session-message-${replacing ? 'replace' : 'react'}-picker:${messageId}`}
                    open
                    anchorRef={replacing ? reactorsAnchorRef : reactionAnchorRef!}
                    onClose={replacing ? closeReplacementPicker : onCloseReactPicker!}
                    onPick={replacing ? pickReplacement : pickReaction}
                    accountLifetime={pickerLifetime}
                />
            ) : null}
        </>
    );
}

/** The open reactor list: reads the reacting Accounts' profiles from the Session's Home and names them as bylines do. */
function SessionMessageReactorList(props: Readonly<{
    testID: string;
    anchorRef: React.RefObject<View | null>;
    pills: readonly MessageReactionPillModel[];
    initialKey: string | null;
    viewerAccountId: string;
    binding: ServerCredentialAccountScopeBinding;
    resolveAssetUri?: ReactionAssetUriResolver;
    onToggle?: (reaction: MessageReactionV1) => void;
    onReplace?: (token: string) => void;
    onClose: () => void;
}>): React.ReactElement {
    const { binding, pills, viewerAccountId } = props;
    const scope = binding.scope;
    const accountIds = React.useMemo(() => [...new Set(pills.flatMap((pill) => pill.actorIds))], [pills]);
    const profiles = useDiscussionParticipantProfiles({ scope, roster: null, accountIds, enabled: true, accountLifetime: binding });
    const resolveActor = React.useCallback((accountId: string): MessageReactorPresentation => {
        const actor = profiles.accounts.get(accountId);
        // A profile still loading has no relationship fact yet; it reads as a collaborator, never a former member.
        const known = actor && (actor.accessibility !== undefined || actor.profile !== null);
        return resolveMessageReactorPresentation({
            accountId,
            viewerScope: scope,
            actorLabel: known ? resolveAccountActorPresentation(actor, scope).name : null,
            actor,
        });
    }, [profiles.accounts, scope]);
    return (
        <MessageReactorListPopover
            testID={props.testID}
            open
            anchorRef={props.anchorRef}
            pills={pills}
            initialKey={props.initialKey}
            viewerAccountId={viewerAccountId}
            resolveActor={resolveActor}
            resolveAssetUri={props.resolveAssetUri}
            onToggle={props.onToggle}
            onReplace={props.onReplace}
            onClose={props.onClose}
        />
    );
}
