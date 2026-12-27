import { DiscussionOpenedMessageV1Schema } from '@happier-dev/protocol/discussions/actions';
import { expect, it } from 'vitest';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { projectDesignDiscussionMessage } from './designCommentActions.js';

const comment = (facts: Readonly<Record<string, unknown>>) => DiscussionOpenedMessageV1Schema.parse({
    id: 'note', seq: 1, discussionId: 'notes', createdAt: 1, localId: null, authorAccountId: 'mika',
    accountActor: { v: 1, accountId: 'mika', profile: null, accessibility: 'current' },
    producerV1: null, mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'notes' }, messageId: 'note' },
    content: { kind: 'canvas_node_comment', node: { v: 1, ref: { serverId: 'home', artifactId: 'work' }, baseRevision: { headerVersion: 1, bodyVersion: 1 },
        frameId: 'phone', frameRevision: 1, nodeId: 'headline' }, content: { v: 1, parts: [{ t: 'text', text: 'Make this larger.' }] } },
    ...facts,
});
const mika = { v: 1, accountId: 'mika', profile: { username: 'mika', firstName: 'Mika', lastName: 'Tanaka', avatarUrl: null }, accessibility: 'current' };
const agent = { v: 1, kind: 'agent', sessionId: 'session-1',
    actionRequestAttributionV1: { requestRef: 'request', requester: { serverId: 'home', accountId: 'mika' }, persona: { serverId: 'home', sessionId: 'session-1' }, origin: null } };

it.each([
    ['the reader’s own comment', {}, 'mika', 'You'],
    ['an Account without a name', {}, 'ada', 'Happier member'],
    ['an Account that has left', { accountActor: { ...mika, accessibility: 'former' } }, 'ada', 'Former member'],
    ['someone else', { accountActor: mika }, 'ada', 'Mika Tanaka'],
    ['the reader’s own agent', { producerV1: agent, requesterAccountActor: mika }, 'mika', 'Your agent'],
    ['someone else’s agent', { producerV1: agent, requesterAccountActor: mika }, 'ada', 'Mika Tanaka’s agent'],
] as const)('names %s as the App’s Discussions do', (_case, facts, self, author) => {
    expect(projectDesignDiscussionMessage(comment(facts), self).comment?.author.name).toBe(author);
});

it('draws the reader’s own comment with the initials of their name, not of “You”', () => {
    expect(projectDesignDiscussionMessage(comment({ accountActor: mika }), 'mika').comment?.author).toMatchObject({ name: 'You', initials: 'MT' });
});

it.each([
    ['names whose run wrote a review on a shared design', { username: 'mika', firstName: 'Mika', lastName: 'Tanaka', avatarUrl: null }, 'Design review · Mika Tanaka'],
    ['keeps the plain label when that Account has no readable name', null, 'Design review'],
] as const)('%s', (_case, profile, author) => {
    const message = DiscussionOpenedMessageV1Schema.parse({
        id: 'note', seq: 1, discussionId: 'notes', createdAt: 1, localId: null, authorAccountId: 'mika',
        accountActor: { v: 1, accountId: 'mika', profile, accessibility: 'current' },
        producerV1: { v: 1, kind: 'workflow', runId: '5d9ec1f4-6a57-4a6e-9a43-2f3b2f6d1d10', invocationRecordId: 'c0a8f0de-1111-4a6e-9a43-2f3b2f6d1d10', invocationAttempt: '1',
            execution: { kind: 'action', actionId: `${DESIGN_PLUGIN_ID}/actions/${DESIGN_ACTION_IDS.panelSaveVariant}` }, outcome: 'answer' },
        mentionedAccountIds: [], messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'notes' }, messageId: 'note' },
        content: { kind: 'canvas_node_comment', node: { v: 1, ref: { serverId: 'home', artifactId: 'work' }, baseRevision: { headerVersion: 1, bodyVersion: 1 },
            frameId: 'phone', frameRevision: 1, nodeId: 'headline' }, content: { v: 1, parts: [{ t: 'text', text: 'The headline wraps to three lines.' }] } },
    });
    expect(projectDesignDiscussionMessage(message).comment?.author.name).toBe(author);
});
