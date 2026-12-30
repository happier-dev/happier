import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentInput } from '@/components/sessions/agentInput';
import { useRepositoryComposerDocumentOwner } from '@/components/sessions/composer/useRepositoryComposerDocumentOwner';
import { sendNoteToLead } from '@/components/sessions/work/sendNoteToLead';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import type { MultiTextInputHandle } from '@/components/ui/forms/MultiTextInput';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';


export type ExperimentMessageFieldHandle = Readonly<{
    /** Puts the beginning of a message into the field, for the person to finish. */
    begin: (text: string) => void;
}>;

const NO_SUGGESTIONS = async () => [];

/** Says something to the Session an experiment came from. The words stay a draft of this experiment until they were accepted. */
export const ExperimentMessageField = React.forwardRef<ExperimentMessageFieldHandle, Readonly<{
    runId: string;
    sessionId: string;
    accountLifetime: ServerAccountScopeLifetime;
    placeholder: string;
}>>(function ExperimentMessageField(props, ref) {
    const { runId, sessionId, accountLifetime } = props;
    const { serverId, accountId } = accountLifetime.scope;
    const [instanceId] = React.useState(randomUUID);
    const owner = useRepositoryComposerDocumentOwner({
        scopeLifetime: accountLifetime,
        ref: React.useMemo(() => ({ kind: 'participantMessage' as const, sessionId, instanceId }), [instanceId, sessionId]),
        address: React.useMemo(() => ({ kind: 'run' as const, sessionId, runId }), [runId, sessionId]),
        capabilities: { text: true, references: false, attachments: false, submit: true },
        isCurrent: () => accountLifetime.isCurrent(),
    });
    const input = React.useRef<MultiTextInputHandle>(null);
    const [sending, setSending] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    const write = React.useCallback((text: string) => owner.replaceDocument({ ...owner.read().document, text }), [owner]);
    React.useImperativeHandle(ref, () => ({ begin: (text) => { write(text); input.current?.focus(); } }), [write]);

    const send = () => {
        const message = owner.read().document.text.trim();
        if (message === '' || sending) return;
        const accepted = owner.captureCurrentness();
        setSending(true);
        setProblem(null);
        fireAndForget(sendNoteToLead({ sessionId, message, serverId, expectedAccountId: accountId, unconfirmedTitle: t('experiments.messageUnconfirmed') }).then((failure) => {
            // What was typed while the message was on its way stays.
            if (failure === null) owner.clearAccepted(accepted);
            else setProblem(failure.message ?? failure.title);
        }).finally(() => setSending(false)), { tag: 'ExperimentMessageField.send' });
    };

    return (
        <View style={styles.root}>
            {problem ? <FieldErrorText testID="experiment-message-problem">{problem}</FieldErrorText> : null}
            <AgentInput ref={input} value={owner.read().document.text} onChangeText={write} placeholder={props.placeholder} inputAccessibilityLabel={props.placeholder}
                onSend={send} isSending={sending} controlPreset="compact" autocompleteKinds={[]} autocompleteSuggestions={NO_SUGGESTIONS}
                contentPaddingHorizontal={0} maxWidthCap={null} engineControls="none" voiceAffordance="none" messageHistory="none" />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s8 },
}));
