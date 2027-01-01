import * as React from 'react';
import { View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';

import { AgentInput } from '@/components/sessions/agentInput';
import type { AgentInputSendOptions } from '@/components/sessions/agentInput/agentInputSendOptions';
import { executePendingRecovery } from '@/components/sessions/pending/executePendingRecovery';
import { getPendingMessageVisualState } from '@/components/sessions/pending/pendingMessageVisualState';
import { RowStatusLine } from '@/components/ui/status/RowStatusLine';
import type { VoiceAttemptControlProjection } from '@/components/voice/attempt/useVoiceAttemptControl';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope, useStorage } from '@/sync/domains/state/storage';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useVoiceConversationRuntimeStore } from '@/voice/runtime/machine/voiceConversationRuntimeStore';
import { useVoiceSessionStore } from '@/voice/session/voiceSessionStore';
import { submitVoiceComposerText } from '@/voice/binding/submitVoiceComposerText';

const NO_SUGGESTION_KINDS = [] as const;
const noSuggestions = async () => [];
const pendingRecoveryExecutor = { execute: createFrontDoorActionExecute() };

/**
 * Typing to Voice from its card: the one composer (`AgentInput`) over the running conversation's own
 * typed turn. At rest the same Send first starts Voice with its microphone closed. The words stay in
 * the field until the conversation accepted them.
 */
