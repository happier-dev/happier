import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';

import { resolveAgentInputPanelStyle } from '@/components/sessions/agentInput/components/agentInputChromeStyles';
import { AgentMarkGlyph } from '@/components/sessions/runs/ExecutionRunAgentMark';
import { PrimaryCircleIconButton } from '@/components/ui/buttons/PrimaryCircleIconButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useRepositoryComposerDocumentOwner } from '@/components/sessions/composer/useRepositoryComposerDocumentOwner';
import { sendNoteToLead } from '@/components/sessions/work/sendNoteToLead';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { MultiTextInput, type MultiTextInputHandle, type OnKeyPressCallback } from '@/components/ui/forms/MultiTextInput';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useSessionSelector, useSetting } from '@/sync/store/hooks';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { describeExperimentMessagePlaceholder } from './experimentCopy';
import type { ExperimentView } from './experimentView';

export type ExperimentMessageFieldHandle = Readonly<{
    /** Puts the beginning of a message into the field, for the person to finish. */
    begin: (text: string) => void;
    /** Gives back words that weren't taken after all, unless something new was begun. */
    restore: (text: string) => void;
}>;

const MAX_HEIGHT_PX = 120;

/**
 * Says something to the next try, and to the Session an experiment came from where there is one. The words stay a
 * draft until they were accepted; without a Session they are a draft of this page alone.
 */
export const ExperimentMessageField = React.forwardRef<ExperimentMessageFieldHandle, Readonly<{
    runId: string;
    sessionId?: string | undefined;
    accountLifetime: ServerAccountScopeLifetime;
    view: Pick<ExperimentView, 'end' | 'visitors'>;
    /** Somebody who can only write to its Session: the field doesn't promise the next try then. */
    sessionOnly?: boolean;
    /** Gives the words to the next try before the Session keeps them as a message; says why it couldn't. */
    onSay?: ((id: string, text: string) => Promise<string | null>) | undefined;
    onSent?: () => void;
}>>(function ExperimentMessageField(props, ref) {
    const { runId, sessionId, accountLifetime } = props;
    const { serverId, accountId } = accountLifetime.scope;
    const [instanceId] = React.useState(randomUUID);
    const owner = useRepositoryComposerDocumentOwner({
        scopeLifetime: accountLifetime,
        ref: React.useMemo(() => ({ kind: 'participantMessage' as const, sessionId: sessionId ?? runId, instanceId }), [instanceId, runId, sessionId]),
        address: React.useMemo(() => sessionId === undefined ? null : { kind: 'run' as const, sessionId, runId }, [runId, sessionId]),
        capabilities: { text: true, references: false, attachments: false, submit: true },
        isCurrent: () => accountLifetime.isCurrent(),
    });
    const agentId = useSessionSelector(sessionId ?? '', serverId, (session) => resolveAgentIdFromSessionMetadata(session?.metadata ?? null));
    const input = React.useRef<MultiTextInputHandle>(null);
    const [sending, setSending] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    /** One name for the same words, however often they are sent: they count once, and arrive once. */
    const attempt = React.useRef<Readonly<{ id: string; text: string }> | null>(null);
    const write = React.useCallback((text: string) => owner.replaceDocument({ ...owner.read().document, text }), [owner]);
    React.useImperativeHandle(ref, () => ({
        begin: (text) => { write(text); input.current?.focus(); },
        restore: (text) => { if (owner.read().document.text.trim() === '') write(text); },
    }), [owner, write]);

    const send = () => {
        const message = owner.read().document.text.trim();
        if (message === '' || sending) return;
        const accepted = owner.captureCurrentness();
        setSending(true);
        setProblem(null);
        const { id } = attempt.current = attempt.current?.text === message ? attempt.current : { id: randomUUID(), text: message };
        const say = async () => {
            const refused = await props.onSay?.(id, message) ?? null;
            if (refused !== null) return setProblem(refused);
            const failure = sessionId === undefined ? null : await sendNoteToLead({ sessionId, message, serverId, expectedAccountId: accountId, localId: id, unconfirmedTitle: t('experiments.messageUnconfirmed') });
            if (failure !== null) return setProblem(failure.message ?? failure.title);
            // What was typed while the message was on its way stays.
            owner.clearAccepted(accepted);
            attempt.current = null;
            props.onSent?.();
        };
        fireAndForget(say().finally(() => setSending(false)), { tag: 'ExperimentMessageField.send' });
    };

    return (
        <View style={styles.root}>
            {problem ? <FieldErrorText testID="experiment-message-problem">{problem}</FieldErrorText> : null}
            <ExperimentMessageBox ref={input} value={owner.read().document.text} onChangeText={write} placeholder={describeExperimentMessagePlaceholder(props.view, agentId, props.sessionOnly)} agentId={agentId} onSend={send} sending={sending} />
        </View>
    );
});

/** One line that grows with its words, as a pill: the agent it goes to, what to say, and the way to send it. */
export const ExperimentMessageBox = React.forwardRef<MultiTextInputHandle, Readonly<{
    value: string;
    onChangeText: (text: string) => void;
    placeholder: string;
    agentId: string | null;
    onSend: () => void;
    sending?: boolean;
}>>(function ExperimentMessageBox(props, ref) {
    const { theme } = useUnistyles();
    const panel = React.useMemo(() => resolveAgentInputPanelStyle(theme), [theme]);
    const enterToSendWeb = useSetting('agentInputEnterToSend');
    const enterToSendNative = useSetting('agentInputEnterToSendNative');
    const ready = props.value.trim() !== '' && props.sending !== true;
    const onKeyPress: OnKeyPressCallback = (event) => {
        if (event.key !== 'Enter' || event.shiftKey || (Platform.OS === 'web' ? enterToSendWeb : enterToSendNative) !== true) return false;
        if (ready) props.onSend();
        return true;
    };
    return (
        <View testID="experiment-message" style={[panel, styles.box]}>
            <View style={styles.mark}><AgentMarkGlyph agentId={props.agentId} size={ICON_SIZE.sm} /></View>
            <View style={styles.words}>
                <MultiTextInput ref={ref} testID="experiment-message.input" value={props.value} onChangeText={props.onChangeText} onKeyPress={onKeyPress} editable={props.sending !== true} maxHeight={MAX_HEIGHT_PX}
                    paddingTop={theme.space.s6} paddingBottom={theme.space.s6} paddingLeft={0} paddingRight={0} textStyle={styles.input as never} placeholder={props.placeholder} accessibilityLabel={props.placeholder} />
            </View>
            <PrimaryCircleIconButton testID="experiment-message.send" active={ready} disabled={!ready} loading={props.sending} accessibilityLabel={t('common.send')} onPress={props.onSend}>
                <Icon name="arrow-up" size={ICON_SIZE.sm} color={ready ? theme.colors.button.primary.tint : theme.colors.text.secondary} />
            </PrimaryCircleIconButton>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s8 },
    box: { flexDirection: 'row', alignItems: 'flex-end', gap: theme.space.s8, minHeight: 44, paddingVertical: theme.space.s6 - 1, paddingLeft: theme.space.s12, paddingRight: theme.space.s6, borderRadius: 22, borderWidth: 1, borderColor: theme.colors.border.subtle },
    mark: { height: 32, justifyContent: 'center' },
    words: { flex: 1, minWidth: 0, minHeight: 32, justifyContent: 'center' },
    input: { ...Typography.variant('reading'), color: theme.colors.text.primary },
}));
