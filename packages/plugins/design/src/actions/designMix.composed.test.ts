import { DESIGN_UNSPLASH_PHOTO_ATTRIBUTE, designMediaCreditParts, readDesignUnsplashPhoto, writeDesignCopiedMediaAttribution, writeDesignUnsplashPhoto } from '../artifacts/designUnsplashPhoto.js';
import { placeDesignBlock } from '../artifacts/designBlocks.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, decodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import { projectDesignPlacementParameters } from '../artifacts/designParameters.js';
import { describeApprovalRequestFields, projectTargetActionApprovalInput, resolveTargetActionConfirmationPresentation } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { PluginActionConfirmationV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { expect, it } from 'vitest';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { DesignWorkV1Schema, editDesignWorkLayers, locateDesignGrade, type DesignFrameV1 } from '../artifacts/designWorkV1.js';
import { addDesignGrading, DESIGN_NEUTRAL_LEVELS } from '../ui/editor/designGrading.js';
import { DESIGN_ACTION_IDS as ids } from './designActionIds.js';
import { DESIGN_BUILD_INSTRUCTION, DESIGN_BUILD_MESSAGE, RESTRICTED_DESIGN_BUILD_INSTRUCTION } from './designBuildInstruction.js';
import { designImplementMessage, designMixActions, prepareMix } from './designMixActions.js';
import { designPanelResultActions } from './designPanelResultActions.js';
import { projectDesignDiscussionMessage, projectDesignDiscussionRead } from './designCommentActions.js';
import { designProposalActions, prepareCanvasEditCandidate } from './designProposalActions.js';
import { designPanelStartAction } from './designPanelActions.js';
import { pluginActionRequiresPresentUserIntent } from '../../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { DesignProposalCreateResultSchema, DesignProposalDiscussionReceiptSchema } from './designProposalContracts.js';
import { createDesignMixFixture, frameId, parentMessageRef, pinned, revision, selection, session, work } from '../../testkit/designMixFixture.js';

function sentInput(sends: readonly unknown[]) {
    return (sends[0] as { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] }).input;
}

/** The question and the rows a person reads before pressing, without opening Technical details. */
function asks(action: { confirmation?: unknown }, input: Record<string, unknown>) {
    const asked = resolveTargetActionConfirmationPresentation(action.confirmation as PluginActionConfirmationV2, projectTargetActionApprovalInput(input, [])!)!;
    const { rows } = describeApprovalRequestFields({ kind: 'plugin_target_action', input, secretInputPaths: [], inputFields: asked.inputFields });
    return { title: asked.title, rows: rows.filter(row => row.kind === 'value' && !row.technical) };
}

it('shows everything Implement sends to the Session: the instruction, the parts of other designs and the notes', async () => {
    const f = await createDesignMixFixture();
    try {
        const plain = { destination: selection.destination, variants: [], sessionId: session.sessionId, idempotencyKey: 'implement-plain' };
        const mixed = { ...plain, ...selection, intentNotes: { states: 'Keep focus on the card.' }, idempotencyKey: 'implement-mix' };
        const design = [
            expect.objectContaining({ title: 'Design', reference: { kind: 'artifact', id: 'destination' } }),
            expect.objectContaining({ title: 'Version', value: '1' }),
            expect.objectContaining({ title: 'Session', reference: { kind: 'session', id: session.sessionId } }),
        ];
        expect(asks(designMixActions[ids.mixHandoff], plain).rows).toEqual(design);
        const { rows } = asks(designMixActions[ids.mixHandoff], mixed);
        expect(rows).toEqual([...design,
            expect.objectContaining({ title: 'Instruction', value: 'Use the destination palette' }),
            // Each source design by its own name, never as an address.
            expect.objectContaining({ title: 'With parts from', entries: ['first', 'second'].map((id, index) =>
                ({ label: String(index + 1), value: id, depth: 0, reference: { kind: 'artifact', id } })) }),
            expect.objectContaining({ title: 'About those parts', value: 'Keep its typography' }),
            expect.objectContaining({ title: 'Design notes', entries: [expect.objectContaining({ label: 'States', value: 'Keep focus on the card.' })] }),
        ]);
        await expect(f.invoke(ids.mixHandoff, mixed)).resolves.toMatchObject({ kind: 'sendResult' });
        const { text, attachments } = sentInput(f.sends);
        expect(text).toBe(DESIGN_BUILD_MESSAGE);
        const { attachments: [resolved] } = await f.resolveAttachment(attachments![0]!);
        if (resolved?.status !== 'ready') throw new Error('Missing Mix context');
        expect(resolved.instruction).toBe(DESIGN_BUILD_INSTRUCTION);
        const { attachments: [restricted] } = await f.resolveAttachment(attachments![0]!, true);
        expect(restricted).toMatchObject({
            status: 'ready',
            context: resolved.context,
            instruction: DESIGN_BUILD_INSTRUCTION + '\n\n' + RESTRICTED_DESIGN_BUILD_INSTRUCTION,
        });
        expect(JSON.parse(resolved.context!)).toMatchObject({
            intentNotes: mixed.intentNotes,
            authoredInstructions: 'Use the destination palette\nVariant 1: Keep its typography',
            selection: { kind: 'mix' },
        });
    } finally { await f.dispose(); }
});

