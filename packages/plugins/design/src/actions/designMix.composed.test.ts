import { expect, it } from 'vitest';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { createDesignMixFixture, frameId, parentMessageRef, pinned, revision, selection, session, work } from '../../testkit/designMixFixture.js';

it('mixes the retained selection after its source head advances into the specified positions', async () => {
    const f = await createDesignMixFixture();
    try {
        f.advance('first', work('New source head'));
        f.revisions.set('second', { ...revision, headerVersion: 2 });
        await expect(f.invoke(ids.mixApply, selection)).resolves.toMatchObject({ kind: 'applied', revision: { bodyVersion: 2 } });
        const tree = f.rows.get('destination')!.frames[frameId]!.layerTree;
        const parent = tree.nodes.card;
        expect(parent).toMatchObject({ kind: 'element' });
        if (parent?.kind !== 'element') throw new Error('Missing destination parent');
        const [inserted, replacement] = parent.children;
        expect(tree.nodes[inserted!]).toMatchObject({ styles: { 'font-size': '20px' }, children: [expect.any(String)] });
        expect(tree.nodes[replacement!]).toEqual({ kind: 'text', text: 'Second selected text' });
        expect(Object.values(tree.nodes)).toContainEqual({ kind: 'text', text: 'First selected section' });
        expect(tree.nodes.copy).toBeUndefined();
        expect(f.rows.get('first')).toEqual(work('New source head'));
    } finally { await f.dispose(); }
});

it('guards the destination write with the selected revision and still hands off the retained selection', async () => {
    const f = await createDesignMixFixture();
    try {
        f.advance('destination', work('New destination head'));
        await expect(f.invoke(ids.mixApply, selection)).rejects.toMatchObject({ code: 'version_mismatch' });
        await expect(f.invoke(ids.mixHandoff, { ...selection, sessionId: session.sessionId, idempotencyKey: 'implement-mix' }))
            .resolves.toMatchObject({ kind: 'sendResult', session });
        expect(f.rows.get('destination')).toEqual(work('New destination head'));
        expect(f.proposals).toEqual([]);
        expect(f.sends).toEqual([expect.objectContaining({ input: expect.objectContaining({
            attachments: [expect.objectContaining({ value: expect.objectContaining({
                value: expect.objectContaining({ destination: selection.destination }),
            }) })],
        }) })]);
    } finally { await f.dispose(); }
});

it('publishes the Team requester’s mappings as a Canvas proposal and leaves the Work untouched', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        f.advance('first', work('New source head'));
        await expect(f.invoke(ids.mixApply, selection)).rejects.toMatchObject({ code: 'design_mix_proposal_required' });
        await expect(f.invoke(ids.mixApply, { ...selection, proposal: { parentMessageRef, localId: 'mix-proposal' } }))
            .resolves.toMatchObject({ kind: 'proposed', result: { message: { id: 'proposal-message' } } });
        expect(f.proposals).toEqual([expect.objectContaining({ discussionId: 'design-discussion',
            content: { kind: 'canvas_edit_proposal', proposal: expect.objectContaining({
                target: expect.objectContaining({ ref: selection.destination.ref, baseRevision: revision, frameId }),
                operations: [expect.objectContaining({ op: 'insert_layers', parentId: 'card' }),
                    expect.objectContaining({ op: 'delete', nodeId: 'copy' }),
                    expect.objectContaining({ op: 'insert_layers', parentId: 'card' })],
            }) },
        })]);
        expect(f.rows.get('destination')).toEqual(work('Existing design'));
        expect(f.revisions.get('destination')).toEqual(revision);
    } finally { await f.dispose(); }
});

it('preserves the Artifact boundary refusal for a variant unavailable to the Team requester', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        f.inaccessible.add('first');
        await expect(f.invoke(ids.mixApply, { ...selection, proposal: { parentMessageRef, localId: 'mix-proposal' } }))
            .rejects.toMatchObject({ code: 'artifact_not_found' });
        await expect(f.invoke(ids.mixHandoff, { ...selection, sessionId: session.sessionId, idempotencyKey: 'implement-mix' }))
            .rejects.toMatchObject({ code: 'artifact_not_found' });
        expect(f.proposals).toEqual([]);
        expect(f.sends).toEqual([]);
        expect(f.revisions.get('destination')).toEqual(revision);
    } finally { await f.dispose(); }
});

