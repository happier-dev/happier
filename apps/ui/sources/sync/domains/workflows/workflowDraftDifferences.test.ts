import { describe, expect, it } from 'vitest';
import { MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import type { WorkflowActionFieldBindingV1, WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { t } from '@/text';

import { listWorkflowDraftDifferences } from './workflowDraftDifferences';
import { createWorkflowEditorDraft } from './workflowEditorDraft';

const review: WorkflowBlock = {
    kind: 'step',
    id: 'review',
    name: 'Review',
    document: { text: 'Review the changes', references: [], attachments: [] },
    input: [],
    result: { kind: 'text' },
};

function publish(label: string): WorkflowBlock {
    return {
        kind: 'action',
        id: 'publish',
        name: 'Publish',
        actionId: 'notifications.notify_me',
        input: { entries: { kind: 'literal', value: [{ id: 'same-id', kind: 'record', label }] } },
    };
}

const initialPublish = publish('Initial');
const local = createWorkflowEditorDraft({ draftId: 'local', name: 'Release notes', blocks: [review, initialPublish] });

describe('listWorkflowDraftDifferences', () => {
    it('shows added and removed descriptions only when document details are compared', () => {
        expect(listWorkflowDraftDifferences(local, local, { local: undefined, current: 'Notes' }).description)
            .toEqual({ local: '', current: 'Notes' });
        expect(listWorkflowDraftDifferences(local, local, { local: 'Notes', current: undefined }).description)
            .toEqual({ local: 'Notes', current: '' });
        expect(listWorkflowDraftDifferences(local, local).description).toBeUndefined();
    });

    it('shows an authored result field reorder only on the affected step', () => {
        const issues = { type: 'string' } as const;
        const commits = { type: 'number' } as const;
        const draft = (properties: Record<string, typeof issues | typeof commits>) => createWorkflowEditorDraft({
            draftId: 'draft', blocks: [{ kind: 'group', id: 'group', body: [{
                ...review, result: { kind: 'json', schema: { type: 'object', properties } },
            }] }],
        });
        const before = draft({ issues, commits });
        const after = draft({ commits, issues });
        expect(listWorkflowDraftDifferences(after, before).blocks).toMatchObject([{ blockId: 'review', kind: 'changed' }]);
        expect(listWorkflowDraftDifferences(before, before).blocks).toEqual([]);
    });

    it('shows prompt text and workflow-reference changes as before and after values', () => {
        const current = { ...local, blocks: [{ ...review,
            document: { ...review.document, text: 'Check the release', references: [] } }, initialPublish] };
        expect(listWorkflowDraftDifferences(local, current).blocks).toContainEqual({
            blockId: 'review', label: 'Review', kind: 'changed',
            fields: [{ target: { kind: 'prompt' }, local: 'Review the changes', current: 'Check the release' }],
        });
        const child = { kind: 'workflow' as const, id: 'child', name: 'Release checklist', workflowRef: 'builtin:review', input: {} };
        expect(listWorkflowDraftDifferences({ ...local, blocks: [child] },
            { ...local, blocks: [{ ...child, workflowRef: 'builtin:release' }] }).blocks).toContainEqual({
            blockId: 'child', label: 'Release checklist', kind: 'changed',
            fields: [{ target: { kind: 'reference' }, local: 'builtin:review', current: 'builtin:release' }],
        });
    });

    it('shows changed reference destinations even when their inline token stays the same, and preserves recipes with duplicate names', () => {
        const document = { ...review.document, references: [{ kind: MENTION_KIND_V1.artifact, token: '@source', ref: 'artifact:before' }] };
        const left = { ...local, blocks: [{ ...review, document }] };
        const right = { ...local, blocks: [{ ...review, document: { ...document, references: [{ kind: MENTION_KIND_V1.artifact, token: '@source', ref: 'artifact:after' }] } }] };
        expect(listWorkflowDraftDifferences(left, right).blocks[0]?.fields).toEqual([{ target: { kind: 'references' },
            local: '@source · artifact:before', current: '@source · artifact:after' }]);
        const recipe = (scheduledAt: number) => ({ name: 'Daily review',
            triggers: [{ kind: 'schedule' as const, schedule: { kind: 'once' as const, scheduledAt } }] });
        expect(listWorkflowDraftDifferences(local, local, undefined, { members: [], automations: {
            local: [recipe(1800000000000), recipe(1800100000000)], current: [recipe(1800100000000)],
        } }).automations).toEqual([{ name: 'Daily review', kind: 'onlyLocal', local: recipe(1800000000000) }]);
    });

    it('names a called workflow by the title its Store copy already carries, on each side, in members too', () => {
        const ids = { review: '11111111-1111-4111-8111-000000000001', ship: '11111111-1111-4111-8111-000000000002' };
        const call = (id: string, workflowRef: string, name?: string): WorkflowBlock => ({ kind: 'workflow', id, workflowRef, input: {},
            ...(name === undefined ? {} : { name }) });
        const definition = (blocks: WorkflowBlock[]) => ({ version: 1 as const, defaults: {}, inputs: [], blocks });
        const mine = { ...local, blocks: [call('first', ids.review), call('named', ids.review, 'My own name')] };
        const newer = { ...local, blocks: [call('named', ids.review, 'My own name'), call('last', ids.ship), call('unknown', '11111111-1111-4111-8111-000000000009')] };
        const differences = listWorkflowDraftDifferences(mine, newer, undefined, { automations: { local: [], current: [] }, members: [
            { key: '21111111-1111-4111-8111-000000000001', definitionId: ids.review,
                local: { title: 'My review', definition: definition([review]), automations: [] },
                current: { title: 'Review', definition: definition([review, call('inner', ids.ship)]), automations: [] } },
            { key: '21111111-1111-4111-8111-000000000002', definitionId: ids.ship,
                current: { title: 'Ship it', definition: definition([review]), automations: [] } },
        ] });
        expect(differences.blocks.map(({ blockId, label, kind }) => [blockId, label, kind])).toEqual([
            ['first', 'My review', 'onlyLocal'], ['last', 'Ship it', 'onlyCurrent'],
            ['unknown', t('workflows.page.blocks.menuRun'), 'onlyCurrent'],
        ]);
        expect(differences.members?.[0]?.differences?.blocks).toEqual([{ blockId: 'inner', label: 'Ship it', kind: 'onlyCurrent' }]);
    });

    it('shows steps whose relative order changed', () => {
        const current = { ...local, blocks: [initialPublish, review] };

        expect(listWorkflowDraftDifferences(local, current).blocks).toEqual([
            { blockId: 'review', label: 'Review', kind: 'changed' },
        ]);
    });

    it('marks only the moved step when one of six moves to the end', () => {
        const blocks = Array.from({ length: 6 }, (_, index) => ({ ...review, id: `step-${index}`, name: `Step ${index}` }));
        const draft = { ...local, blocks };
        const current = { ...draft, blocks: [...blocks.slice(1), blocks[0]!] };
        expect(listWorkflowDraftDifferences(draft, current).blocks).toEqual([
            { blockId: 'step-0', label: 'Step 0', kind: 'changed' },
        ]);
    });

    it('reports an evaluator edit only on the evaluator, without changing its Loop', () => {
        const evaluator = { ...review, id: 'check' };
        const loop: WorkflowBlock = { kind: 'loop', id: 'repeat', body: [],
            repetition: { kind: 'evaluate', maxIterations: 3, history: 'latest', evaluator } };
        if (loop.kind !== 'loop' || loop.repetition.kind !== 'evaluate') throw new Error('Expected evaluator Loop');
        const changed = { ...evaluator, document: { ...evaluator.document, text: 'Updated evaluator' } };
        const draft = { ...local, blocks: [loop] };
        const current = { ...draft, blocks: [{ ...loop, repetition: { ...loop.repetition, evaluator: changed } }] };
        expect(listWorkflowDraftDifferences(draft, current).blocks).toEqual([
            { blockId: 'check', label: 'Review', kind: 'changed', fields: [{ target: { kind: 'prompt' },
                local: 'Review the changes', current: 'Updated evaluator' }] },
        ]);
    });

    it('shows changes to a structured Action value with the same id and kind', () => {
        const current = { ...local, blocks: [review, publish('Updated')] };

        expect(listWorkflowDraftDifferences(local, current).blocks).toEqual([
            { blockId: 'publish', label: 'Publish', kind: 'changed', fields: [{
                target: { kind: 'actionParameter', input: 'entries' },
                local: { kind: 'literal', value: [{ id: 'same-id', kind: 'record', label: 'Initial' }] },
                current: { kind: 'literal', value: [{ id: 'same-id', kind: 'record', label: 'Updated' }] },
            }] },
        ]);
    });

    it('identifies changed, added and removed Action inputs, including the values used in unchanged text', () => {
        const fixed = (value: string): WorkflowActionFieldBindingV1 => ({ kind: 'literal', value });
        const input = (name: string) => ({ kind: 'input' as const, name, path: [] });
        const message = (name: string): WorkflowActionFieldBindingV1 => ({
            kind: 'text', document: { text: 'Send the selected release', references: [] }, input: [input(name)],
        });
        const before: Record<string, WorkflowActionFieldBindingV1> = {
            release: input('previous-release'),
            channels: { kind: 'list', items: [input('previous-channel')] },
            options: { kind: 'object', fields: { target: input('previous-target') } },
            removed: fixed('retired'),
            message: message('previous-release'),
            same: fixed('same'),
        };
        const after: Record<string, WorkflowActionFieldBindingV1> = {
            release: fixed('next'),
            channels: { kind: 'list', items: [input('next-channel')] },
            options: { kind: 'object', fields: { target: input('next-target') } },
            added: input('next-work'),
            message: message('next-release'),
            same: fixed('same'),
        };
        const action = { kind: 'action' as const, id: 'notify', actionId: 'notifications.notify_me' };
        const left = { ...local, blocks: [{ ...action, input: before }] };
        const right = { ...local, blocks: [{ ...action, input: after }] };
        expect(listWorkflowDraftDifferences(left, right).blocks[0]?.fields).toEqual(
            ['release', 'channels', 'options', 'removed', 'message', 'added'].map(name => ({
                target: { kind: 'actionParameter', input: name }, local: before[name], current: after[name],
            })),
        );
    });

    it('identifies the step moved between Groups without marking an unmoved sibling', () => {
        const prepare: WorkflowBlock = { kind: 'group', id: 'prepare', body: [review, initialPublish] };
        const release: WorkflowBlock = { kind: 'group', id: 'release', body: [] };
        const draft = { ...local, blocks: [prepare, release] };
        const current = {
            ...draft,
            blocks: [{ ...prepare, body: [initialPublish] }, { ...release, body: [review] }],
        };

        expect(listWorkflowDraftDifferences(draft, current).blocks).toEqual([
            { blockId: 'review', label: 'Review', kind: 'changed' },
        ]);
    });

    it('identifies reordered steps within a Group', () => {
        const prepare: WorkflowBlock = { kind: 'group', id: 'prepare', body: [review, initialPublish] };
        const draft = { ...local, blocks: [prepare] };
        const current = { ...draft, blocks: [{ ...prepare, body: [initialPublish, review] }] };

        expect(listWorkflowDraftDifferences(draft, current).blocks).toEqual([
            { blockId: 'review', label: 'Review', kind: 'changed' },
        ]);
    });

    it('keeps existing steps unchanged when a new step is inserted between them', () => {
        const approve = { ...review, id: 'approve', name: 'Approve' };
        const current = { ...local, blocks: [review, approve, initialPublish] };

        expect(listWorkflowDraftDifferences(local, current).blocks).toEqual([
            { blockId: 'approve', label: 'Approve', kind: 'onlyCurrent' },
        ]);
    });
});
