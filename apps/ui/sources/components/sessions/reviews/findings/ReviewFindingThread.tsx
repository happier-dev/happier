import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewQuestionRunReference } from '@/components/reviews/detail/useReviewQuestionRuns';
import { isReviewCommentReplyForMutation, type ReviewCommentReplyIdentity } from '@/sync/domains/reviews/comments/reviewRunComments';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { MarkdownView } from '@/components/markdown/MarkdownView';
import { useOpenExecutionRunDetails } from '@/components/sessions/runs/useOpenExecutionRunDetails';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { resolveReviewCommentBodyPromptDefault } from '@/components/reviews/content';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import type { ReviewFindingThreadEntry } from '@/components/sessions/reviews/messages/resolveEffectiveReviewFindings';
import type { ReviewFollowUpRecipient } from '@/components/sessions/reviews/findings/ReviewFollowUpComposer';

const LazyReviewFollowUpComposer = retryableLazy(async () => ({
    default: (await import('@/components/sessions/reviews/findings/ReviewFollowUpComposer')).ReviewFollowUpComposer,
}));
import { formatReviewFindingThreadQuote, formatReviewFindingThreadUpdate, reviewSeverityLabel } from '@/components/sessions/reviews/findings/reviewFindingPresentation';
import { useStructuredFindState, StructuredFindText } from '@/components/sessions/transcript/structured/structuredFindText';
import { FindHighlightedText, sliceFindRanges } from '@/components/ui/text/FindHighlightedText';

/** One question about a finding with the answer of the reviewer it went to. */
export type ReviewFindingCommentThreadEntryView = Readonly<{
    kind: 'comment';
    threadId: string;
    generatedAtMs: number;
    comment: ReviewCommentV1;
    /** The reviewer that wrote it. */
    reviewerLabel?: string;
}>;
export type ReviewFindingThreadEntryView =
    | (ReviewFindingThreadEntry & Readonly<{ kind?: 'follow_up'; reviewerLabel: string }>)
    | ReviewFindingCommentThreadEntryView;

/** One saved reply: a person's words stand as their question does, a reviewer's under its name. */
export function ReviewFindingCommentReply(props: Readonly<{ entry: ReviewFindingCommentThreadEntryView; findBlockPrefix?: string }>) {
    const { comment } = props.entry;
    const redacted = comment.flags.redacted || Boolean(comment.tombstone);
    const body = redacted ? undefined : resolveReviewCommentBodyPromptDefault(comment.body);
    const find = useStructuredFindState();
    const asked = comment.author.kind === 'user';
    const textStyle = asked ? styles.questionText : styles.answerText;
    return (
        <View testID={`review-finding-comment:${comment.id}`} style={styles.entry}>
            <View style={asked ? styles.question : styles.answer}>
                {props.entry.reviewerLabel ? <Text style={styles.answerAuthor}>{props.entry.reviewerLabel}</Text> : null}
                {body !== undefined ? <MarkdownView markdown={body} textStyle={textStyle}
                    findSourceRanges={find.ranges(`${props.findBlockPrefix}:comment:${comment.id}`)} findActive={find.findActive} />
                    : <Text style={textStyle}>{t(redacted
                        ? 'files.reviewComments.durable.redacted' : 'files.reviewComments.durable.contentUnavailable')}</Text>}
            </View>
        </View>
    );
}

export type ReviewFindingPendingQuestion = Readonly<{ body: string; reply: ReviewCommentReplyIdentity | null }>;

/** Where a finding's questions are composed and who they go to. */
export type ReviewFindingAskContext = Readonly<{
    /** The reviewer's Session; none for a background reviewer. */
    sessionId: string | null;
    serverId: string | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    draftRunId: string;
    recipient: ReviewFollowUpRecipient;
    /** "Waiting for Sonnet 5…" while a sent question has no answer yet. */
    waitingLabel: string;
    /** The Run that was asked, once it ended without an answer arriving here. */
    endedRun?: ReviewQuestionRunReference;
}>;

/**
 * The thread under one finding (Ask about this, lab R3): the finding quoted, each question with the
 * reviewer's answer and what the answer changed, then the one composer for the next question.
 */