it.each([['drawn', 'As drawn', 'First selected section', 1], ['refined', 'Your refinement', 'Refined section', 2]] as const)(
    'sends the displayed %s frame and its views to the receiving Session',
    async (displayedSelection, label, expectedText, bodyVersion) => {
        const fixture = await createDesignMixFixture();
        try {
            const mobile = { id: 'mobile', name: 'Mobile', width: 390, height: 844 };
            const desktop = { id: 'desktop', name: 'Desktop', width: 1440, height: 900 };
            const unrelated = { id: 'one-frame', name: 'Presentation', width: 1366, height: 768, frameOnly: true as const };
            fixture.rows.get('first')!.viewports = [mobile, desktop, unrelated];
            const refined = work('Refined section');
            refined.viewports = [mobile, desktop, unrelated];
            fixture.advance('first', refined, { packagePrevious: true });
            const destination = bodyVersion === 1 ? pinned('first') : { ...pinned('first'), revision: fixture.revisions.get('first')! };
            const input = {
                destination, variants: [], displayedSelection,
                sessionId: session.sessionId, idempotencyKey: 'implement-panel-selection',
            };
            expect(asks(designMixActions[ids.mixHandoff], input).rows).toContainEqual(
                expect.objectContaining({ title: 'Design selection', value: label }),
            );
            await expect(fixture.invoke(ids.mixHandoff, input)).resolves.toMatchObject({ kind: 'sendResult' });
            const sent = sentInput(fixture.sends);
            expect(sent.text).toBe(DESIGN_BUILD_MESSAGE);
            const delivered = await fixture.resolveAttachment(sent.attachments![0]!);
            expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([
                { destination, displayedSelection, selection: { kind: 'revision', revision: destination.revision }, bundle: { destination: {
                    frame: { layerTree: { nodes: { copy: { text: expectedText } } } },
                    viewports: [mobile, desktop].map(({ id, width, height }) => ({ id, width, height })),
                } } },
            ]);
        } finally { await fixture.dispose(); }
    },
);

it('asks for every design by its name where the save itself would ask, so a panel never ends without its designs', () => {
    const agentAsks = (action: { confirmation?: unknown }, input: unknown) =>
        pluginActionRequiresPresentUserIntent(action as Parameters<typeof pluginActionRequiresPresentUserIntent>[0], 'agent', input, 'account_automation');
    const pressAsks = (action: { confirmation?: unknown }, input: unknown) =>
        pluginActionRequiresPresentUserIntent(action as Parameters<typeof pluginActionRequiresPresentUserIntent>[0], 'ui', input, 'present_user');
    expect(agentAsks(designPanelStartAction, { brief: 'A bolder hero' })).toBe(true);
    expect(pressAsks(designPanelStartAction, { brief: 'A bolder hero' })).toBe(false);
    // An Agent's panel saves through an Action that asks by itself. Without this question that one stopped every design.
    expect(agentAsks(designPanelResultActions[ids.panelSaveVariant], { title: 'Bold', html: '<h1>Bold</h1>' })).toBe(true);
    // A proposal opens a Discussion, which asks by itself: this one question names the design and covers it.
    expect(agentAsks(designProposalActions[ids.proposalsCreate], { target: { frameId } })).toBe(true);
});

it('shows the design a round is saved to when the round was compared with another one', async () => {
    const f = await createDesignMixFixture();
    try {
        const { ref, revision: saved } = selection.destination;
        const input = {
            source: { ref, revision: saved, frameId, rounds: 1 }, bestRef: { serverId: session.serverId, artifactId: 'second' }, bestRevision: saved,
            draft: work('A calmer round'), title: 'Calmer', decision: { consumedImageCount: 0,
                value: { decision: 'done', better: true, reason: 'It reads calmer.', notes: [] } },
        };
        const { title, rows } = asks(designPanelResultActions[ids.panelSaveVariant], input);
        expect(title).toMatchObject({ fallback: 'Save this round?' });
        expect(rows).toEqual([
            expect.objectContaining({ title: 'Design', reference: { kind: 'artifact', id: 'destination' } }),
            expect.objectContaining({ title: 'Name after saving', value: 'Calmer' }),
        ]);
        await f.invoke(ids.panelSaveVariant, input);
        expect(f.revisions.get('destination')).toMatchObject({ bodyVersion: saved.bodyVersion + 1 });
        expect(f.revisions.get('second')).toEqual(saved);
    } finally { await f.dispose(); }
});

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
        expect(context).toMatchObject({ intentNotes: { responsive: 'Stack cards on narrow screens.' }, bundle: {
            destination: { frame: { layerTree: { nodes: { card: { children: [expect.any(String), expect.any(String), 'copy'] } } } } },
        } });
        expect(context.bundle.destination.tokens).toEqual([{ id: 'day', name: 'Day', kind: 'light', tokens: {
            '--sc-size': 'var(--sc-base)', '--sc-base': '20px',
        } }]);
        expect(context.bundle.destination).not.toHaveProperty('tokenNames');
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
            ...input, intentNotes,
        })).resolves.toMatchObject({ kind: 'sendResult' });
        const delivered = await f.resolveAttachment(sentInput(f.sends).attachments![0]!);
        const outcome = delivered.attachments[0];
        if (outcome?.status !== 'ready') throw new Error('Missing handoff context');
        expect(JSON.parse(outcome.context!)).toMatchObject({
            destination: selection.destination, variants: [], intentNotes, bundleStatus: 'attachment_limit',
            selection: { kind: 'revision', revision: selection.destination.revision },
            views: { viewports: expect.arrayContaining([expect.objectContaining({ width: expect.any(Number) })]), modeIds: expect.any(Array) },
        });
    } finally { await f.dispose(); }
});

it.each([1, 3])('delivers rejected Round %i through Session handoff and preserves the original Work revision', async draftRound => {
    const f = await createDesignMixFixture();
    try {
        const { destination } = selection;
        const draftFrame = work('The rejected round writes this.').frames[frameId]!;
        await expect(f.invoke(ids.mixHandoff, {
            destination, variants: [], draftFrame, draftRound,
            sessionId: session.sessionId, idempotencyKey: 'implement-rejected-round',
        })).resolves.toMatchObject({ kind: 'sendResult' });
        const attachment = sentInput(f.sends).attachments![0]!;
        expect(attachment.value.presentation.description).toMatch(new RegExp(`Round ${draftRound}$`));
        const delivered = await f.resolveAttachment(attachment);
        const outcome = delivered.attachments[0];
        if (outcome?.status !== 'ready') throw new Error('Missing handoff context');
        expect(JSON.parse(outcome.context!)).toMatchObject({
            bundle: { destination: { frame: draftFrame } },
            selection: { kind: 'mix', work: { frames: {
                [draftFrame.frameId]: { layerTree: draftFrame.layerTree, frameRevision: destination.frameRevision },
            } } },
        });
        expect(sentInput(f.sends).text).toBe(DESIGN_BUILD_MESSAGE);
        await expect(f.invoke(ids.mixHandoff, { destination, variants: [], displayedVersion: 'Round 3',
            sessionId: session.sessionId, idempotencyKey: 'implement-claimed-version' })).rejects.toThrow();
        expect(f.revisions.get(destination.ref.artifactId)).toEqual(destination.revision);
    } finally { await f.dispose(); }
});

