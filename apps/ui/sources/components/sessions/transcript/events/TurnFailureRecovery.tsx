import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { buildUsageLimitIssueFingerprint, readUsageLimitIssueFailureIdentity } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { readSessionComposerPresentationTargetAtAddress, requestRegisteredSessionComposerFocus, subscribeSessionComposerPresentationTargets } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useSessionModelPickerEntry } from '@/components/sessions/presentation/useSessionModelPickerEntry';
import { useSessionMessageViewerScope } from '@/components/sessions/transcript/useSessionMessageViewerScope';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { alertComposerActionResultFailure, alertComposerError } from '@/components/sessions/composer/alertComposerFailure';
import { executePendingRecovery } from '@/components/sessions/pending/executePendingRecovery';
import { isAgentsAtOnceLimitIssue, isUsageLimitedRuntimeIssue, presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionPendingMessages, useSessionSelector } from '@/sync/store/hooks';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isTemporaryThrottleIssue } from '@/components/sessions/usageLimitRecovery/sessionUsageLimitRecoveryPresentation';
import { VisibleUsageLimitFailureContext } from '@/components/sessions/usageLimitRecovery/VisibleUsageLimitFailureContext';

/** An accepted turn is history. Recovery creates a new input through the transcript's normal submit owner. */
export function TurnFailureRecovery({ issue, address, currentTurnAction, offerResend = true }: Readonly<{
    issue: SessionRuntimeIssueV1;
    address: SessionAddress | null;
    currentTurnAction?: React.ReactNode;
    offerResend?: boolean;
}>) {
    const visibleUsageLimitFailure = React.useContext(VisibleUsageLimitFailureContext);
    const recoveryIsOnCard = visibleUsageLimitFailure !== null
        && (isUsageLimitedRuntimeIssue(issue) || isTemporaryThrottleIssue(issue))
        && readUsageLimitIssueFailureIdentity(buildUsageLimitIssueFingerprint(issue)) === visibleUsageLimitFailure;
    const turns = useSessionTranscriptSource().useSessionTurns?.();
    const failed = turns?.find(candidate => candidate.status === 'failed'
        && candidate.lastRuntimeIssue?.occurredAt === issue.occurredAt
        && candidate.lastRuntimeIssue.code === issue.code);
    if (!failed || !address || recoveryIsOnCard) return null;
    // A later turn went on from here, including when a limit reset by itself.
    const newest = !turns?.some(turn => turn.startedAt > failed.startedAt);
    return <>
        {newest ? currentTurnAction : null}
        {offerResend ? <TurnFailureRecoveryActions issue={issue} address={address} failed={failed} newest={newest} /> : null}
    </>;
}

function TurnFailureRecoveryActions({ issue, address, failed, newest }: Readonly<{
    issue: SessionRuntimeIssueV1;
    address: SessionAddress;
    failed: SessionTurnV1;
    newest: boolean;
}>) {
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const messages = source.useMessagesById({ textUpdates: false });
    const picker = useSessionModelPickerEntry(address);
    // The Home took no turn for these words, so they still wait as the message its refusal blocked.
    const agentsLimit = isAgentsAtOnceLimitIssue(issue);
    const scope = useSessionMessageViewerScope(address.sessionId, address.serverId);
    const pending = useSessionPendingMessages(agentsLimit ? address.sessionId : '', undefined, scope).messages;
    const waiting = agentsLimit ? pending.find(message => message.pendingRecovery?.canSendAsNew === true
        && isAgentsAtOnceLimitIssue(message.pendingDeliveryRuntimeIssue)) : undefined;
    // The refusal counts the owner's agents, which only the owner sees and stops.
    const guest = useSessionSelector(address.sessionId, address.serverId, session => session?.owner !== undefined);
    // A later queued input can already be in history. Only the failed turn's own anchors select its input.
    const seq = failed.transcriptAnchors?.startUserMessageSeq ?? failed.transcriptAnchors?.userMessageSeqs?.[0];
    const input = React.useMemo(() => seq === undefined ? null
        : Object.values(messages).find(message => message.kind === 'user-text' && message.seq === seq) ?? null, [seq, messages]);
    const readComposerAvailability = React.useCallback(() => {
        const composer = readSessionComposerPresentationTargetAtAddress(address, { presentedOnly: true });
        return composer ? (composer.submitDraft ? 'submit' : 'edit') : 'unavailable';
    }, [address]);
    const composerAvailability = React.useSyncExternalStore(subscribeSessionComposerPresentationTargets,
        readComposerAvailability, readComposerAvailability);
    if (!interaction.canSendMessages) return null;
    if (waiting) return !newest || guest ? null : <View style={styles.actions}>
        <RoundButton testID="transcript-turn-failure-stop-another" size="small" display="default" title={t('planLimit.stopAgent')} action={async () => {
            const { showAgentsLimitSheet } = await import('@/components/plans/limits/AgentsLimitSheet');
            showAgentsLimitSheet({ address, text: waiting.displayText ?? waiting.text, onPlaceFreed: () => {
                fireAndForget(executePendingRecovery({ executor: createDefaultActionExecutor(), sessionId: address.sessionId, scope,
                    actionId: 'session.pending.sendAsNew', message: waiting }).catch(alertComposerError), { tag: 'TurnFailureRecovery.placeFreed' });
            } });
        }} />
    </View>;
    if (!input || input.kind !== 'user-text') return null;
    const text = input.text;
    if (composerAvailability === 'unavailable') return null;
    const chooseModel = presentSessionRuntimeIssue(issue).recoveryAction === 'choose_model';
    const retry = async () => {
        const composer = readSessionComposerPresentationTargetAtAddress(address, { presentedOnly: true });
        if (!composer?.submitDraft) {
            alertComposerActionResultFailure({ ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' });
            return;
        }
        try {
            // Same composer Send, including its current model and ordinary submitSessionUserMessage admission.
            await composer.submitDraft({ inputTextOverride: text, preserveDraft: true });
        } catch (error) { alertComposerError(error); }
    };
    const edit = () => {
        const composer = readSessionComposerPresentationTargetAtAddress(address, { presentedOnly: true });
        if (!composer) return;
        const snapshot = composer.readSnapshot?.();
        if (!snapshot) return;
        composer.replace(snapshot.text ? `${snapshot.text}\n${text}` : text, snapshot.revision);
        requestRegisteredSessionComposerFocus(address);
    };
    return <View style={styles.actions}>
        {newest && chooseModel && picker.offered ? <RoundButton testID="transcript-turn-failure-change-model" size="small" display="default"
            title={t('session.providerBinding.chooseModelAction')} onPress={picker.open} /> : null}
        {newest && composerAvailability === 'submit' ? <RoundButton testID="transcript-turn-failure-retry" size="small" display={chooseModel ? 'secondary' : 'default'}
            title={t('session.startFailure.sendAgain')} action={retry} /> : null}
        <View><TextLinkButton testID="transcript-turn-failure-edit" size={newest ? 'row' : 'meta'}
            label={t('session.startFailure.editAndResend')} onPress={edit} /></View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, alignItems: 'center' },
}));
