import { parsePluginHostActionInvocation, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    CanvasCommentAskAgentInputV1Schema, CanvasCommentListInputV1Schema, CanvasCommentReplyInputV1Schema,
    prepareCanvasDiscussionMutationV1,
} from '@happier-dev/plugin-sdk/actions';
import { formatExpressionFallbackV1, projectNativeJsonValueForTransport, readDiscussionMessageExpressionV1,
    readDiscussionMessagePartsV1 } from '@happier-dev/plugin-sdk/protocol';
import { classifyAccountActorLabelV1 } from '@happier-dev/plugin-sdk/ui';
import type { CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import type { ArtifactRevisionV1, CloudDesignPreviewDestinationV1 } from '@happier-dev/plugin-sdk/resources';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import { DesignLayerEditV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignCommentReaction, DesignCommentThread, DesignProposalReviewItem } from '../ui/editor/designCollaboration.js';
import { formatDesignTime } from '../ui/designIntlCache.js';
import { designLayerName } from '../ui/editor/designWorkProjection.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { defineDesignAccountAction } from './designActions.js';

function authorName(message: DiscussionOpenedMessageV1): string {
    const agent = message.producerV1?.kind === 'agent';
    const actor = agent ? message.requesterAccountActor : message.accountActor;
    const label = actor ? classifyAccountActorLabelV1(actor, false) : null;
    if (label?.kind === 'profile') return agent ? `${label.label}’s agent` : label.label;
    return agent ? 'Agent' : 'Someone';
}

export function projectDesignDiscussionMessage(row: DiscussionOpenedMessageV1) {
    const content = row.content;
    const text = content && ('parts' in content ? content : content.kind === 'canvas_node_comment' ? content.content : null);
    const parts = text ? readDiscussionMessagePartsV1(text).flatMap(part => {
        if (part.t === 'text') return [{ text: part.text }];
        if (part.t === 'attachment') return [{ text: part.attachment.name }];
        if (part.t === 'mention') return [{ text: part.participant.kind === 'account' ? '@Collaborator' : '@Happier Agent' }];
        const expression = readDiscussionMessageExpressionV1(part);
        if (expression) return [{ text: formatExpressionFallbackV1(expression), expression }];
        return part.t === 'reference' ? [{ text: part.reference.label ?? part.reference.token }] : [];
    }) : [];
    const body = parts.map(part => part.text).join('');
    if (!body) return { row, comment: null };
    const name = authorName(row);
    return { row, comment: {
        id: row.id, text: body, parts,
        ...(row.reactions?.length ? { reactions: row.reactions } : {}),
        author: { name, initials: name.split(/\s+/u).slice(0, 2).map(word => word[0]).join('').toUpperCase(),
            color: 'var(--dce-accent)', agent: row.producerV1?.kind === 'agent' },
        at: formatDesignTime(row.createdAt),
    } };
}

/** Project an opened Canvas Discussion onto the selected Work, keeping its committed message references. */
export function projectDesignDiscussionRead(
    root: DiscussionOpenedMessageV1,
    messages: readonly ReturnType<typeof projectDesignDiscussionMessage>[],
    ref: CanvasNodeRefV1['ref'],
    work: DesignWorkV1,
    revision: ArtifactRevisionV1,
): { thread?: DesignCommentThread; proposals: DesignProposalReviewItem[] } {
    const rootContent = root.content;
    if (root.seq !== 1 || !rootContent || !('kind' in rootContent) || rootContent.kind !== 'canvas_node_comment'
        || root.messageRef.discussion.serverId !== ref.serverId) return { proposals: [] };
    const { frameId, nodeId } = rootContent.node;
    const isThisWork = (candidate: CanvasNodeRefV1['ref']) => candidate.serverId === ref.serverId && candidate.artifactId === ref.artifactId;
    if (!isThisWork(rootContent.node.ref)) return { proposals: [] };
    const frame = Object.hasOwn(work.frames, frameId) ? work.frames[frameId] : undefined;
    const proposals: DesignProposalReviewItem[] = [];
    const comments: DesignCommentThread['messages'][number][] = [];
    for (const { row: message, comment } of messages) {
        if (comment) comments.push(comment);
        const content = message.content;
        if (!content) continue;
        if ('kind' in content && content.kind === 'canvas_edit_proposal') {
            const { target, operations, rationale } = content.proposal;
            const targetFrame = Object.hasOwn(work.frames, target.frameId) ? work.frames[target.frameId] : undefined;
            if (message.docEditProposalDispositionV1?.state !== 'open' || !isThisWork(target.ref) || !targetFrame) continue;
            const parsed = DesignLayerEditV1Schema.array().safeParse(operations);
            if (!parsed.success) continue;
            proposals.push({
                id: `${message.discussionId}:${message.id}`, ref: message.messageRef, proposer: authorName(message),
                frameId: target.frameId, frameTitle: work.nodes[target.frameId]?.title ?? target.frameId, source: 'From a Design comment',
                baseRevision: target.baseRevision.bodyVersion, currentRevision: revision.bodyVersion, operations: parsed.data,
                changes: operations.map(operation => {
                    const changedId = 'nodeId' in operation ? operation.nodeId : target.nodeId;
                    return { nodeId: changedId, label: designLayerName(targetFrame, changedId), detail: operation.op.replaceAll('_', ' ') };
                }),
                ...(rationale ? { why: rationale } : {}),
            });
        }
    }
    return {
        proposals,
        ...(frame && Object.hasOwn(frame.layerTree.nodes, nodeId) && comments.length ? { thread: {
            id: root.discussionId, frameId, nodeId, where: `${work.nodes[frameId]?.title ?? frameId} › ${designLayerName(frame, nodeId)}`,
            resolved: false, messages: comments, parent: root.messageRef,
        } } : {}),
    };
}

/** One owner-opened guest review comment on a preview link (`artifact.public_link.comments.list`); content null = unreadable. */
export type DesignLinkReviewComment = Readonly<{
    id: string;
    replyTo?: string;
    createdAt: number;
    hidden: boolean;
    author: 'guest' | 'owner';
    email?: string;
    reactions?: readonly DesignCommentReaction[];
    content: Readonly<{
        parts: readonly Readonly<{ t: string; text?: string; attachment?: unknown; reference?: unknown }>[];
        publicReview?: Readonly<{ name: string; pin?: Readonly<{ frameId: string; nodeId: string }> }>;
    }> | null;
}>;
export type DesignLinkReviewLink = Readonly<{ artifactId: string; shareId: string; cloudDestination?: CloudDesignPreviewDestinationV1 }>;
/** The reply target a link thread carries; the editor routes a reply on it to `artifact.public_link.comments.reply`. */
export type DesignLinkReviewParent = DesignLinkReviewLink & Readonly<{ kind: 'link-review'; commentId: string }>;

export function isDesignLinkReviewParent(value: unknown): value is DesignLinkReviewParent {
    return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'link-review';
}

const GUEST_RELATION = 'Guest (unverified)';

/**
 * Thread a preview link's guest comments onto the current Work. A pin resolves only while its frame still has the layer;
 * otherwise the thread is kept, unpinned, as an earlier-version thread. Content the host could not open stays as one
 * line instead of failing the list.
 */
export function projectDesignLinkReview(
    comments: readonly DesignLinkReviewComment[],
    link: DesignLinkReviewLink,
    work: DesignWorkV1,
    reactionDiscussionId?: string,
): DesignCommentThread[] {
    const byId = new Map(comments.map(comment => [comment.id, comment]));
    const rootOf = (comment: DesignLinkReviewComment) => {
        if (!comment.replyTo || !byId.has(comment.replyTo)) return comment;
        let current = comment;
        const seen = new Set<string>();
        while (current.replyTo && byId.has(current.replyTo) && !seen.has(current.id)) {
            seen.add(current.id);
            current = byId.get(current.replyTo)!;
        }
        return current;
    };
    const threads = new Map<string, DesignLinkReviewComment[]>();
    for (const comment of [...comments].sort((left, right) => left.createdAt - right.createdAt)) {
        const root = rootOf(comment);
        const bucket = threads.get(root.id);
        if (bucket) bucket.push(comment);
        else threads.set(root.id, [comment]);
    }
    return [...threads.entries()].map(([rootId, messages]) => {
        const pin = messages[0]!.content?.publicReview?.pin;
        const frame = pin && Object.hasOwn(work.frames, pin.frameId) ? work.frames[pin.frameId] : undefined;
        const pinned = Boolean(pin && frame && Object.hasOwn(frame.layerTree.nodes, pin.nodeId));
        const frameTitle = pin ? work.nodes[pin.frameId]?.title ?? 'Frame' : '';
        return {
            id: `link:${link.shareId}:${rootId}`,
            frameId: pin?.frameId ?? '',
            nodeId: pin?.nodeId ?? '',
            where: pinned && frame ? `${frameTitle} › ${designLayerName(frame, pin!.nodeId)}` : frameTitle,
            resolved: false,
            source: 'link' as const,
            ...(reactionDiscussionId ? { reactionDiscussionId } : {}),
            ...(pinned ? {} : { unpinned: true, ...(pin ? { earlier: true } : {}) }),
            parent: { kind: 'link-review', ...link, commentId: rootId } satisfies DesignLinkReviewParent,
            messages: messages.map(message => {
                const owner = message.author === 'owner';
                const name = message.content?.publicReview?.name ?? (owner ? 'You' : 'Guest');
                const parts = message.content?.parts.flatMap(part => {
                    if (part.t === 'text' && part.text) return [{ text: part.text }];
                    if ((part.t === 'expression' && part.attachment) || (part.t === 'reference' && part.reference)) {
                        const expression = readDiscussionMessageExpressionV1(part as Parameters<typeof readDiscussionMessageExpressionV1>[0]);
                        if (expression) return [{ text: formatExpressionFallbackV1(expression), expression }];
                    }
                    return [];
                }) ?? [];
                const text = parts.map(part => part.text).join('')
                    || (owner ? 'Unreadable reply' : 'Unreadable guest comment');
                return {
                    id: message.id, text, ...(parts.length ? { parts } : {}), hidden: message.hidden, ...(message.email ? { email: message.email } : {}),
                    ...(message.reactions?.length ? { reactions: message.reactions } : {}),
                    author: { name, initials: name.split(/\s+/u).slice(0, 2).map(word => word[0]).join('').toUpperCase(),
                        color: 'var(--dce-accent)', agent: false, relation: owner ? 'Owner' : GUEST_RELATION },
                    at: formatDesignTime(message.createdAt),
                };
            }),
        };
    });
}

function currentHome(context: PluginAccountActionContext): string {
    const serverId = context.accountScope?.serverId;
    if (!serverId) throw new PluginError({ code: 'server_target_mismatch', message: 'Select a Home for Design comments.' });
    return serverId;
}

async function writeComment(input: unknown, context: PluginAccountActionContext, sessionId?: string) {
    const child = prepareCanvasDiscussionMutationV1(input, currentHome(context), sessionId);
    const request = parsePluginHostActionInvocation(child.actionId, child.input);
    const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
    return projectNativeJsonValueForTransport(result);
}

export const designCommentActions = {
    [ids.commentsList]: {
        ...defineDesignAccountAction(ids.commentsList, 'List Design comments', CanvasCommentListInputV1Schema, false,
            async ({ ref, cursor }, context) => {
                if (ref.serverId !== currentHome(context)) {
                    throw new PluginError({ code: 'server_target_mismatch', message: 'Select a Design work on this Home.' });
                }
                const request = parsePluginHostActionInvocation('discussion.list', { state: 'active', anchorCanvasArtifactId: ref.artifactId,
                    ...(cursor === undefined ? {} : { cursor }) });
                const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
                return projectNativeJsonValueForTransport(result);
            }, { invokingUi: true }),
    },
    [ids.commentsReply]: {
        ...defineDesignAccountAction(ids.commentsReply, 'Post a Design comment', CanvasCommentReplyInputV1Schema, true, writeComment, { invokingUi: true }),
        confirmation: { title: 'Post this comment?', body: 'Share it in the Design discussion.', confirmLabel: 'Post' },
    },
    [ids.commentsAskAgent]: {
        ...defineDesignAccountAction(ids.commentsAskAgent, 'Ask an agent about this Design', CanvasCommentAskAgentInputV1Schema, true,
            ({ sessionId, ...input }, context) => writeComment(input, context, sessionId)),
        confirmation: { title: 'Ask this agent?', body: 'Send the comment to the selected Session.', confirmLabel: 'Ask' },
    },
};

export function groupDesignProposalOperations<Operation extends Readonly<{ op: string; nodeId?: string; parentId?: string | null }>>(
    operations: readonly Operation[], targetNodeId: string,
) {
    const byPart = new Map<string, Operation[]>();
    for (const edit of operations) {
        const nodeId = edit.nodeId ?? edit.parentId ?? targetNodeId;
        const part = byPart.get(nodeId);
        if (part) part.push(edit);
        else byPart.set(nodeId, [edit]);
    }
    return byPart;
}