it('identifies the incoming part blocked by a locked Mix target and applies the remaining pick', async () => {
    const f = await createDesignMixFixture();
    try {
        const layers = f.rows.get('destination')!.frames[frameId]!.layerTree;
        const locked = { kind: 'element', namespace: 'html', tag: 'div', children: [],
            attributes: { 'data-design-lock': 'full' }, styles: {} } as const;
        layers.nodes.copy = { ...locked, children: [] };
        await expect(f.invoke(ids.mixApply, selection)).rejects.toMatchObject({
            code: 'design_layer_locked', details: { nodeId: 'copy', source: pinned('second') },
        });
        expect(f.revisions.get('destination')).toEqual(revision);

        await expect(f.invoke(ids.mixApply, { ...selection, variants: [selection.variants[0]] }))
            .resolves.toMatchObject({ kind: 'applied', revision: { bodyVersion: 2 } });
        const saved = f.rows.get('destination')!.frames[frameId]!.layerTree;
        expect(saved.nodes.copy).toEqual(locked);
        expect(saved.nodes.card).toMatchObject({ children: [expect.stringMatching(/^mix-/), 'copy'] });
    } finally { await f.dispose(); }
});

it('waits for Apply and a new Implement press when the composed frame exceeds the attachment limit', async () => {
    const f = await createDesignMixFixture();
    try {
        f.rows.set('first', work('Design content. '.repeat(2_000)));
        const destination = selection.destination;
        await expect(f.invoke(ids.mixHandoff, { ...selection,
            sessionId: session.sessionId, idempotencyKey: 'over-limit-unsaved',
        })).rejects.toMatchObject({ code: 'design_mix_apply_first' });
        expect(f.sends).toHaveLength(0);
        const saved = await f.invoke(ids.mixApply, selection);
        expect(saved).toMatchObject({ kind: 'applied', revision: { bodyVersion: 2 } });
        expect(f.sends).toHaveLength(0);
        const next = { ...destination, revision: f.revisions.get('destination')!,
            frameRevision: f.rows.get('destination')!.frames[frameId]!.frameRevision };
        await expect(f.invoke(ids.mixHandoff, { destination: next, variants: [],
            sessionId: session.sessionId, idempotencyKey: 'implement-saved',
        })).resolves.toMatchObject({ kind: 'sendResult' });
        expect(f.sends).toHaveLength(1);
    } finally { await f.dispose(); }
});

