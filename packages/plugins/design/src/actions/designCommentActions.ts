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
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { DiscussionOpenedMessageV1 } from '@happier-dev/plugin-sdk/actions';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignCommentThread, DesignProposalReviewItem } from '../ui/editor/designCollaboration.js';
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
        author: { name, initials: name.split(/\s+/u).slice(0, 2).map(word => word[0]).join('').toUpperCase(),
            color: 'var(--dce-accent)', agent: row.producerV1?.kind === 'agent' },
        at: new Date(row.createdAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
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
            proposals.push({
                id: `${message.discussionId}:${message.id}`, ref: message.messageRef, proposer: authorName(message),
                frameId: target.frameId, frameTitle: work.nodes[target.frameId]?.title ?? target.frameId, source: 'From a Design comment',
                baseRevision: target.baseRevision.bodyVersion, currentRevision: revision.bodyVersion, operations,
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
            }),
    },
    [ids.commentsReply]: {
        ...defineDesignAccountAction(ids.commentsReply, 'Post a Design comment', CanvasCommentReplyInputV1Schema, true, writeComment),
        confirmation: { title: 'Post this comment?', body: 'Share it in the Design discussion.', confirmLabel: 'Post' },
    },
    [ids.commentsAskAgent]: {
        ...defineDesignAccountAction(ids.commentsAskAgent, 'Ask an agent about this Design', CanvasCommentAskAgentInputV1Schema, true,
            ({ sessionId, ...input }, context) => writeComment(input, context, sessionId)),
        confirmation: { title: 'Ask this agent?', body: 'Send the comment to the selected Session.', confirmLabel: 'Ask' },
    },
};
