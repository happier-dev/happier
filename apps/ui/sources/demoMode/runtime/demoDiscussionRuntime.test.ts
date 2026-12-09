import { expect, it } from 'vitest';
import { createDemoStory } from '@happier-dev/protocol/demo/story';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { DiscussionOpenedMessageV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DISCUSSION_HTTP_PATHS_V1, DiscussionExactMessagesResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { createDemoBackend } from './demoBackend';
import { registerDemoDiscussion } from './demoDiscussionRuntime';
import { createTurnPlayer, type DemoClock } from './turnPlayer';

it('serves opened Demo reactions as stored facts through the exact-message HTTP reader', async () => {
    const story = createDemoStory(Date.UTC(2026, 11, 9));
    const source = story.discussion.messages[0];
    const reaction = { kind: 'unicode', emoji: '👍' } as const;
    const identity = { targetKind: 'discussion_message', targetId: source.id, actorId: story.profile.id } as const;
    const equalityToken = deriveMessageReactionEqualityTokenV1(identity, reaction, null);
    const message = DiscussionOpenedMessageV1Schema.parse({ ...source,
        reactions: [{ actorId: identity.actorId, equalityToken, reaction }] });
    const backend = createDemoBackend('https://demo.test');
    const clock: DemoClock = { now: Date.now, setTimeout, clearTimeout };
    registerDemoDiscussion(backend, { ...story.discussion, messages: [message] },
        { serverId: story.serverId, accountId: story.profile.id }, clock, createTurnPlayer(clock, true));
    const response = await backend.fetch(DISCUSSION_HTTP_PATHS_V1.exactMessages, { method: 'POST',
        body: JSON.stringify({ messages: [{ discussionId: message.discussionId, messageId: message.id }] }) });
    expect(response.ok).toBe(true);
    const stored = DiscussionExactMessagesResponseV1Schema.parse(await response.json()).discussions[0].messages[0];
    expect(stored.content).toEqual({ t: 'plain', v: message.content });
    expect(stored.reactions).toEqual([{ targetKind: 'discussion_message', targetId: message.id,
        actorId: identity.actorId, equalityToken, encryptedPayload: { t: 'plain', v: reaction } }]);
});