it('keeps the grade and visible order of a section followed by another pick in preview, Implement and Apply', async () => {
    const f = await createDesignMixFixture();
    try {
        const first = f.rows.get('first')!;
        const edits = addDesignGrading(first.frames[frameId]!.layerTree, 'card', DESIGN_NEUTRAL_LEVELS)!;
        const graded = editDesignWorkLayers(first, frameId, edits, 1).work;
        f.rows.set('first', graded);
        const firstGrade = locateDesignGrade(graded.frames[frameId]!.layerTree, 'card')!;
        expect(firstGrade).toBeDefined();
        const opened = (id: string) => {
            const work = f.rows.get(id)!;
            return { work, frame: work.frames[frameId]! };
        };
        const input = {
            destination: selection.destination,
            variants: [
                { ...pinned('first'), frameRevision: graded.frames[frameId]!.frameRevision,
                    selections: [{ nodeId: 'card', target: { kind: 'insert' as const, parentId: null, index: 1 } }] },
                { ...pinned('second'), selections: [{ nodeId: 'copy', target: { kind: 'insert' as const, parentId: null, index: 2 } }] },
            ],
        };
        function verify({ layerTree: tree }: DesignFrameV1, selectedId: string) {
            const grade = locateDesignGrade(tree, selectedId);
            expect(grade).toBeDefined();
            expect(grade!.url).not.toBe(firstGrade.url);
            expect(tree.roots).toEqual(['card', grade!.holderId, selectedId, expect.any(String)]);
            expect(tree.nodes[selectedId]).toMatchObject({ tag: 'section', styles: { filter: `url(#${grade!.url})` } });
            expect(tree.nodes[tree.roots[3]!]).toEqual({ kind: 'text', text: 'Second selected text' });
        }
        const preview = prepareMix(input, { destination: opened('destination'), sources: [opened('first'), opened('second')] });
        const selectedId = preview.mappings[0]!.insertedNodeId;

        await expect(f.invoke(ids.mixHandoff, { ...input, sessionId: session.sessionId, idempotencyKey: 'graded-mix' }))
            .resolves.toMatchObject({ kind: 'sendResult' });
        const delivered = await f.resolveAttachment(sentInput(f.sends).attachments![0]!);
        const outcome = delivered.attachments[0];
        if (outcome?.status !== 'ready') throw new Error('Missing handoff context');
        await expect(f.invoke(ids.mixApply, input)).resolves.toMatchObject({
            kind: 'applied', mappings: [{ insertedNodeId: selectedId }, { insertedNodeId: preview.mappings[1]!.insertedNodeId }],
        });

        verify(preview.frame, selectedId);
        verify(JSON.parse(outcome.context!).bundle.destination.frame, selectedId);
        verify(opened('destination').frame, selectedId);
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

it('opens each selected Work once and saves once, without reading who else can open the design', async () => {
    const requests: string[] = [];
    const f = await createDesignMixFixture({ beforeAction(id) { requests.push(id); return Promise.resolve(); } });
    try {
        await expect(f.invoke(ids.mixApply, selection)).resolves.toMatchObject({ kind: 'applied', revision: { bodyVersion: 2 } });
        expect(requests.toSorted()).toEqual([...Array(3).fill('artifact.get'), 'artifact.update']);
    } finally { await f.dispose(); }
});

it('saves a Mix in a design shared with a Team for a member who may edit it', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        await expect(f.invoke(ids.mixApply, selection)).resolves.toMatchObject({ kind: 'applied', revision: { bodyVersion: 2 } });
        expect(f.proposals).toEqual([]);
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

it.each(['agent', 'Mix'] as const)('opens a proposal review from the %s on a Work without a comment', async origin => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const { ref, frameId, frameRevision } = selection.destination;
        const target = { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision };
        const operations = [{ op: 'set_text', nodeId: 'copy', text: 'Proposed text' }];
        const invocation = origin === 'agent'
            ? f.invoke(ids.proposalsCreate, { target, operations, localId: 'fresh-proposal' })
            : f.invoke(ids.mixApply, { ...selection, proposal: { localId: 'fresh-mix' } });
        const proposal = { firstMessage: { content: { kind: 'canvas_edit_proposal' } } };
        await expect(invocation).resolves.toMatchObject(origin === 'agent' ? proposal : { kind: 'proposed', result: proposal });
        const result = await invocation;
        const receipt = DesignProposalDiscussionReceiptSchema.parse(origin === 'agent' ? result : (result as { result: unknown }).result);
        if (!('firstMessage' in receipt)) throw new Error('Expected a new proposal thread');
        const { firstMessage } = receipt;
        const snapshot = f.rows.get(ref.artifactId)!;
        const head = { ...revision, headerVersion: revision.headerVersion + 1 };
        const offered = projectDesignDiscussionRead(firstMessage, [projectDesignDiscussionMessage(firstMessage)], ref, snapshot, head);
        expect(offered.proposals).toEqual([expect.objectContaining({ ref: firstMessage.messageRef, target: expect.objectContaining({ baseRevision: revision }), currentRevision: head })]);
        expect(offered.thread).toBeUndefined();
        expect(f.rows.get('destination')).toEqual(work('Existing design'));
        expect(f.revisions.get('destination')).toEqual(revision);
    } finally { await f.dispose(); }
});

it('gives the Agent only the pinned reference when access to a saved selection is withdrawn', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const destination = pinned('destination');
        const privateText = 'This private text is too large to include in a selection. '.repeat(512);
        const snapshot = work(privateText);
        f.rows.set(destination.ref.artifactId, snapshot);
        const { attachments } = designImplementMessage({ destination, variants: [] },
            { work: snapshot, frame: snapshot.frames[frameId]! }, {});
        const agent = { surface: 'agent', sessionId: session.sessionId } as const;
        const read = { ref: destination.ref, revision: destination.revision, frameId, format: 'react-inline' };
        await expect(f.invoke(ids.exportCode, read, agent)).resolves.toMatchObject({ code: expect.stringContaining(privateText.trim()) });

        f.inaccessible.add(destination.ref.artifactId);
        const resolved = await f.resolveAttachment(attachments[0]!);
        expect(resolved.attachments).toHaveLength(1);
        const dispatched = resolved.attachments[0];
        if (dispatched?.status !== 'ready') throw new Error('Expected the reference to reach the Agent');
        expect(JSON.parse(dispatched.context!)).toEqual({
            destination, variants: [], intent: 'automatic_design_build', bundleStatus: 'attachment_limit',
            views: { viewports: expect.any(Array), modeIds: expect.any(Array) },
            selection: { kind: 'revision', revision: destination.revision },
        });
        await expect(f.invoke(ids.exportCode, read, agent)).rejects.toMatchObject({ code: 'artifact_not_found' });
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

it.each([false, true])('returns the Design name, grouped changes, and pinned base in the proposal receipt (reply=%s)', async reply => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const { ref, frameId, frameRevision } = selection.destination;
        f.titles.set(ref.artifactId, 'Plan picker');
        f.advance(ref.artifactId, work('Newer Design head'));
        const target = { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision };
        const operations = [
            { op: 'set_text', nodeId: 'copy', text: 'Choose a plan' },
            { op: 'set_styles', nodeId: 'card', styles: { color: 'red' } },
            { op: 'insert_layers', parentId: 'card', layerTree: { roots: ['badge'], nodes: { badge: { kind: 'text', text: 'New' } } } },
        ];
        const result = await f.invoke(ids.proposalsCreate, { target, operations, localId: 'proposal-summary', designName: 'Shown Design',
            ...(reply ? { parentMessageRef } : {}) });
        expect(DesignProposalCreateResultSchema.safeParse(result)).toMatchObject({ success: true, data: {
            designName: 'Shown Design', changeCount: 2,
            [reply ? 'message' : 'firstMessage']: { content: { proposal: { target: { ref, baseRevision: { bodyVersion: revision.bodyVersion } } } } },
        } });
    } finally { await f.dispose(); }
});

it('refuses a proposal that cannot be applied, with the reason, before anyone has to review it', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const { ref, frameId, frameRevision } = selection.destination;
        await expect(f.invoke(ids.proposalsCreate, {
            target: { v: 1, ref, frameId, frameRevision, nodeId: 'card', baseRevision: revision },
            operations: [{ op: 'set_text', nodeId: 'card', text: 'Choose a plan' }], localId: 'proposal-on-a-box',
        })).rejects.toMatchObject({ code: 'design_invalid_edit', message: 'The selected layer has no text value.' });
        // A property CSS doesn’t have names the way to write one, so the author can correct it.
        await expect(f.invoke(ids.proposalsCreate, {
            target: { v: 1, ref, frameId, frameRevision, nodeId: 'card', baseRevision: revision },
            operations: [{ op: 'set_styles', nodeId: 'card', styles: { textSize: '1.5rem' } }], localId: 'proposal-unknown-style',
        })).rejects.toMatchObject({ code: 'design_invalid_edit', message: expect.stringContaining('font-size') });
        expect(f.proposals).toHaveLength(0);
        // Agents often write CSS names the script way; those are the same properties.
        await f.invoke(ids.proposalsCreate, {
            target: { v: 1, ref, frameId, frameRevision, nodeId: 'card', baseRevision: revision },
            operations: [{ op: 'set_styles', nodeId: 'card', styles: { fontSize: '1.5rem', '--param-myGap': '4px' } }], localId: 'proposal-script-style',
        });
        expect(f.proposals).toHaveLength(1);
    } finally { await f.dispose(); }
});

