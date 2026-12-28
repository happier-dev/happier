import { DiscussionOpenedMessageV1Schema } from '@happier-dev/protocol/discussions/actions';
import { expect, it } from 'vitest';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { decodeDesignRepoFrame } from '../artifacts/designRepoFormat.js';
import { designWorkDocument, prepareDesignRepoDraftCopy } from '../artifacts/designWorkCreation.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { applyDesignFrameOperations } from './designFrameEditing.js';
import { projectDesignDiscussionRead, projectDesignDiscussionMessage } from './designCommentActions.js';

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

it('keeps a comment readable when its layer is missing', () => {
    const ref = { serverId: 'home', artifactId: 'work' };
    const { frame } = decodeDesignRepoFrame({ id: 'phone', file: 'frames/phone.html' },
        new TextEncoder().encode('<p>Refunds</p>'));
    const work = DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['phone'], nodes: { phone: { kind: 'frame', title: 'Phone', children: [] } },
        frames: { phone: frame }, viewports: [], themeModes: [], assets: [],
    });
    const root = comment({ content: { kind: 'canvas_node_comment',
        node: { v: 1, ref, baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'phone', frameRevision: 1, nodeId: 'removed' },
        content: { v: 1, parts: [{ t: 'text', text: 'Make this larger.' }] },
    } });
    const { thread } = projectDesignDiscussionRead(root, [projectDesignDiscussionMessage(root)], ref, work, { headerVersion: 1, bodyVersion: 2 });
    expect(thread).toMatchObject({ unpinned: true, earlier: true, where: 'Phone', messages: [{ text: 'Make this larger.' }] });
});

it('keeps the pin on a copied checkout layer after Studio edits another layer', () => {
    const { frame } = decodeDesignRepoFrame({ id: 'phone', file: 'frames/phone.html' },
        new TextEncoder().encode('<button>Checkout</button><p>Shipping</p>'));
    const draft = DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['phone'], nodes: { phone: { kind: 'frame', title: 'Phone', children: [] } },
        frames: { phone: frame }, viewports: [], themeModes: [], assets: [],
    });
    const { snapshot } = designWorkDocument(prepareDesignRepoDraftCopy({ title: 'Copy', draft }));
    const saved = DesignWorkV1Schema.parse(JSON.parse(snapshot));
    const savedFrame = saved.frames.phone!;
    const nodeId = savedFrame.layerTree.roots[0]!;
    const siblingText = Object.entries(savedFrame.layerTree.nodes)
        .find(([, node]) => node.kind === 'text' && node.text === 'Shipping')![0];
    const ref = { serverId: 'home', artifactId: 'copied-work' };
    const root = comment({ content: { kind: 'canvas_node_comment',
        node: { v: 1, ref, baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'phone', frameRevision: savedFrame.frameRevision, nodeId },
        content: { v: 1, parts: [{ t: 'text', text: 'Make this larger.' }] },
    } });
    const { work: edited } = applyDesignFrameOperations(saved, 'phone', [{ op: 'set_text', nodeId: siblingText, text: 'Delivery' }], 2);

    expect(edited.frames.phone!.frameRevision).toBeGreaterThan(savedFrame.frameRevision);
    const { thread } = projectDesignDiscussionRead(root, [projectDesignDiscussionMessage(root)], ref, edited, { headerVersion: 1, bodyVersion: 2 });
    expect(thread).toMatchObject({ nodeId, where: 'Phone › Checkout', messages: [{ text: 'Make this larger.' }] });
    expect(thread?.unpinned).toBeUndefined();
});
