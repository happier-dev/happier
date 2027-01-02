import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseWorkflowDocumentIngressV1, parseWorkflowDocumentJsonV1, serializeWorkflowDocumentJsonV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { storeWorkflowStepResult } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { WorkflowStepSchema, type WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { evaluateWorkflowCondition } from '../../../../../cli/src/daemon/workflows/input';
import { useWorkflowDeviceDraft } from '../screens/useWorkflowDeviceDraft';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition, validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));
// Native/web portals are a platform boundary; the real menu and selection logic stay.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' });
});

const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { WorkflowConditionEditor } = await import('./WorkflowConditionEditor');
const { WorkflowInputsEditor } = await import('./WorkflowInputsEditor');
const { WorkflowLoopOptions } = await import('./WorkflowLoopEditor');
const { WorkflowEventValueContext } = await import('./WorkflowEventValueContext');

const check = WorkflowStepSchema.parse({
    kind: 'step', id: 'check', name: 'Check the build',
    document: { text: 'Check it', references: [], attachments: [] },
    result: { kind: 'json', schema: { type: 'object', additionalProperties: false, required: ['passed', 'failures', 'tests', 'verdict'], properties: {
        passed: { type: 'boolean' },
        failures: { type: 'array', items: { type: 'string' } },
        tests: { type: 'number' },
        verdict: { type: 'string', enum: ['ship', 'hold'] },
    } } },
});
const consumer = {
    kind: 'if', id: 'gate', when: { kind: 'exists', value: { kind: 'literal', value: true } },
    then: [WorkflowStepSchema.parse({ kind: 'step', id: 'fix', document: { text: 'Fix it', references: [], attachments: [] } })],
    otherwise: [],
} satisfies WorkflowBlock;
const draft = buildWorkflowEditorDraftFromDefinition({ draftId: 'd', name: 'W', definition: createWorkflowDefinitionFixture({
    blocks: [check, consumer],
    inputs: [{ name: 'branch', valueType: 'string', required: true }],
}) });
const testAgentDefaults = { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } as const;
const passed = { kind: 'result' as const, producer: { blockId: 'check', scope: { kind: 'current' as const } }, path: ['passed'] };

afterEach(standardCleanup);

async function render(condition: WorkflowCondition | undefined, props: Readonly<{ required?: boolean; allowAnomaly?: boolean }> = { required: true }) {
    const changed = vi.fn();
    const screen = await renderScreen(<WorkflowConditionEditor label="workflows.condition.ifWhen" condition={condition} draft={draft}
        consumerBlockId="gate" onChange={changed} testIDPrefix="cond" {...props} />);
    const menu = (testID: string) => screen.findAllByType(DropdownMenu).find((node) => node.props.testID === testID);
    return { screen, changed, menu };
}