export const VoiceGlanceComposer = React.memo(function VoiceGlanceComposer(props: Readonly<{
    voice: Pick<VoiceAttemptControlProjection, 'canStart' | 'canStop' | 'onStartMuted' | 'startRefusal'>;
    /** Send through the current call, including while its transport reconnects. */
    canSendToCall: boolean;
    testID: string;
}>): React.ReactElement | null {
    const { voice } = props;
    const accountScope = useActiveServerAccountScope();
    const draftKey = accountScope ? serverAccountScopeKeySuffix(accountScope) : undefined;
    const text = useVoiceSessionStore(state => draftKey ? state.composerDrafts[draftKey] ?? '' : '');
    const updateDraft = useVoiceSessionStore(state => state.updateComposerDraft);
    const setText = React.useCallback((next: React.SetStateAction<string>) => {
        if (draftKey) updateDraft(draftKey, typeof next === 'function' ? next : () => next);
    }, [draftKey, updateDraft]);
    const [sending, setSending] = React.useState(false);
    const [retrying, setRetrying] = React.useState(false);
    const [feedback, setFeedback] = React.useState<string | {
        target: SessionAddress;
        localId: string;
        account: ServerAccountScopeLifetime;
        wakeFailureMessage?: string;
    } | null>(null);
    const computerOffline = useVoiceConversationRuntimeStore(state => state.snapshot.error?.reason === 'machine_offline');
    const sendingRef = React.useRef(false);
    const pending = typeof feedback === 'object' ? feedback : null;
    const pendingSessionId = pending?.target.sessionId;
    const deliveryFeedback = useStorage(useShallow(state => {
        if (!pending || !pending.account.isCurrent()) return null;
        const row = state.sessionPending[pending.target.sessionId]?.messages.find(message =>
            message.localId === pending.localId
            && areServerAccountScopesEqual(message.pendingOutboxScope, pending.account.scope));
        if (row) {
            const visual = getPendingMessageVisualState(row, { session: state.sessions[pending.target.sessionId] });
            const reason = visual.deliveryBlockedPresentation;
            const refused = visual.kind === 'send_failed';
            if (reason || refused) {
                return { kind: 'refusal' as const, canRetry: refused,
                    text: reason ? reason.message ?? t(reason.labelKey) : t('session.pendingMessages.errors.sendFailed') };
            }
            if (!pending.wakeFailureMessage && visual.kind === 'send_unconfirmed' && visual.statusLabelKey) {
                return { kind: 'waiting' as const, canRetry: true, text: t(visual.statusLabelKey) };
            }
        }
        return pending.wakeFailureMessage ? { kind: 'refusal' as const, canRetry: false, text: pending.wakeFailureMessage } : null;
    }), pendingSessionId ? { sessionPending: [pendingSessionId], sessions: [pendingSessionId] } : {});
    const feedbackLine = typeof feedback !== 'string' ? deliveryFeedback : {
        kind: 'refusal' as const, canRetry: false, text: computerOffline ? t('settingsProviders.errors.machineOfflineTitle') : feedback,
    };

    React.useEffect(() => {
        if (props.canSendToCall) setFeedback(current => typeof current === 'string' ? null : current);
    }, [props.canSendToCall]);

    const submit = useEventCallback(async (words: string): Promise<boolean> => {
        const account = captureActiveServerAccountScopeLifetime();
        const startedAttempt = account && !props.canSendToCall ? await voice.onStartMuted?.() : null;
        if (account && (props.canSendToCall || startedAttempt) && account.isCurrent()) {
            const result = await submitVoiceComposerText({
                text: words, accountScope: account.scope, isCurrent: () => account.isCurrent(),
                ...(startedAttempt ? { expectedAttemptId: startedAttempt } : {}),
                onAcceptedLater: ({ pending }) => {
                    setText(current => current.trim() === words ? '' : current);
                    setFeedback(current => current === t('errors.scmOutcomeUnknown')
                        ? pending ? { ...pending, account } : null
                        : current);
                },
            });
            if (result.status === 'accepted') {
                if (result.pending) setFeedback({ ...result.pending, account });
                return true;
            }
            setFeedback(result.message ?? t('voicePresence.typedNotSent'));
        } else {
            setFeedback(voice.startRefusal?.reason ?? t('voicePresence.typedNotSent'));
        }
        return false;
    });
    // The waiting message itself goes out again, under its own ID, as Retry on the Session's page does.
    const retry = useEventCallback(async () => {
        if (!pending || retrying) return;
        setRetrying(true);
        try {
            await executePendingRecovery({ executor: pendingRecoveryExecutor, actionId: 'session.pending.retry',
                sessionId: pending.target.sessionId, scope: pending.account.scope,
                message: { id: pending.localId, localId: pending.localId } });
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('session.pendingMessages.errors.sendFailed'));
        } finally {
            setRetrying(false);
        }
    });
    const send = React.useCallback((options?: AgentInputSendOptions) => {
        const words = (options?.inputTextOverride ?? text).trim();
        if (!draftKey || !words || sendingRef.current) return;
        sendingRef.current = true;
        setSending(true);
        setFeedback(null);
        fireAndForget(submit(words).then((accepted) => {
            // Words typed while the turn was on its way stay.
            if (accepted) setText(current => current.trim() === words ? '' : current);
        }).catch((error: unknown) => {
            setFeedback(t('voicePresence.typedNotSent'));
            throw error;
        }).finally(() => {
            sendingRef.current = false;
            setSending(false);
        }), { tag: 'VoiceGlanceComposer.send' });
    }, [draftKey, submit, text, setText]);
    const changeText = React.useCallback((next: string) => {
        setFeedback(current => typeof current === 'string' ? null : current);
        setText(next);
    }, [setText]);

    if (!voice.canStop && !voice.canStart && !sending && !text) return null;
    return (
        <View testID={props.testID}>
            <AgentInput
                value={text}
                placeholder={t('voicePresence.typeToVoice')}
                inputAccessibilityLabel={t('voicePresence.typeToVoice')}
                submitAccessibilityLabel={t('common.send')}
                onChangeText={changeText}
                onSend={send}
                isSending={sending}
                isSendDisabled={!draftKey || (!props.canSendToCall && (!voice.canStart || !voice.onStartMuted))}
                autocompleteKinds={NO_SUGGESTION_KINDS}
                autocompleteSuggestions={noSuggestions}
                // Inside the card: on its content edges, with its rhythm around it and no floating coat of its own.
                panelPresentation="document"
                contentPaddingHorizontal={0}
                maxWidthCap={null}
                voiceAffordance="none"
                engineControls="none"
                messageHistory="none"
            />
            {feedbackLine && <View accessibilityLiveRegion="polite">
                <RowStatusLine
                    testID={`${props.testID}-${feedbackLine.kind === 'refusal' ? 'refusal' : 'delivery-status'}`}
                    tone={feedbackLine.kind === 'refusal' ? 'bad' : 'quiet'}
                    text={feedbackLine.text}
                    numberOfLines={0}
                    busy={feedbackLine.canRetry && retrying}
                    action={feedbackLine.canRetry ? {
                        label: t('session.pendingMessages.actions.retryDelivery'), onPress: retry, testID: `${props.testID}-retry`,
                    } : null}
                />
            </View>}
        </View>
    );
});