it('sends only reference links and authored instructions through Session handoff', async () => {
    const f = await createDesignMixFixture();
    try {
        await expect(f.invoke(ids.mixHandoff, { ...selection, sessionId: session.sessionId, idempotencyKey: 'implement-mix' }))
            .resolves.toMatchObject({ kind: 'sendResult', session, result: { status: 'accepted' } });
        expect(f.sends).toEqual([{ session, idempotencyKey: 'implement-mix', input: {
            text: expect.stringContaining(selection.instruction), attachments: [expect.objectContaining({
                value: expect.objectContaining({ value: expect.objectContaining({
                    destination: selection.destination, variants: expect.arrayContaining([
                        expect.objectContaining({ ...pinned('first'), selections: selection.variants[0]!.selections }),
                    ]),
                }) }),
            })],
        } }]);
        expect(JSON.stringify(f.sends)).not.toContain('First selected section');
        const request = f.sends[0] as { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] };
        expect(request.input.text).toContain('Keep its typography');
        const delivered = await f.resolveAttachment(request.input.attachments![0]!);
        expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toEqual([
            { destination: selection.destination, variants: selection.variants.map(({ instruction: _instruction, ...variant }) => variant) },
        ]);
        expect(f.rows.get('destination')).toEqual(work('Existing design'));
    } finally { await f.dispose(); }
});

it('opens the same retained Work revision supplied to agents through a pinned reference', async () => {
    const f = await createDesignMixFixture();
    try {
        f.advance('first', work('New source head'), { packagePrevious: true });
        const { ref, revision } = pinned('first');
        await expect(f.invoke(ids.read, { ref })).resolves.toMatchObject({ work: work('New source head') });
        await expect(f.invoke(ids.read, { ref, revision })).resolves.toMatchObject({ revision, work: work('First selected section') });
    } finally { await f.dispose(); }
});

it('hands off one exact Panel frame from a retained Design package with no Mix sources', async () => {
    const f = await createDesignMixFixture();
    try {
        f.advance('first', work('New source head'), { packagePrevious: true });
        const destination = pinned('first');
        await expect(f.invoke(ids.mixApply, { destination, variants: [] })).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
        const input = { destination, variants: [], sessionId: session.sessionId, idempotencyKey: 'implement-panel' };
        await expect(f.invoke(ids.mixHandoff, input)).resolves.toMatchObject({ kind: 'sendResult', session });
        const request = f.sends[0] as { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] };
        const delivered = await f.resolveAttachment(request.input.attachments![0]!);
        expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toEqual([
            { destination, variants: [] },
        ]);
    } finally { await f.dispose(); }
});

it('does not substitute a different Work’s asset with the same local id', async () => {
    const f = await createDesignMixFixture();
    try {
        for (const id of ['destination', 'first']) {
            const body = f.rows.get(id)!;
            const tree = body.frames[frameId]!.layerTree;
            body.assets = ['cover'];
            tree.nodes.cover = { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: {}, styles: {}, assetId: 'cover' };
            tree.roots.push('cover');
            f.rows.set(id, DesignWorkV1Schema.parse(body));
        }
        const input = { ...selection, variants: [{ ...pinned('first'), selections: [
            { nodeId: 'cover', target: { kind: 'insert', parentId: 'card', index: 0 } },
        ] }] };
        await expect(f.invoke(ids.mixApply, input)).rejects.toMatchObject({ code: 'design_mix_asset_unavailable' });
        expect(f.revisions.get('destination')).toEqual(revision);
        await expect(f.invoke(ids.mixHandoff, { ...input, sessionId: session.sessionId, idempotencyKey: 'implement-mix' }))
            .resolves.toMatchObject({ kind: 'sendResult', session });
        expect(JSON.stringify(f.sends)).not.toContain('"assetId"');
    } finally { await f.dispose(); }
});