export function ReviewFindingThread(props: Readonly<{
    rowId: string;
    finding: ReviewFinding;
    entries: readonly ReviewFindingThreadEntryView[];
    /** A question sent whose answer has not arrived yet. */
    pendingQuestion: ReviewFindingPendingQuestion | null;
    askContext: ReviewFindingAskContext;
    onAsk: (messageMarkdown: string) => Promise<boolean>;
    findBlockPrefix?: string;
}>) {
    const find = useStructuredFindState();
    const quote = formatReviewFindingThreadQuote(props.finding);
    const severity = reviewSeverityLabel(props.finding.severity);
    const quoteRanges = find.ranges(`${props.findBlockPrefix}:quote`);
    return (
        <View testID={`review-finding-thread:${props.rowId}`} style={styles.thread}>
            <View style={styles.quote}>
                <Text style={styles.quoteText}>
                    <Text style={styles.quoteStrong}><FindHighlightedText text={severity} ranges={sliceFindRanges(quoteRanges, 0, severity.length)} /></Text>
                    <FindHighlightedText text={quote.slice(severity.length)} ranges={sliceFindRanges(quoteRanges, severity.length, quote.length - severity.length)} />
                </Text>
            </View>
            <ReviewFindingThreadEntries
                rowId={props.rowId}
                entries={props.entries}
                pendingQuestion={props.pendingQuestion}
                askContext={props.askContext}
                onAsk={props.onAsk}
                findBlockPrefix={props.findBlockPrefix}
            />
        </View>
    );
}

/** Nothing arrived from the Run that was asked: what it did, and an answer it couldn't save, are on its own page. */
function MissingAnswer(props: Readonly<{ rowId: string; run: NonNullable<ReviewFindingAskContext['endedRun']>; serverId: string }>) {
    const { run, serverId } = props;
    const openRun = useOpenExecutionRunDetails();
    return (
        <View style={styles.missing}>
            <Text style={styles.waiting}>{t('runPage.review.answerMissing')}</Text>
            <TextLinkButton size="meta" testID={`review-finding-open-answer-run:${props.rowId}`} label={t('runs.openRun')}
                onPress={() => { void openRun(run.machineId === undefined
                    ? { sessionId: run.sessionId, serverId, runId: run.runId }
                    : { sessionId: run.sessionId ?? null, serverId, machineId: run.machineId, runId: run.runId }); }} />
        </View>
    );
}

/**
 * The questions asked about a finding with the answers of the reviewers they went to, then the one
 * field for the next question: the conversation both the thread above and the opened finding show.
 */
