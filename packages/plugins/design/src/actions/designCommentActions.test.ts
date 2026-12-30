import { DiscussionCreateInputV1Schema, DiscussionCreateResultV1Schema, DiscussionOpenedMessageV1Schema, type DiscussionCreateInputV1 } from '@happier-dev/protocol/discussions/actions';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { expect, it } from 'vitest';

import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from './designActionIds.js';
import { decodeDesignRepoFrame } from '../artifacts/designRepoFormat.js';
import { designWorkDocument, prepareDesignRepoDraftCopy } from '../artifacts/designWorkCreation.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { applyDesignFrameOperations } from './designFrameEditing.js';
import { designCommentActions, projectDesignDiscussionRead, projectDesignDiscussionMessage, readDesignCanvasDiscussions } from './designCommentActions.js';

import { designBuildActions } from './designBuildActions.js';
import { publishedDiscussions } from '../testkit/publishedDiscussions.js';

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

it('posts a mark through comments/reply and keeps its exact Details link after the built picture is deleted', async () => {
    const ref = { serverId: 'home', artifactId: 'work' };
    const designArtifactRef = { kind: 'artifact' as const, ...ref };
    const baseRevision = { headerVersion: 1, bodyVersion: 2 };
    const storedPicture = { blobId: '693f849a-ad4c-44ac-80ef-61d66f68caea', mime: 'image/png',
        sizeBytes: 32, sha256: 'a'.repeat(64), width: 375, height: 812 };
    const phone = { frameId: 'checkout', viewportId: '375', modeId: 'light', reference: storedPicture };
    const manifest = { v: 1, design: designArtifactRef, author: { kind: 'person', accountId: 'owner' },
        selection: { kind: 'revision', revision: baseRevision },
        views: [{ ...phone, id: 'preview', missing: { built: 'Capture unavailable' } }, { ...phone, id: 'phone', built: storedPicture }],
    };
    let retired = false;
    let buildReads = 0;
    const designBuilds = {
        async read(design, number, selectPicture) {
            buildReads++;
            expect(design).toMatchObject(ref);
            expect(number).toBe(3);
            if (retired) throw new PluginError({ code: 'artifact_design_build_deleted' });
            expect(selectPicture).toBeUndefined();
            return { number, createdAt: 1, bytes: 32, manifest };
        },
        async list() { throw new Error('Posting a mark must only read the selected build'); },
        async putDecisions() { throw new Error('Posting a mark does not change observation decisions'); },
        async delete(_design, number) { retired = true; return { number }; },
    } satisfies NonNullable<PluginAccountActionContext['services']['designBuilds']>;
    const discussions = publishedDiscussions(ref.serverId, 'editor');
    let committedMark: { input: DiscussionCreateInputV1; result: ReturnType<typeof discussions.create> } | undefined;
    async function execute(actionId: string, value: unknown) {
        if (actionId === 'discussion.list') return discussions.list(ref.artifactId);
        if (actionId !== 'discussion.create') throw new Error(`Unexpected Action: ${actionId}`);
        const { replayOnly, ...input } = DiscussionCreateInputV1Schema.parse(value);
        if (replayOnly) {
            if (!committedMark || committedMark.input.creationLocalId !== input.creationLocalId) {
                throw new PluginError({ code: 'discussion_creation_required' });
            }
            expect(input).toEqual(committedMark.input);
            return committedMark.result;
        }
        const result = discussions.create(input, null);
        if (input.firstMessage.localId === 'picture') committedMark = { input, result };
        return result;
    }
    const signal = new AbortController().signal;
    // The test replaces the authenticated Home services while running the public Action's real schema and handler.
    const context = { signal, accountScope: { serverId: ref.serverId, accountId: 'editor' },
        services: { actions: { execute }, designBuilds } } as unknown as PluginAccountActionContext;
    const mark = { number: 3, viewId: 'phone', picture: 'built' as const, strokes: [[{ x: 0.1, y: 0.2 }, { x: 0.2, y: 0.3 }]] };
    const reply = designCommentActions[DESIGN_ACTION_IDS.commentsReply].run;
    const draft = { target: { v: 1, ref, baseRevision }, build: mark, localId: 'picture',
        content: { v: 1, parts: [{ t: 'text', text: 'Picture note' }] } };
    await reply({ target: { v: 1, ref, baseRevision, frameId: 'checkout', frameRevision: 1, nodeId: 'headline' },
        localId: 'canvas', content: { v: 1, parts: [{ t: 'text', text: 'Canvas note' }] } }, context);
    const created = DiscussionCreateResultV1Schema.parse(await reply(draft, context));
    await expect(async () => reply({ ...draft, localId: 'missing-picture', build: { ...mark, viewId: 'preview' } }, context))
        .rejects.toMatchObject({ code: 'artifact_design_build_picture_not_found' });
    await expect(async () => reply({ ...draft, build: { ...mark, strokes: [[{ x: 1.1, y: 0 }]] } }, context))
        .rejects.toMatchObject({ code: 'design_invalid_edit' });
    const reopen = () => readDesignCanvasDiscussions(execute, ref, { state: 'active' }, signal);
    const compare = await reopen();
    expect(compare?.threads.map(thread => thread.first.localId)).toEqual(['canvas']);
    expect(compare?.builtThreads).toMatchObject([{ build: { v: 1, ...mark }, first: { id: created.firstMessage.id, authorAccountId: 'editor' } }]);

    await designBuildActions[DESIGN_ACTION_IDS.builtDelete].run({ designArtifactRef, number: mark.number }, context);
    const readsBeforeReplay = buildReads;
    const replay = DiscussionCreateResultV1Schema.parse(await reply(draft, context));
    expect(replay).toEqual(created);
    expect(buildReads).toBe(readsBeforeReplay);
    await expect(async () => reply({ ...draft, localId: 'after-delete' }, context))
        .rejects.toMatchObject({ code: 'artifact_design_build_deleted' });
    const detail = (await reopen())?.builtThreads[0];
    expect(detail?.first.id).toBe(created.firstMessage.id);
    if (!detail) throw new Error('Expected the original mark in Details after deleting the pair');
    const { number, viewId, picture: kind } = detail.build;
    await expect(async () => designBuildActions[DESIGN_ACTION_IDS.builtRead].run({ designArtifactRef, number, picture: { viewId, kind } }, context))
        .rejects.toMatchObject({ code: 'artifact_design_build_deleted' });
});
