import * as React from 'react';
import { View, type TextStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierApprovalFirstFactContext } from '@happier-dev/plugin-ui/presentation';
import { DiscussionTextMessageContentV1Schema, readDiscussionReturnedTask, readDiscussionReturnedTaskWords } from '@happier-dev/protocol/discussions/content';
import { isSessionDiscussionApprovalPublicationV1, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { firstMarkdownProse, stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';

import { projectDiscussionMessageReferences } from '@/components/discussions/discussionTimelineProjection';
import { useDiscussionSessionLabelProjection } from '@/components/discussions/discussionSessionLabel';
import { ClippedMarkdown } from '@/components/markdown/MarkdownExcerpt';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionDisplayNameProjections } from '@/sync/store/hooks';
import { t } from '@/text';

/**
 * The one reading of an agent's private Discussion draft awaiting its decision: wherever the approval is
 * decided (the Discussion thread, the Session's transcript and tray, the request page) it is the answer the
 * person would post, decided as Post or Decline, with the Action's operands behind Details.
 */
export type DiscussionDraftApproval = Readonly<{
    /** The text the draft would post; null when the request carries no reply text (its fields then show as-is). */
    answer: string | null;
    /** How the answer starts, as plain words, where a row has room for one line. */
    firstLine: string | null;
    discussionId: string | null;
    /** A Task's result: its title goes out with the words, and Post waits until the readers were shown. */
    returnedTask: ReturnType<typeof readDiscussionReturnedTask>;
    returnedWords: string | null;
    postLabel: string;
    declineLabel: string;
}>;

type DraftSessionLabels = Pick<NonNullable<Parameters<typeof projectDiscussionMessageReferences>[1]>, 'session' | 'isSessionVisible'>;

/** Null when the request is not a Discussion publication. */
export function readDiscussionDraftApproval(request: ApprovalRequest, labels: DraftSessionLabels = {}): DiscussionDraftApproval | null {
    if (!isSessionDiscussionApprovalPublicationV1(request)) return null;
    const args = request.actionArgs;
    const operands = typeof args === 'object' && args !== null ? args : null;
    const discussionId = operands && 'discussionId' in operands && typeof operands.discussionId === 'string' ? operands.discussionId : null;
    const content = operands && 'content' in operands ? DiscussionTextMessageContentV1Schema.safeParse(operands.content) : null;
    const returnedTask = content?.success && request.v === 2 && request.executionOriginV1.caller.kind === 'session'
        ? readDiscussionReturnedTask({ producerV1: { kind: 'agent' }, content: content.data }) : null;
    const words = returnedTask && content?.success ? content.data.parts[2] : null;
    const returnedWords = words?.t === 'text' ? words.text.slice(2) : null;
    const answer = content?.success
        ? projectDiscussionMessageReferences(returnedTask ? readDiscussionReturnedTaskWords(content.data) : content.data, labels).parts
            .map(part => typeof part === 'string' ? part : part.marker).join('').trim() || null
        : null;
    return {
        answer, discussionId, returnedTask, returnedWords,
        firstLine: answer === null ? null : firstMarkdownProse(answer) || stripMarkdown(answer) || null,
        postLabel: t('session.collaboration.discussion.draftReview.post'),
        declineLabel: t('session.collaboration.discussion.draftReview.decline'),
    };
}

/** The draft with the Sessions it mentions named as the Discussion names them. */
export function useDiscussionDraftApproval(request: ApprovalRequest | null, serverId: string | null): DiscussionDraftApproval | null {
    const addresses = React.useMemo(() => {
        const ids = new Set<string>();
        if (request) readDiscussionDraftApproval(request, { session: id => { ids.add(id); return null; } });
        return [...ids].map(sessionId => ({ serverId, sessionId }));
    }, [request, serverId]);
    const names = useSessionDisplayNameProjections(addresses, useDiscussionSessionLabelProjection(true));
    const isSessionVisible = useSessionRecordingVisibility();
    return React.useMemo(() => request ? readDiscussionDraftApproval(request, {
        session: id => names[addresses.findIndex(address => address.sessionId === id)] ?? null,
        isSessionVisible: sessionId => isSessionVisible({ serverId, sessionId }),
    }) : null, [addresses, isSessionVisible, names, request, serverId]);
}

const ANSWER_LINES = 4;
const ANSWER_TEXT: TextStyle = Typography.variant('reading');

/**
 * The draft as the answer it would post: its first lines rendered, the rest behind Show more, with the one quiet
 * line saying who sees it. The folded answer is the fact its card keeps in view beside the decision.
 */
export function DiscussionDraftAnswer(props: Readonly<{ testID: string; answer: string }>) {
    const reportFirstFact = React.useContext(HappierApprovalFirstFactContext);
    return (
        <View style={styles.draft}>
            <View testID={props.testID} onLayout={reportFirstFact
                ? ({ nativeEvent: { layout } }) => reportFirstFact(Math.ceil(layout.y + layout.height)) : undefined}>
                <ClippedMarkdown markdown={props.answer} lines={ANSWER_LINES} textStyle={ANSWER_TEXT} selectable testID={props.testID}
                    showMore={t('session.returnedAnswer.showMore')} showLess={t('session.returnedAnswer.showLess')} />
            </View>
            <Text variant="meta" style={styles.private}>{t('session.collaboration.discussion.draftReview.onlyYou')}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    draft: { gap: theme.space.s8, paddingBottom: theme.space.s8 },
    private: { color: theme.colors.text.secondary },
}));
