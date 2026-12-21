import { placeDesignBlock } from '../artifacts/designBlocks.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { expect, it } from 'vitest';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { prepareCanvasEditCandidate } from './designProposalActions.js';
import { createDesignMixFixture, frameId, parentMessageRef, pinned, revision, selection, session, work } from '../../testkit/designMixFixture.js';

function sentInput(sends: readonly unknown[]) {
    return (sends[0] as { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] }).input;
}

it('opens one pinned body when the destination and two selections share that body', async () => {
    const f = await createDesignMixFixture();
    try {
        let bodyReads = 0;
        const draft = f.rows.get('destination')!;
        draft.themeModes = [{ id: 'day', name: 'Day', kind: 'light', tokens: {
            '--sc-size': 'var(--sc-base)', '--sc-base': '20px', '--sc-unused': '12px',
        } }];
        draft.frames[frameId]!.stylesheet = 'section { font-size: var(--sc-size) }';
        Object.defineProperty(draft, 'toJSON', { value: () => { bodyReads++; return { ...draft }; } });
        const sharedPin = { ...selection.variants[0]!, ...selection.destination };
        const intentNotes = { responsive: ' Stack cards on narrow screens. ' };
        await expect(f.invoke(ids.mixHandoff, {
            destination: selection.destination, variants: [sharedPin, sharedPin], intentNotes,
            sessionId: session.sessionId, idempotencyKey: 'same-pin',
        })).resolves.toMatchObject({ kind: 'sendResult' });
        const delivered = await f.resolveAttachment(sentInput(f.sends).attachments![0]!);
        const outcome = delivered.attachments[0];
        if (outcome?.status !== 'ready') throw new Error('Missing handoff context');
        const context = JSON.parse(outcome.context!);
        expect(context).toMatchObject({ intentNotes: { responsive: 'Stack cards on narrow screens.' }, bundle: { variants: [
            { selections: [{ frame: { layerTree: { roots: ['card'] } } }] },
            { selections: [{ frame: { layerTree: { roots: ['card'] } } }] },
        ] } });
        expect(context.bundle.destination.tokens).toEqual([{ id: 'day', name: 'Day', kind: 'light', tokens: {
            '--sc-size': 'var(--sc-base)', '--sc-base': '20px',
        } }]);
        const deliveredBundles: readonly object[] = [context.bundle.destination,
            ...context.bundle.variants.flatMap((variant: { selections: readonly object[] }) => variant.selections)];
        for (const bundle of deliveredBundles) expect(bundle).not.toHaveProperty('tokenNames');
        expect(bodyReads).toBe(1);
        expect(f.sends).toHaveLength(1);
    } finally { await f.dispose(); }
});

it('retains authored intent and pinned recovery references when the inline attachment budget is exceeded', async () => {
    const f = await createDesignMixFixture();
    try {
        f.rows.set('destination', work('Design content. '.repeat(2_000)));
        const intentNotes = { states: 'Keep keyboard focus on the active card.' };
        const input = {
            destination: selection.destination, variants: [],
            sessionId: session.sessionId, idempotencyKey: 'large-frame',
        };
        await expect(f.invoke(ids.mixHandoff, {
            ...input, intentNotes: { states: 'x'.repeat(513) },
        })).rejects.toMatchObject({ code: 'plugin_action_input_schema_invalid' });
        expect(f.sends).toHaveLength(0);
        await expect(f.invoke(ids.mixHandoff, {
            ...input, intentNotes,
        })).resolves.toMatchObject({ kind: 'sendResult' });
        const delivered = await f.resolveAttachment(sentInput(f.sends).attachments![0]!);
        const outcome = delivered.attachments[0];
        if (outcome?.status !== 'ready') throw new Error('Missing handoff context');
        expect(JSON.parse(outcome.context!)).toEqual({
            destination: selection.destination, variants: [], intentNotes, bundleStatus: 'attachment_limit',
        });
    } finally { await f.dispose(); }
});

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

