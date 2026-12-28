import {
    DiscussionGetInputV1Schema, DiscussionListInputV1Schema, DiscussionPostInputV1Schema,
    DiscussionReadInputV1Schema, DiscussionReplyInputV1Schema, type DiscussionOpenedMessageV1, type DiscussionOpenedSummaryV1,
} from '@happier-dev/protocol/discussions/actions';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionExactMessagesRequestV1Schema, DiscussionReadBatchRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { matchesDiscussionListAnchorKindV1 } from '@happier-dev/protocol/discussions/listing/discussionListFilterV1';
import type { DiscussionMessageV1, DiscussionSummaryV1 } from '@happier-dev/protocol/discussions/models';
import type { ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { DISCUSSION_DEFAULT_PAGE_SIZE_V1 } from '@happier-dev/protocol/discussions/query';
import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { publishMountedDiscussionChanges } from '@/sync/domains/discussions/discussionChangeWatch';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';
import type { createTurnPlayer, DemoClock } from './turnPlayer';

const ok = <T>(result: T) => ({ ok: true as const, result });
const missing = { ok: false, error: 'discussion_not_found', errorCode: 'discussion_not_found' } as const;

function storeMessage({ messageRef: _ref, content, reactions, ...message }: DiscussionOpenedMessageV1): DiscussionMessageV1 {
    return { ...message, content: { t: 'plain', v: content },
        ...(reactions === undefined ? {} : { reactions: reactions.map(({ reaction, ...fact }): ReactionFactV1 => ({
            ...fact, targetKind: 'discussion_message', targetId: message.id, encryptedPayload: { t: 'plain', v: reaction },
        })) }) };
}

async function readDemoDiscussionBody(input: RequestInfo | URL | undefined, init?: RequestInit): Promise<unknown> {
    return input instanceof Request && init?.body === undefined ? input.json()
        : typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
}

export function registerDemoDiscussion(backend: DemoBackend, story: DemoStory['discussion'], scope: ServerAccountScope,
    clock: DemoClock, player: ReturnType<typeof createTurnPlayer>) {
    let summary = story.summary;
    const messages = [...story.messages];
    const discussionId = summary.id;
    const envelope = { v: 1, serverId: scope.serverId } as const;
    const titleContent = { t: 'plain', v: { v: 1, title: summary.title } } as const;
    const keyContext = { encryptionMode: 'plain', keyReadiness: true, dataEncryptionKey: null } as const;
    const scopeRef = { serverId: scope.serverId, discussionId };

    const append = (input: Pick<DiscussionOpenedMessageV1, 'localId' | 'content' | 'replyTarget' | 'mentionedAccountIds'>,
        actor: DiscussionOpenedMessageV1['accountActor']) => {
        const seq = summary.messageSeq + 1;
        const id = `${discussionId}-${seq}`;
        const authorAccountId = actor?.accountId ?? null;
        const message: DiscussionOpenedMessageV1 = { ...input, id, discussionId, seq, authorAccountId, accountActor: actor,
            producerV1: null, createdAt: clock.now(), messageRef: { kind: 'discussion', discussion: scopeRef, messageId: id } };
        messages.push(message);
        const { discussionId: _discussion, messageRef: _ref, mentionedAccountIds: _mentions, replyTarget: _reply, ...latestMessage } = message;
        const addressed = authorAccountId !== scope.accountId && message.mentionedAccountIds.includes(scope.accountId);
        summary = { ...summary, latestMessage, messageSeq: seq,
            unreadCount: summary.unreadCount + Number(authorAccountId !== scope.accountId),
            unreadMentionCount: summary.unreadMentionCount + Number(addressed) };
        return message;
    };

    backend.registerAction('discussion.list', input => {
        const args = DiscussionListInputV1Schema.parse(input ?? {});
        const matches = args.state !== 'archived' && !args.cursor && !args.anchorSessionId && !args.anchorDocArtifactId
            && !args.anchorTask && matchesDiscussionListAnchorKindV1(undefined, args.anchorKinds) && !args.sharedWithTeamId
            && (!args.creationLocalId || args.creationLocalId === summary.creationLocalId);
        return ok({ ...envelope, discussions: matches ? [summary] : [], nextCursor: null, hasArchived: false, incomplete: false });
    });
    backend.registerAction('discussion.get', input => DiscussionGetInputV1Schema.parse(input).discussionId === discussionId
        ? ok({ ...envelope, discussion: summary }) : missing);
    backend.registerAction('discussion.read', input => {
        const { discussionId: id, messageId, localId, afterSeq, beforeSeq, throughSeq, limit = DISCUSSION_DEFAULT_PAGE_SIZE_V1 } =
            DiscussionReadInputV1Schema.parse(input);
        if (id !== discussionId) return missing;
        const candidates = messages.filter(message => (messageId === undefined || message.id === messageId)
            && (localId === undefined || message.localId === localId)
            && (afterSeq === undefined || message.seq > afterSeq) && (beforeSeq === undefined || message.seq < beforeSeq)
            && (throughSeq === undefined || message.seq <= throughSeq));
        return ok({ ...envelope, discussionId, messages: afterSeq === undefined ? candidates.slice(-limit) : candidates.slice(0, limit),
            hasMoreOlder: afterSeq === undefined && candidates.length > limit, messageSeq: summary.messageSeq, incomplete: false });
    });

    const post = (args: ReturnType<typeof DiscussionPostInputV1Schema.parse>) => {
        if (args.discussionId !== discussionId) return missing;
        const existing = args.localId ? messages.find(message => message.localId === args.localId) : undefined;
        if (existing) return ok({ ...envelope, message: existing, messageSeq: existing.seq });
        if (args.attachmentSources?.length || args.mentionedSessionIds?.length) return demoUnavailableResult();
        const actor = summary.participantAccounts?.find(candidate => candidate.accountId === scope.accountId) ?? null;
        const message = append({ localId: args.localId ?? null, content: args.content, replyTarget: args.replyTarget,
            mentionedAccountIds: args.mentionedAccountIds ?? [] }, actor);
        player.play(`discussion:${message.id}`, [{ atMs: 900, apply() {
            const response = append({ localId: null, content: story.reply.content, mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: message.id } }, story.messages[0].accountActor);
            publishMountedDiscussionChanges({ ...scope, changes: [{
                kind: 'discussion', entityId: discussionId, cursor: response.seq, changedAt: response.createdAt,
            }] });
        } }]);
        return ok({ ...envelope, message, messageSeq: message.seq });
    };
    backend.registerAction('discussion.post', input => post(DiscussionPostInputV1Schema.parse(input)));
    backend.registerAction('discussion.reply', input => post(DiscussionReplyInputV1Schema.parse(input)));

    backend.registerHttp(DISCUSSION_HTTP_PATHS_V1.exactMessages, async (_url, init, input) => {
        const selection = DiscussionExactMessagesRequestV1Schema.parse(await readDemoDiscussionBody(input, init));
        const ids = new Set(selection.messages.filter(ref => ref.discussionId === discussionId).map(ref => ref.messageId));
        const matches = messages.filter(message => ids.has(message.id));
        return Response.json({ discussions: matches.length
            ? [{ discussionId, titleContent, keyContext, messages: matches.map(storeMessage) }] : [] });
    });
    const storedSummary = (): DiscussionSummaryV1 => {
        const { title: _title, latestMessage, firstMessage: _first, newestOpenCanvasProposal: _proposal, currentDocProposal: _docProposal, ...row } = summary;
        const { content, ...latest } = latestMessage;
        return { ...row, titleContent, latestMessage: { ...latest,
            ...(content === undefined ? {} : { content: { t: 'plain', v: content } }) } };
    };
    backend.registerHttp(DISCUSSION_HTTP_PATHS_V1.readBatch, async (_url, init, input) => {
        const { discussionIds } = DiscussionReadBatchRequestV1Schema.parse(await readDemoDiscussionBody(input, init));
        return Response.json({ discussions: discussionIds.includes(discussionId) ? [storedSummary()] : [] });
    });
    backend.registerHttp(DISCUSSION_HTTP_PATHS_V1.attention, url => {
        const discussion = storedSummary();
        const requested = url.searchParams.get('discussionId');
        const frontier = Number(url.searchParams.get('afterCursor') ?? summary.lastReadSeq ?? 0);
        const cursor = Number(url.searchParams.get('cursor') ?? Infinity);
        const limit = Number(url.searchParams.get('limit') ?? DISCUSSION_DEFAULT_PAGE_SIZE_V1);
        const eligible = requested && requested !== discussionId ? [] : messages.filter(message =>
            message.seq > frontier && message.seq < cursor && message.authorAccountId !== scope.accountId).reverse();
        const page = eligible.slice(0, limit);
        return Response.json({ discussions: page.length ? [{ discussion, occurrences: page.map(message => ({
            type: message.mentionedAccountIds.includes(scope.accountId) ? 'mention' : 'update', message: storeMessage(message),
        })) }] : [], nextCursor: eligible.length > page.length ? String(page.at(-1)?.seq) : null, incomplete: false });
    });
}