it('takes a proposal that names the viewport and mode it was looked at in, when the frame follows them all', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const { ref, frameId, frameRevision } = selection.destination;
        await f.invoke(ids.proposalsCreate, {
            target: { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision, viewportId: 'bp-1440', modeId: 'default' },
            operations: [{ op: 'set_text', nodeId: 'copy', text: 'Choose a plan' }], localId: 'proposal-at-desktop',
        });
        expect(f.proposals).toHaveLength(1);
    } finally { await f.dispose(); }
});

it('bases a proposal on the version it opened, so the review can accept it', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const { ref, frameId, frameRevision } = selection.destination;
        // The design was renamed since; an Agent told "version 1" can only guess the title's own version.
        const renamed = { ...revision, headerVersion: revision.headerVersion + 2 };
        f.revisions.set(ref.artifactId, renamed);
        await expect(f.invoke(ids.proposalsCreate, {
            target: { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision },
            operations: [{ op: 'set_text', nodeId: 'copy', text: 'Choose a plan' }], localId: 'proposal-after-rename',
        })).resolves.toMatchObject({ firstMessage: { content: { proposal: { target: { ref, baseRevision: renamed } } } } });
    } finally { await f.dispose(); }
});

it('writes the proposal even when its transcript title is unavailable', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        const { ref, frameId, frameRevision } = selection.destination;
        await expect(f.invoke(ids.proposalsCreate, {
            target: { v: 1, ref, frameId, frameRevision, nodeId: 'copy', baseRevision: revision },
            operations: [{ op: 'set_text', nodeId: 'copy', text: 'Choose a plan' }],
            localId: 'proposal-without-title',
        })).resolves.toMatchObject({ designName: 'Design', changeCount: 1,
            firstMessage: { content: { proposal: { target: { ref, baseRevision: revision } } } },
        });
        expect(f.proposals).toHaveLength(1);
    } finally { await f.dispose(); }
});

it('refuses the same Session id on a foreign Home before admitting a message', async () => {
    const f = await createDesignMixFixture({ team: true, targetSession: { ...session, serverId: 'foreign-home' } });
    try {
        await expect(f.invoke(ids.mixHandoff, { ...selection, sessionId: session.sessionId, idempotencyKey: 'foreign-implement' }))
            .rejects.toMatchObject({ code: 'session_target_unavailable' });
        expect(f.messageWrites).toEqual([]);
    } finally { await f.dispose(); }
});


it('admits Implement as the Team requester in the exact receiving Session', async () => {
    const f = await createDesignMixFixture({ team: true });
    try {
        await expect(f.invoke(ids.mixHandoff, { ...selection, sessionId: session.sessionId, idempotencyKey: 'team-implement' }))
            .resolves.toMatchObject({ kind: 'sendResult', session, result: { status: 'accepted', localId: 'pending' } });
        expect(f.messageWrites).toEqual([expect.objectContaining({ ...session,
            context: expect.objectContaining({ expectedAccountId: 'requester', runtimeAccountId: 'requester' }),
            requestedAction: { v: 1, kind: 'enqueue' },
            message: DESIGN_BUILD_MESSAGE,
            attachments: [expect.objectContaining({ value: expect.objectContaining({
                value: expect.objectContaining({ destination: selection.destination }),
            }) })],
        })]);
    } finally { await f.dispose(); }
});

it('sends the composed frame that Apply writes, with its pinned recipe and authored instructions', async () => {
    const f = await createDesignMixFixture();
    try {
        await expect(f.invoke(ids.mixHandoff, { ...selection, sessionId: session.sessionId, idempotencyKey: 'implement-mix' }))
            .resolves.toMatchObject({ kind: 'sendResult', session, result: { status: 'accepted' } });
        expect(f.sends).toEqual([{ session, idempotencyKey: 'implement-mix', input: {
            text: DESIGN_BUILD_MESSAGE, attachments: [expect.objectContaining({
                value: expect.objectContaining({ value: expect.objectContaining({
                    destination: selection.destination, variants: expect.arrayContaining([
                        expect.objectContaining({ ...pinned('first'), selections: selection.variants[0]!.selections }),
                    ]),
                }) }),
            })],
        } }]);
        const request = f.sends[0] as { input: ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input'] };
        const delivered = await f.resolveAttachment(request.input.attachments![0]!);
        const secondMix = { ...selection, variants: [selection.variants[1]!] };
        await expect(f.invoke(ids.mixHandoff, { ...secondMix, sessionId: session.sessionId, idempotencyKey: 'implement-second-mix' }))
            .resolves.toMatchObject({ kind: 'sendResult', session });
        const secondAttachment = sentInput(f.sends.slice(1)).attachments![0]!;
        expect(secondAttachment.value.key).not.toBe(request.input.attachments![0]!.value.key);
        const secondDelivered = await f.resolveAttachment(secondAttachment);
        const secondResult = secondDelivered.attachments[0];
        if (secondResult?.status !== 'ready') throw new Error('Missing second Mix context');
        const secondContext = JSON.parse(secondResult.context!) as {
            destination: unknown;
            bundle: { destination: { frame: DesignFrameV1 } };
        };
        expect(secondContext.destination).toEqual(selection.destination);
        expect(Object.values(secondContext.bundle.destination.frame.layerTree.nodes).filter(layer => layer.kind === 'text'))
            .toEqual([{ kind: 'text', text: 'Second selected text' }]);
        expect(f.rows.get('destination')).toEqual(work('Existing design'));
        await expect(f.invoke(ids.mixApply, selection)).resolves.toMatchObject({ kind: 'applied' });
        const applied = f.rows.get('destination')!.frames[frameId]!;
        expect(Object.values(applied.layerTree.nodes)).toEqual(expect.arrayContaining([
            { kind: 'text', text: 'First selected section' }, { kind: 'text', text: 'Second selected text' },
        ]));
        expect(applied.layerTree.nodes.copy).toBeUndefined();
        expect(delivered.attachments.map(item => item.status === 'ready' && JSON.parse(item.context!))).toMatchObject([
            {
                destination: selection.destination,
                authoredInstructions: 'Use the destination palette\nVariant 1: Keep its typography',
                bundle: { destination: { frame: { layerTree: applied.layerTree } } },
            },
        ]);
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
            } } } } } },
        ]);
    } finally { await f.dispose(); }
});

