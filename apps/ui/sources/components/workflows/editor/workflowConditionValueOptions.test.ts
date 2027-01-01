import { describe, expect, it, vi } from 'vitest';
import type { WorkflowCodeLeafV1, WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import { buildWorkflowResultFieldsContract } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { WorkflowValueReferenceSchema, type WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { createWorkflowActionTriggerEventDeclarationV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { formatWorkflowValueReference } from '../presentation/workflowValuePresentation';
import { workflowConditionWithValue } from '../presentation/workflowConditionRules';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { formatWorkflowValueOptionLabel, listWorkflowConditionValueOptions, resolveWorkflowConditionValueFacts } from './workflowConditionValueOptions';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const step = (id: string): WorkflowStep => ({ kind: 'step', id, name: id,
    document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' } });

describe('workflow prompt reference scope', () => {
    it('treats a saved current Goal revision as text and leaves it out of the picker', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'goal-revision', blocks: [step('consumer')] });
        const reference = WorkflowValueReferenceSchema.parse({ kind: 'session_context_field', field: 'goal.currentRevision' });
        expect(resolveWorkflowConditionValueFacts(draft, reference)).toEqual({ type: 'text' });
        expect(listWorkflowConditionValueOptions(draft, 'consumer').map(option => option.reference)).not.toContainEqual(reference);
    });

    it('offers the reading path for the Command that declared it', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'report-values', blocks: [
            { kind: 'action', id: 'command', actionId: 'machines.command.run', input: {} },
            { kind: 'action', id: 'measure', actionId: 'machines.command.run', input: {}, report: { kind: 'reading' } },
            step('use'),
        ] });
        const options = listWorkflowConditionValueOptions(draft, 'use').flatMap(({ reference }) =>
            reference.kind === 'result' && reference.path[0] === 'reading' ? [reference.producer.blockId] : []);
        expect(options).toEqual(['measure']);
    });

    it('switches numeric comparisons to text rules when selecting either workspace field', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'workspace-rule', blocks: [step('producer'), step('consumer')] });
        const options = listWorkflowConditionValueOptions(draft, 'consumer');
        for (const field of ['directory', 'checkoutRootPath'] as const) {
            const option = options.find(candidate => candidate.reference.kind === 'workspace' && candidate.reference.field === field);
            expect(option).toBeDefined();
            expect(workflowConditionWithValue({
                kind: 'compare', operator: 'gt', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 0 },
            }, option!.reference, option!.facts)).toEqual({
                kind: 'compare', operator: 'eq', left: option!.reference, right: { kind: 'literal', value: '' },
            });
        }
    });

    it('offers the answer and receipt as distinct references for an Agent with images', () => {
        const picture = { kind: 'result' as const, producer: { blockId: 'picture', scope: { kind: 'current' as const } }, path: [], optional: true as const };
        const draft = createWorkflowEditorDraft({ draftId: 'picture-answer', blocks: [
            step('picture'), { ...step('read'), imageInputs: [picture] }, step('consumer'),
        ] });
        const receipt = { kind: 'result', producer: { blockId: 'read', scope: { kind: 'current' } }, path: [] } satisfies WorkflowValueReference;
        const answer = { ...receipt, path: ['value'] };
        const options = listWorkflowConditionValueOptions(draft, 'consumer');
        expect(options.find(option => option.id === JSON.stringify(receipt))?.facts.type).toBe('unknown');
        expect(options.find(option => option.id === JSON.stringify(answer))?.facts.type).toBe('text');
    });

    it('keeps Boolean list results and numeric literals typed inside their nearest For each', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'item-values', blocks: [
            { ...step('read'), result: buildWorkflowResultFieldsContract([
                { name: 'flags', type: 'list', itemType: 'boolean', required: true },
            ]) },
            { kind: 'loop', id: 'flags', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
                items: { kind: 'result', producer: { blockId: 'read', scope: { kind: 'current' } }, path: ['flags'] } },
                body: [{ kind: 'loop', id: 'repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } }, body: [step('flag')] }] },
            { kind: 'loop', id: 'numbers', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
                items: { kind: 'literal', value: [2, 9] } }, body: [step('number')] },
            { kind: 'loop', id: 'mixed', repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
                items: { kind: 'literal', value: [2, true] } }, body: [step('unknown')] },
        ] });
        const reference = { kind: 'item', field: 'value' } as const;
        const chooseItem = (blockId: string) => {
            const option = listWorkflowConditionValueOptions(draft, blockId).find(candidate => candidate.id === JSON.stringify(reference));
            expect(option?.facts).toEqual(resolveWorkflowConditionValueFacts(draft, reference, undefined, { blockId }));
            return workflowConditionWithValue({
                kind: 'compare', operator: 'gt', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 8 },
            }, reference, option!.facts);
        };
        expect(chooseItem('flag')).toMatchObject({ operator: 'eq', right: { kind: 'literal', value: true } });
        expect(chooseItem('number')).toMatchObject({ operator: 'gt', right: { kind: 'literal', value: 8 } });
        expect(chooseItem('unknown')).toMatchObject({ operator: 'gt', right: { kind: 'literal', value: 8 } });
    });

    it('types an indexed or last item of a declared result list in Other path', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'indexed-items', blocks: [
            { ...step('read'), result: buildWorkflowResultFieldsContract([
                { name: 'flags', type: 'list', itemType: 'boolean', required: true },
                { name: 'scores', type: 'list', itemType: 'number', required: true },
            ]) },
            step('consumer'),
        ] });
        const producer = { blockId: 'read', scope: { kind: 'current' } } as const;
        for (const selector of [1, 'last']) {
            expect(resolveWorkflowConditionValueFacts(draft, { kind: 'result', producer, path: ['scores', selector] })).toEqual({ type: 'number' });
            expect(resolveWorkflowConditionValueFacts(draft, { kind: 'result', producer, path: ['flags', selector] })).toEqual({ type: 'boolean' });
        }
        expect(resolveWorkflowConditionValueFacts(draft, { kind: 'result', producer, path: ['scores', '*'] })).toEqual({ type: 'unknown' });
    });

    it('types the whole completed Repeat result as a list', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'repeat-values', name: 'Report', blocks: [
            { kind: 'loop', id: 'repeat', name: 'Repeat', repetition: { kind: 'count', count: { kind: 'literal', value: 2 } },
                body: [step('collect')] },
            step('report'),
        ] });
        const reference = { kind: 'result', producer: { blockId: 'repeat', scope: { kind: 'current' } }, path: [] } satisfies WorkflowValueReference;
        const option = listWorkflowConditionValueOptions(draft, 'report')
            .find(candidate => candidate.id === JSON.stringify(reference));
        expect(option?.facts).toEqual({ type: 'list' });
        expect(option?.typeLabel).toBe('workflows.page.inspector.resultFields.typeList');
        expect(resolveWorkflowConditionValueFacts(draft, reference)).toEqual({ type: 'list' });
    });

    it('types a whole result made of named fields, as every other value row is typed', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'named-whole', name: 'Fix', blocks: [
            { ...step('check'), result: buildWorkflowResultFieldsContract([{ name: 'fixed', type: 'boolean', required: true }]) },
            step('report'),
        ] });
        const reference = { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] } satisfies WorkflowValueReference;
        const option = listWorkflowConditionValueOptions(draft, 'report')
            .find(candidate => candidate.id === JSON.stringify(reference));
        expect(option?.typeLabel).toBe('workflows.page.inspector.resultFields.named');
    });

    it('offers the failed step cause within its nested handler and nowhere outside', () => {
        const draft = { ...createWorkflowEditorDraft({ draftId: 'failure-values', name: 'Respond', blocks: [
            { ...step('update'), onFailure: { then: 'continue', steps: [
                { kind: 'group', id: 'group', body: [step('explain')] },
            ] } },
            step('publish'),
        ] }), onRunFailure: [step('final-explanation')] };
        const failureOptions = (blockId: string) => listWorkflowConditionValueOptions(draft, blockId)
            .filter(option => option.reference.kind === 'step_failure').map(option => option.reference);
        expect(failureOptions('explain')).toEqual([
            { kind: 'step_failure', field: 'errorCode' }, { kind: 'step_failure', field: 'cause' },
        ]);
        expect(failureOptions('update')).toEqual([]);
        expect(failureOptions('publish')).toEqual([]);
        expect(failureOptions('final-explanation')).toEqual([]);
    });

    it('distinguishes the same field on two events by their declaration titles', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'distinct-events', blocks: [step('notify')] });
        const payloadSchema = { type: 'object', properties: { state: { type: 'string' } } } as const;
        const triggerEvents = [
            { event: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: 'event_3f14' }, title: 'Desk ticket was reopened', payloadSchema },
            { event: { pluginId: SEP3415_MCP_EVENTS_PLUGIN_ID_V1, localId: 'event_39a1' }, title: 'Desk ticket was assigned', payloadSchema },
        ];
        const options = listWorkflowConditionValueOptions(draft, 'notify', undefined, { triggerEvents })
            .filter(option => option.reference.kind === 'trigger_event');
        expect(options.map(option => option.category)).toEqual(triggerEvents.map(event => event.title));
        expect(options.map(option => formatWorkflowValueReference({ ...draft, triggerEvents }, option.reference)))
            .toEqual(triggerEvents.map(event => `${event.title} · State`));
    });

    it('offers only declared Event scalar leaves and keeps qualified Event identities distinct', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'event-values', name: 'Notify', blocks: [step('notify')] });
        const event = { pluginId: 'example.events', localId: 'run' };
        const otherEvent = { pluginId: 'other.events', localId: 'run' };
        const options = listWorkflowConditionValueOptions(draft, 'notify', undefined, {
            triggerEvents: [
                { event, payloadSchema: { type: 'object', properties: {
                    state: { type: 'string', enum: ['succeeded', 'failed'] },
                    attempt: { type: 'integer' },
                    source: { type: 'object', properties: { name: { type: 'string' } } },
                    labels: { type: 'array', items: { type: 'string' } },
                } } },
                { event, payloadSchema: { type: 'object', properties: { state: { type: 'string', enum: ['succeeded', 'failed'] } } } },
                { event: otherEvent, payloadSchema: { type: 'object', properties: { state: { type: 'boolean' } } } },
                { event: { pluginId: 'unavailable.events', localId: 'run' }, payloadSchema: null },
            ],
        });
        const eventOptions = options.filter(option => option.reference.kind === 'trigger_event');
        expect(eventOptions.map(option => option.reference)).toEqual([
            { kind: 'trigger_event', event, path: ['state'] },
            { kind: 'trigger_event', event, path: ['attempt'] },
            { kind: 'trigger_event', event, path: ['source', 'name'] },
            { kind: 'trigger_event', event: otherEvent, path: ['state'] },
        ]);
        expect(eventOptions.map(option => option.facts)).toEqual([
            { type: 'choice', choices: ['succeeded', 'failed'] },
            { type: 'number' }, { type: 'text' }, { type: 'boolean' },
        ]);
        expect(new Set(eventOptions.map(option => option.id)).size).toBe(4);
        expect(resolveWorkflowConditionValueFacts(draft, { kind: 'trigger_event', event, path: ['state'] }, { triggerEvents: [
            { event, payloadSchema: null },
            { event, payloadSchema: { type: 'object', properties: { state: { type: 'boolean' } } } },
        ] })).toEqual({ type: 'boolean' });
        expect(listWorkflowConditionValueOptions(draft, 'notify').some(option => option.reference.kind === 'trigger_event')).toBe(false);
    });

    it('offers safe declared Action evidence for both phases without exposing raw operands or results', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'action-values', name: 'Notify', blocks: [step('notify')] });
        const triggerEvents = (['before', 'after'] as const).map(createWorkflowActionTriggerEventDeclarationV1);
        const options = listWorkflowConditionValueOptions(draft, 'notify', undefined, { triggerEvents });
        const eventOptions = options.filter(option => option.reference.kind === 'trigger_event');
        const requestOptions = eventOptions.filter(option => option.reference.kind === 'trigger_event'
            && option.reference.path.length === 1 && option.reference.path[0] === 'requestId');
        expect(requestOptions.map(option => WorkflowValueReferenceSchema.parse(JSON.parse(JSON.stringify(option.reference)))))
            .toEqual([
                { kind: 'trigger_event', event: { kind: 'action', phase: 'before' }, path: ['requestId'] },
                { kind: 'trigger_event', event: { kind: 'action', phase: 'after' }, path: ['requestId'] },
            ]);
        expect(new Set(requestOptions.map(option => option.id)).size).toBe(2);
        expect(requestOptions.map(option => option.facts)).toEqual([{ type: 'text' }, { type: 'text' }]);
        expect(resolveWorkflowConditionValueFacts(draft, { kind: 'trigger_event',
            event: { kind: 'action', phase: 'after' }, path: ['status'] }, { triggerEvents }))
            .toEqual({ type: 'choice', choices: ['succeeded', 'failed'] });
        for (const path of ['input', 'output', 'errorMessage']) {
            expect(eventOptions.some(option => option.reference.kind === 'trigger_event'
                && option.reference.path[0] === path)).toBe(false);
        }
    });

    it('offers prior results and inputs while explaining later and sibling-lane results', () => {
        const draft = { ...createWorkflowEditorDraft({ draftId: 'scope', name: 'Release', blocks: [
            step('gather'), { kind: 'parallel' as const, id: 'lanes', failurePolicy: 'fail_stop' as const, branches: [
                { id: 'docs', blocks: [step('write'), step('publish')] },
                { id: 'tests', blocks: [step('test')] },
            ] }, step('ship'),
        ] }), inputs: [{ name: 'version', valueType: 'string' as const, required: true }] };
        const options = listWorkflowConditionValueOptions(draft, 'publish', undefined, { includeUnavailable: true });
        expect(options).toEqual(expect.arrayContaining([
            expect.objectContaining({ reference: { kind: 'result', producer: { blockId: 'gather', scope: { kind: 'outer', levels: 1 } }, path: [] } }),
            expect.objectContaining({ reference: { kind: 'result', producer: { blockId: 'write', scope: { kind: 'current' } }, path: [] } }),
            expect.objectContaining({ reference: { kind: 'input', name: 'version' } }),
            expect.objectContaining({ reference: expect.objectContaining({ producer: expect.objectContaining({ blockId: 'test' }) }), unavailableReason: 'another_lane' }),
            expect.objectContaining({ reference: expect.objectContaining({ producer: expect.objectContaining({ blockId: 'ship' }) }), unavailableReason: 'runs_later' }),
        ]));
        const ordinary = listWorkflowConditionValueOptions(draft, 'publish');
        expect(ordinary.some(option => option.unavailableReason !== undefined)).toBe(false);
        expect(options.some(option => option.reference.kind === 'result' && option.reference.producer.blockId === 'publish')).toBe(false);
    });

    // Insert (WF-REDESIGN-1116 g): one list everywhere, grouped Inputs, Step results, Workspace, then what is not available here.
    it('groups Insert’s one list as inputs, earlier results, workspace, then what is not available here', () => {
        const draft = { ...createWorkflowEditorDraft({ draftId: 'groups', name: 'Fix', blocks: [step('find'), step('check'), step('tell')] }),
            inputs: [{ name: 'branch', valueType: 'string' as const, required: true }] };
        const options = listWorkflowConditionValueOptions(draft, 'check', undefined, { includeUnavailable: true });
        const groups = options.map(option => option.group).filter((group, index, all) => all.indexOf(group) === index);
        expect(groups).toEqual(['workflows.inputs.title', 'workflows.input.stepResults', 'workflows.workspace.title', 'workflows.input.notAvailableHere']);
        expect(options.find(option => option.reference.kind === 'result' && option.reference.producer.blockId === 'find'
            && option.reference.path.length === 0)).toMatchObject({ group: 'workflows.input.stepResults' });
        expect(formatWorkflowValueOptionLabel(options.find(option => option.reference.kind === 'input')!)).toBe('Branch');
        expect(formatWorkflowValueOptionLabel(options.find(option => option.unavailableReason === 'runs_later')!)).toBe('tell');
    });

    // FIN-DESIGN-ACCEPT-5 J: a step's folders read as tokens ("Find · Folder"), never as a possessive.
    it('names each workspace source by its step and field, the way the reference token reads them', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'folders', name: 'Fix', blocks: [
            step('find'),
            { kind: 'wait', id: 'answer', document: { text: 'Reply', references: [], attachments: [] }, result: { kind: 'text' } },
            step('check'),
        ] });
        const options = listWorkflowConditionValueOptions(draft, 'check');
        expect(options).toContainEqual(expect.objectContaining({
            reference: { kind: 'result', producer: { blockId: 'answer', scope: { kind: 'current' } }, path: [] },
        }));
        const workspace = options.filter(option => option.reference.kind === 'workspace');
        expect(workspace.map(option => formatWorkflowValueOptionLabel(option))).toEqual([
            'find · workflows.input.workspaceFolder',
            'find · workflows.workspace.projectCheckout',
        ]);
    });

    it('offers the stored decision value and reason to the following branch', () => {
        const classifier: WorkflowStep = {
            ...step('classify'),
            decisionMode: { kind: 'choice', choices: ['summarize', 'ignore'] },
            result: buildWorkflowResultFieldsContract([{ name: 'note', type: 'text', required: true }]),
        };
        const draft = createWorkflowEditorDraft({
            draftId: 'route-arrival', name: 'Route arrival', blocks: [classifier, step('notify')],
        });
        const options = listWorkflowConditionValueOptions(draft, 'notify').filter(option =>
            option.reference.kind === 'result' && option.reference.producer.blockId === 'classify');
        const producer = { blockId: 'classify', scope: { kind: 'current' } } as const;
        expect(options).toEqual(expect.arrayContaining([
            expect.objectContaining({ reference: { kind: 'result', producer, path: ['value'] }, facts: { type: 'choice', choices: ['summarize', 'ignore'] } }),
            expect.objectContaining({ reference: { kind: 'result', producer, path: ['reason'] }, facts: { type: 'text' } }),
        ]));
        expect(options.some(option => option.reference.kind === 'result' && option.reference.path[0] === 'note')).toBe(false);
        expect(resolveWorkflowConditionValueFacts(draft, { kind: 'result', producer, path: ['value'] })).toEqual({
            type: 'choice', choices: ['summarize', 'ignore'],
        });
    });

    it('uses the declared Decision operands under two nested Groups', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'nested-decision', blocks: [
            { kind: 'group', id: 'outer', body: [{ kind: 'group', id: 'inner', body: [{
                ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] },
            }] }] }, step('next'),
        ] });
        const producer = { blockId: 'outer', scope: { kind: 'current' } } as const;
        expect(resolveWorkflowConditionValueFacts(draft, { kind: 'result', producer, path: ['inner', 'judge'] }))
          .toEqual({ type: 'choice', choices: ['continue', 'stop'] });
    });

    it('uses the declared Decision operands from a named Parallel branch', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'branch-decision', blocks: [
            { kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop', branches: [{ id: 'review', blocks: [{
                ...step('judge'), result: { kind: 'decision', decisions: ['continue', 'stop'] },
            }] }] }, step('next'),
        ] });
        const producer = { blockId: 'review', scope: { kind: 'current' } } as const;
        expect(resolveWorkflowConditionValueFacts(draft, { kind: 'result', producer, path: ['judge'] }))
          .toEqual({ type: 'choice', choices: ['continue', 'stop'] });
    });

    it('offers the Code decision field as a choice and the whole object as a separate result', () => {
        const choices = ['continue', 'stop'];
        const code: WorkflowCodeLeafV1 = { kind: 'code', id: 'check', code: 'return { decision: "continue" };',
            input: [], output: { kind: 'decision', decisions: choices } };
        const draft = createWorkflowEditorDraft({ draftId: 'decision-route', blocks: [code, step('next')] });
        const producer = { blockId: code.id, scope: { kind: 'current' } } as const;
        const field = { kind: 'result', producer, path: ['decision'] } as const;
        const whole = { kind: 'result', producer, path: [] } as const;
        const options = listWorkflowConditionValueOptions(draft, 'next');
        expect(options).toContainEqual(expect.objectContaining({ reference: field, facts: { type: 'choice', choices } }));
        expect(resolveWorkflowConditionValueFacts(draft, { ...field, path: [...field.path] })).toEqual({ type: 'choice', choices });
        expect(resolveWorkflowConditionValueFacts(draft, { ...whole, path: [] })).toEqual({ type: 'unknown' });
    });

    it('leaves a Code result that declares nothing untyped, as Code can return anything', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'untyped-code', blocks: [
            { kind: 'code', id: 'check', input: [], code: 'return { count: 1 };' }, step('next')] });
        const whole = listWorkflowConditionValueOptions(draft, 'next').filter(option => option.reference.kind === 'result');
        expect(whole.map(option => option.typeLabel)).toEqual([null, null]);
        expect(whole.some(option => option.opensPath === true)).toBe(true);
    });

    it('exposes declared JSON output fields from upstream code blocks in value options and facts', () => {
        const codeBlock: WorkflowCodeLeafV1 = {
            kind: 'code',
            id: 'check',
            name: 'Check',
            code: 'return { outcome: "no_work", fingerprint: "abc" };',
            input: [],
            output: buildWorkflowResultFieldsContract([
                { name: 'outcome', type: 'choice', choices: ['no_work', 'continue'], required: true },
                { name: 'fingerprint', type: 'text', required: false },
            ]),
        };
        const draft = createWorkflowEditorDraft({
            draftId: 'code-output',
            name: 'Check First',
            blocks: [codeBlock, step('act')],
        });
        const options = listWorkflowConditionValueOptions(draft, 'act');
        const outcomeOption = options.find((o) =>
            o.reference.kind === 'result'
            && o.reference.producer.blockId === 'check'
            && o.reference.path.length === 1
            && o.reference.path[0] === 'outcome',
        );
        const fingerprintOption = options.find((o) =>
            o.reference.kind === 'result'
            && o.reference.producer.blockId === 'check'
            && o.reference.path.length === 1
            && o.reference.path[0] === 'fingerprint',
        );
        expect(outcomeOption?.facts).toEqual({ type: 'choice', choices: ['no_work', 'continue'] });
        expect(fingerprintOption?.facts).toEqual({ type: 'text' });
        expect(resolveWorkflowConditionValueFacts(draft, {
            kind: 'result',
            producer: { blockId: 'check', scope: { kind: 'current' } },
            path: ['outcome'],
        })).toEqual({ type: 'choice', choices: ['no_work', 'continue'] });
    });
});


