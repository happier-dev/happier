import { Typography } from '@/constants/Typography';
import React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { ParticipantMessageV1, ParticipantRecipientV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';
import type { Message } from '@happier-dev/session-core/messages';

import { StructuredFindText, type StructuredFindTextBlock } from '@/components/sessions/transcript/structured/structuredFindText';
import { useOptionalSessionTranscriptSource } from '@/components/sessions/transcript/source/SessionTranscriptSourceContext';
import { findTranscriptExecutionRunState } from '@/sync/domains/session/subagents/executionRuns/deriveTranscriptExecutionRunStateIndex';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { useStorage } from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { readStoredSessionMessagesForAddress } from '@/sync/domains/messages/readStoredSessionMessagesForAddress';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { t } from '@/text';

function describeParticipantRecipient(r: ParticipantRecipientV1, messages: readonly Message[] = []): string {
    if (r.kind === 'execution_run') {
        if (!r.label) {
            const run = findTranscriptExecutionRunState(messages, r.runId);
            if (run && (run.intent || run.displayLabel)) return resolveExecutionRunTitle({ intent: run.intent,
                ...(run.displayLabel ? { display: { title: run.displayLabel } } : {}) }, 'recipient');
        }
        return r.label ?? t('session.participants.executionRun', { runId: r.runId });
    }
    if (r.kind === 'agent_team_broadcast') {
        return t('session.participants.broadcast', { teamId: r.teamId });
    }
    return r.memberLabel ?? r.memberId;
}

export function projectParticipantMessageFindText(payload: ParticipantMessageV1, messageText: string, messages?: readonly Message[]): readonly StructuredFindTextBlock[] {
    return participantMessageBlocks(messageText, describeParticipantRecipient(payload.recipient, messages), payload.recipient.kind !== 'execution_run');
}

function participantMessageBlocks(messageText: string, recipientLabel: string, teamMessage: boolean): readonly StructuredFindTextBlock[] {
    return [
        { id: 'structured-participant-recipient', text: t('session.participants.cardTo', { label: recipientLabel }) },
        { id: 'structured-participant-body', text: messageText },
        ...(teamMessage ? [{ id: 'structured-participant-forwarding', text: t('session.participants.teamForwarding') }] : []),
    ];
}

const EMPTY_PARTICIPANT_STORAGE_SCOPE = Object.freeze({ sessionMessages: Object.freeze([]), sessions: Object.freeze([]) });

export function useParticipantRecipientLabel(recipient: ParticipantRecipientV1, target?: Readonly<{ sessionId: string; serverId: string | null }>): string {
    const source = useOptionalSessionTranscriptSource();
    const activeServerId = useActiveServerSnapshot(source?.kind === 'app').serverId;
    const language = usePreferredLanguage();
    const sessionId = target?.sessionId ?? source?.sessionId ?? '';
    const serverId = target?.serverId ?? source?.serverId ?? activeServerId;
    const needsLiveLookup = source?.kind === 'app' && recipient.kind === 'execution_run' && !recipient.label;
    const selector = React.useMemo(() => {
        const address = normalizeSessionAddress(serverId, sessionId);
        let version: number | undefined;
        let home: unknown;
        let present = false;
        let label = describeParticipantRecipient(recipient);
        return (state: StorageState) => {
            if (!needsLiveLookup) return label;
            const transcript = state.sessionMessages[sessionId];
            const nextVersion = transcript?.subagentSourceVersion ?? transcript?.messagesVersion ?? 0;
            const nextHome = state.sessions[sessionId]?.serverId;
            const nextPresent = Boolean(transcript && state.sessions[sessionId]);
            if (version !== nextVersion || home !== nextHome || present !== nextPresent) {
                version = nextVersion; home = nextHome; present = nextPresent;
                label = describeParticipantRecipient(recipient, readStoredSessionMessagesForAddress(state, address, { activeServerId }));
            }
            return label;
        };
    }, [recipient, activeServerId, language, needsLiveLookup, serverId, sessionId]);
    const storageScope = React.useMemo(
        () => needsLiveLookup ? { sessionMessages: [sessionId], sessions: [sessionId] } : EMPTY_PARTICIPANT_STORAGE_SCOPE,
        [needsLiveLookup, sessionId],
    );
    const label = useStorage(selector, storageScope);
    if (source?.kind !== 'readOnly') return label;
    const messages = source.useMessagesById({ textUpdates: false });
    return source.sessionId === sessionId && (!target || source.serverId === serverId)
        ? describeParticipantRecipient(recipient, Object.values(messages))
        : label;
}

export function ParticipantMessageCard(props: Readonly<{ payload: ParticipantMessageV1; messageText: string }>) {
    const [recipient, body, forwarding] = participantMessageBlocks(
        props.messageText, useParticipantRecipientLabel(props.payload.recipient), props.payload.recipient.kind !== 'execution_run',
    );

    return (
        <View style={styles.container}>
            {recipient && <StructuredFindText selectable style={styles.toText} blockId={recipient.id} text={recipient.text} />}
            {body && <StructuredFindText selectable style={styles.bodyText} blockId={body.id} text={body.text} />}
            {forwarding && <StructuredFindText selectable style={styles.forwardingText} blockId={forwarding.id} text={forwarding.text} />}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        padding: theme.space.s12,
        borderRadius: 10,
        backgroundColor: theme.colors.surface.elevated,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        gap: theme.space.s8,
    },
    toText: {
        color: theme.colors.text.secondary,
        ...Typography.variant('meta', 'semiBold'),
    },
    forwardingText: {
        color: theme.colors.text.secondary,
        ...Typography.variant('meta'),
    },
    bodyText: {
        color: theme.colors.text.primary,
        fontSize: 13,
    },
}));