it.each([true, false])('applies a packaged image from another Work and reuses matching bytes: %s', async sameBytes => {
    const destinationPicture = { assetId: 'cover', mime: 'image/png', bytes: Uint8Array.of(1) };
    const sourcePicture = sameBytes ? { ...destinationPicture, assetId: 'source-cover' }
        : { ...destinationPicture, bytes: Uint8Array.of(2) };
    const pictures = sameBytes ? [destinationPicture, sourcePicture] : [sourcePicture];
    const f = await createDesignMixFixture({ pictures });
    try {
        f.rows.get('destination')!.assets = [destinationPicture.assetId];
        const source = f.rows.get('first')!;
        source.assets = [sourcePicture.assetId];
        const pictureTree = importDesignHtml('<img data-design-param="cover-field" alt="Cover">');
        const image = pictureTree.nodes[pictureTree.roots[0]!]!;
        if (image.kind !== 'element') throw new Error('Expected the source image');
        image.assetId = sourcePicture.assetId;
        Object.assign(image.attributes, writeDesignCopiedMediaAttribution({
            credit: { text: 'Ada', url: 'https://example.com/ada' }, rights: { label: 'CC BY 4.0' },
        }, sourcePicture.assetId));
        const placed = placeDesignBlock({
            id: 'hero', title: 'Hero', revision: 1, layerTree: pictureTree,
            parameters: [{ kind: 'image', key: 'cover-field', label: 'Cover', defaultAssetId: sourcePicture.assetId }],
        }, 'system', () => 'cover');
        source.frames[frameId]!.layerTree = placed.layerTree;
        source.parameters = placed.parameters;
        if (!sameBytes) {
            // The retained source and the destination declare the same id with different bytes.
            f.advance('first', work('New source head'), { packagePrevious: true });
            pictures[0] = destinationPicture;
        }
        const input = { ...selection, variants: [{ ...pinned('first'), selections: [
            { nodeId: 'cover', target: { kind: 'insert', parentId: 'card', index: 0 } },
        ] }] };
        const handoff = { ...input, sessionId: session.sessionId, idempotencyKey: 'implement-mix' };
        if (sameBytes) {
            await expect(f.invoke(ids.mixHandoff, handoff)).resolves.toMatchObject({ kind: 'sendResult' });
        } else {
            await expect(f.invoke(ids.mixHandoff, handoff)).rejects.toMatchObject({ code: 'design_mix_asset_unavailable' });
            expect(f.sends).toHaveLength(0);
        }
        f.artifactReads.length = 0;
        await expect(f.invoke(ids.mixApply, input)).resolves.toMatchObject({ kind: 'applied' });
        const assetId = sameBytes ? 'cover' : createDesignPackageAssetV1(sourcePicture.mime, sourcePicture.bytes).assetId;
        expect(f.artifactReads.filter(id => id === 'first')).toHaveLength(sameBytes ? 1 : 2);
        const saved = f.rows.get('destination')!;
        expect(saved.assets).toEqual(sameBytes ? ['cover'] : ['cover', assetId]);
        expect(saved.parameters).toContainEqual(expect.objectContaining({ kind: 'image', defaultAssetId: assetId }));
        const tree = saved.frames[frameId]!.layerTree;
        expect(tree.nodes.card).toMatchObject({ children: [expect.any(String), 'copy'] });
        const parent = tree.nodes.card;
        if (parent?.kind !== 'element') throw new Error('Expected the destination layer');
        const copiedImage = parent.children[0]!;
        const copied = tree.nodes[copiedImage];
        if (copied?.kind !== 'element') throw new Error('Expected the copied image');
        expect(copied).toMatchObject({ tag: 'img', assetId });
        expect(designMediaCreditParts(copied)).toContainEqual({ text: 'Ada', href: 'https://example.com/ada' });
        expect(projectDesignPlacementParameters(saved, frameId, copiedImage)).toMatchObject([
            { value: { kind: 'asset', assetId }, edited: false },
        ]);
        const reopened = decodeDesignPackageV1(f.storedBodyAt('destination', f.revisions.get('destination')!).bytes!);
        expect(reopened.assets.get('cover')?.bytes).toEqual(destinationPicture.bytes);
        expect(reopened.assets.get(assetId)?.bytes).toEqual(sourcePicture.bytes);
    } finally { await f.dispose(); }
});

