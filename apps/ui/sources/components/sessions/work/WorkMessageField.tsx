import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { OneLineMessageBox } from '@/components/sessions/composer/OneLineMessageBox';
import { useRepositoryComposerDocumentOwner } from '@/components/sessions/composer/useRepositoryComposerDocumentOwner';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { shadowLevelStyle } from '@/shadowElevation';
import { ScrollEdgeFades } from '@/components/ui/scroll/ScrollEdgeFades';
import { useSessionSelector } from '@/sync/store/hooks';
import { isSessionDraftAddressedElsewhere } from '@/sync/ops/sessionDrafts/isSessionDraftAddressedElsewhere';
import { subscribeSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { sendNoteToLead } from './sendNoteToLead';
import { useLeadAgent } from './useLeadAgent';

/** What the page under the field needs free at its end, so its last card comes out from below it. */
export const WORK_MESSAGE_FIELD_SPACE = 96;
const FIELD_END = 18;

/**
 * Over the end of Work where the chat isn't beside it: one line to whoever leads. Its words are the chat's own draft, so
 * what is begun here goes on there; a draft that carries files, or is for somebody else, stays in the chat and the line begins empty.
 */
export const WorkMessageField = React.memo(function WorkMessageField(props: Readonly<{
    sessionId: string; lifetime: ServerAccountScopeLifetime; ground: string;
    /** How far above the page's end the field begins. It grows with its words, so what stands on it has to follow. */
    onRise?: (height: number) => void;
}>) {
    const { sessionId, lifetime, onRise } = props;
    const { theme } = useUnistyles();
    const { serverId, accountId } = lifetime.scope;
    const [apart, setApart] = React.useState(false);
    const owner = useRepositoryComposerDocumentOwner({
        scopeLifetime: lifetime,
        ref: React.useMemo(() => ({ kind: 'session' as const, sessionId }), [sessionId]),
        address: React.useMemo(() => apart ? null : { kind: 'session' as const, sessionId }, [apart, sessionId]),
        capabilities: { text: true, references: false, attachments: false, submit: true },
        isCurrent: () => lifetime.isCurrent(),
    });
    const { document } = owner.read();
    const readElsewhere = () => isSessionDraftAddressedElsewhere(lifetime.scope, sessionId);
    const elsewhere = React.useSyncExternalStore(
        React.useCallback(listener => subscribeSessionDraft(lifetime.scope, { kind: 'session', sessionId }, listener), [lifetime, sessionId]),
        readElsewhere, readElsewhere,
    );
    if (!apart && (elsewhere || document.composerAttachments.length > 0 || document.structuredInputMentions.length > 0)) setApart(true);
    const { agentId, name: agentName } = useLeadAgent(sessionId, serverId);
    const mayWrite = useSessionSelector(sessionId, serverId, session => session !== null && deriveTranscriptInteractionFromSession(session).canSendMessages);
    const [sending, setSending] = React.useState(false);
    const [problem, setProblem] = React.useState<string | null>(null);
    const send = () => {
        const message = owner.read().document.text.trim();
        if (message === '' || sending) return;
        const accepted = owner.captureCurrentness();
        setSending(true);
        setProblem(null);
        fireAndForget(sendNoteToLead({ sessionId, message, serverId, expectedAccountId: accountId, unconfirmedTitle: t('experiments.messageUnconfirmed') }).then(failure => {
            // What was typed while the message was on its way stays.
            if (failure === null) owner.clearAccepted(accepted);
            else setProblem(failure.message ?? failure.title);
        }).finally(() => setSending(false)), { tag: 'WorkMessageField.send' });
    };
    if (!mayWrite) return null;
    return (
        <View pointerEvents="box-none" style={styles.root}>
            <ScrollEdgeFades color={props.ground} size={WORK_MESSAGE_FIELD_SPACE} edges={{ bottom: true }} bottomStyle={{ zIndex: 0 }} />
            <View style={styles.column} onLayout={onRise ? event => onRise(Math.round(event.nativeEvent.layout.height) + FIELD_END) : undefined}>
                {problem ? <FieldErrorText testID="work-message-problem">{problem}</FieldErrorText> : null}
                <OneLineMessageBox testID="work-message" value={document.text} onChangeText={text => owner.replaceDocument({ ...owner.read().document, text })} agentId={agentId} onSend={send} sending={sending}
                    placeholder={t('sessionWork.computers.writeTo', { name: agentName })} style={shadowLevelStyle(theme.colors.shadowLevels[5])} />
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 12, paddingTop: theme.space.s40, paddingBottom: FIELD_END, paddingHorizontal: theme.space.s8, alignItems: 'center' },
    column: { width: '100%', maxWidth: 620, gap: theme.space.s8 },
}));
