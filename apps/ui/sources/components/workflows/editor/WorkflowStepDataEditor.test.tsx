import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactTestInstance } from 'react-test-renderer';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import type { WorkflowStep } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowCondition, WorkflowReferenceScope, WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { setWorkflowInputs } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
// Load the real owner during collection, not against the first interaction's timeout.
import { formatWorkflowValueReference } from '../presentation/workflowValuePresentation';
import { WorkflowBindingRow, WorkflowStepDataEditor, WorkflowValueReferenceEditor } from './WorkflowStepDataEditor';
import { formatWorkflowConditionSentence } from '../presentation/workflowConditionPresentation';
import { WorkflowConditionEditor } from './WorkflowConditionEditor';
import { formatWorkflowLoopSentence } from '../presentation/workflowContainerSentences';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';

/**
 * Where a binding's value comes from, which workflow input it reads and which step produces it
 * are each one labelled field select (07 §3 control table): a reader hears the set by its name
 * and its current value, and every valid choice is offered with the current one selected.
 */

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { workflowFieldTranslations } = await import('@/text/translations/workflowFieldTranslations');
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) => {
            const field = Object.entries(workflowFieldTranslations.en).find(([name]) => key === `workflows.page.fields.${name}`);
            return field?.[1] ?? (params ? `${key}:${JSON.stringify(params)}` : key);
        },
    });
});

afterEach(async () => {
    await standardCleanup();
});

function stepBlock(id: string, input: WorkflowStep['input']): WorkflowStep {
    return {
        kind: 'step',
        id,
        document: { text: '', references: [], attachments: [] },
        input,
        result: { kind: 'text' },
    };
}

async function renderEditor(draft: unknown, step: WorkflowStep) {
    return renderScreen(
        <WorkflowStepDataEditor
            draft={draft as Parameters<typeof WorkflowStepDataEditor>['0']['draft']}
            step={step}
            onChangeInput={() => {}}
            testIDPrefix="editor"
        />,
    );
}

type FieldSelect = Readonly<{
    props: Readonly<{ items: ReadonlyArray<Readonly<{ id: string; title: string }>>; selectedId: string | null; onSelect: (id: string) => void }>;
}>;

function fieldSelect(root: ReactTestInstance, testID: string): FieldSelect {
    const match = root.findAll((node) => node.props?.testID === testID && typeof node.props?.onSelect === 'function')[0];
    if (match === undefined) throw new Error(`No field select ${testID}`);
    return match as unknown as FieldSelect;
}

function chooseValue(root: ReactTestInstance, testID: string, title: string | ((title: string) => boolean)): void {
    const select = fieldSelect(root, testID);
    const item = select.props.items.find((candidate) => typeof title === 'string' ? candidate.title === title : title(candidate.title));
    if (item === undefined) throw new Error(`No value "${title}" in ${select.props.items.map((candidate) => candidate.title).join(', ')}`);
    select.props.onSelect(item.id);
}

function selectTrigger(root: ReactTestInstance, testID: string): ReactTestInstance {
    const match = root.findAll((node) => typeof node.type === 'string' && node.props?.testID === `${testID}-trigger`)[0];
    if (match === undefined) throw new Error(`No trigger for ${testID}`);
    return match;
}