it.each(['font-family', 'font', 'retained parent variable'] as const)('copies the packaged face used in %s into a Mix and restores the earlier Work with Undo', async property => {
    const font = createDesignPackageAssetV1('font/woff2', Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 0x01));
    const face = { assetId: font.assetId, family: 'Brand Face', style: 'normal', weight: '400' };
    const f = await createDesignMixFixture({ pictures: [font], fontFaces: [face], team: true });
    try {
        const source = f.rows.get('first')!;
        const destination = f.rows.get('destination')!;
        const mode = { id: 'day', name: 'Day', kind: 'light' as const, tokens: { '--sc-font': '"Brand Face"' } };
        source.themeModes = [mode];
        destination.themeModes = [mode];
        source.assets = [font.assetId];
        const inherited = property === 'retained parent variable';
        const declaration = property === 'font' ? 'font:400 16px var(--sc-font)' : 'font-family:' + (inherited ? 'var(--sc-local)' : 'var(--sc-font)');
        const markup = `<header style="${declaration}">Brand headline</header>`;
        const variable = 'var(--sc-font, Arial)';
        source.frames[frameId]!.layerTree = importDesignHtml(inherited ? `<section style="--sc-local:${variable}">${markup}</section>` : markup);
        const outer = source.frames[frameId]!.layerTree.roots[0]!;
        const root = source.frames[frameId]!.layerTree.nodes[outer]!;
        if (root.kind !== 'element') throw new Error('Expected source element');
        const nodeId = inherited ? root.children[0]! : outer;
        const parent = destination.frames[frameId]!.layerTree.nodes.card!;
        if (parent.kind !== 'element') throw new Error('Expected destination element');
        if (inherited) parent.styles['--sc-local'] = variable;
        const original = structuredClone(destination);
        const input = { destination: pinned('destination'), variants: [{ ...pinned('first'), selections: [
            { nodeId, target: { kind: 'insert', parentId: 'card', index: 0 } },
            { nodeId, target: { kind: 'insert', parentId: 'card', index: 1 } },
        ] }] };
        const preview = prepareMix({
            ...input, variants: input.variants.map(variant => ({ ...variant, selections: variant.selections.map(selection => ({
                ...selection, target: { ...selection.target, kind: 'insert' as const },
            })) })),
        }, { destination: { work: destination, frame: destination.frames[frameId]! },
            sources: [{ work: source, frame: source.frames[frameId]!, fontFaces: [face] }] });
        expect.soft(preview.media?.faces).toEqual([face]);
        const result = await f.invoke(ids.mixApply, input);
        expect(result).toMatchObject({ kind: 'applied' });
        const savedRevision = f.revisions.get('destination')!;
        const reopened = decodeDesignPackageV1(f.storedBodyAt('destination', savedRevision).bytes!);
        expect(reopened.fontFaces).toEqual([face]);
        expect([...reopened.assets.keys()]).toEqual([font.assetId]);
        expect(reopened.assets.get(font.assetId)?.bytes).toEqual(font.bytes);
        expect(DesignWorkV1Schema.parse(JSON.parse(reopened.snapshot)).assets).toEqual([font.assetId]);
        expect(reopened.snapshot).toContain('Brand headline');
        f.artifactReads.length = 0;
        await expect(f.invoke(ids.mixApply, { ...input, destination: {
            ...input.destination, revision: savedRevision, frameRevision: f.rows.get('destination')!.frames[frameId]!.frameRevision,
        } })).resolves.toMatchObject({ kind: 'applied' });
        expect(f.artifactReads.filter(id => id === 'first')).toHaveLength(1);
        const latest = f.revisions.get('destination')!;
        const mixedAgain = decodeDesignPackageV1(f.storedBodyAt('destination', latest).bytes!);
        expect(mixedAgain.fontFaces).toEqual([face]);
        expect([...mixedAgain.assets.keys()]).toEqual([font.assetId]);
        await f.invoke(ids.restore, { ref: input.destination.ref, expectedRevision: latest, bodyVersion: revision.bodyVersion });
        const restored = f.storedBodyAt('destination', f.revisions.get('destination')!);
        expect(restored.bytes).toBeUndefined();
        expect(DesignWorkV1Schema.parse(JSON.parse(restored.body as string))).toMatchObject({ assets: original.assets, themeModes: original.themeModes,
            frames: { [frameId]: { layerTree: original.frames[frameId]!.layerTree } } });
        await expect(f.invoke(ids.mixApply, { ...input, destination: {
            ...input.destination, revision: f.revisions.get('destination')!, frameRevision: f.rows.get('destination')!.frames[frameId]!.frameRevision,
        }, proposal: { localId: 'font-mix' } })).rejects.toMatchObject({ code: 'design_mix_asset_unavailable' });
        expect(f.proposals).toHaveLength(0);
    } finally { await f.dispose(); }
});

