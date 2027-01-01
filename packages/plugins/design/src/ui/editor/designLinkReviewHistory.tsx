import { useState, type ReactNode } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { DiscussionReadResultV1Schema, type DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import type { DiscussionMessagePartV1 } from '@happier-dev/plugin-sdk/protocol';
import { projectDesignCommentParts } from '../../actions/designCommentProjection.js';
import { formatDesignTime } from '../designIntlCache.js';
import type { DesignCommentMessage, DesignCommentPart, DesignCommentThread } from './designCollaboration.js';
import { say, sayCount } from '../designText.js';

const GUEST_RELATION = say('plugins.design.ui.guestUnverified', 'Guest (unverified)');

export type HistoricalReviewMessageInput = Readonly<{
    id: string;
    createdAt: number;
    replyTo?: string | null;
    producer?: Readonly<{ v: 1; kind: 'public_share_guest'; shareId: string }> | Readonly<{ kind: string }> | null;
    content: Readonly<{
        parts: readonly DiscussionMessagePartV1[];
        publicReview?: Readonly<{ name: string; pin?: Readonly<{ frameId: string; nodeId: string }> }>;
    }> | null;
}>;

export type DesignLinkReviewHistoryEntry = Readonly<{
    discussionId: string;
    threads: readonly DesignCommentThread[];
}>;

export type PublicReviewDiscussionHistoryPage = Readonly<{
    discussions: readonly Readonly<{ id: string }>[];
    next: string | null;
}>;

function initialsOf(name: string): string {
    return name.trim().split(/\s+/u).slice(0, 2).map(word => word[0] ?? '').join('').toUpperCase() || '?';
}

/**
 * Projects owner-admitted `discussion.read` messages from a rotated or revoked link's review
 * Discussion into read-only threaded comments (`parent: null`, `resolved: true`).
 */
export function projectHistoricalLinkReviewMessages(
    discussionId: string,
    messages: readonly HistoricalReviewMessageInput[],
): DesignCommentThread[] {
    const reviewMessages = messages.filter(message => message.producer?.kind === 'public_share_guest'
        || (message.replyTo && message.content?.publicReview));
    const byId = new Map(reviewMessages.map(message => [message.id, message]));
    const rootOf = (message: HistoricalReviewMessageInput) => {
        if (!message.replyTo || !byId.has(message.replyTo)) return message;
        let current = message;
        const seen = new Set<string>();
        while (current.replyTo && byId.has(current.replyTo) && !seen.has(current.id)) {
            seen.add(current.id);
            current = byId.get(current.replyTo)!;
        }
        return current;
    };
    const grouped = new Map<string, HistoricalReviewMessageInput[]>();
    for (const message of reviewMessages.sort((left, right) => left.createdAt - right.createdAt)) {
        const root = rootOf(message);
        const bucket = grouped.get(root.id);
        if (bucket) bucket.push(message);
        else grouped.set(root.id, [message]);
    }
    return [...grouped.entries()].map(([rootId, threadMessages]) => ({
        id: `link-history:${discussionId}:${rootId}`,
        frameId: '',
        nodeId: '',
        where: say('plugins.design.ui.previousLink', 'Previous link'),
        resolved: true,
        parent: null,
        messages: threadMessages.map(message => {
            const isGuest = message.producer?.kind === 'public_share_guest';
            const name = message.content?.publicReview?.name ?? (isGuest ? say('plugins.design.ui.guest', 'Guest') : say('plugins.design.ui.owner', 'Owner'));
            const parts = projectDesignCommentParts(message.content?.parts ?? []);
            const text = parts.map(part => part.text).join('')
                || (isGuest ? say('plugins.design.ui.unreadableGuestComment', 'Unreadable guest comment') : say('plugins.design.ui.unreadableReply', 'Unreadable reply'));
            return {
                id: message.id,
                text,
                ...(parts.some(part => part.expression) ? { parts } : {}),
                author: {
                    name,
                    initials: initialsOf(name),
                    color: 'var(--dce-accent)',
                    agent: false,
                    relation: isGuest ? GUEST_RELATION : say('plugins.design.ui.owner', 'Owner'),
                },
                at: formatDesignTime(message.createdAt),
            };
        }),
    }));
}

/**
 * Loads historical review discussions for an Artifact (`GET /v1/artifacts/:artifactId/public-review-discussions`),
 * skips any discussion IDs already shown as active link reviews, and opens each historical Discussion through
 * the owner-admitted Discussion reader (`discussion.read`).
 */
export async function loadPreviousLinkReviewHistory(input: Readonly<{
    artifactId: string;
    activeDiscussionIds?: ReadonlySet<string>;
    fetchHistory: (query: Readonly<{ artifactId: string; after?: string; limit?: number }>) => Promise<PublicReviewDiscussionHistoryPage>;
    readDiscussion: (discussionId: string) => Promise<Readonly<{ messages: readonly HistoricalReviewMessageInput[] }>>;
    after?: string;
    limit?: number;
}>): Promise<Readonly<{ entries: readonly DesignLinkReviewHistoryEntry[]; next: string | null }>> {
    const page = await input.fetchHistory({
        artifactId: input.artifactId,
        after: input.after,
        limit: input.limit,
    });
    const historicalIds = page.discussions
        .map(discussion => discussion.id)
        .filter(id => !input.activeDiscussionIds?.has(id));
    const loaded = await Promise.all(historicalIds.map(async (discussionId) => {
        const read = await input.readDiscussion(discussionId);
        const threads = projectHistoricalLinkReviewMessages(discussionId, read.messages);
        return threads.length > 0 ? { discussionId, threads } : null;
    }));
    const entries: DesignLinkReviewHistoryEntry[] = [];
    for (const entry of loaded) {
        if (entry !== null) entries.push(entry);
    }
    return { entries, next: page.next };
}

function toHistoricalReviewMessage(row: DiscussionOpenedMessageV1): HistoricalReviewMessageInput {
    const content = row.content && 'parts' in row.content
        ? {
            parts: row.content.parts,
            ...(row.content.publicReview
                ? { publicReview: { name: row.content.publicReview.name } }
                : {}),
        }
        : null;
    const replyTo = row.replyTarget?.kind === 'message' ? row.replyTarget.messageId : null;
    return {
        id: row.id,
        createdAt: row.createdAt,
        replyTo,
        producer: row.producerV1 ?? null,
        content,
    };
}

/**
 * Studio loader for rotated/revoked preview-link review history: lists historical discussions
 * through `fetchHistory` and opens each non-active discussion through `discussion.read`.
 */
export async function loadDesignStudioPreviousLinkReviews(input: Readonly<{
    artifactId: string;
    activeDiscussionIds?: ReadonlySet<string>;
    fetchHistory: (query: Readonly<{ artifactId: string; after?: string; limit?: number }>) => Promise<PublicReviewDiscussionHistoryPage>;
    executeAction: (actionId: string, payload: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>;
    signal: AbortSignal;
    after?: string;
    limit?: number;
}>): Promise<Readonly<{ entries: readonly DesignLinkReviewHistoryEntry[]; next: string | null }>> {
    return loadPreviousLinkReviewHistory({
        artifactId: input.artifactId,
        activeDiscussionIds: input.activeDiscussionIds,
        fetchHistory: input.fetchHistory,
        readDiscussion: async (discussionId) => {
            const messages: HistoricalReviewMessageInput[] = [];
            let throughSeq: number | undefined;
            let beforeSeq: number | undefined;
            for (;;) {
                const payload: Record<string, unknown> = { discussionId };
                if (beforeSeq !== undefined) payload.beforeSeq = beforeSeq;
                if (throughSeq !== undefined) payload.throughSeq = throughSeq;
                const page = DiscussionReadResultV1Schema.parse(
                    await input.executeAction('discussion.read', payload as JsonValue, { signal: input.signal }),
                );
                throughSeq ??= page.messageSeq;
                messages.push(...page.messages.map(toHistoricalReviewMessage));
                const oldest = page.messages[0]?.seq;
                if (!page.hasMoreOlder || oldest === undefined || (beforeSeq !== undefined && oldest >= beforeSeq)) {
                    break;
                }
                beforeSeq = oldest;
            }
            return { messages };
        },
        after: input.after,
        limit: input.limit,
    });
}

/**
 * Read-only "Previous link reviews" history section for rotated/revoked preview links inside
 * the Design collaboration panel.
 */
export function DesignPreviousLinkReviews(props: Readonly<{
    entries: readonly DesignLinkReviewHistoryEntry[];
    hasMore: boolean;
    loading: boolean;
    error?: string | null;
    onLoadMore?: () => void;
    renderExpression?: (part: DesignCommentPart, index: number) => ReactNode;
}>) {
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const { renderExpression } = props;
    function renderMessage(message: DesignCommentMessage) {
        return message.parts && renderExpression
            ? message.parts.map((part, index) => part.expression ? renderExpression(part, index) : part.text)
            : message.text;
    }
    const totalThreads = props.entries.reduce((sum, entry) => sum + entry.threads.length, 0);
    if (totalThreads === 0 && !props.loading && !props.hasMore && !props.error) return null;

    return (
        <section className="dce-prev-links" aria-label={say('plugins.design.ui.previousLinkReviews', 'Previous link reviews')}>
            <div className="dce-cmh" role="presentation">
                {say('plugins.design.ui.previousLinkReviews', 'Previous link reviews')}{totalThreads > 0 ? ` (${totalThreads})` : ''}
            </div>
            {props.error ? <div className="dce-empty">{props.error}</div> : null}
            {props.entries.flatMap(entry => entry.threads.map(thread => {
                const first = thread.messages[0];
                if (!first) return null;
                const expanded = expandedId === thread.id;
                const replyCount = thread.messages.length - 1;
                // Keep expression controls out of the thread's toggle button.
                const details = first.parts && renderExpression ? thread.messages : thread.messages.slice(1);
                return (
                    <div key={thread.id} className="dce-prev-item">
                        <button
                            type="button"
                            role="listitem"
                            data-previous-link-thread={thread.id}
                            aria-expanded={expanded}
                            className="dce-cm"
                            onClick={() => setExpandedId(current => current === thread.id ? null : thread.id)}
                        >
                            <span className="n dot" />
                            <span className="x">
                                <span className="h">
                                    <span className="dce-av sm" style={{ background: first.author.color }}>{first.author.initials}</span>
                                    <b>{first.author.name}</b>
                                    {first.author.relation ? <span className="rel">{first.author.relation}</span> : null}
                                    <span className="tm">{first.at}</span>
                                </span>
                                <span className="p">{first.text}</span>
                                <span className="f">
                                    {thread.where}
                                    {replyCount > 0 ? <><i>·</i>{sayCount(replyCount, ['plugins.design.ui.1Reply', '1 reply'], ['plugins.design.ui.replies', '{count} replies'])}</> : null}
                                </span>
                            </span>
                        </button>
                        {expanded && details.length > 0 ? (
                            <div className="dce-prev-replies" role="list">
                                {details.map(reply => (
                                    <div key={reply.id} role="listitem" className="dce-cm">
                                        <span className="x">
                                            <span className="h">
                                                <span className="dce-av sm" style={{ background: reply.author.color }}>{reply.author.initials}</span>
                                                <b>{reply.author.name}</b>
                                                {reply.author.relation ? <span className="rel">{reply.author.relation}</span> : null}
                                                <span className="tm">{reply.at}</span>
                                            </span>
                                            <span className="p">{renderMessage(reply)}</span>
                                        </span>
                                    </div>
                                ))}
                            </div>
                        ) : null}
                    </div>
                );
            }))}
            {props.loading ? <div className="dce-empty">{say('plugins.design.ui.loadingPreviousLinkReviews', 'Loading previous link reviews…')}</div> : null}
            {!props.loading && props.hasMore && props.onLoadMore ? (
                <button type="button" className="dce-btn ghost" onClick={props.onLoadMore}>
                    {say('plugins.design.ui.loadOlderLinkReviews', 'Load older link reviews')}
                </button>
            ) : null}
        </section>
    );
}