describe('WorkflowStepDataEditor field selects', () => {
    it('preserves fractional literal text between keystrokes and restores the authored value on reopen', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'fraction' });
        let value: Extract<WorkflowValueReference, { kind: 'literal' }>['value'] = '';
        const renderField = (key: string) => <WorkflowValueReferenceEditor
            key={key} reference={{ kind: 'literal', value }} index={0} draft={draft} stepId={draft.blocks[0]!.id}
            onChange={next => { if (next.kind === 'literal') value = next.value; }}
            literalOnly testIDPrefix="fraction" />;
        const screen = await renderScreen(renderField('first'));
        const id = 'fraction-input-0-literal';
        const field = () => screen.findByTestId(id)!;
        await act(async () => field().props.onFocus());
        for (const char of '0.05') {
            await act(async () => screen.changeTextByTestId(id, field().props.value + char));
            await screen.update(renderField('first'));
        }
        expect(value).toBe(0.05);
        await act(async () => field().props.onBlur());
        await screen.update(renderField('reopened'));
        expect(field().props.value).toBe('0.05');
        await act(async () => field().props.onFocus());
        await act(async () => screen.changeTextByTestId(id, '0.05'));
        await screen.update(renderField('reopened'));
        expect(value).toBe(0.05);
        await act(async () => screen.changeTextByTestId(id, 'ready'));
        await screen.update(renderField('reopened'));
        expect(value).toBe('ready');
        value = 2;
        await screen.update(renderField('reopened'));
        expect(field().props.value).toBe('2');
    });

    it('names the originating Session in Action value references', () => {
        expect(formatWorkflowValueReference(createWorkflowEditorDraft({ draftId: 'origin-reference' }), { kind: 'origin_session_id' }))
            .toBe('workflows.page.inspector.originSession');
    });
    it('shows and edits an input field path without losing it when selecting another input', async () => {
        const draft = setWorkflowInputs(createWorkflowEditorDraft({ draftId: 'input-path' }), [
            { name: 'reviewSession', valueType: 'json', required: true },
            { name: 'otherSession', valueType: 'json', required: true },
        ]);
        let current: WorkflowValueReference = { kind: 'input', name: 'reviewSession', path: ['sessionId'] };
        function Editor() {
            const [reference, setReference] = React.useState(current);
            current = reference;
            return <WorkflowValueReferenceEditor reference={reference} index={0} draft={draft} stepId={draft.blocks[0]!.id}
                onChange={setReference} testIDPrefix="input-path" />;
        }
        expect(formatWorkflowValueReference(draft, current)).not.toBe(
            formatWorkflowValueReference(draft, { kind: 'input', name: 'reviewSession' }));
        const screen = await renderScreen(<Editor />);
        expect(screen.findByTestId('input-path-input-0-path')?.props.value).toBe('sessionId');
        await act(async () => { screen.changeTextByTestId('input-path-input-0-path', 'targets.0.sessionId'); });
        expect(current).toEqual({ kind: 'input', name: 'reviewSession', path: ['targets', 0, 'sessionId'] });
        await act(async () => { chooseValue(screen.root, 'input-path-input-0-value', 'Other session'); });
        expect(current).toEqual({ kind: 'input', name: 'otherSession', path: ['targets', 0, 'sessionId'] });
    });
    it('preserves a named result operand when changing between existence, comparison and negation', async () => {
        const reference: WorkflowValueReference = { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['fixed'] };
        const producer = stepBlock('check', []);
        const draft = createWorkflowEditorDraft({ draftId: 'conditions', blocks: [producer] });
        let current: WorkflowCondition | undefined;
        function Editor() {
            const [condition, setCondition] = React.useState<WorkflowCondition | undefined>({ kind: 'exists', value: reference });
            current = condition;
            return <WorkflowConditionEditor label="If" condition={condition} draft={draft} consumerBlockId="if"
                onChange={setCondition} testIDPrefix="condition" required />;
        }
        const screen = await renderScreen(<Editor />);
        const changeTest = async (test: string) => {
            await act(async () => fieldSelect(screen.root, 'condition-test').props.onSelect(test));
        };
        await changeTest('eq');
        expect(current).toMatchObject({ kind: 'compare', operator: 'eq', left: reference });
        await changeTest('neq');
        expect(current).toMatchObject({ kind: 'compare', operator: 'neq', left: reference });
        await changeTest('not_exists');
        expect(current).toEqual({ kind: 'not', condition: { kind: 'exists', value: reference } });
        await changeTest('exists');
        expect(current).toEqual({ kind: 'exists', value: reference });
    });
    it('reads human input and result field names without leaking wire keys or clipped prompt titles', () => {
        const producer = stepBlock('opaque-producer', []);
        const draft = createWorkflowEditorDraft({ draftId: 'human-references', name: 'Review', blocks: [producer] });
        expect(formatWorkflowValueReference(draft, { kind: 'input', name: 'sessionId' })).not.toContain('sessionId');
        expect(formatWorkflowValueReference(draft, { kind: 'result', producer: { blockId: producer.id, scope: { kind: 'current' } }, path: ['expectedServerRevision'] }))
            .not.toContain('expectedServerRevision');
        expect(formatWorkflowValueReference(draft, { kind: 'literal', value: { sessionId: 'bound session' } })).not.toContain('sessionId');
    });
    it('reads a result from an enclosing list by its step alone, keeping only the previous-round scope (DESIGN-13)', () => {
        const producer = stepBlock('gather', []);
        const draft = createWorkflowEditorDraft({ draftId: 'scoped-references', name: 'Release', blocks: [producer] });
        const read = (scope: WorkflowReferenceScope) =>
            formatWorkflowValueReference(draft, { kind: 'result', producer: { blockId: producer.id, scope }, path: ['issues'] });
        // "Gather changes · Issues", lab E1: a step name already names one step; "Parent scope" is structure, not meaning.
        expect(read({ kind: 'outer', levels: 1 })).toBe(read({ kind: 'current' }));
        expect(read({ kind: 'outer', levels: 2 })).toBe(read({ kind: 'current' }));
        // The previous round is a different value of the same step, so it keeps its words.
        expect(read({ kind: 'previous_iteration', loopBlockId: 'rounds' })).toContain('workflows.input.scopePreviousIteration');
    });
    it('reads declared execution values as words without rewriting arbitrary authored strings', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'execution-values', name: 'Plan' });
        expect(formatWorkflowValueReference(draft, { kind: 'literal', value: { kind: 'detached' } }, 'target'))
            .toBe('workflows.page.sections.aBackgroundRun');
        expect(formatWorkflowValueReference(draft, { kind: 'literal', value: 'read_only' }, 'permissionMode'))
            .toBe('executionRuns.newRun.permissionModes.readOnly');
        expect(formatWorkflowValueReference(draft, { kind: 'literal', value: 'read_only' }))
            .toBe('“read_only”');
        expect(formatWorkflowValueReference(draft, { kind: 'literal', value: 'custom permission' }, 'permissionMode'))
            .toBe('“custom permission”');
        expect(formatWorkflowValueReference(draft, { kind: 'literal', value: { kind: 'detached', note: 'Keep this' } }, 'target'))
            .toContain('Keep this');
    });
    it('reads every reference kind without a wire-object fallback and labels unavailable values', () => {
        const draft = createWorkflowEditorDraft({ draftId: 'references', name: 'Review' });
        const producer = { blockId: draft.blocks[0]!.id, scope: { kind: 'outer', levels: 1 } } as const;
        const references: WorkflowValueReference[] = [
            { kind: 'literal', value: { kind: 'exhausted', rounds: 3 } },
            { kind: 'input', name: 'files' }, { kind: 'result', producer, path: ['verdict'] },
            { kind: 'loop_trailing_count', producer, path: ['verdict'], equals: true },
            { kind: 'workspace', producer, field: 'checkoutRootPath' },
            { kind: 'item', field: 'value', path: ['name'] }, { kind: 'iteration', field: 'stopReason' },
            { kind: 'session_context', recentTurns: 2 }, { kind: 'session_context_field', field: 'goal.tokenBudget' },
        ];
        for (const reference of references) expect(formatWorkflowValueReference(draft, reference)).not.toContain('"kind"');
        expect(formatWorkflowValueReference(draft, references[4]!)).toMatch(/· workflows\.workspace\.projectCheckout$/);
        expect(formatWorkflowValueReference(draft, { kind: 'workspace', producer, field: 'directory' }))
            .toMatch(/· workflows\.input\.workspaceFolder$/);
        // External/future values may be unavailable to this reader; never expose their native bag.
        expect(formatWorkflowValueReference(draft, { kind: 'future', data: { secret: 'hidden' } } as unknown as WorkflowValueReference)).toBe('workflows.input.unavailableValue');
    });
    it('reads builtin loop conditions as human reference labels, including typed stop reasons', () => {
        const definition = getBuiltinWorkflowCatalogV1().find(entry => entry.id === 'builtin:keep-going')!.definition;
        const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'keep-going', name: 'Keep going', definition });
        const loop = draft.blocks[0]!;
        const condition = draft.blocks[1]!;
        if (loop.kind !== 'loop' || condition.kind !== 'if') throw new Error('Invalid builtin fixture');
        const label = formatWorkflowConditionSentence(draft, condition.when);
        expect(label).not.toContain('"kind"');
        // "Keep going until done stopped because …" — the stop condition read as itself (DESIGN-5 M4).
        expect(label).toContain('workflows.condition.loopStoppedBecause');
        expect(formatWorkflowLoopSentence(draft, loop)).toContain('workflows.input.tokensUsed');
        expect(formatWorkflowValueReference(draft, { kind: 'iteration', field: 'position' })).toBe('workflows.input.iterationField.position');
        expect(formatWorkflowValueReference(draft, { kind: 'session_context', recentTurns: 1 })).toContain('workflows.input.sessionContext');
    });
    it('offers one value picker, never the reference\'s kind, step and field as separate selects (owner 11-05)', async () => {
        const producer = stepBlock('producer-a', []);
        const step = stepBlock('step-a', [{ kind: 'result', producer: { blockId: 'producer-a', scope: { kind: 'current' } }, path: [] }]);
        const draft = createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [producer, step] });
        const screen = await renderEditor(draft, step);
        expect(fieldSelect(screen.root, 'editor-step-step-a-input-0-value').props.selectedId).not.toBeNull();
        // No "Uses" label beside it (owner 2026-11-15): the value trails the prompt as itself.
        expect(screen.findByTestId('editor-step-step-a-input-0-row')?.findAll((node) => typeof node.type === 'string'
            && node.props.children === 'workflows.page.blocks.uses')).toHaveLength(0);
        for (const old of ['kind', 'producer', 'input-name', 'workspace-field', 'item-field', 'iteration-field']) {
            expect(screen.findByTestId(`editor-step-step-a-input-0-${old}`)).toBeNull();
        }
    });

    it('trails only the values the prompt does not mention by token, and says nothing else (owner 2026-11-15)', async () => {
        const producer = stepBlock('producer-a', []);
        const result = { kind: 'result' as const, producer: { blockId: 'producer-a', scope: { kind: 'current' as const } }, path: [] };
        const step = { ...stepBlock('step-a', [result, { kind: 'session_context', recentTurns: 1 }]),
            document: { text: 'Fix @producer', references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', token: '@producer', label: '@producer' }], attachments: [] } } as WorkflowStep;
        const draft = createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [producer, step] });
        const screen = await renderScreen(
            <WorkflowStepDataEditor draft={draft as Parameters<typeof WorkflowStepDataEditor>['0']['draft']} step={step}
                editing={false} onEdit={() => {}} onChangeInput={() => {}} testIDPrefix="editor" />,
        );
        // The mentioned value reads in the prompt, so it is not repeated here; the other one trails.
        expect(screen.findByTestId('editor-step-step-a-input-0')).toBeNull();
        expect(screen.findByTestId('editor-step-step-a-input-1')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('workflows.page.blocks.uses');
        expect(screen.getTextContent()).not.toContain('workflows.page.blocks.returns');
        // A step whose values are all in its prompt has no line at all.
        const quiet = await renderScreen(
            <WorkflowStepDataEditor draft={draft as Parameters<typeof WorkflowStepDataEditor>['0']['draft']}
                step={{ ...step, input: [result] }} editing={false} onChangeInput={() => {}} testIDPrefix="quiet" />,
        );
        expect(quiet.findByTestId('quiet-step-step-a-footer')).toBeNull();
    });

    it('moves a typed value to a chosen one and back, through the same picker', async () => {
        const step = stepBlock('step-a', [{ kind: 'literal', value: '' }]);
        const draft = setWorkflowInputs(createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [step] }),
            [{ name: 'topic', valueType: 'string', required: false }]);
        const changes: unknown[] = [];
        const screen = await renderScreen(
            <WorkflowStepDataEditor
                draft={draft as Parameters<typeof WorkflowStepDataEditor>['0']['draft']}
                step={step}
                onChangeInput={(next) => changes.push(next)}
                testIDPrefix="editor"
            />,
        );
        expect(screen.findByTestId('editor-step-step-a-input-0-literal')).not.toBeNull();
        // A typed value is the field itself; choosing a value from elsewhere is one quiet press beside it,
        // never a second select that names the mode ("A fixed value", FIN-DESIGN-ACCEPT-2 F12).
        expect(selectTrigger(screen.root, 'editor-step-step-a-input-0-value').props.accessibilityLabel)
            .toBe('workflows.condition.chooseValue');
        expect(screen.getTextContent()).not.toContain('workflows.condition.fixedValue');
        await act(async () => { chooseValue(screen.root, 'editor-step-step-a-input-0-value', 'Topic'); });
        expect(changes.at(-1)).toEqual([{ kind: 'input', name: 'topic' }]);
        await act(async () => { chooseValue(screen.root, 'editor-step-step-a-input-0-value', 'workflows.condition.fixedValue'); });
        expect(changes.at(-1)).toEqual([{ kind: 'literal', value: '' }]);
    });

    it('names each value by where it comes from, with the current one selected', async () => {
        const producer = stepBlock('producer-a', []);
        const step = stepBlock('step-a', [{ kind: 'input', name: 'tone' }]);
        const draft = setWorkflowInputs(
            createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [producer, step] }),
            [
                { name: 'topic', valueType: 'string', required: false },
                { name: 'tone', valueType: 'string', required: false },
            ],
        );
        const screen = await renderEditor(draft, step);
        const select = fieldSelect(screen.root, 'editor-step-step-a-input-0-value');
        const items = select.props.items as ReadonlyArray<Readonly<{ id: string; title: string; category?: string }>>;
        // One list, grouped as Insert groups it (round 1116b g): inputs lead, the workspace follows the results.
        expect(items.filter((item) => item.category === 'workflows.inputs.title').map((item) => item.title)).toEqual(['Topic', 'Tone']);
        expect(items.filter((item) => item.category === 'workflows.workspace.title').length).toBeGreaterThan(0);
        expect([...new Set(items.map((item) => item.category))].slice(0, 2)).toEqual(['workflows.inputs.title', 'workflows.input.stepResults']);
        expect(select.props.selectedId).toBe(items.find((item) => item.title === 'Tone')!.id);
    });

    it('puts a typed value\'s field before the value picker, so one press on Set lands in it (owner G1, 11-15)', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [stepBlock('step-a', [])] });
        const screen = await renderScreen(<WorkflowValueReferenceEditor reference={{ kind: 'literal', value: '' }} index={0}
            draft={draft} stepId="step-a" onChange={() => {}} testIDPrefix="row" />);
        const order = screen.findAll((node) => typeof node.type === 'string' && typeof node.props?.testID === 'string'
            && (node.props.testID === 'row-input-0-literal' || node.props.testID.startsWith('row-input-0-value')))
            .map((node) => node.props.testID as string);
        expect(order[0]).toBe('row-input-0-literal');
        expect(order.some((id) => id.startsWith('row-input-0-value'))).toBe(true);
    });

    it('removes a set value from its row\'s … menu, never a trailing x beside the field (UI refinements, 11-21)', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [stepBlock('step-a', [])] });
        const onRemove = vi.fn();
        const screen = await renderScreen(<WorkflowValueReferenceEditor reference={{ kind: 'literal', value: 'push' }} index={0}
            draft={draft} stepId="step-a" onChange={() => {}} onRemove={onRemove} testIDPrefix="row" />);
        expect(screen.findAll((node) => node.props?.iconName === 'x')).toHaveLength(0);
        const { chooseDropdownMenuItem } = await import('@/dev/testkit/harness/dropdownMenuHarness');
        await chooseDropdownMenuItem(screen, 'row-input-0-actions', 'remove');
        expect(onRemove).toHaveBeenCalledOnce();
    });

    it('keeps the whole result and a path into it reachable beside a step\'s named fields', async () => {
        const producer = { ...stepBlock('producer-a', []), result: { kind: 'json' as const, schema: { type: 'object' as const, properties: { verdict: { type: 'string' as const } } } } };
        const initial: WorkflowValueReference = { kind: 'result', producer: { blockId: 'producer-a', scope: { kind: 'current' } }, path: ['verdict'] };
        const step = stepBlock('step-a', [initial]);
        const draft = createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [producer, step] });
        let current: WorkflowValueReference = initial;
        function Editor() {
            const [reference, setReference] = React.useState(current);
            current = reference;
            return <WorkflowValueReferenceEditor reference={reference} index={0} draft={draft} stepId="step-a" onChange={setReference} testIDPrefix="row" />;
        }
        const screen = await renderScreen(<Editor />);
        expect(screen.findByTestId('row-input-0-path')).toBeNull();
        // The whole result reads as its step's name; a path into it as "<step> · Another path…".
        const stepLabel = fieldSelect(screen.root, 'row-input-0-value').props.items
            .find((item: { title: string }) => item.title.endsWith('workflows.page.inspector.resultFields.otherPath'))!.title.split(' · ')[0];
        await act(async () => { chooseValue(screen.root, 'row-input-0-value', stepLabel); });
        expect(current).toEqual({ kind: 'result', producer: { blockId: 'producer-a', scope: { kind: 'current' } }, path: [] });
        expect(screen.findByTestId('row-input-0-path')).toBeNull();
        await act(async () => { chooseValue(screen.root, 'row-input-0-value', (title) => title.endsWith('workflows.page.inspector.resultFields.otherPath')); });
        await act(async () => { screen.changeTextByTestId('row-input-0-path', 'nested.value'); });
        expect(current).toMatchObject({ kind: 'result', path: ['nested', 'value'] });
    });

    it('tells two unnamed steps apart by the number the document shows them under (live, 1105)', async () => {
        const first = stepBlock('first', []);
        const second = stepBlock('second', []);
        const step = stepBlock('step-a', [{ kind: 'literal', value: '' }]);
        const draft = createWorkflowEditorDraft({ draftId: 'draft-1', name: 'Review', blocks: [first, second, step] });
        const screen = await renderEditor(draft, step);
        const items = fieldSelect(screen.root, 'editor-step-step-a-input-0-value').props.items as ReadonlyArray<Readonly<{ title: string; category?: string }>>;
        const results = items.filter((item) => item.category === 'workflows.input.stepResults').map((item) => item.title);
        expect(new Set(results).size).toBe(2);
        expect(results[0]).toContain('1');
        expect(results[1]).toContain('2');
        const folders = items.filter((item) => item.category === 'workflows.workspace.title').map((item) => item.title);
        expect(new Set(folders).size).toBe(folders.length);
    });
});