describe('Workflow observation reference scope', () => {
    it('offers scalar observations and explicit paths without direct list or whole JSON selections', () => {
        const draft = { ...createWorkflowEditorDraft({ draftId: 'typed-observation', blocks: [
            { kind: 'code', id: 'check', input: [], code: 'return {};', output: buildWorkflowResultFieldsContract([
                { name: 'revision', type: 'text', required: true },
                { name: 'state', type: 'choice', choices: ['open', 'closed'], required: true },
                { name: 'count', type: 'number', required: true },
                { name: 'ready', type: 'boolean', required: true },
                { name: 'labels', type: 'list', itemType: 'text', required: true },
            ]) },
            { kind: 'code', id: 'untyped', input: [], code: 'return {};', output: { kind: 'json', schema: {} } },
            step('text-result'),
        ] }), inputs: [
            { name: 'revision', valueType: 'string' as const, required: true },
            { name: 'attempt', valueType: 'number' as const, required: true },
            { name: 'enabled', valueType: 'boolean' as const, required: true },
            { name: 'payload', valueType: 'json' as const, required: true },
        ] };
        const event = { pluginId: 'example.events', localId: 'changed' };
        const options = listWorkflowConditionValueOptions(draft, { kind: 'workflow_observation' }, undefined, {
            triggerEvents: [{ event, payloadSchema: { type: 'object', properties: {
                revision: { type: 'string' }, attempt: { type: 'integer' }, ready: { type: 'boolean' },
            } } }],
        });
        const direct = options.filter(option => option.opensPath !== true).map(option => option.reference);
        expect(direct).toEqual([
            { kind: 'input', name: 'revision' },
            { kind: 'input', name: 'attempt' },
            { kind: 'input', name: 'enabled' },
            { kind: 'trigger_event', event, path: ['revision'] },
            { kind: 'trigger_event', event, path: ['attempt'] },
            { kind: 'trigger_event', event, path: ['ready'] },
            { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['revision'] },
            { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['state'] },
            { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['count'] },
            { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['ready'] },
            { kind: 'result', producer: { blockId: 'text-result', scope: { kind: 'current' } }, path: [] },
        ]);
        expect(options.filter(option => option.opensPath === true).map(option => option.reference)).toEqual([
            { kind: 'input', name: 'payload' },
            { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
            { kind: 'result', producer: { blockId: 'untyped', scope: { kind: 'current' } }, path: [] },
        ]);
        // Ordinary condition operands still include all supported scalar/list kinds.
        const ordinary = listWorkflowConditionValueOptions(draft, 'text-result');
        expect(ordinary.some(option => option.facts.type === 'number')).toBe(true);
        expect(ordinary.some(option => option.facts.type === 'boolean')).toBe(true);
        expect(ordinary.some(option => option.facts.type === 'list')).toBe(true);
    });

    it('offers root results and declared inputs without nested or iteration-scoped producers', () => {
        const draft = { ...createWorkflowEditorDraft({ draftId: 'observation', blocks: [
            { kind: 'code', id: 'check', input: [], code: 'return { fingerprint: "head" };', output: { kind: 'json', schema: {
                type: 'object', properties: { fingerprint: { type: 'string' } },
            } } },
            { kind: 'group', id: 'group', body: [step('nested')] },
            { kind: 'parallel', id: 'parallel', failurePolicy: 'fail_stop', branches: [
                { id: 'branch', blocks: [step('branch-step')] },
            ] },
        ] }), inputs: [{ name: 'revision', valueType: 'string' as const, required: true }] };
        const options = listWorkflowConditionValueOptions(draft, { kind: 'workflow_observation' });
        expect(options.map(option => option.reference)).toContainEqual({ kind: 'result',
            producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['fingerprint'] });
        expect(options.map(option => option.reference)).toContainEqual({ kind: 'input', name: 'revision' });
        expect(options.filter(option => option.reference.kind === 'result')
            .some(option => option.reference.kind === 'result' && option.reference.producer.blockId === 'nested')).toBe(false);
        expect(options.filter(option => option.reference.kind === 'result')
            .some(option => option.reference.kind === 'result' && ['branch', 'branch-step'].includes(option.reference.producer.blockId))).toBe(false);
        expect(options.some(option => ['item', 'iteration', 'step_failure', 'workspace'].includes(option.reference.kind))).toBe(false);
    });
});
