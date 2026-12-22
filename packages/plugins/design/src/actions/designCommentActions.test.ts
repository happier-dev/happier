import { DiscussionOpenedMessageV1Schema } from '@happier-dev/protocol/discussions/actions';
import { expect, it } from 'vitest';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { projectDesignDiscussionMessage } from './designCommentActions.js';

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
