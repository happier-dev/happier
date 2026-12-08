import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { readSessionComposerPresentationTargetAtAddress, requestRegisteredSessionComposerFocus } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { useSessionModelPickerEntry } from '@/components/sessions/presentation/useSessionModelPickerEntry';
import { useSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { alertComposerError } from '@/components/sessions/composer/alertComposerFailure';
import { presentSessionRuntimeIssue } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { t } from '@/text';

/** An accepted turn is history. Recovery creates a new input through the transcript's normal submit owner. */
export function TurnFailureRecovery(props: Readonly<{ issue: SessionRuntimeIssueV1; address: SessionAddress | null }>) {
    const source = useSessionTranscriptSource();
    const interaction = source.useInteraction();
    const turns = source.useSessionTurns?.();
    const messages = source.useMessagesById({ textUpdates: false });
    const picker = useSessionModelPickerEntry(props.address);
    // A later queued input can already be in history. Only the failed turn's own anchors select its input.
    const input = React.useMemo(() => {
        const turn = turns?.find(candidate => candidate.status === 'failed'
            && candidate.lastRuntimeIssue?.occurredAt === props.issue.occurredAt
            && candidate.lastRuntimeIssue.code === props.issue.code);
        const seq = turn?.transcriptAnchors?.startUserMessageSeq ?? turn?.transcriptAnchors?.userMessageSeqs?.[0];
        return seq === undefined ? null : Object.values(messages).find(message => message.kind === 'user-text' && message.seq === seq) ?? null;
    }, [turns, messages, props.issue]);
    if (!interaction.canSendMessages || !input || input.kind !== 'user-text' || !props.address) return null;
    const text = input.text;
    const address = props.address;
    const mountedComposer = readSessionComposerPresentationTargetAtAddress(address);
    if (!mountedComposer) return null;
    const chooseModel = presentSessionRuntimeIssue(props.issue).recoveryAction === 'choose_model';
    const newestFailedTurn = turns?.reduce<(NonNullable<typeof turns>)[number] | null>((latest, turn) => {
        if (turn.status !== 'failed') return latest;
        return !latest || (turn.lastRuntimeIssue?.occurredAt ?? turn.updatedAt) >= (latest.lastRuntimeIssue?.occurredAt ?? latest.updatedAt)
            ? turn : latest;
    }, null);
    const newest = newestFailedTurn?.lastRuntimeIssue?.occurredAt === props.issue.occurredAt
        && newestFailedTurn.lastRuntimeIssue.code === props.issue.code;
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
