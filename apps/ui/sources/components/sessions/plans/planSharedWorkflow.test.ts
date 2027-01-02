import { describe, expect, it } from 'vitest';
import { SessionPlanOfferInputV1Schema, SessionPlanOfferV1Schema } from '@happier-dev/protocol/messages/structured/sessionPlanOfferV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { setWorkflowBlockName } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';

import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { editPlanSharedWorkflow, planSharedWorkflowInputs, projectPlanSharedWorkflow } from './planSharedWorkflow';

const pieces = Array.from({ length: 8 }, (_, index) => ({ id: `piece-${index + 1}`, title: `Piece ${index + 1}` }));
const pluginBlock = {
    kind: 'action', id: 'check-plugin', actionId: 'example.check',
    input: { config: { kind: 'literal', value: { checks: { strict: true, exclude: ['fixtures'] } } } },
} as const;

const definition: WorkflowDefinitionV1 = {
    version: 1, inputs: [{ name: 'pieces', valueType: 'json', required: false, default: pieces }], defaults: {},
    blocks: [{
        kind: 'loop', id: 'pieces',
        repetition: { kind: 'items', items: { kind: 'input', name: 'pieces' }, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [
            { kind: 'step', id: 'repair', name: 'Repair', document: { text: 'Repair the piece', references: [], attachments: [] }, input: [], result: { kind: 'text' } },
            { kind: 'group', id: 'verify', name: 'Test', body: [pluginBlock] },
            { kind: 'step', id: 'second-look', name: 'Second look', document: { text: 'Check the repair again', references: [], attachments: [] },
                input: [], result: { kind: 'text' },
                onlyWhen: { kind: 'any', conditions: ['piece-2', 'piece-7'].map(value => ({
                    kind: 'compare', operator: 'eq', left: { kind: 'item', field: 'value', path: ['id'] }, right: { kind: 'literal', value },
                })) },
            },
        ],
    }],
};

describe('plan shared Workflow', () => {
    it('projects two named pieces and edits the same definition used by the Workflow editor and run input', () => {
        const input = SessionPlanOfferInputV1Schema.parse({ mode: 'wait', plan: {
            summary: 'Repair all eight pieces', sections: [], tasks: pieces, sharedWorkflow: definition,
        } });
        const offer = SessionPlanOfferV1Schema.parse({ ...input, offerId: 'offer', status: 'waiting', held: true });
        const source = offer.plan.sharedWorkflow!;
        const rows = projectPlanSharedWorkflow(source).rows;
        expect(rows.map(({ name }) => name)).toEqual(['Repair', 'Test', 'Second look']);
        expect(rows[2]?.when).toEqual({ kind: 'pieces', pieces: [pieces[1], pieces[6]] });

        const renamed = editPlanSharedWorkflow(source, { kind: 'rename', blockId: 'repair', name: 'Repair carefully' });
        const moved = editPlanSharedWorkflow(renamed, { kind: 'move', blockId: 'second-look', direction: 'up' });
        const authored = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft', name: 'Repair all eight pieces', definition: moved });
        const returned = buildWorkflowDefinitionCandidate(setWorkflowBlockName(authored, 'verify', 'Test with fixtures'));

        expect(projectPlanSharedWorkflow(returned).rows.map(({ name }) => name)).toEqual(['Repair carefully', 'Second look', 'Test with fixtures']);
        expect(returned.blocks[0]).toMatchObject({ body: [
            { id: 'repair' }, { id: 'second-look', onlyWhen: {
                kind: 'any', conditions: expect.arrayContaining([
                    expect.objectContaining({ right: { kind: 'literal', value: 'piece-2' } }),
                    expect.objectContaining({ right: { kind: 'literal', value: 'piece-7' } }),
                ]),
            } }, { id: 'verify', body: [pluginBlock] },
        ] });
        expect(planSharedWorkflowInputs(returned, [{ planTaskId: 'piece-2', taskId: 'saved-2' }])).toEqual({
            pieces: pieces.map(piece => piece.id === 'piece-2' ? { ...piece, task: { taskId: 'saved-2' } } : piece),
        });
    });

    it('keeps an advanced guard in its original form when a card edit changes another field', () => {
        const first = definition.blocks[0];
        if (first?.kind !== 'loop') throw new Error('Missing fixture loop');
        const step = first.body[0];
        if (step?.kind !== 'step') throw new Error('Missing fixture step');
        const onlyWhen = { kind: 'exists', value: { kind: 'literal', value: true } } as const;
        const guarded = { ...definition, blocks: [{ ...first, body: [{ ...step, onlyWhen }, ...first.body.slice(1)] }] };
        expect(projectPlanSharedWorkflow(guarded).rows[0]?.when).toEqual({ kind: 'editor' });
        const edited = editPlanSharedWorkflow(guarded, { kind: 'rename', blockId: 'repair', name: 'Fix' });
        expect(edited.blocks[0]).toMatchObject({ body: [{ name: 'Fix', onlyWhen }, ...first.body.slice(1)] });
    });
});

it('projects root blocks once, in order on either side of the pieces loop', () => {
    const step = { kind: 'step', id: 'read', name: 'Read the brief', document: { text: 'Read', references: [], attachments: [] },
        input: [], result: { kind: 'text' } } as const;
    const after = { kind: 'group', id: 'publish', name: 'Publish', body: [pluginBlock] } as const;
    const result = projectPlanSharedWorkflow({ ...definition, blocks: [
        { ...step, document: { text: 'Read', references: [], attachments: [] }, input: [] },
        ...definition.blocks, { ...after, body: [pluginBlock] },
    ] });
    expect(result).toMatchObject({
        before: [{ id: 'read', name: 'Read the brief', who: expect.any(Object), when: { kind: 'once' } }],
        after: [{ id: 'publish', name: 'Publish', who: null, when: { kind: 'once' } }],
        rows: [{ id: 'repair' }, { id: 'verify' }, { id: 'second-look' }],
    });
});