it('carries a picture from a Panel drawing whose destination never used it, and Undo removes it', async () => {
    const picture = createDesignPackageAssetV1('image/png', Uint8Array.of(137, 80, 78, 71));
    const f = await createDesignMixFixture({ pictures: [picture], team: true });
    try {
        const source = f.rows.get('first')!;
        source.assets = [picture.assetId];
        const tree = importDesignHtml('<img alt="Panel cover">');
        const nodeId = tree.roots[0]!;
        const layer = tree.nodes[nodeId];
        if (layer?.kind !== 'element') throw new Error('Expected the picture layer');
        layer.assetId = picture.assetId;
        source.frames[frameId]!.layerTree = tree;
        const input = { destination: pinned('destination'), variants: [{ ...pinned('first'), selections: [
            { nodeId, target: { kind: 'insert', parentId: 'card', index: 0 } },
            { nodeId, target: { kind: 'insert', parentId: 'card', index: 1 } },
        ] }] };
        await expect(f.invoke(ids.mixApply, { ...input, proposal: { localId: 'picture-mix' } }))
            .rejects.toMatchObject({ code: 'design_mix_asset_unavailable' });
        expect(f.proposals).toHaveLength(0);
        await expect(f.invoke(ids.mixApply, input)).resolves.toMatchObject({ kind: 'applied' });
        const savedRevision = f.revisions.get('destination')!;
        const reopened = decodeDesignPackageV1(f.storedBodyAt('destination', savedRevision).bytes!);
        expect([...reopened.assets.keys()]).toEqual([picture.assetId]);
        expect(reopened.assets.get(picture.assetId)?.bytes).toEqual(picture.bytes);
        const saved = DesignWorkV1Schema.parse(JSON.parse(reopened.snapshot));
        expect(saved.assets).toEqual([picture.assetId]);
        const copies = Object.values(saved.frames[frameId]!.layerTree.nodes).filter(node => node.kind === 'element' && node.tag === 'img');
        expect(copies).toEqual([expect.objectContaining({ assetId: picture.assetId }), expect.objectContaining({ assetId: picture.assetId })]);
        await f.invoke(ids.restore, { ref: input.destination.ref, expectedRevision: savedRevision, bodyVersion: revision.bodyVersion });
        const restored = f.storedBodyAt('destination', f.revisions.get('destination')!);
        expect(restored.bytes).toBeUndefined();
        expect(f.rows.get('destination')!.assets).toEqual([]);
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
        const appearance = { kind: 'mode' as const, label: 'Appearance', key: 'appearance' };
        source.themeModes = [...source.themeModes, { id: 'only-there', name: 'Only there', kind: 'dark', tokens: {} }];
        const placed = placeDesignBlock({
            id: 'hero', title: 'Hero', revision: 2,
            layerTree: importDesignHtml('<section data-design-param="appearance"><h1 data-design-param="headline">Example</h1></section>'),
            parameters: [definition, { ...appearance, defaultModeId: 'only-there' }],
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
        // The source's own mode isn't in the destination, so the copied field arrives without it.
        expect(saved.parameters).toEqual([{ ...definition, key }, { ...appearance, key: expect.any(String) }]);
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
            { op: 'set_styles', nodeId: 'card', styles: { color: 'red' } },
            { op: 'insert_layers', parentId: 'card', layerTree: { roots: ['badge'], nodes: { badge: { kind: 'text', text: 'New' } } } },
        ];
        const result = await f.invoke(ids.proposalsCreate, { target, operations, localId: 'proposal-summary', designName: 'Shown Design',
            ...(reply ? { parentMessageRef } : {}) });
        expect(result).toMatchObject({
            designName: 'Shown Design', changeCount: 2,
            [reply ? 'message' : 'firstMessage']: { content: { proposal: { target: { ref, baseRevision: { bodyVersion: revision.bodyVersion } } } } },
        });
    } finally { await f.dispose(); }
});

it.each([false, true])('does not attach the previous picture credit on a second Mix (linked=%s)', async linked => {
    const initial = { assetId: 'first-picture', mime: 'image/png', bytes: Uint8Array.of(1) };
    const local = { assetId: 'cover', mime: initial.mime, bytes: initial.bytes };
    const replacement = { assetId: 'replacement', mime: 'image/gif', bytes: Uint8Array.of(2) };
    const receiving = { ...replacement, assetId: local.assetId };
    const pictures = [initial, local, replacement];
    const f = await createDesignMixFixture({ pictures });
    try {
        f.rows.get('destination')!.assets = [local.assetId, replacement.assetId];
        const first = f.rows.get('first')!;
        first.assets = [initial.assetId];
        const tree = importDesignHtml('<img alt="Cover">');
        const nodeId = tree.roots[0]!;
        const subject = tree.nodes[nodeId]!;
        if (subject.kind !== 'element') throw new Error('Expected a picture');
        subject.assetId = initial.assetId;
        Object.assign(subject.attributes, linked ? {
            [DESIGN_UNSPLASH_PHOTO_ATTRIBUTE]: writeDesignUnsplashPhoto({
                imageUrl: 'https://images.unsplash.com/original',
                credit: { text: 'Ada', url: 'https://unsplash.com/@ada', providerUrl: 'https://unsplash.com/' },
            }, initial.assetId),
        } : writeDesignCopiedMediaAttribution({ credit: { text: 'Ada' }, rights: { label: 'CC BY 4.0' } }, initial.assetId));
        first.frames[frameId]!.layerTree = tree;
        const insert = (nodeId: string) => [{ nodeId, target: { kind: 'insert' as const, parentId: 'card', index: 0 } }];
        await f.invoke(ids.mixApply, { destination: pinned('destination'),
            variants: [{ ...pinned('first'), selections: insert(nodeId) }] });
        function picture(id: string) {
            const frame = f.rows.get(id)!.frames[frameId]!;
            const layer = Object.values(frame.layerTree.nodes).find(node => node.kind === 'element' && node.tag === 'img');
            if (layer?.kind !== 'element') throw new Error('Expected the copied picture');
            return layer;
        }
        const copied = picture('destination');
        expect(copied.assetId).toBe(local.assetId);
        expect(designMediaCreditParts(copied, readDesignUnsplashPhoto(copied)).map(part => part.text).join('')).toContain('Ada');

        const localWork = f.rows.get('destination')!;
        const localFrame = localWork.frames[frameId]!;
        const copiedId = Object.entries(localFrame.layerTree.nodes).find(([, node]) => node === copied)![0];
        await f.invoke(ids.edit, { ref: pinned('destination').ref, expectedRevision: f.revisions.get('destination')!,
            frameId, expectedFrameRevision: localFrame.frameRevision, mutationId: 'replace-picture',
            operations: [{ op: 'set_asset', nodeId: copiedId, assetId: replacement.assetId }] });
        const edited = picture('destination');
        expect(edited.assetId).toBe(replacement.assetId);
        expect(designMediaCreditParts(edited, readDesignUnsplashPhoto(edited))).toEqual([]);

        pictures[1] = receiving;
        f.rows.get('second')!.assets = [receiving.assetId];
        await f.invoke(ids.mixApply, { destination: pinned('second'), variants: [{ ...pinned('destination'),
            revision: f.revisions.get('destination')!, frameRevision: f.rows.get('destination')!.frames[frameId]!.frameRevision,
            selections: insert(copiedId),
        }] });
        const saved = picture('second');
        expect.soft(saved.assetId).toBe(receiving.assetId);
        expect.soft(readDesignUnsplashPhoto(saved)).toBeUndefined();
        expect(designMediaCreditParts(saved, readDesignUnsplashPhoto(saved))).toEqual([]);
    } finally { await f.dispose(); }
});
