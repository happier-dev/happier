import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/protocol/discussions/actions';
import { readAnsweredBeforeV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptFramesV1';

import { SessionPeerWakeLine } from '@/components/sessions/peerWake/SessionPeerWakeLine';
import { useSessionPeerWake } from '@/components/sessions/peerWake/useSessionPeerWake';
import { useSessionOwnAccountName } from '@/components/sessions/model/useSessionOwnAccountName';
import { useTranscriptMarkdownTextStyle } from '@/components/sessions/transcript/transcriptMarkdownTypography';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ReplyQuote } from '@/components/ui/text/ReplyQuote';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DiscussionRepository } from '@/sync/ops/discussions/discussionRepository';
import { useSession } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatMoment, readMomentParts } from '@/utils/datetime/formatMoment';
import { useDeviceType } from '@/utils/platform/responsive';
import { stripMarkdown } from '@/utils/sessions/messageUtils';

import { discussionFailureLabel } from './discussionFailureLabel';

type AgentAnswer = Pick<DiscussionOpenedMessageV1, 'id' | 'discussionId' | 'seq' | 'content' | 'producerV1' | 'replyTarget' | 'createdAt'>;

function readPointer(message: AgentAnswer) {
    if (message.producerV1?.kind !== 'agent' || !message.content || 'kind' in message.content) return null;
    const [part, ...others] = message.content.parts;
    return part?.t === 'text' && others.length === 0 ? readAnsweredBeforeV1(part.text, message.discussionId) : null;
}

/**
 * The answer this one points to, given by the same Agent earlier in this thread, and what the Agent says about anything
 * newer. Null for every other message, and where that answer isn't loaded or can't be read: the message then stands as
 * it was written, with its link.
 */
export function readDiscussionEarlierAnswer<TMessage extends AgentAnswer>(message: TMessage, messages: readonly TMessage[]):
    Readonly<{ sessionId: string; answer: TMessage; newer: string }> | null {
    const pointer = readPointer(message);
    if (!pointer || message.producerV1?.kind !== 'agent') return null;
    const { sessionId } = message.producerV1;
    let answer: TMessage = message;
    // Asked a third time, an Agent may name the second time: the answer itself is where the pointers end.
    for (let next: ReturnType<typeof readPointer> = pointer; next; next = readPointer(answer)) {
        const { requestMessageId } = next, before = answer.seq;
        const found = messages.filter(item => item.seq < before && item.content && item.producerV1?.kind === 'agent' && item.producerV1.sessionId === sessionId
            && item.replyTarget?.kind === 'message' && item.replyTarget.messageId === requestMessageId).at(-1);
        if (!found) return null;
        answer = found;
    }
    return { sessionId, answer, newer: pointer.newer };
}

/** An Agent was asked what it had answered already: that answer, whether anything is newer, and asking it to look again. */
export function DiscussionEarlierAnswer(props: Readonly<{
    scope: ServerAccountScope;
    message: Pick<DiscussionOpenedMessageV1, 'id' | 'discussionId'>;
    sessionId: string;
    answer: Readonly<{ id: string; createdAt: number; text: string }>;
    newer: string;
    onOpenMessage: (messageId: string) => void;
    /** Absent where nobody can ask it, or somebody has asked it again already. */
    repository?: Pick<DiscussionRepository, 'reply'>;
}>) {
    const { theme } = useUnistyles();
    const words = useTranscriptMarkdownTextStyle();
    const { answer } = props;
    const now = Date.now();
    const time = formatMoment(answer.createdAt, now);
    const { day, date } = readMomentParts(answer.createdAt, now);
    const today = !day && !date;
    const testID = `discussion-earlier-answer-${props.message.id}`;
    return <View testID={testID} style={styles.root}>
        <Text style={words}>{t('session.collaboration.discussion.quote.answeredAt', { time, today })}</Text>
        <ReplyQuote testID={`${testID}-quote`} kind="message" pointer="arrow-up"
            source={{ state: 'available', label: time, text: stripMarkdown(answer.text), onPress: () => props.onOpenMessage(answer.id) }} />
        {props.newer ? <View style={styles.newer}>
            <Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text testID={`${testID}-newer`} selectable variant="body" style={styles.quiet}>{props.newer}</Text>
        </View> : null}
        {props.repository ? <LookAgain testID={`${testID}-look-again`} scope={props.scope} message={props.message} sessionId={props.sessionId}
            repository={props.repository} /> : null}
    </View>;
}

/** One ordinary message to the Agent that answered. Its id comes from the answer, so pressing again after a lost connection never asks twice. */
function LookAgain(props: Readonly<{
    testID: string;
    scope: ServerAccountScope;
    message: Pick<DiscussionOpenedMessageV1, 'id' | 'discussionId'>;
    sessionId: string;
    repository: Pick<DiscussionRepository, 'reply'>;
}>) {
    const { message, scope, sessionId, repository, testID } = props;
    const session = useSession(sessionId, scope.serverId);
    const mine = session?.ownerAccountId === scope.accountId;
    const account = useSessionOwnAccountName(mine ? session : null);
    const wake = useSessionPeerWake(mine ? null : scope, sessionId);
    const [asking, setAsking] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const ask = async () => {
        if (asking) return;
        setAsking(true);
        setFailure(null);
        const outcome = await repository.reply({ discussionId: message.discussionId, localId: `${message.id}:look-again`,
            content: { v: 1, parts: [{ t: 'mention', participant: { kind: 'session', sessionId } },
                { t: 'text', text: ` ${t('session.collaboration.discussion.quote.lookAgainAsk')}` }] },
            replyTarget: { kind: 'message', messageId: message.id } }).catch(() => ({ kind: 'checking' as const }));
        setAsking(false);
        if (outcome.kind !== 'succeeded') setFailure(discussionFailureLabel(outcome.kind === 'failed' ? outcome.errorCode
            : outcome.kind === 'checking' ? 'outcome_unknown' : 'approval_required'));
    };
    const phone = useDeviceType() === 'phone';
    const { theme } = useUnistyles();
    const button = <RoundButton testID={testID} size="small" display="secondary" loading={asking} disabled={asking}
        leading={<Icon name="arrows-clockwise" size={ICON_SIZE.xs} color={theme.colors.text.primary} />}
        title={t('session.collaboration.discussion.quote.lookAgain')} onPress={() => void ask()} />;
    return <>
        <View style={styles.actions}>
            {phone ? <RoundButtonSizeScope size="sheet">{button}</RoundButtonSizeScope> : button}
            {account ? <Text testID={`${testID}-account`} variant="body" style={styles.quiet}>{t('session.collaboration.discussion.quote.accountPays', { account })}</Text>
                : wake ? <SessionPeerWakeLine wake={wake} testID={`${testID}-wake`} /> : null}
        </View>
        {failure ? <Text testID={`${testID}-failure`} accessibilityLiveRegion="polite" variant="meta" style={styles.failure}>{failure}</Text> : null}
    </>;
}

const styles = StyleSheet.create((theme) => ({
    root: { maxWidth: 460, gap: theme.space.s12 },
    newer: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, paddingLeft: theme.space.s2 },
    quiet: { flexShrink: 1, color: theme.colors.text.secondary },
    actions: { marginTop: theme.space.s2, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s12 },
    failure: { color: theme.colors.text.destructive },
}));