it('sends the pinned destination and selected variant content with authored instructions', async () => {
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
        const request = f.sends[0] as { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] };
        expect(request.input.text).toContain('Keep its typography');
        const delivered = await f.resolveAttachment(request.input.attachments![0]!);
        expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([
            { destination: selection.destination, bundle: { destination: { frame: { layerTree: { nodes: {
                copy: { text: 'Existing design' },
            } } } }, variants: [
                { selections: [{ frame: { layerTree: { nodes: { copy: { text: 'First selected section' } } } } }] },
                { selections: [{ frame: { layerTree: { nodes: { copy: { text: 'Second selected text' } } } } }] },
            ] } },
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
        expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([
            { destination, variants: [], bundle: { destination: { frame: { layerTree: { nodes: {
                copy: { text: 'First selected section' },
            } } } }, variants: [] } },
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
        const delivered = await f.resolveAttachment(sentInput(f.sends).attachments![0]!);
        const outcome = delivered.attachments[0];
        if (outcome?.status !== 'ready') throw new Error('Missing handoff context');
        expect(JSON.parse(outcome.context!)).toMatchObject({
            destination: selection.destination,
            variants: [{ ref: pinned('first').ref }],
            bundle: { destination: { assetIds: ['cover'] }, variants: [{ selections: [{ assetIds: ['cover'] }] }] },
        });
    } finally { await f.dispose(); }
});

it('hands off referenced tokens, alias dependencies, and structured intent notes', async () => {
    const f = await createDesignMixFixture();
    try {
        const draft = f.rows.get('destination')!;
        const frame = draft.frames[frameId]!;
        draft.themeModes = [{ id: 'day', name: 'Day', kind: 'light', tokens: {
            '--sc-bg': '#fff', '--sc-ink': '#123', '--sc-alias': 'var(--sc-ink)', '--sc-gap': '12px',
            '--sc-fallback': '8px', '--sc-unused': '#abc',
        } }];
        frame.styles = { background: 'var(--sc-bg)' };
        frame.stylesheet = '@media (width < 400px) { section { padding: var(--sc-gap, var(--sc-fallback)) } }';
        const card = frame.layerTree.nodes.card!;
        if (card.kind !== 'element') throw new Error('Missing fixture card');
        card.styles.color = 'var(--sc-alias)';
        const intentNotes = { responsive: ' Stack cards on narrow screens. ', interactions: 'Tap a card to select it.', states: 'Keep disabled cards visible.' };
        await expect(f.invoke(ids.mixHandoff, { destination: selection.destination, variants: [],
            sessionId: session.sessionId, idempotencyKey: 'implement-notes', intentNotes,
        })).resolves.toMatchObject({ kind: 'sendResult' });

        const delivered = await f.resolveAttachment(sentInput(f.sends).attachments![0]!);
        const outcome = delivered.attachments[0];
        expect(outcome).toMatchObject({ status: 'ready' });
        if (outcome?.status !== 'ready') throw new Error('Missing handoff context');
        const context = JSON.parse(outcome.context!);
        expect(context.intentNotes).toEqual({ ...intentNotes, responsive: 'Stack cards on narrow screens.' });
        expect(context.bundle.destination.tokens).toEqual([{ id: 'day', name: 'Day', kind: 'light', tokens: {
            '--sc-bg': '#fff', '--sc-ink': '#123', '--sc-alias': 'var(--sc-ink)', '--sc-gap': '12px', '--sc-fallback': '8px',
        } }]);
    } finally { await f.dispose(); }
});


it.each([false, true])('copies a scoped library field and its source definition into the destination (Team: %s)', async team => {
    const f = await createDesignMixFixture({ team });
    try {
        const source = f.rows.get('first')!;
        const definition = { kind: 'text' as const, label: 'Headline', key: 'headline' };
        const placed = placeDesignBlock({
            id: 'hero', title: 'Hero', revision: 2, layerTree: importDesignHtml('<h1 data-design-param="headline">Example</h1>'),
            parameters: [definition],
        }, 'system', () => crypto.randomUUID());
        source.frames[frameId]!.layerTree = placed.layerTree;
        source.parameters = placed.parameters;
        await expect(f.invoke(ids.mixApply, {
            destination: selection.destination,
            variants: [{ ...pinned('first'), selections: [{ nodeId: placed.layerTree.roots[0]!, target: { kind: 'insert', parentId: 'card', index: 0 } }] }],
            ...(team ? { proposal: { parentMessageRef, localId: 'copy-library-parameter' } } : {}),
        })).resolves.toMatchObject({ kind: team ? 'proposed' : 'applied' });
        let saved = f.rows.get('destination')!;
        if (team) {
            const reply = f.proposals[0];
            if (reply?.content?.kind !== 'canvas_edit_proposal') throw new Error('Expected the Team proposal');
            const candidate = prepareCanvasEditCandidate(reply.content.proposal, {
                header: { kind: saved.kind }, body: JSON.stringify(saved), revision,
            });
            if (typeof candidate !== 'string') throw new Error('Expected an inline candidate');
            saved = DesignWorkV1Schema.parse(JSON.parse(candidate));
        }
        const inserted = Object.values(saved.frames[frameId]!.layerTree.nodes)
            .find(layer => layer.kind === 'element' && layer.tag === 'h1');
        if (inserted?.kind !== 'element') throw new Error('Missing copied placement');
        const key = inserted.attributes['data-design-param'];
        expect(key).not.toBe(placed.parameters[0]!.key);
        expect(saved.parameters).toEqual([{ ...definition, key }]);
    } finally { await f.dispose(); }
});

it.each([false, true])('returns the Design name, grouped changes, and pinned base in the proposal receipt (reply=%s)', async reply => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const { ref, frameId, frameRevision } = selection.destination;
        f.advance(ref.artifactId, work('Newer Design head'));
        const target = { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision };
        const operations = [
            { op: 'set_text', nodeId: 'copy', text: 'Choose a plan' },
            { op: 'set_styles', nodeId: 'copy', styles: { color: 'red' } },
            { op: 'insert_layers', parentId: 'card', layerTree: { roots: ['badge'], nodes: { badge: { kind: 'text', text: 'New' } } } },
        ];
        const result = await f.invoke(ids.proposalsCreate, { target, operations, localId: 'proposal-summary', designName: 'Shown Design',
            ...(reply ? { parentMessageRef } : {}) });
        expect(result).toMatchObject({
            designName: 'Shown Design', changeCount: 2,
            [reply ? 'message' : 'firstMessage']: { content: { proposal: { target: { ref, baseRevision: revision } } } },
        });
    } finally { await f.dispose(); }
});
