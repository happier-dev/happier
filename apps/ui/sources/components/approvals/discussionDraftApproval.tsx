import * as React from 'react';
import { View, type TextStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierApprovalFirstFactContext } from '@happier-dev/plugin-ui/presentation';
import { DiscussionTextMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { isSessionDiscussionApprovalPublicationV1, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { firstMarkdownProse, stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';

import { ClippedMarkdown } from '@/components/markdown/MarkdownExcerpt';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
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
    postLabel: string;
    declineLabel: string;
}>;

/** Null when the request is not a Discussion publication. */
export function readDiscussionDraftApproval(request: ApprovalRequest): DiscussionDraftApproval | null {
    if (!isSessionDiscussionApprovalPublicationV1(request)) return null;
    const answer = readDraftAnswerText(request.actionArgs);
    return {
        answer,
        firstLine: answer === null ? null : firstMarkdownProse(answer) || stripMarkdown(answer) || null,
        postLabel: t('session.collaboration.discussion.draftReview.post'),
        declineLabel: t('session.collaboration.discussion.draftReview.decline'),
    };
}

function readDraftAnswerText(actionArgs: unknown): string | null {
    const content = typeof actionArgs === 'object' && actionArgs !== null && 'content' in actionArgs
        ? DiscussionTextMessageContentV1Schema.safeParse(actionArgs.content) : null;
    const text = content?.success
        ? content.data.parts.flatMap(part => part.t === 'text' ? [part.text] : []).join('').trim() : '';
    return text.length > 0 ? text : null;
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