export function ReviewFindingThreadEntries(props: Readonly<{
    rowId: string;
    entries: readonly ReviewFindingThreadEntryView[];
    pendingQuestion: ReviewFindingPendingQuestion | null;
    askContext: ReviewFindingAskContext;
    onAsk: (messageMarkdown: string) => Promise<boolean>;
    findBlockPrefix?: string;
    /** The page has the field elsewhere (`ReviewFindingAskField`), so only what was said stands here. */
    fieldElsewhere?: boolean;
}>) {
    const { theme } = useUnistyles();
    const find = useStructuredFindState();
    // The saved question takes the place of its echo while its answer is on the way.
    const reply = props.pendingQuestion?.reply;
    const questionShown = reply && props.entries.some(entry => entry.kind === 'comment'
        && isReviewCommentReplyForMutation(entry.comment, reply));
    return (
        <>
            {props.entries.map((entry, index) => entry.kind === 'comment' ? (
                <ReviewFindingCommentReply key={entry.comment.id} entry={entry} findBlockPrefix={props.findBlockPrefix} />
            ) : (
                <View key={`${entry.threadId}:${entry.generatedAtMs}:${index}`} style={styles.entry}>
                    <View style={styles.question}>
                        <MarkdownView markdown={entry.requestMarkdown} textStyle={styles.questionText} findSourceRanges={find.ranges(`${props.findBlockPrefix}:thread:${entry.threadId}:${entry.generatedAtMs}:${index}:request`)} findActive={find.findActive} />
                    </View>
                    <View style={styles.answer}>
                        <StructuredFindText blockId={`${props.findBlockPrefix}:thread:${entry.threadId}:${entry.generatedAtMs}:${index}:reviewer`} text={entry.reviewerLabel} style={styles.answerAuthor} />
                        <MarkdownView markdown={entry.answerMarkdown} textStyle={styles.answerText} agentTexMath findSourceRanges={find.ranges(`${props.findBlockPrefix}:thread:${entry.threadId}:${entry.generatedAtMs}:${index}:answer`)} findActive={find.findActive} />
                    </View>
                    {entry.updatedFinding && entry.previousFinding ? (
                        <View style={styles.change}>
                            <Icon name="arrows-clockwise" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                            <StructuredFindText blockId={`${props.findBlockPrefix}:thread:${entry.threadId}:${entry.generatedAtMs}:${index}:updated`} text={formatReviewFindingThreadUpdate(entry.reviewerLabel, entry.previousFinding, entry.updatedFinding)} style={styles.changeText} />
                        </View>
                    ) : null}
                </View>
            ))}
            {props.pendingQuestion ? (
                <View style={styles.entry}>
                    {questionShown ? null : <View style={styles.question}>
                        <Text style={styles.questionText}>{props.pendingQuestion.body}</Text>
                    </View>}
                    {props.askContext.endedRun && props.askContext.serverId
                        ? <MissingAnswer rowId={props.rowId} run={props.askContext.endedRun} serverId={props.askContext.serverId} />
                        : <Text style={styles.waiting}>{props.askContext.waitingLabel}</Text>}
                </View>
            ) : null}
            {props.fieldElsewhere ? null : <ReviewFindingAskField rowId={props.rowId} askContext={props.askContext} onAsk={props.onAsk} />}
        </>
    );
}

/** The one field for the next question about a finding. */
export function ReviewFindingAskField(props: Readonly<{ rowId: string; askContext: ReviewFindingAskContext; onAsk: (messageMarkdown: string) => Promise<boolean>;
    /** It stands inside a card of its host. */
    onCard?: boolean }>) {
    const { recipient } = props.askContext;
    return (
        <React.Suspense fallback={null}>
            <LazyReviewFollowUpComposer
                testID={`review-finding-ask-field:${props.rowId}`}
                sessionId={props.askContext.sessionId}
                serverId={props.askContext.serverId}
                accountLifetime={props.askContext.accountLifetime}
                draftRunId={props.askContext.draftRunId}
                placeholder={props.onCard && recipient.backendIds.length < 2 ? t('reviewOneByOne.askAbout', { reviewer: recipient.label }) : t('runPage.review.askPlaceholder')}
                recipient={recipient}
                embedded={props.onCard}
                onSend={props.onAsk}
            />
        </React.Suspense>
    );
}

const styles = StyleSheet.create((theme) => ({
    thread: {
        gap: theme.space.s12,
        marginTop: theme.space.s6,
        paddingTop: theme.space.s12,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.border.default,
    },
    quote: {
        paddingLeft: theme.space.s12,
        borderLeftWidth: 2,
        borderLeftColor: theme.colors.border.default,
    },
    quoteText: {
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
    quoteStrong: {
        ...Typography.default('semiBold'),
        color: theme.colors.text.primary,
    },
    entry: {
        gap: theme.space.s8,
    },
    question: {
        alignSelf: 'flex-end',
        maxWidth: '88%',
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s8,
        borderRadius: 14,
        backgroundColor: theme.colors.surface.inset,
    },
    questionText: {
        ...Typography.default(),
        color: theme.colors.text.primary,
        fontSize: 14,
        lineHeight: 20,
    },
    answer: {
        gap: theme.space.s2,
    },
    answerAuthor: {
        color: theme.colors.text.primary,
        ...Typography.variant('body', 'semiBold'),
    },
    answerText: {
        ...Typography.default(),
        color: theme.colors.text.primary,
        fontSize: 14,
        lineHeight: 20,
    },
    change: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s6,
        borderRadius: 10,
        backgroundColor: theme.colors.surface.inset,
    },
    changeText: {
        flexShrink: 1,
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
    missing: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    waiting: {
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
}));