describe('WorkflowBindingRow help (DESIGN-13)', () => {
    it('presents object field names beside their bound values', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'object-fields' });
        const screen = await renderScreen(<WorkflowBindingRow label="Provider" binding={{ kind: 'object', fields: {
            credentialPrincipal: { kind: 'literal', value: 'selected account' },
            providerEnvironment: { kind: 'literal', value: 'preview branch' },
        } }} draft={draft} editable={false} testID="object-row" />);
        expect(screen.getTextContent()).toContain('credentialPrincipal');
        expect(screen.getTextContent()).toContain('selected account');
        expect(screen.getTextContent()).toContain('providerEnvironment');
        expect(screen.getTextContent()).toContain('preview branch');
    });

    it('reads an Action field with workflow values inside as its words with each value as a chip', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'text-field' });
        const token = '[Topic](happier-ref:workflowInput:0)';
        const screen = await renderScreen(<WorkflowBindingRow label="Objective" binding={{ kind: 'text', input: [{ kind: 'input', name: 'topic' }],
            document: { text: `Ship ${token} today`, references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', label: 'Topic', token }] } }}
            draft={draft} editable={false} testID="text-row" />);
        const text = screen.getTextContent();
        expect(text).toContain('Ship ');
        expect(text).toContain('Topic'.replace(/ /g, '\u00A0'));
        expect(text).toContain(' today');
        expect(text).not.toContain('happier-ref:');
    });

    it('reads a structured field with workflow values inside as its item count at rest, never as JSON source', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'structured-field' });
        const token = '[Reviewers](happier-ref:workflowInput:0)';
        const screen = await renderScreen(<WorkflowBindingRow label="Steps" structured binding={{ kind: 'text', input: [{ kind: 'input', name: 'reviewers' }],
            document: { text: `[{"kind":"review","reviewers":${token}}]`, references: [{ kind: 'happier.workflowInput', ref: 'workflowInput:0', label: 'Reviewers', token }] } }}
            draft={draft} editable={false} testID="structured-row" />);
        const text = screen.getTextContent();
        expect(text).toContain('workflows.page.blocks.structuredItems:{"count":1}');
        expect(text).not.toContain('"kind"');
    });

    it('keeps a field\'s binding note out of a resting card and shows it while the step is edited', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'note' });
        const row = (editing: boolean) => (
            <WorkflowBindingRow label="Command" note="Values go in as environment variables." binding={{ kind: 'literal', value: 'yarn test' }}
                draft={draft} editable editing={editing} onEdit={() => {}} renderEditor={() => null} testID="row" />
        );
        const resting = await renderScreen(row(false));
        expect(resting.findByTestId('row-note')).toBeNull();
        expect(resting.getTextContent()).not.toContain('Values go in as environment variables.');
        const editing = await renderScreen(row(true));
        expect(editing.findByTestId('row-note')).not.toBeNull();
    });
});
