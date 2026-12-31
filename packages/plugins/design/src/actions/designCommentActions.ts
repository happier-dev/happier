import { parsePluginHostActionInvocation, parseQualifiedPluginActionId, type PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod/v4';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import {
    CanvasCommentAskAgentInputV1Schema, CanvasCommentListInputV1Schema, CanvasCommentReplyInputV1Schema,
    DiscussionCanvasBuildPictureFieldsV1Schema, prepareCanvasDiscussionMutationV1,
} from '@happier-dev/plugin-sdk/actions';
import { formatExpressionFallbackV1, projectNativeJsonValueForTransport, readDiscussionMessageExpressionV1,
    readDiscussionMessagePartsV1, readDiscussionPublicReviewPinsV1, type DiscussionMessagePartV1 } from '@happier-dev/plugin-sdk/protocol';
import { classifyAccountActorLabelV1 } from '@happier-dev/plugin-sdk/ui';
import { ArtifactRevisionV1Schema, CanvasArtifactRefV1Schema,
    type PublicShareReviewOwnerOpenedCommentsV1Schema, type CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import type { ArtifactRevisionV1, CloudDesignPreviewDestinationV1 } from '@happier-dev/plugin-sdk/resources';
import { DiscussionListResultV1Schema, DiscussionReadResultV1Schema,
    type DiscussionOpenedMessageV1, type DiscussionReadInputV1 } from '@happier-dev/plugin-sdk/actions';
import { DesignLayerEditV1Schema, type DesignLayerEditV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignCommentAuthor, DesignCommentPart, DesignCommentThread, DesignLinkReviewMark, DesignReactionPerson, DesignProposalReviewItem } from '../ui/editor/designCollaboration.js';
import { formatDesignTime } from '../ui/designIntlCache.js';
import { designLayerName, readDesignReviewAlbum } from '../ui/editor/designWorkProjection.js';
import { DESIGN_ACTION_IDS as ids, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { defineDesignAccountAction } from './designActions.js';
import { readDesignBuild, selectDesignBuildPicture } from './designBuildActions.js';

function isDesignReview(message: DiscussionOpenedMessageV1): boolean {
    const producer = message.producerV1;
    const action = producer?.kind === 'workflow' && producer.execution.kind === 'action'
        ? parseQualifiedPluginActionId(producer.execution.actionId) : null;
    return action?.pluginId === DESIGN_PLUGIN_ID && (action.localId === ids.panelSummary || action.localId === ids.panelSaveVariant);
}

/** The author as the App's Discussions name them (`AccountByline`): You, a name, Former member, Happier member. */
function commentAuthor(message: DiscussionOpenedMessageV1, selfAccountId?: string | null) {
    const agent = message.producerV1?.kind === 'agent';
    const actor = agent ? message.requesterAccountActor : message.accountActor;
    const label = actor ? classifyAccountActorLabelV1(actor, actor.accountId === selfAccountId) : null;
    const name = label?.kind === 'self' ? 'You' : label?.kind === 'profile' ? label.label : null;
    // On a shared Work the review names whose run wrote it, so its words never read as Happier's own verdict.
    if (isDesignReview(message)) return { name: name ? `Design review · ${name}` : 'Design review' };
    if (agent) return { name: label?.kind === 'self' ? 'Your agent' : name ? `${name}’s agent` : 'Agent' };
    const avatarUrl = !message.producerV1 && label?.kind !== 'former' ? actor?.profile?.avatarUrl : null;
    return {
        name: name ?? (message.producerV1?.kind === 'workflow' ? 'Workflow' : label?.kind === 'former' ? 'Former member' : 'Happier member'),
        // Your own comment reads "You"; its circle keeps the initials others see.
        ...(actor && label?.kind === 'self' ? { initialsOf: classifyAccountActorLabelV1(actor, false) } : {}),
        ...(avatarUrl ? { avatarUrl } : {}),
    };
}

/** What a comment shows, piece by piece: its words, and stickers or GIFs with the name that stands in for them. */
export function projectDesignCommentParts(parts: readonly DiscussionMessagePartV1[]): DesignCommentPart[] {
    return parts.flatMap((part): DesignCommentPart[] => {
        if (part.t === 'text') return part.text ? [{ text: part.text }] : [];
        if (part.t === 'attachment') return [{ text: part.attachment.name }];
        if (part.t === 'mention') return [{ text: part.participant.kind === 'account' ? '@Collaborator' : '@Happier Agent' }];
        const expression = readDiscussionMessageExpressionV1(part);
        if (expression) {
            const expressionItemType = part.t === 'expression' ? part.attachment.presentation.expressionItemType : undefined;
            return [{ text: formatExpressionFallbackV1(expression), expression, ...(expressionItemType ? { expressionItemType } : {}) }];
        }
        return part.t === 'reference' ? [{ text: part.reference.label ?? part.reference.token }] : [];
    });
}

export function designCommentPerson({ initialsOf, ...person }: Pick<DesignCommentAuthor, 'name' | 'avatarUrl' | 'relation'> & {
    initialsOf?: ReturnType<typeof classifyAccountActorLabelV1>;
}): Omit<DesignCommentAuthor, 'agent'> {
    return { ...person, initials: (initialsOf?.kind === 'profile' ? initialsOf.label : person.name).split(/\s+/u).slice(0, 2).map(word => word[0]).join('').toUpperCase(),
        color: 'var(--dce-accent)' };
}

export function projectDesignDiscussionMessage(row: DiscussionOpenedMessageV1, selfAccountId?: string | null) {
    const content = row.content;
    const text = content && ('parts' in content ? content : content.kind === 'canvas_node_comment' ? content.content : null);
    const parts = text ? projectDesignCommentParts(readDiscussionMessagePartsV1(text)) : [];
    const proposal = content && 'kind' in content && content.kind === 'canvas_edit_proposal' ? content.proposal : undefined;
    const operations = proposal ? DesignLayerEditV1Schema.array().safeParse(proposal.operations).data : undefined;
    const disposition = row.docEditProposalDispositionV1?.state;
    const decision = disposition === 'accepted' ? 'Accepted proposal' : disposition === 'declined' ? 'Declined proposal' : undefined;
    const body = proposal && decision
        ? [decision, proposal.rationale, ...new Set(operations?.map(changeDetail))].filter(Boolean).join(' · ')
        : parts.map(part => part.text).join('');
    const projectedProposal = proposal ? { ...proposal, operations } : undefined;
    const author = commentAuthor(row, selfAccountId);
    const { name } = author;
    if (!body) return { row, name, comment: null, proposal: projectedProposal };
    return { row, name, comment: {
        id: row.id, text: body, ...(parts.length ? { parts } : {}),
        ...(row.reactions?.length ? { reactions: row.reactions } : {}),
        author: { ...designCommentPerson(author), agent: row.producerV1?.kind === 'agent' },
        at: formatDesignTime(row.createdAt),
    }, proposal: projectedProposal };
}

const quoted = (text: string) => `“${text.length > 60 ? `${text.slice(0, 59).trimEnd()}…` : text}”`;

function changeDetail(edit: DesignLayerEditV1): string {
    switch (edit.op) {
        case 'set_text': return `Now reads ${quoted(edit.text.trim())}`;
        case 'set_styles': case 'set_frame_styles': return `New ${Object.keys(edit.styles).map(name => name.replaceAll('-', ' ')).join(', ')}`;
        case 'set_asset': return 'New image';
        case 'clear_asset': return 'Without its image';
        case 'move': return 'Moved';
        case 'delete': return 'Removed';
        case 'duplicate': return 'Duplicated';
        case 'replace_html': return 'Redrawn';
        case 'insert_html': case 'insert_layers': return 'Adds a part here';
        case 'set_stylesheet': return 'New shared styles';
        default: return 'New settings';
    }
}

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

/** What a proposal does, one entry for each part it touches, in the order it touches them. */
export function designProposalChanges(operations: readonly DesignLayerEditV1[], frame: DesignWorkV1['frames'][string], targetNodeId: string) {
    return [...groupDesignProposalOperations(operations, targetNodeId)].map(([nodeId, edits]) => ({
        nodeId, label: designLayerName(frame, nodeId), detail: [...new Set(edits.map(changeDetail))].join(' · '),
    }));
}

type DesignCanvasDiscussionPage = Readonly<{
    state: 'active' | 'archived';
    cursor?: string | null;
    producerRunId?: string;
}>;

function designCanvasDiscussionQuery(artifactId: string, page: DesignCanvasDiscussionPage) {
    return {
        state: page.state, anchorCanvasArtifactId: artifactId,
        ...(page.producerRunId === undefined ? {} : { producerRunId: page.producerRunId }),
        ...(page.cursor == null ? {} : { cursor: page.cursor }),
    };
}

type ListedDiscussion = z.output<typeof DiscussionListResultV1Schema>['discussions'][number];
type CanvasDiscussionSummary = Readonly<{
    first: NonNullable<ListedDiscussion['firstMessage']>;
    archived: boolean;
    capabilities: ListedDiscussion['capabilities'];
    messageSeq: ListedDiscussion['messageSeq'];
    encryptionMode: ListedDiscussion['encryptionMode'];
}>;
type CanvasDiscussionAnchor = Extract<NonNullable<ListedDiscussion['anchor']>, { kind: 'canvas' }>['canvas'];
type DiscussionRootText = Extract<NonNullable<DiscussionOpenedMessageV1['content']>, { parts: unknown }>;
type BuildPictureAnchor = NonNullable<DiscussionRootText['canvasBuildPicture']>;

function readBuildPictureAnchor(message: DiscussionOpenedMessageV1): BuildPictureAnchor | undefined {
    const { content, seq } = message;
    return seq === 1 && content && 'parts' in content ? content.canvasBuildPicture : undefined;
}

/** One Discussion page supplies the canvas, Details, and the selected built picture. */
export async function readDesignCanvasDiscussions(
    executeAction: (actionId: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>,
    ref: CanvasNodeRefV1['ref'],
    page: DesignCanvasDiscussionPage,
    signal: AbortSignal,
) {
    const input = designCanvasDiscussionQuery(ref.artifactId, page);
    const result = DiscussionListResultV1Schema.parse(await executeAction('discussion.list', input, { signal }));
    if (result.serverId !== ref.serverId) return undefined;
    const threads: Array<CanvasDiscussionSummary & {
        canvas: CanvasDiscussionAnchor;
        newestOpenProposal: ListedDiscussion['newestOpenCanvasProposal'];
    }> = [];
    const builtThreads: Array<CanvasDiscussionSummary & { build: BuildPictureAnchor }> = [];
    let locked = false;
    for (const { anchor, firstMessage: first, archivedAt, capabilities, messageSeq, encryptionMode, keyReadiness,
        newestOpenCanvasProposal } of result.discussions) {
        // Older comments whose key hasn't reached this reader yet. The list never says what they are about.
        if (!keyReadiness) locked = true;
        if (anchor?.kind !== 'canvas' || anchor.canvas.ref.serverId !== ref.serverId || anchor.canvas.ref.artifactId !== ref.artifactId || !first) continue;
        const summary = { first, archived: archivedAt !== null, capabilities, messageSeq, encryptionMode };
        const build = readBuildPictureAnchor(first);
        if (build) builtThreads.push({ ...summary, build });
        else threads.push({ ...summary, canvas: anchor.canvas, newestOpenProposal: newestOpenCanvasProposal });
    }
    return { next: result.nextCursor, incomplete: result.incomplete, locked, threads, builtThreads };
}

/** Read a canvas thread at one message sequence, including the replies outside its first page. */
export async function readDesignDiscussionMessages(
    executeAction: (actionId: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>,
    serverId: string,
    initial: DiscussionReadInputV1,
    signal: AbortSignal,
) {
    const { discussionId, afterSeq } = initial;
    let selection = initial;
    let throughSeq: number | undefined = initial.throughSeq;
    const messages: DiscussionOpenedMessageV1[] = [];
    while (!signal.aborted) {
        const page = DiscussionReadResultV1Schema.parse(await executeAction('discussion.read', selection, { signal }));
        if (signal.aborted || page.serverId !== serverId || page.discussionId !== discussionId) return;
        throughSeq ??= page.messageSeq;
        messages.push(...page.messages);
        const oldest = page.messages[0]?.seq;
        const newest = page.messages.at(-1)?.seq;
        if (afterSeq === undefined && page.hasMoreOlder && oldest !== undefined) {
            selection = { discussionId, beforeSeq: oldest, throughSeq };
        } else if (afterSeq !== undefined && newest !== undefined && newest < throughSeq) {
            selection = { discussionId, afterSeq: newest, throughSeq };
        } else {
            return { messages, throughSeq };
        }
    }
}

/** Project an opened Canvas Discussion onto the selected Work, keeping its committed message references. */
export function projectDesignDiscussionRead(
    root: DiscussionOpenedMessageV1,
    messages: readonly ReturnType<typeof projectDesignDiscussionMessage>[],
    ref: CanvasNodeRefV1['ref'],
    work: DesignWorkV1,
    revision: ArtifactRevisionV1,
    canvas?: NonNullable<Awaited<ReturnType<typeof readDesignCanvasDiscussions>>>['threads'][number]['canvas'],
): { thread?: DesignCommentThread; proposals: DesignProposalReviewItem[] } {
    const rootContent = root.content;
    if (root.seq !== 1 || !rootContent || readBuildPictureAnchor(root) || root.messageRef.discussion.serverId !== ref.serverId) {
        return { proposals: [] };
    }
    const kind = 'kind' in rootContent ? rootContent.kind : undefined;
    const accountReview = !root.producerV1 && 'parts' in rootContent ? rootContent.publicReview : undefined;
    const rootTarget = 'kind' in rootContent && rootContent.kind === 'canvas_node_comment' ? rootContent.node
        : 'kind' in rootContent && rootContent.kind === 'canvas_edit_proposal' ? rootContent.proposal.target : undefined;
    const isThisWork = (candidate: CanvasNodeRefV1['ref']) => candidate.serverId === ref.serverId && candidate.artifactId === ref.artifactId;
    if (rootTarget ? !isThisWork(rootTarget.ref) : kind !== undefined || !canvas || !isThisWork(canvas.ref) || !(isDesignReview(root) || accountReview)) {
        return { proposals: [] };
    }
    const pins = readDiscussionPublicReviewPinsV1(accountReview);
    const review = accountReview ? projectDesignReviewMarks(pins, work, pins.length ? designReviewPhotoTargets(work) : undefined) : undefined;
    const { frameId, nodeId } = rootTarget ?? review?.pin ?? { frameId: '', nodeId: '' };
    const frame = Object.hasOwn(work.frames, frameId) ? work.frames[frameId] : undefined;
    const proposals: DesignProposalReviewItem[] = [];
    const comments: DesignCommentThread['messages'][number][] = [];
    for (const { row: message, name, comment, proposal } of messages) {
        if (comment) comments.push(message.id === root.id && review?.marks.length ? { ...comment, marks: review.marks } : comment);
        if (proposal) {
            const { target, operations, rationale } = proposal;
            const targetFrame = Object.hasOwn(work.frames, target.frameId) ? work.frames[target.frameId] : undefined;
            if (message.docEditProposalDispositionV1?.state !== 'open' || !isThisWork(target.ref) || !targetFrame || !operations) continue;
            proposals.push({
                id: `${message.discussionId}:${message.id}`, ref: message.messageRef, target, proposer: name, createdAt: message.createdAt,
                ...(message.producerV1?.kind === 'agent' ? { producerSessionId: message.producerV1.sessionId } : {}),
                frameTitle: work.nodes[target.frameId]?.title ?? target.frameId, source: kind === 'canvas_node_comment' ? 'From a Design comment' : 'Refinement',
                currentRevision: revision, operations,
                changes: designProposalChanges(operations, targetFrame, target.nodeId),
                ...(rationale ? { why: rationale } : {}),
            });
        }
    }
    const pinned = frame && Object.hasOwn(frame.layerTree.nodes, nodeId);
    return {
        proposals,
        ...(comments.length > 0 ? { thread: {
            id: root.discussionId, frameId, nodeId,
            where: review?.where || (pinned ? `${work.nodes[frameId]?.title ?? frameId} › ${designLayerName(frame, nodeId)}`
                : work.nodes[frameId]?.title ?? 'Design'),
            ...(pinned ? {} : { unpinned: true, ...(rootTarget || review?.earlier ? { earlier: true } : {}) }),
            resolved: false, messages: comments, startedAt: root.createdAt, parent: root.messageRef,
            ...(pinned && isDesignReview(root) ? { reviewNote: comments.find(comment => comment.id === root.id)?.text } : {}),
        } } : {}),
    };
}

type OwnerOpenedReviewComment = ReturnType<typeof PublicShareReviewOwnerOpenedCommentsV1Schema.parse>['comments'][number];

/** One owner-opened guest review comment on a preview link (`artifact.public_link.comments.list`); content null = unreadable. */
export type DesignLinkReviewComment = Readonly<{
    id: string;
    seq?: number;
    replyTo?: string;
    createdAt: number;
    hidden: boolean;
    author: 'guest' | 'owner';
    guestActorId?: string;
    email?: string;
    reactions?: Readonly<NonNullable<OwnerOpenedReviewComment['reactions']>>;
    content: Readonly<{
        parts: readonly DiscussionMessagePartV1[];
        publicReview?: NonNullable<OwnerOpenedReviewComment['content']>['publicReview'];
    }> | null;
}>;
export type DesignLinkReviewLink = Readonly<{ artifactId: string; shareId: string; cloudDestination?: CloudDesignPreviewDestinationV1 }>;
/** The reply target a link thread carries; the editor routes a reply on it to `artifact.public_link.comments.reply`. */
export type DesignLinkReviewParent = DesignLinkReviewLink & Readonly<{ kind: 'link-review'; commentId: string }>;

export function isDesignLinkReviewParent(value: unknown): value is DesignLinkReviewParent {
    return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === 'link-review';
}

const GUEST_RELATION = 'Guest (unverified)';

function designReviewPhotoTargets(work: DesignWorkV1) {
    const album = readDesignReviewAlbum(work);
    return album && new Map(album.map((photo, order) => [photo.frameId, { photo, order }]));
}

function projectDesignReviewMarks(
    pins: ReturnType<typeof readDiscussionPublicReviewPinsV1>,
    work: DesignWorkV1,
    photos: ReturnType<typeof designReviewPhotoTargets>,
) {
    const resolved: { order: number; mark: Exclude<DesignLinkReviewMark, { kind: 'earlier' }> }[] = [];
    const earlier: DesignLinkReviewMark[] = [];
    for (const pin of pins) {
        if (photos) {
            const entry = photos.get(pin.frameId);
            if (entry?.photo.nodeId === pin.nodeId) {
                resolved.push({ order: entry.order, mark: { kind: 'photo', ...pin, title: entry.photo.title } });
                continue;
            }
        } else if (Object.hasOwn(work.frames, pin.frameId)
            && Object.hasOwn(work.frames[pin.frameId]!.layerTree.nodes, pin.nodeId)) {
            resolved.push({ order: resolved.length, mark: { kind: 'point', ...pin } });
            continue;
        }
        earlier.push({ kind: 'earlier' });
    }
    if (photos) resolved.sort((left, right) => left.order - right.order);
    const pin = resolved[0]?.mark;
    const marks = [...resolved.map(entry => entry.mark), ...earlier];
    const where = photos ? resolved.map(({ mark }) => work.nodes[mark.frameId]!.title).join(', ') : pin ? `${work.nodes[pin.frameId]?.title ?? 'Frame'} › ${designLayerName(work.frames[pin.frameId]!, pin.nodeId)}` : '';
    return { pin, marks, earlier: earlier.length > 0, where };
}

/**
 * Thread a preview link's guest comments onto the current Work. Missing targets stay as anonymous
 * earlier-version entries, and the surviving marks can still anchor the thread.
 */
export function projectDesignLinkReview(
    comments: readonly DesignLinkReviewComment[],
    link: DesignLinkReviewLink,
    work: DesignWorkV1,
    reactionDiscussionId?: string,
): DesignCommentThread[] {
    const photos = comments.some(comment => !comment.replyTo && comment.content?.publicReview)
        ? designReviewPhotoTargets(work) : undefined;
    const byId = new Map(comments.map(comment => [comment.id, comment]));
    const guestPeople = new Map<string, DesignReactionPerson>();
    for (const comment of comments) {
        const { guestActorId, content } = comment;
        if (comment.author !== 'guest' || !guestActorId || !content?.publicReview || guestPeople.has(guestActorId)) continue;
        guestPeople.set(guestActorId, { ...designCommentPerson({ name: content.publicReview.name }), guest: true });
    }
    const unnamedGuest: DesignReactionPerson = { ...designCommentPerson({ name: '' }), initials: 'G', guest: true };
    for (const comment of comments) {
        for (const reaction of comment.reactions ?? []) {
            if (reaction.guest && !guestPeople.has(reaction.actorId)) guestPeople.set(reaction.actorId, unnamedGuest);
        }
    }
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
        const root = byId.get(rootId)!;
        const pins = root.replyTo ? [] : readDiscussionPublicReviewPinsV1(root.content?.publicReview);
        const { pin, marks, earlier, where } = projectDesignReviewMarks(pins, work, photos);
        const rootName = root.author === 'guest' ? root.content?.publicReview?.name : undefined;
        const linkReplyRecipients = [{ messageId: rootId, name: rootName ?? 'Guest' }];
        const seenGuests = new Set([root.guestActorId ?? root.id]);
        for (const message of messages) {
            const guest = message.guestActorId ?? message.id;
            if (message.author !== 'guest' || seenGuests.has(guest)) continue;
            seenGuests.add(guest);
            linkReplyRecipients.push({ messageId: message.id, name: message.content?.publicReview?.name ?? 'Guest' });
        }
        return {
            id: `link:${link.shareId}:${rootId}`,
            frameId: pin?.frameId ?? '',
            nodeId: pin?.nodeId ?? '',
            where,
            resolved: false,
            source: 'link' as const,
            ...(guestPeople.size ? { people: guestPeople } : {}),
            startedAt: messages[0]!.createdAt,
            ...(reactionDiscussionId ? { reactionDiscussionId } : {}),
            ...(pin ? {} : { unpinned: true, ...(earlier ? { earlier: true } : {}) }),
            parent: { kind: 'link-review', ...link, commentId: rootId } satisfies DesignLinkReviewParent,
            linkReplyRecipients,
            messages: messages.map(message => {
                const owner = message.author === 'owner';
                const name = message.content?.publicReview?.name ?? (owner ? 'You' : 'Guest');
                const parts = projectDesignCommentParts(message.content?.parts ?? []);
                const text = parts.map(part => part.text).join('')
                    || (owner ? 'Unreadable reply' : 'Unreadable guest comment');
                return {
                    id: message.id, text, ...(parts.length ? { parts } : {}), hidden: message.hidden, ...(message.email ? { email: message.email } : {}),
                    ...(message.id === rootId && marks.length ? { marks } : {}),
                    ...(message.reactions?.length ? { reactions: message.reactions } : {}),
                    author: { ...designCommentPerson({ name, relation: owner ? 'Owner' : GUEST_RELATION }), agent: false },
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

async function writeComment(child: ReturnType<typeof prepareCanvasDiscussionMutationV1>, context: PluginAccountActionContext, replayOnly?: true) {
    const request = parsePluginHostActionInvocation(child.actionId, replayOnly ? { ...child.input, replayOnly } : child.input);
    const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
    return projectNativeJsonValueForTransport(result);
}

const BuildPictureCommentInputSchema = z.strictObject({
    target: z.strictObject({ v: z.literal(1), ref: CanvasArtifactRefV1Schema, baseRevision: ArtifactRevisionV1Schema }),
    build: DiscussionCanvasBuildPictureFieldsV1Schema,
    localId: CanvasCommentReplyInputV1Schema.shape.localId,
    content: CanvasCommentReplyInputV1Schema.shape.content,
});
const DesignCommentInputSchema = z.union([CanvasCommentReplyInputV1Schema, BuildPictureCommentInputSchema]);

async function writeDesignComment(input: z.output<typeof DesignCommentInputSchema>, context: PluginAccountActionContext) {
    const serverId = currentHome(context);
    if (!('build' in input)) return writeComment(prepareCanvasDiscussionMutationV1(input, serverId), context);
    const { target, build, localId, content } = input;
    const mutation = prepareCanvasDiscussionMutationV1(
        { target, localId, content: { ...content, canvasBuildPicture: { v: 1, ...build } } }, serverId);
    if (localId !== undefined) {
        try {
            return await writeComment(mutation, context, true);
        } catch (error) {
            if (!(error instanceof PluginError) || error.code !== 'discussion_creation_required') throw error;
        }
    }
    const { manifest } = await readDesignBuild({ designArtifactRef: { kind: 'artifact', ...target.ref }, number: build.number }, context);
    selectDesignBuildPicture(manifest, { viewId: build.viewId, kind: build.picture });
    return writeComment(mutation, context);
}

// A reply joins the open discussion; a new comment starts one in the Account.
export const startsDesignDiscussion = { op: 'not', predicate: { op: 'truthy', path: 'parentMessageRef' } } as const;

export const designCommentActions = {
    [ids.commentsList]: {
        ...defineDesignAccountAction(ids.commentsList, { key: 'plugins.design.actions.comments.list', fallback: 'List Design comments' }, CanvasCommentListInputV1Schema, false,
            async ({ ref, cursor }, context) => {
                if (ref.serverId !== currentHome(context)) {
                    throw new PluginError({ code: 'server_target_mismatch', message: 'Select a Design work on this Home.' });
                }
                const input = designCanvasDiscussionQuery(ref.artifactId, { state: 'active', cursor: cursor ?? null });
                const request = parsePluginHostActionInvocation('discussion.list', input);
                const result = await context.services.actions.execute(request.actionId, request.input, { signal: context.signal });
                return projectNativeJsonValueForTransport(result);
            }, { invokingUi: true }),
    },
    [ids.commentsReply]: {
        ...defineDesignAccountAction(ids.commentsReply, { key: 'plugins.design.actions.comments.reply', fallback: 'Post a Design comment' }, DesignCommentInputSchema, true, writeDesignComment,
            { invokingUi: true, changesAccount: startsDesignDiscussion }),
        confirmation: { title: { key: 'plugins.design.text.postThisCommentQuestion', fallback: 'Post this comment?' }, body: { key: 'plugins.design.text.shareItInTheDesignDiscussion', fallback: 'Share it in the Design discussion.' }, confirmLabel: { key: 'plugins.design.text.post', fallback: 'Post' } },
    },
    [ids.commentsAskAgent]: {
        ...defineDesignAccountAction(ids.commentsAskAgent, { key: 'plugins.design.actions.comments.ask-agent', fallback: 'Ask an agent about this Design' }, CanvasCommentAskAgentInputV1Schema, true,
            ({ sessionId, ...input }, context) => writeComment(prepareCanvasDiscussionMutationV1(input, currentHome(context), sessionId), context),
            { changesAccount: startsDesignDiscussion }),
        confirmation: { title: { key: 'plugins.design.text.askThisAgentQuestion', fallback: 'Ask this agent?' }, body: { key: 'plugins.design.text.sendTheCommentToTheSelectedSession', fallback: 'Send the comment to the selected Session.' }, confirmLabel: { key: 'plugins.design.text.ask', fallback: 'Ask' } },
    },
};
