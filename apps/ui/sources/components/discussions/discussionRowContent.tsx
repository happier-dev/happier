import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { DiscussionOpenedSummaryV1 } from '@happier-dev/protocol/discussions/actions';
import { readDiscussionReturnedTask, readDiscussionReturnedTaskWords } from '@happier-dev/protocol/discussions/content';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { AvatarStack } from '@/components/ui/avatar/AvatarStack';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { resolveAccountActorAvatar, resolveAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { selectSessionDisplayNameSource } from '@/sync/store/hooks';
import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { t } from '@/text';

import { discussionWaitingSessionName } from './discussionSessionLabel';
import { projectDiscussionMessageReferences, readDiscussionMessagePreview, readDiscussionQuotedAnswer, resolveDiscussionMessageSpeakerKind,
    resolveDiscussionMessageSpeakerLabel } from './discussionTimelineProjection';

export type DiscussionRowLabels = Readonly<{
    you: string;
    viaAgent: string;
    messages: (count: number) => string;
    unread: (count: number) => string;
    mentions: (count: number) => string;
    onDoc: string;
    openComments: (count: number) => string;
    freshOpinions: (count: number) => string;
    freshOpinionsSynthesis: (count: number) => string;
    answerReviewSettled: string;
}>;

export const discussionRowLabels: DiscussionRowLabels = {
    get you() { return t('session.collaboration.pane.you'); },
    get viaAgent() { return t('session.collaboration.discussion.viaAgent'); },
    messages: (count) => t('session.collaboration.discussion.messageCount', { count }),
    unread: (count) => t('session.collaboration.discussion.unreadCount', { count }),
    mentions: (count) => t('session.collaboration.discussion.unreadMentionCount', { count }),
    get onDoc() { return t('session.collaboration.discussion.rowOnDoc'); },
    openComments: (count) => t('session.collaboration.discussion.rowOpenComments', { count }),
    freshOpinions: (count) => t('session.collaboration.discussion.rowFreshOpinions', { count }),
    freshOpinionsSynthesis: (count) => t('session.collaboration.discussion.rowFreshOpinionsSynthesis', { count }),
    get answerReviewSettled() { return t('session.collaboration.discussion.rowAnswerReviewSettled'); },
};

/**
 * What the Discussion is, as the server's content-free summary facts say it (lab T2-L): a settled or
 * answered round, or how many comments a Doc conversation holds. Null when no fact applies, so the row
 * keeps the conversation itself; a pending round (no answers yet), an unknown fact and a Doc with nothing
 * open are not summaries.
 */
export function resolveDiscussionRowSummary(
    discussion: Pick<DiscussionOpenedSummaryV1, 'anchor' | 'roundOutcomeV1' | 'openCommentCount'>,
    labels: Pick<DiscussionRowLabels, 'onDoc' | 'openComments' | 'freshOpinions' | 'freshOpinionsSynthesis' | 'answerReviewSettled'>,
): string | null {
    const outcome = discussion.roundOutcomeV1;
    if (outcome?.pattern === 'fresh_opinions' && outcome.answerCount > 0) {
        return outcome.synthesized ? labels.freshOpinionsSynthesis(outcome.answerCount) : labels.freshOpinions(outcome.answerCount);
    }
    if (outcome?.pattern === 'answer_and_review' && outcome.settled) return labels.answerReviewSettled;
    const open = discussion.openCommentCount;
    if (discussion.anchor?.kind === 'doc' && typeof open === 'number' && open > 0) {
        return `${labels.onDoc} · ${labels.openComments(open)}`;
    }
    return null;
}

/**
 * The row's second line: who wrote last, then how long the conversation is. Unread and mention
 * counts are not repeated here — they are the badges at the row's end.
 */
export function buildDiscussionRowSubtitle(input: Readonly<{
    latestAuthor: string | null;
    latestIsViewer: boolean;
    producedByAgent: boolean;
    messageCount: number;
    labels: DiscussionRowLabels;
}>): readonly string[] {
    const author = input.latestIsViewer ? input.labels.you : input.latestAuthor;
    return [
        author ?? '',
        input.producedByAgent ? input.labels.viaAgent : '',
        input.labels.messages(input.messageCount),
    ].filter((value) => value.length > 0);
}

/** An outside sender's message is posted by the viewer's Account when the connection is theirs; it is still not the viewer speaking. */
function isLatestSpeakerViewer({ latestMessage }: DiscussionOpenedSummaryV1, viewerAccountId: string): boolean {
    return latestMessage.authorAccountId === viewerAccountId && resolveDiscussionMessageSpeakerKind(latestMessage) === 'person';
}

/** Who wrote last; null for an Agent this device can't name, whose words then stand alone instead of behind a kind word. */
function readLatestSpeakerName(discussion: DiscussionOpenedSummaryV1, sessionName: (sessionId: string) => string | null = () => null): string | null {
    const producer = discussion.latestMessage.producerV1;
    if (producer?.kind === 'agent' && sessionName(producer.sessionId) === null && !readDiscussionReturnedTask(discussion.latestMessage)) return null;
    return resolveDiscussionMessageSpeakerLabel(discussion.latestMessage, {
        session: sessionName,
        workflowRun: () => null,
    });
}

export function readDiscussionRowAccountAvatar(
    actor: DiscussionOpenedSummaryV1['latestMessage']['accountActor'],
    accountId: string,
    viewerScope: ServerAccountScope,
) {
    return resolveAccountActorAvatar({ serverId: viewerScope.serverId, accountId },
        actor?.accountId === accountId ? { ...actor, serverId: viewerScope.serverId } : null, viewerScope);
}

/** The Sessions the last message is from or mentions, so the row can name them through the participant name owner. */
export function readLatestNamedSessionIds(discussion: DiscussionOpenedSummaryV1): string[] {
    const { content, producerV1: producer } = discussion.latestMessage;
    if (!content) return [];
    const ids = new Set<string>(producer?.kind === 'agent' ? [producer.sessionId] : []);
    const quoted = readDiscussionQuotedAnswer(discussion.anchor, discussion.latestMessage);
    if (quoted && !quoted.remark) ids.add(quoted.sessionId);
    projectDiscussionMessageReferences(content, { session: (sessionId) => { ids.add(sessionId); return null; } }, 'preview');
    return [...ids];
}

/** The last message as one quiet line, "Mei: let's ask the bot…" (lab T2-A); null when it can't be opened. */
export function readLatestPreview(discussion: DiscussionOpenedSummaryV1, viewerAccountId: string,
    sessionName?: (sessionId: string) => string | null, isSessionVisible?: (sessionId: string) => boolean): string | null {
    const content = discussion.latestMessage.content;
    if (!content) return null;
    const accountName = (accountId: string) => {
        const actor = discussion.participantAccounts?.find(candidate => candidate.accountId === accountId)
            ?? (discussion.latestMessage.accountActor?.accountId === accountId ? discussion.latestMessage.accountActor : null);
        return actor ? resolveAccountActorName(actor, actor.accountId === viewerAccountId) : null;
    };
    const quoted = readDiscussionQuotedAnswer(discussion.anchor, discussion.latestMessage);
    const shown = 'parts' in content && readDiscussionReturnedTask(discussion.latestMessage) ? readDiscussionReturnedTaskWords(content) : content;
    const text = readDiscussionMessagePreview(quoted?.remark ?? shown, { account: accountName, session: sessionName, isSessionVisible });
    if (text === null) return null;
    const author = quoted && !quoted.remark
        ? sessionName?.(quoted.sessionId) ?? null
        : isLatestSpeakerViewer(discussion, viewerAccountId)
        ? discussionRowLabels.you
        : readLatestSpeakerName(discussion, sessionName);
    return author ? `${author}: ${text}` : text;
}

export function readConversationLine(discussion: DiscussionOpenedSummaryV1, conversation: string): string {
    return discussion.anchor?.kind === 'doc' ? [discussionRowLabels.onDoc, conversation].filter(Boolean).join(' · ') : conversation;
}

/** Who wrote last and how long the conversation is, for the row's line without a preview and for its spoken name. */
export function readDiscussionRowSubtitle(discussion: DiscussionOpenedSummaryV1, viewerAccountId: string): readonly string[] {
    return buildDiscussionRowSubtitle({
        latestAuthor: readLatestSpeakerName(discussion),
        latestIsViewer: isLatestSpeakerViewer(discussion, viewerAccountId),
        producedByAgent: discussion.latestMessage.producerV1?.kind === 'agent',
        messageCount: discussion.messageSeq,
        labels: discussionRowLabels,
    });
}

/** The row's second line as text read once, for a list that is itself read again (a composer's suggestions). */
export function readDiscussionRowSecondLine(discussion: DiscussionOpenedSummaryV1, viewerScope: ServerAccountScope): string {
    const { serverId, accountId } = viewerScope;
    const summary = resolveDiscussionRowSummary(discussion, discussionRowLabels);
    if (summary !== null) return summary;
    const isSessionVisible = readSessionRecordingVisibility();
    return readConversationLine(discussion, readLatestPreview(discussion, accountId,
        sessionId => discussionWaitingSessionName(selectSessionDisplayNameSource(storage.getState(), sessionId, serverId)),
        sessionId => isSessionVisible({ serverId, sessionId }))
        ?? readDiscussionRowSubtitle(discussion, accountId).join(' · '));
}

/**
 * A Discussion with nobody else in it (a second opinion, a talk with agents about a Doc) is marked by what it
 * is about, not by the viewer's own face (lab T2-L). Null keeps the faces, including when who is in it is
 * unknown.
 */
export function resolveDiscussionRowGlyph(
    discussion: Pick<DiscussionOpenedSummaryV1, 'anchor' | 'participantAccounts'>,
    viewerAccountId: string,
): IconName | null {
    const accounts = discussion.participantAccounts;
    if (!accounts || accounts.some(actor => actor.accountId !== viewerAccountId)) return null;
    if (discussion.anchor?.kind === 'session' && discussion.anchor.messageId) return 'scales';
    if (discussion.anchor?.kind === 'doc') return 'file-text';
    return 'robot';
}

/**
 * A Discussion's leading mark in a list: up to two of the people in it (owner and invited people, others first)
 * in one slot, or what it is about when nobody else is in it.
 */
export function DiscussionRowMark(props: Readonly<{
    discussion: DiscussionOpenedSummaryV1;
    viewerScope: ServerAccountScope;
    /** A mixed list distinguishes a Discussion when no other person supplies a leading mark. */
    showKindMark?: boolean;
    slotSize: number;
    markSize: number;
}>): React.ReactElement {
    const { discussion, viewerScope } = props;
    const { theme } = useUnistyles();
    const accounts = discussion.participantAccounts;
    const participants = accounts?.length
        ? [...accounts.filter(actor => actor.accountId !== viewerScope.accountId),
            ...accounts.filter(actor => actor.accountId === viewerScope.accountId)]
        : null;
    const authors = (participants?.map(actor => actor.accountId) ?? discussion.recentAuthorAccountIds).slice(0, 2);
    const glyph = resolveDiscussionRowGlyph(discussion, viewerScope.accountId)
        ?? (props.showKindMark && authors.every(id => id === viewerScope.accountId) ? 'chat-circle' : null);
    return <AvatarStack
        testID={`session-discussion-row-recent-authors-${discussion.id}`}
        size={props.slotSize}
        slot
        entries={glyph ? [{ key: 'glyph', avatar: false, testID: `session-discussion-row-glyph-${discussion.id}`,
            content: <Icon name={glyph} size={props.markSize} color={theme.colors.text.secondary} /> }]
            : authors.map((accountId) => {
                const avatar = readDiscussionRowAccountAvatar(
                    participants?.find(candidate => candidate.accountId === accountId) ?? discussion.latestMessage.accountActor,
                    accountId, viewerScope);
                return {
                    key: accountId,
                    testID: `session-discussion-row-recent-author-${discussion.id}-${accountId}`,
                    content: <Avatar id={avatar.id} imageUrl={avatar.imageUrl} size={props.slotSize} />,
                };
            })}
    />;
}
