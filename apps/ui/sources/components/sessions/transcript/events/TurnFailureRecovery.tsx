import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildUsageLimitIssueFingerprint, readUsageLimitIssueFailureIdentity } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { readSessionComposerPresentationTargetAtAddress, requestRegisteredSessionComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useSessionModelPickerEntry } from '@/components/sessions/presentation/useSessionModelPickerEntry';
import { useSessionMessageViewerScope } from '@/components/sessions/transcript/useSessionMessageViewerScope';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { alertComposerError } from '@/components/sessions/composer/alertComposerFailure';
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
export function TurnFailureRecovery(props: Readonly<{ issue: SessionRuntimeIssueV1; address: SessionAddress | null }>) {
    const visibleUsageLimitFailure = React.useContext(VisibleUsageLimitFailureContext);
    const recoveryIsOnCard = visibleUsageLimitFailure !== null
        && (isUsageLimitedRuntimeIssue(props.issue) || isTemporaryThrottleIssue(props.issue))
        && readUsageLimitIssueFailureIdentity(buildUsageLimitIssueFingerprint(props.issue)) === visibleUsageLimitFailure;
    if (recoveryIsOnCard) return null;
    return <TurnFailureRecoveryActions {...props} />;
}

function TurnFailureRecoveryActions({ issue, address }: React.ComponentProps<typeof TurnFailureRecovery>) {
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const turns = source.useSessionTurns?.();
    const messages = source.useMessagesById({ textUpdates: false });
    const picker = useSessionModelPickerEntry(address);
    // The Home took no turn for these words, so they still wait as the message its refusal blocked.
    const agentsLimit = isAgentsAtOnceLimitIssue(issue);
    const pending = useSessionPendingMessages(agentsLimit ? address?.sessionId ?? '' : '').messages;
    const waiting = agentsLimit ? pending.find(message => message.pendingRecovery?.canSendAsNew === true
        && isAgentsAtOnceLimitIssue(message.pendingDeliveryRuntimeIssue)) : undefined;
    const scope = useSessionMessageViewerScope(address?.sessionId ?? '', address?.serverId);
    // The refusal counts the owner's agents, which only the owner sees and stops.
    const guest = useSessionSelector(address?.sessionId ?? '', address?.serverId, session => session?.owner !== undefined);
    // A later queued input can already be in history. Only the failed turn's own anchors select its input.
    const { failed, input } = React.useMemo(() => {
        const failed = turns?.find(candidate => candidate.status === 'failed'
            && candidate.lastRuntimeIssue?.occurredAt === issue.occurredAt
            && candidate.lastRuntimeIssue.code === issue.code);
        const seq = failed?.transcriptAnchors?.startUserMessageSeq ?? failed?.transcriptAnchors?.userMessageSeqs?.[0];
        return { failed, input: seq === undefined ? null : Object.values(messages).find(message => message.kind === 'user-text' && message.seq === seq) ?? null };
    }, [turns, messages, issue]);
    if (!interaction.canSendMessages || !failed || !address) return null;
    // The last word of the conversation: a later turn went on from here, also by itself after a limit's reset.
    const newest = !turns?.some(turn => turn.startedAt > failed.startedAt);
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
    const mountedComposer = readSessionComposerPresentationTargetAtAddress(address);
    if (!mountedComposer) return null;
    const chooseModel = presentSessionRuntimeIssue(issue).recoveryAction === 'choose_model';
    const retry = async () => {
        const composer = readSessionComposerPresentationTargetAtAddress(address);
        if (!composer?.submitDraft) return;
        try {
            // Same composer Send, including its current model and ordinary submitSessionUserMessage admission.
            await composer.submitDraft({ inputTextOverride: text, preserveDraft: true });
        } catch (error) { alertComposerError(error); }
    };
    const edit = () => {
        const composer = readSessionComposerPresentationTargetAtAddress(address);
        if (!composer) return;
        const snapshot = composer.readSnapshot?.();
        if (!snapshot) return;
        composer.replace(snapshot.text ? `${snapshot.text}\n${text}` : text, snapshot.revision);
        requestRegisteredSessionComposerFocus(address);
    };
    return <View style={styles.actions}>
        {newest && chooseModel && picker.offered ? <RoundButton testID="transcript-turn-failure-change-model" size="small" display="default"
            title={t('session.providerBinding.chooseModelAction')} onPress={picker.open} /> : null}
        {newest && mountedComposer.submitDraft ? <RoundButton testID="transcript-turn-failure-retry" size="small" display={chooseModel ? 'secondary' : 'default'}
            title={t('session.startFailure.sendAgain')} action={retry} /> : null}
        <View><TextLinkButton testID="transcript-turn-failure-edit" size={newest ? 'row' : 'meta'}
            label={t('session.startFailure.editAndResend')} onPress={edit} /></View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, alignItems: 'center' },
}));