describe('building a condition as one sentence', () => {
    it('recovers a Data View threshold as a number and leaves saved text comparisons as text', async () => {
        const series = { kind: 'action' as const, id: 'series',
            actionId: formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1), input: {} };
        const left = { ...passed, producer: { ...passed.producer, blockId: series.id }, path: ['periods', 29, 'value'] };
        const condition: WorkflowCondition = { kind: 'compare', operator: 'gt', left, right: { kind: 'literal', value: '1000' } };
        const alert = { ...draft, blocks: [series, { ...consumer, when: condition }] };
        let edited: WorkflowCondition = condition;
        const screen = await renderScreen(<WorkflowConditionEditor label="If" condition={condition} draft={alert}
            consumerBlockId={consumer.id} onChange={(next) => { if (next !== undefined) edited = next; }} testIDPrefix="cond" />);
        await act(async () => screen.changeTextByTestId('cond-right-literal', '1000'));
        const lifetime: ServerAccountScopeLifetime = {
            scope: { serverId: 'home', accountId: 'person' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
        };
        const openDraft = () => renderHook(() => useWorkflowDeviceDraft(lifetime, 'new:threshold'));
        const device = await openDraft();
        device.getCurrent().write({ baseRevision: null, snapshot: {
            draft: { ...alert, blocks: [series, { ...consumer, when: edited }] }, description: '', projectTarget: null, executionTarget: 'session',
            triggers: { rows: [], project: null, inputs: {} }, incompleteTriggers: { pending: [], edits: {} },
        } });
        await device.unmount();
        const recovery = await openDraft();
        const gate = recovery.getCurrent().recovered?.snapshot.draft.blocks[1];
        recovery.getCurrent().write(null);
        await recovery.unmount();
        if (gate?.kind !== 'if') throw new Error('The condition did not recover');
        const runtime = {
            inputs: { branch: '1000' },
            resolveResult: async () => ({ periods: Array.from({ length: 30 }, () => ({ value: 1200 })) }),
            resolveWorkspace: async (): Promise<never> => { throw new Error('Unexpected Workspace'); },
        };
        await expect(evaluateWorkflowCondition(gate.when, runtime)).resolves.toBe(true);
        await expect(evaluateWorkflowCondition({ kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'branch' },
            right: { kind: 'literal', value: '1000' } }, runtime)).resolves.toBe(true);
    });

    it.each([
        { previousType: 'number', nextType: 'string', previous: 5, value: '5', other: '6' },
        { previousType: 'string', nextType: 'number', previous: '5', value: 5, other: 6 },
    ] as const)('corrects the comparison after changing a same-name input from $previousType to $nextType',
        async ({ previousType, nextType, previous, value, other }) => {
        const condition: WorkflowCondition = {
            kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'threshold', path: [] },
            right: { kind: 'literal', value: previous },
        };
        const gate = { ...consumer, when: condition, otherwise: [WorkflowStepSchema.parse({
            kind: 'step', id: 'leave', document: { text: 'Leave it', references: [], attachments: [] },
        })] };
        const open = (definition: ReturnType<typeof buildWorkflowDefinitionCandidate>) => buildWorkflowEditorDraftFromDefinition({
            draftId: 'threshold', name: 'Check the threshold',
            definition: parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1({
                kind: 'happier.workflow', version: 1, definition,
            })).definition,
        });
        const before = open(createWorkflowDefinitionFixture({
            defaults: testAgentDefaults, blocks: [gate],
            inputs: [{ name: 'threshold', valueType: previousType, required: false, default: previous }],
        }));
        expect(validateWorkflowEditorDraft(before).valid).toBe(true);
        let changed = before;
        const inputs = await renderScreen(<WorkflowInputsEditor inputs={before.inputs} presentation="cards"
            onChange={(next) => { changed = { ...before, inputs: next }; }} testIDPrefix="workflow" />);
        const menu = inputs.findAllByType(DropdownMenu).find(node => node.props.testID === 'workflow-input-0-type');
        expect(menu?.props.items).toContainEqual(expect.objectContaining({ id: nextType }));
        if (!menu) throw new Error('The input type menu is missing');
        await act(async () => menu.props.onSelect(nextType));
        expect(changed.inputs).toEqual([{ name: 'threshold', valueType: nextType, required: false, default: value }]);
        expect(changed.blocks[0]).toMatchObject({ when: condition });
        expect.soft(validateWorkflowEditorDraft(changed).issues).toContainEqual(
            expect.objectContaining({ code: 'invalid_condition', blockId: gate.id }),
        );

        const edited = vi.fn<(next: WorkflowCondition | undefined) => void>();
        const editor = await renderScreen(<WorkflowConditionEditor label="If" condition={condition} draft={changed}
            consumerBlockId={gate.id} onChange={edited} testIDPrefix="cond" />);
        expect(editor.findByTestId('cond-right-literal')?.props.value).toBe('5');
        expect(edited).not.toHaveBeenCalled();
        await act(async () => editor.changeTextByTestId('cond-right-literal', '5'));
        const corrected = edited.mock.lastCall?.[0];
        if (!corrected) throw new Error('The comparison did not change');
        const validation = validateWorkflowEditorDraft({ ...changed, blocks: [{ ...gate, when: corrected }] });
        expect(validation.valid).toBe(true);
        if (!validation.normalizedDefinition) throw new Error('The corrected definition did not validate');
        const reopened = open(validation.normalizedDefinition);
        const saved = reopened.blocks[0];
        if (saved?.kind !== 'if') throw new Error('The condition did not reopen');
        expect(saved.when).toEqual({ ...condition, right: { kind: 'literal', value } });
        const runBranch = async (threshold: typeof value | typeof other) => {
            const matches = await evaluateWorkflowCondition(saved.when, {
                inputs: { threshold },
                resolveResult: async (): Promise<never> => { throw new Error('Unexpected Result'); },
                resolveWorkspace: async (): Promise<never> => { throw new Error('Unexpected Workspace'); },
            });
            return (matches ? saved.then : saved.otherwise)[0]?.id;
        };
        await expect(runBranch(value)).resolves.toBe('fix');
        await expect(runBranch(other)).resolves.toBe('leave');
    });

    it.each([
        { previous: '5', value: 5 },
        { previous: 'true', value: true },
        { previous: 5, value: '5' },
        { previous: 5, value: true },
    ])('corrects a retained $previous comparison after changing a For each list to $value', async ({ previous, value }) => {
        const condition: WorkflowCondition = {
            kind: 'compare', operator: 'eq', left: { kind: 'item', field: 'value' },
            right: { kind: 'literal', value: previous },
        };
        const before = buildWorkflowEditorDraftFromDefinition({ draftId: 'item-comparison', name: 'Check items',
            definition: createWorkflowDefinitionFixture({
                defaults: testAgentDefaults,
                blocks: [{
                    kind: 'loop', id: 'each', body: [{ ...consumer, when: condition }],
                    repetition: { kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop',
                        items: { kind: 'literal', value: [previous] } },
                }],
            }),
        });
        expect(validateWorkflowEditorDraft(before).valid).toBe(true);
        const initialLoop = before.blocks[0];
        if (initialLoop?.kind !== 'loop') throw new Error('Expected For each');
        let changed = before;
        const loopEditor = await renderScreen(<WorkflowLoopOptions block={initialLoop} draft={before}
            onChange={(next) => { changed = next; }} testIDPrefix="options" />);
        await act(async () => loopEditor.changeTextByTestId('options-loop-each-items-source-input-0-literal', JSON.stringify([value])));
        const loop = changed.blocks[0];
        if (loop?.kind !== 'loop' || loop.body[0]?.kind !== 'if') throw new Error('Expected a condition inside For each');
        const staleGate = loop.body[0];
        expect(staleGate.when).toEqual(condition);
        expect.soft(validateWorkflowEditorDraft(changed).issues).toContainEqual(
            expect.objectContaining({ code: 'invalid_condition', blockId: staleGate.id }),
        );

        const edited = vi.fn<(next: WorkflowCondition | undefined) => void>();
        const editor = await renderScreen(<WorkflowConditionEditor label="If" condition={staleGate.when} draft={changed}
            consumerBlockId={staleGate.id} onChange={edited} testIDPrefix="cond" />);
        if (typeof value === 'boolean') {
            await editor.pressByTestIdAsync('cond-right-boolean:yes');
        } else {
            await act(async () => editor.changeTextByTestId('cond-right-literal', String(value)));
        }
        const corrected = edited.mock.lastCall?.[0];
        if (corrected === undefined) throw new Error('The comparison did not change');
        const updated = { ...changed, blocks: [{ ...loop, body: [{ ...staleGate, when: corrected }] }] };
        expect(validateWorkflowEditorDraft(updated).valid).toBe(true);
        const reopened = parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1({
            kind: 'happier.workflow', version: 1, definition: buildWorkflowDefinitionCandidate(updated),
        })).definition.blocks[0];
        if (reopened?.kind !== 'loop' || reopened.body[0]?.kind !== 'if') throw new Error('The condition did not reopen');
        const runtime = {
            inputs: {},
            item: { value, index: 0, position: 1, count: 1 },
            resolveResult: async (): Promise<never> => { throw new Error('Unexpected Result'); },
            resolveWorkspace: async (): Promise<never> => { throw new Error('Unexpected Workspace'); },
        };
        await expect(evaluateWorkflowCondition(reopened.body[0].when, runtime)).resolves.toBe(true);
        await expect(evaluateWorkflowCondition(staleGate.when, runtime)).resolves.toBe(false);
    });

    it('says beside Yes and No that the input is now Yes or no, naming the old value, until one is chosen', async () => {
        const Editor = () => {
            const [condition, setCondition] = React.useState<WorkflowCondition | undefined>({
                kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'ready' }, right: { kind: 'literal', value: 'yes' },
            });
            return <WorkflowConditionEditor label="If" condition={condition} consumerBlockId={consumer.id}
                draft={buildWorkflowEditorDraftFromDefinition({ draftId: 'retyped', name: 'Open the greenhouse',
                    definition: createWorkflowDefinitionFixture({ defaults: testAgentDefaults, blocks: [consumer],
                        inputs: [{ name: 'ready', valueType: 'boolean', required: false }] }) })}
                onChange={setCondition} testIDPrefix="cond" />;
        };
        const screen = await renderScreen(<Editor />);
        expect(screen.findByTestId('cond-type-hint')?.props.children).toBe('workflows.condition.mismatchYesNo');
        await screen.pressByTestIdAsync('cond-right-boolean:no');
        expect(screen.findByTestId('cond-type-hint')).toBeNull();
    });

    it('edits a number from a Step inside two saved Groups', async () => {
        const outer = { kind: 'group', id: 'outer', body: [{ kind: 'group', id: 'inner', body: [check] }] } satisfies WorkflowBlock;
        const left = { ...passed, producer: { ...passed.producer, blockId: outer.id }, path: ['inner', check.id, 'tests'] };
        const condition: WorkflowCondition = { kind: 'compare', operator: 'eq', left, right: { kind: 'literal', value: 1 } };
        const changed = vi.fn();
        const reopened = buildWorkflowEditorDraftFromDefinition({ draftId: 'nested', name: 'Nested',
            definition: createWorkflowDefinitionFixture({ blocks: [outer, { ...consumer, when: condition }] }) });
        const gate = reopened.blocks[1];
        if (gate?.kind !== 'if') throw new Error('The saved comparison did not reopen');
        const screen = await renderScreen(<WorkflowConditionEditor label="If" condition={gate.when} draft={reopened}
            consumerBlockId={gate.id} onChange={changed} testIDPrefix="cond" />);
        await act(async () => screen.changeTextByTestId('cond-right-literal', '5'));
        expect(changed.mock.lastCall?.[0]).toMatchObject({ left, right: { kind: 'literal', value: 5 } });
    });

    it.each([
        { path: ['consumedImageCount'], edited: 0, count: 0 },
        { path: ['consumedImageCount'], edited: 1, count: 1 },
        { path: ['value', 'consumedImageCount'], edited: '0', count: 1 },
    ])('edits an image receipt comparison at $path using its own type ($edited)', async ({ path, edited, count }) => {
        const source = WorkflowStepSchema.parse({
            kind: 'step', id: 'prepare', document: { text: 'Prepare an image', references: [], attachments: [] },
        });
        const inspect = WorkflowStepSchema.parse({
            ...check, id: 'inspect',
            imageInputs: [{ kind: 'result', producer: { blockId: source.id, scope: { kind: 'current' } }, path: ['picture'], optional: true }],
            result: { kind: 'json', schema: { type: 'object', additionalProperties: false,
                required: ['consumedImageCount'], properties: { consumedImageCount: { type: 'string' } } } },
        });
        const outer = { kind: 'group', id: 'outer', body: [source, inspect] } satisfies WorkflowBlock;
        const left = { ...passed, producer: { ...passed.producer, blockId: outer.id }, path: [inspect.id, ...path] };
        const condition: WorkflowCondition = { kind: 'compare', operator: 'eq', left,
            right: { kind: 'literal', value: typeof edited === 'number' ? 2 : '2' } };
        const document = (when: WorkflowCondition) => ({
            kind: 'happier.workflow', version: 1,
            definition: createWorkflowDefinitionFixture({ defaults: testAgentDefaults, blocks: [outer, { ...consumer, when }] }),
        });
        const reopen = (when: WorkflowCondition) => parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1(document(when)));
        const saved = buildWorkflowEditorDraftFromDefinition({ draftId: 'image-receipt', name: 'Images', definition: reopen(condition).definition });
        const savedGate = saved.blocks[1];
        if (savedGate?.kind !== 'if') throw new Error('The saved comparison did not reopen');
        const changed = vi.fn<(next: WorkflowCondition | undefined) => void>();
        const screen = await renderScreen(<WorkflowConditionEditor label="If" condition={savedGate.when} draft={saved}
            consumerBlockId={savedGate.id} onChange={changed} testIDPrefix="cond" />);
        await act(async () => screen.changeTextByTestId('cond-right-literal', String(edited)));
        const next = changed.mock.lastCall?.[0];
        if (next === undefined) throw new Error('The comparison did not change');
        const gate = reopen(next).definition.blocks[1];
        if (gate?.kind !== 'if') throw new Error('The comparison did not reopen');
        const runtime = {
            inputs: {},
            resolveResult: async () => ({ [inspect.id]: storeWorkflowStepResult(inspect, { consumedImageCount: '0' }, count) }),
            resolveWorkspace: async (): Promise<never> => { throw new Error('Unexpected Workspace'); },
        };
        await expect(evaluateWorkflowCondition(gate.when, runtime)).resolves.toBe(true);
        if (typeof edited === 'number') {
            const stale: WorkflowCondition = { ...condition, right: { kind: 'literal', value: String(edited) } };
            expect(parseWorkflowDocumentIngressV1(document(stale))).toMatchObject({
                ok: false, issues: expect.arrayContaining([expect.objectContaining({ code: 'invalid_condition' })]),
            });
            await expect(evaluateWorkflowCondition(stale, runtime)).resolves.toBe(false);
        }
    });

    it.each(['saved number', 'input reference'] as const)('saves an Until trailing count after editing a %s', async (kind) => {
        const left = { kind: 'loop_trailing_count' as const, producer: passed.producer, path: ['verdict'], equals: 'hold' };
        const condition: WorkflowCondition = { kind: 'compare', operator: 'gte', left,
            right: kind === 'saved number' ? { kind: 'literal', value: 1 } : { kind: 'input', name: 'rounds' } };
        const loop = { kind: 'loop', id: 'repeat', body: [check],
            repetition: { kind: 'until', maxIterations: 4, stopWhen: condition },
        } satisfies WorkflowBlock;
        const reopen = (stopWhen: WorkflowCondition) => parseWorkflowDocumentJsonV1(serializeWorkflowDocumentJsonV1({
            kind: 'happier.workflow', version: 1, definition: createWorkflowDefinitionFixture({
                defaults: testAgentDefaults,
                inputs: [{ name: 'rounds', valueType: 'number', required: true }],
                blocks: [{ ...loop, repetition: { ...loop.repetition, stopWhen } }],
            }),
        })).definition;
        const saved = buildWorkflowEditorDraftFromDefinition({ draftId: 'until-count', name: 'Wait twice', definition: reopen(condition) });
        const savedLoop = saved.blocks[0];
        if (savedLoop?.kind !== 'loop' || savedLoop.repetition.kind !== 'until') throw new Error('The saved Until rule did not reopen');
        const savedCondition = savedLoop.repetition.stopWhen;
        let edited = savedCondition;
        function Until() {
            const [current, setCurrent] = React.useState(savedCondition);
            return <WorkflowConditionEditor label="Until" condition={current} draft={saved} consumerBlockId={loop.id}
                continuation required onChange={(next) => {
                    if (next !== undefined) { edited = next; setCurrent(next); }
                }} testIDPrefix="cond" />;
        }
        const screen = await renderScreen(<Until />);
        if (kind === 'input reference') {
            const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'cond-right-reference');
            await act(async () => menu!.props.onSelect('$fixed'));
        }
        await act(async () => screen.changeTextByTestId('cond-right-literal', '2'));
        const block = reopen(edited).blocks[0];
        if (block?.kind !== 'loop' || block.repetition.kind !== 'until') throw new Error('The Until rule did not reopen');
        const runtime = (count: number) => ({
            inputs: {},
            resolveLoopTrailingCount: async () => count,
            resolveResult: async (): Promise<never> => { throw new Error('Unexpected result'); },
            resolveWorkspace: async (): Promise<never> => { throw new Error('Unexpected Workspace'); },
        });
        await expect(evaluateWorkflowCondition(block.repetition.stopWhen, runtime(1))).resolves.toBe(false);
        await expect(evaluateWorkflowCondition(block.repetition.stopWhen, runtime(2))).resolves.toBe(true);
    });

    it('adds an anomaly condition once its series is chosen, starting from the usual score', async () => {
        const changed = vi.fn();
        const screen = await renderScreen(<WorkflowConditionEditor label="Only run when" condition={undefined} draft={draft}
            consumerBlockId="gate" allowAnomaly onChange={changed} testIDPrefix="cond" />);
        await screen.pressByTestIdAsync('cond-add-anomaly');
        const series = { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] };
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'cond-anomaly-series');
        // Only step results have a history to compare; the Workflow's own input is not offered.
        const offered = (menu!.props.items as ReadonlyArray<Readonly<{ id: string }>>).map(item => item.id);
        expect(offered.some(id => id.includes('"kind":"input"'))).toBe(false);
        await act(async () => menu!.props.onSelect(JSON.stringify(series)));
        expect(changed).not.toHaveBeenCalled();
        expect(screen.getTextContent()).toContain('workflows.condition.anomalyScoreHint');
        await screen.pressByTestIdAsync('cond-apply-anomaly');
        expect(changed.mock.lastCall?.[0]).toEqual({
            kind: 'anomaly', series, robustScoreThreshold: 3,
            minAbsoluteChange: 0, minPercentChange: 0, seasonality: 'none', cooldownMs: 0,
        });
    });

    it('takes another score for a new anomaly condition', async () => {
        const { screen, changed, menu } = await render(undefined, { required: false, allowAnomaly: true });
        await screen.pressByTestIdAsync('cond-add-anomaly');
        const series = { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] };
        await act(async () => menu('cond-anomaly-series')!.props.onSelect(JSON.stringify(series)));
        await act(async () => screen.changeTextByTestId('cond-anomaly-score', '4.5'));
        await screen.pressByTestIdAsync('cond-apply-anomaly');
        expect(changed.mock.lastCall?.[0]).toMatchObject({ kind: 'anomaly', robustScoreThreshold: 4.5 });
    });

    it('edits a saved anomaly threshold without replacing its source or other policy', async () => {
        const anomaly: WorkflowCondition = {
            kind: 'anomaly',
            series: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
            robustScoreThreshold: 3,
            minAbsoluteChange: 10,
            minPercentChange: 5,
            seasonality: 'weekday',
            cooldownMs: 3_600_000,
        };
        const { screen, changed } = await render(anomaly);
        await act(async () => screen.changeTextByTestId('cond-anomaly-score', '4.5'));
        expect(changed.mock.lastCall?.[0]).toEqual({ ...anomaly, robustScoreThreshold: 4.5 });
    });

    it('edits a saved percentage change condition as its own rule', async () => {
        const change: WorkflowCondition = {
            kind: 'percent_change', direction: 'increase', percentThreshold: 45,
            series: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] },
            minAbsoluteChange: 10, minPercentChange: 5, seasonality: 'none', cooldownMs: 0,
        };
        const { screen, changed, menu } = await render(change);
        await act(async () => screen.changeTextByTestId('cond-percent-threshold', '60'));
        expect(changed.mock.lastCall?.[0]).toEqual({ ...change, percentThreshold: 60 });
        await act(async () => menu('cond-percent-direction')!.props.onSelect('decrease'));
        expect(changed.mock.lastCall?.[0]).toEqual({ ...change, direction: 'decrease' });
        expect(screen.findByTestId('cond-add')).toBeNull();
    });

    it.each(['number', 'choice', 'boolean'] as const)('keeps a chosen Event %s comparison typed after rendering the selected value', async (kind) => {
        const event = { pluginId: 'example.events', localId: 'check' };
        const path = kind === 'number' ? 'attempt' : kind === 'choice' ? 'verdict' : 'passed';
        const changed = vi.fn();
        const valueContext: React.ContextType<typeof WorkflowEventValueContext> = { triggerEvents: [{ event, payloadSchema: {
            type: 'object', properties: {
                attempt: { type: 'integer' }, verdict: { type: 'string', enum: ['ship', 'hold'] }, passed: { type: 'boolean' },
            },
        } }] };
        function EventCondition() {
            const [condition, setCondition] = React.useState<WorkflowCondition | undefined>({ kind: 'exists', value: { kind: 'literal', value: true } });
            return <WorkflowEventValueContext.Provider value={valueContext}>
                <WorkflowConditionEditor label="workflows.condition.ifWhen" condition={condition} required draft={draft}
                    consumerBlockId="gate" onChange={(next) => { changed(next); setCondition(next); }} testIDPrefix="cond" />
            </WorkflowEventValueContext.Provider>;
        }
        const screen = await renderScreen(<EventCondition />);
        const menu = (testID: string) => screen.findAllByType(DropdownMenu).find(node => node.props.testID === testID);
        const left = { kind: 'trigger_event', event, path: [path] };
        await act(async () => menu('cond-value')!.props.onSelect(JSON.stringify(left)));
        if (kind === 'number') {
            await act(async () => screen.changeTextByTestId('cond-right-literal', '12'));
            expect(changed.mock.lastCall?.[0]).toMatchObject({ left, right: { kind: 'literal', value: 12 } });
            expect(menu('cond-test')!.props.items).toContainEqual(expect.objectContaining({ id: 'gt' }));
        } else if (kind === 'choice') {
            expect(menu('cond-right-choice')).toBeDefined();
            await act(async () => menu('cond-right-choice')!.props.onSelect('hold'));
            expect(changed.mock.lastCall?.[0]).toMatchObject({ left, right: { kind: 'literal', value: 'hold' } });
        } else {
            await screen.pressByTestIdAsync('cond-right-boolean:no');
            expect(changed.mock.lastCall?.[0]).toMatchObject({ left, right: { kind: 'literal', value: false } });
        }
    });

    it('offers one value picker naming each value and its type, never the reference\'s kind, step and field as separate selects', async () => {
        const { screen, menu } = await render({ kind: 'exists', value: { kind: 'literal', value: true } });
        expect(screen.findByTestId('cond-value')).not.toBeNull();
        expect(menu('cond-kind')).toBeUndefined();
        expect(menu('cond-value-input-0-kind')).toBeUndefined();
        const items = menu('cond-value')!.props.items as ReadonlyArray<Readonly<{ title: string; category?: string; subtitle?: string }>>;
        // Each result names its step, under one Step results group (round 1116b g: one value list).
        expect(items.filter((item) => item.category === 'workflows.input.stepResults').map((item) => item.title).slice(0, 4))
            .toEqual(['Check the build · Passed', 'Check the build · Failures', 'Check the build · Tests', 'Check the build · Verdict']);
        expect(items.some((item) => item.title === 'Branch')).toBe(true);
    });

    it('says nothing is chosen yet, and asks for no test until a value is', async () => {
        const { screen, menu } = await render({ kind: 'exists', value: { kind: 'literal', value: true } });
        expect(screen.findByTestId('cond-unset-hint')).not.toBeNull();
        expect(menu('cond-test')).toBeUndefined();
    });

    it('choosing a Yes/No value writes a comparison whose right side is Yes', async () => {
        const { changed, menu } = await render({ kind: 'exists', value: { kind: 'literal', value: true } });
        const items = menu('cond-value')!.props.items as ReadonlyArray<Readonly<{ id: string; title: string }>>;
        await act(async () => menu('cond-value')!.props.onSelect(items.find((item) => item.title === 'Check the build · Passed')!.id));
        expect(changed.mock.lastCall?.[0]).toEqual({ kind: 'compare', operator: 'eq', left: passed, right: { kind: 'literal', value: true } });
    });

    it('a list offers only presence tests', async () => {
        const { menu } = await render({ kind: 'exists', value: { ...passed, path: ['failures'] } });
        expect((menu('cond-test')!.props.items as ReadonlyArray<Readonly<{ id: string }>>).map((item) => item.id)).toEqual(['exists', 'not_exists']);
    });

    it('a Choice compares against its own choices', async () => {
        const { menu } = await render({ kind: 'compare', operator: 'eq', left: { ...passed, path: ['verdict'] }, right: { kind: 'literal', value: 'ship' } });
        expect((menu('cond-right-choice')!.props.items as ReadonlyArray<Readonly<{ id: string }>>).map((item) => item.id)).toEqual(['ship', 'hold']);
    });

    it('a number takes a number, not its text', async () => {
        const { screen, changed } = await render({ kind: 'compare', operator: 'gt', left: { ...passed, path: ['tests'] }, right: { kind: 'literal', value: 0 } });
        await act(async () => screen.changeTextByTestId('cond-right-literal', '12'));
        expect(changed.mock.lastCall?.[0]).toMatchObject({ right: { kind: 'literal', value: 12 } });
    });

    it('keeps a partial decimal in a comparison and reopens its saved number after Undo', async () => {
        const { useWorkflowEditorHistory } = await import('./useWorkflowEditorHistory');
        const { WorkflowConditionSchema } = await import('@happier-dev/protocol/workflows/workflowReferenceV1');
        const initial: WorkflowCondition = { kind: 'compare', operator: 'gt', left: { ...passed, path: ['tests'] },
            right: { kind: 'literal', value: 0 } };
        let value: WorkflowCondition = initial;
        function Condition({ start }: { start: WorkflowCondition }) {
            const [current, setCurrent] = React.useState(start);
            const withCondition = (condition: WorkflowCondition) => ({ ...draft, blocks: draft.blocks.map(block =>
                block.id === consumer.id ? { ...consumer, when: condition } : block) });
            const history = useWorkflowEditorHistory('comparison', (snapshot: ReturnType<typeof withCondition>) => {
                const restored = snapshot.blocks.find(block => block.id === consumer.id);
                if (restored?.kind !== 'if') throw new Error('Missing comparison condition');
                value = restored.when;
                setCurrent(value);
            });
            return <>
                <WorkflowConditionEditor label="If" condition={current} draft={draft} consumerBlockId={consumer.id}
                    onChange={next => {
                        if (next === undefined) return;
                        history.record(withCondition(current), withCondition(next), 'comparison', true);
                        value = next;
                        setCurrent(next);
                    }} testIDPrefix="cond" />
                <Pressable testID="undo-comparison" onPress={history.controls.undo} />
            </>;
        }
        const { Pressable } = await import('react-native');
        const screen = await renderScreen(<Condition start={initial} />);
        const text = () => screen.findHostByTestId('cond-right-literal')?.props.value;
        const type = async (next: string) => { await act(async () => screen.changeTextByTestId('cond-right-literal', next)); };
        await type('1');
        await type(`${text()}.`);
        expect(text()).toBe('1.');
        await type(`${text()}5`);
        expect(value).toMatchObject({ right: { kind: 'literal', value: 1.5 } });
        await screen.pressByTestIdAsync('undo-comparison');
        expect(text()).toBe('1');
        await type('1.5');
        const saved = WorkflowConditionSchema.parse(JSON.parse(JSON.stringify(value)));
        await screen.unmount();
        const reopened = await renderScreen(<Condition start={saved} />);
        expect(reopened.findHostByTestId('cond-right-literal')?.props.value).toBe('1.5');
    });

    it('text stays text, even when it looks like a number', async () => {
        const { screen, changed } = await render({ kind: 'compare', operator: 'eq', left: { kind: 'input', name: 'branch' }, right: { kind: 'literal', value: '' } });
        await act(async () => screen.changeTextByTestId('cond-right-literal', '12'));
        expect(changed.mock.lastCall?.[0]).toMatchObject({ right: { kind: 'literal', value: '12' } });
    });

    it('groups rules only once there are two, and a removed rule collapses the group back', async () => {
        const rule: WorkflowCondition = { kind: 'compare', operator: 'eq', left: passed, right: { kind: 'literal', value: false } };
        const single = await render(rule);
        expect(single.menu('cond-mode')).toBeUndefined();
        await act(async () => single.screen.pressByTestId('cond-add'));
        expect(single.changed.mock.lastCall?.[0]).toMatchObject({ kind: 'all', conditions: [rule, { kind: 'exists' }] });

        const other: WorkflowCondition = { kind: 'exists', value: { kind: 'input', name: 'branch' } };
        const group = await render({ kind: 'any', conditions: [rule, other] });
        expect(group.menu('cond-mode')!.props.selectedId).toBe('any');
        await act(async () => group.screen.pressByTestId('cond-1-remove'));
        expect(group.changed.mock.lastCall?.[0]).toEqual(rule);
    });

    it('keeps every authored shape readable: a negated rule and a nested group', async () => {
        const nested: WorkflowCondition = { kind: 'all', conditions: [
            { kind: 'not', condition: { kind: 'compare', operator: 'eq', left: passed, right: { kind: 'literal', value: true } } },
            { kind: 'any', conditions: [{ kind: 'exists', value: passed }, { kind: 'exists', value: { kind: 'input', name: 'branch' } }] },
        ] };
        const { screen, menu } = await render(nested);
        expect(screen.findByTestId('cond-0-not')).not.toBeNull();
        expect(menu('cond-1-mode')!.props.selectedId).toBe('any');
    });
});
