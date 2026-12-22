import { z } from 'zod/v4';
import {
    DiscussionCreateInputV1Schema, DiscussionCreateResultV1Schema, DiscussionListResultV1Schema,
} from '@happier-dev/plugin-sdk/actions';
import type { DiscussionWorkflowProducerV1 } from '@happier-dev/protocol/discussions/content';

type DiscussionCreate = z.infer<typeof DiscussionCreateInputV1Schema>;
type DiscussionCreated = z.infer<typeof DiscussionCreateResultV1Schema>;
type Listed = Readonly<{ artifactId: string; thread: DiscussionCreated['discussion'] & { firstMessage: DiscussionCreated['firstMessage'] } }>;

/** In-memory Home transport for the mounted Panel journey. The coordinator supplies the create input and accepted producer. */
export function publishedDiscussions(serverId: string, accountId: string) {
    const created: Listed[] = [];
    return {
        create(input: DiscussionCreate, producerV1: DiscussionWorkflowProducerV1 | null) {
            if (!input.firstMessage || input.anchor?.kind !== 'canvas') throw new Error('Expected a new Design comment');
            const id = `discussion-${created.length + 1}`;
            const message = { id: `${id}-root`, seq: 1, createdAt: created.length + 1, localId: input.firstMessage.localId ?? null,
                authorAccountId: accountId, accountActor: null, producerV1 };
            const result = DiscussionCreateResultV1Schema.parse({
                v: 1, serverId, discussion: {
                    id, encryptionMode: 'plain', title: input.title, anchor: input.anchor, ownerAccountId: accountId, access: 'owner',
                    keyReadiness: true, dataEncryptionKey: null, creationLocalId: input.creationLocalId ?? null, messageSeq: 1, archivedAt: null,
                    lastReadSeq: null, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [],
                    capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true,
                        manageAccess: true, leave: false },
                    latestMessage: message,
                },
                firstMessage: { ...message, discussionId: id, mentionedAccountIds: [], content: input.firstMessage.content,
                    messageRef: { kind: 'discussion', discussion: { serverId, discussionId: id }, messageId: message.id } },
            });
            created.push({ artifactId: input.anchor.canvas.ref.artifactId,
                thread: { ...result.discussion, firstMessage: result.firstMessage } });
            return result;
        },
        /** Resolving a thread in Details archives it. */
        resolve(id: string) {
            const index = created.findIndex(entry => entry.thread.id === id);
            const entry = created[index];
            if (!entry) throw new Error(`No Discussion ${id}`);
            created[index] = { ...entry, thread: { ...entry.thread, archivedAt: 2 } };
        },
        list(artifactId: string) {
            return DiscussionListResultV1Schema.parse({ v: 1, serverId, nextCursor: null, incomplete: false,
                discussions: [...created].reverse().filter(entry => entry.artifactId === artifactId && entry.thread.archivedAt === null)
                    .map(entry => entry.thread) });
        },
    };
}
