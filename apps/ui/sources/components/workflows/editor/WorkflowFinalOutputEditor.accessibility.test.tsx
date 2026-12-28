import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { readWorkflowValuePathV1 } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { setWorkflowFinalOutput } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';
import { WorkflowFinalOutputEditor } from './WorkflowFinalOutputEditor';
import { WorkflowValuePicker } from './WorkflowValuePicker';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
// The portal is a platform boundary; the option list, field and binding writer stay real.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    return (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 640, maxWidth: 400, placement: 'bottom' });
});

afterEach(standardCleanup);

describe('workflow final output accessibility', () => {
    it('chooses and clears the final result through one labelled field, preserving the same producer path', async () => {
        // A new Workflow reports its first step; this person asked for nothing.
        const draft = setWorkflowFinalOutput(createWorkflowEditorDraft({ draftId: 'output', name: 'Review' }), null);
        const onChange = vi.fn();
        const screen = await renderScreen(<WorkflowFinalOutputEditor draft={draft} onChange={onChange} testIDPrefix="output" />);
        const select = () => screen.root.findByType(DropdownMenu);
        // One field select named by the Result row's label (label-in-name), saying what is chosen.
        expect(screen.findByTestId('output-final-output-trigger')?.props.accessibilityLabel)
            .toBe('workflows.finalOutput.reports: workflows.finalOutput.none');
        expect(select().props.selectedId).toBe('none');
        const blockId = draft.blocks[0]!.id;
        await act(async () => select().props.onSelect(`result:${blockId}`));
        expect(onChange).toHaveBeenLastCalledWith({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] });
        const finalOutput = { kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path: ['summary'] };
        await screen.update(<WorkflowFinalOutputEditor draft={{ ...draft, finalOutput }} onChange={onChange} testIDPrefix="output" />);
        expect(select().props.selectedId).toBe(`result:${blockId}`);
        await act(async () => select().props.onOpenChange(true));
        const path = screen.findByTestId('output-final-output-path')!;
        await act(async () => path.props.onChangeText('summary.items.0'));
        expect(onChange).toHaveBeenLastCalledWith({ ...finalOutput, path: ['summary', 'items', 0] });
        await act(async () => select().props.onSelect(`result:${blockId}`));
        expect(onChange).toHaveBeenLastCalledWith(finalOutput);
        await act(async () => select().props.onSelect('none'));
        expect(onChange).toHaveBeenLastCalledWith(null);
    });

    it('resolves a quoted object key and dotted array index after reopening the result', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'mixed-path', name: 'Report', blocks: [{
            kind: 'step', id: 'report-data', input: [], result: { kind: 'text' },
            document: { text: 'Return the report data', references: [], attachments: [] },
        }] });
        const producer = { blockId: draft.blocks[0]!.id, scope: { kind: 'current' as const } };
        const choice = { kind: 'result' as const, producer, path: [] };
        for (const [spelling, path, value] of [
            ['["42",0]', ['42', 0], { '42': ['selected'] }],
            ['items.0', ['items', 0], { items: ['selected'] }],
            ['["a.b"]', ['a.b'], { 'a.b': 'selected' }],
            ['["[0]"]', ['[0]'], { '[0]': 'selected' }],
        ] as const) {
            const onChange = vi.fn();
            const render = (value: WorkflowEditorDraft) =>
                <WorkflowFinalOutputEditor draft={value} onChange={onChange} testIDPrefix="output" />;
            const screen = await renderScreen(render(setWorkflowFinalOutput(draft, choice)));
            await act(async () => screen.root.findByType(DropdownMenu).props.onOpenChange(true));
            await act(async () => screen.changeTextByTestId('output-final-output-path', spelling));
            const candidate = buildWorkflowDefinitionCandidate(setWorkflowFinalOutput(draft, onChange.mock.lastCall?.[0]));
            const definition = WorkflowDefinitionV1Schema.parse(JSON.parse(JSON.stringify(candidate)));
            await screen.unmount();

            const reopenedDraft = buildWorkflowEditorDraftFromDefinition({ draftId: 'mixed-path', name: 'Report', definition });
            const saved = reopenedDraft.finalOutput;
            if (!saved) throw new Error('Expected the saved result reference');
            expect.soft(saved.path).toEqual(path);
            expect.soft(readWorkflowValuePathV1({ ...value }, saved.path)).toBe('selected');
            const reopened = await renderScreen(render(reopenedDraft));
            await act(async () => reopened.root.findByType(DropdownMenu).props.onOpenChange(true));
            expect.soft(reopened.findByTestId('output-final-output-path')?.props.value).toBe(spelling);
            await reopened.unmount();
        }
    });

    it('lists Nothing with its mark, then the step results under one group (lab round 1116c sent-v-result)', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'anatomy', name: 'Review' });
        const screen = await renderScreen(<WorkflowFinalOutputEditor draft={draft} onChange={vi.fn()} testIDPrefix="output" />);
        // The group's title is drawn, not only its rows grouped (seen missing live, 11-18 final frames).
        expect(screen.root.findByType(DropdownMenu).props.showCategoryTitles).toBe(true);
        const items = screen.root.findByType(DropdownMenu).props.items as ReadonlyArray<{ id: string; icon?: unknown; category?: string }>;
        // WF-ACCEPT-1118 item 6: "Nothing ×", then a "Step results" group, as in Steps and the Sentence clause.
        expect(items[0]).toMatchObject({ id: 'none' });
        expect(items[0]!.icon).toBeDefined();
        expect(items[0]!.category).toBeUndefined();
        const results = items.filter((item) => item.id.startsWith('result:'));
        expect(results.length).toBeGreaterThan(0);
        expect(results.every((item) => item.category === 'workflows.input.stepResults' && item.icon !== undefined)).toBe(true);
    });

    // WF-ACCEPT-1118B item 4 (lab round 1116c sent-v-result): the chosen result's footer reads "Field · The whole result",
    // and the menu keeps its own content width in Steps as in the Sentence clause (not the page row's width).
    it('names the chosen result\'s footer "Field" and sizes the menu to its content in both presentations', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'footer', name: 'Review' });
        const blockId = draft.blocks[0]!.id;
        const chosen = { ...draft, finalOutput: { kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path: [] } };
        for (const presentation of ['field', 'chip'] as const) {
            const screen = await renderScreen(<WorkflowFinalOutputEditor draft={chosen} onChange={vi.fn()} presentation={presentation} testIDPrefix="output" />);
            const select = screen.root.findByType(DropdownMenu);
            expect(select.props.matchTriggerWidth).toBe(false);
            await act(async () => select.props.onOpenChange(true));
            expect(screen.getTextContent()).toContain('workflows.page.inspector.resultFields.field');
            expect(screen.getTextContent()).not.toContain('workflows.finalOutput.fieldPath');
            expect(screen.findByTestId('output-final-output-path')?.props.placeholder).toBe('workflows.finalOutput.wholeResult');
            await screen.unmount();
        }
    });

    // WF-ACCEPT-1119 item 9 (lab round 1116 page-proposed Result row): the chosen value reads as the document's ↵ reference
    // token inside the field select, as the prompt and Message rows draw it; "Nothing" stays plain words.
    it('draws the chosen result as the reference token inside its field select, and Nothing as words', async () => {
        const { WorkflowValueReferenceToken } = await import('./WorkflowStepDataEditor');
        const draft = setWorkflowFinalOutput(createWorkflowEditorDraft({ draftId: 'token', name: 'Review' }), null);
        const blockId = draft.blocks[0]!.id;
        const finalOutput = { kind: 'result' as const, producer: { blockId, scope: { kind: 'current' as const } }, path: [] };
        const screen = await renderScreen(<WorkflowFinalOutputEditor draft={{ ...draft, finalOutput }} onChange={vi.fn()} testIDPrefix="output" />);
        const trigger = screen.findByTestId('output-final-output-trigger')!;
        expect(trigger.findAllByType(WorkflowValueReferenceToken)).toHaveLength(1);
        await screen.update(<WorkflowFinalOutputEditor draft={draft} onChange={vi.fn()} testIDPrefix="output" />);
        expect(screen.findByTestId('output-final-output-trigger')!.findAllByType(WorkflowValueReferenceToken)).toHaveLength(0);
        expect(screen.getTextContent()).toContain('workflows.finalOutput.none');
    });

    it.each([
        { branchId: 'internal-qa', label: 'QA_checks' },
        { branchId: 'internal-second', label: t('workflows.page.inspector.lane', { position: 2 }) },
    ])('names $branchId in both pickers and retains its label when reopened', async ({ branchId, label }) => {
        const document = { text: 'Run checks', references: [], attachments: [] };
        const step = (id: string) => ({ kind: 'step' as const, id, document, input: [], result: { kind: 'text' as const } });
        const draft = createWorkflowEditorDraft({ draftId: 'parallel-output', blocks: [
            { kind: 'parallel', id: 'checks', failurePolicy: 'fail_stop', branches: [
                { id: 'internal-qa', name: 'QA_checks', blocks: [step('qa-check')] },
                { id: 'internal-second', blocks: [step('second-check')] },
            ] },
            step('use-checks'),
        ] });
        const reference = { kind: 'result' as const, producer: { blockId: branchId, scope: { kind: 'current' as const } }, path: [] };
        const reportChanged = vi.fn();
        const inputChanged = vi.fn();
        const reportId = `result:${branchId}`;
        const inputId = JSON.stringify(reference);
        const renderPickers = (report: WorkflowEditorDraft, binding: typeof reference | null) => <>
            <WorkflowFinalOutputEditor draft={report} onChange={reportChanged} presentation="chip" testIDPrefix="output" />
            <WorkflowValuePicker draft={report} consumerBlockId="use-checks" reference={binding}
                onChange={inputChanged} label="Earlier result" testID="later" />
        </>;
        const screen = await renderScreen(renderPickers(draft, null));
        const [report, input] = screen.root.findAllByType(DropdownMenu);
        await act(async () => report!.props.onSelect(reportId));
        await act(async () => input!.props.onSelect(inputId));
        expect(reportChanged.mock.lastCall?.[0]).toEqual(reference);
        expect(inputChanged.mock.lastCall?.[0]).toEqual(reference);
        await screen.unmount();

        const reopened = await renderScreen(renderPickers(
            setWorkflowFinalOutput(draft, reportChanged.mock.lastCall?.[0]), inputChanged.mock.lastCall?.[0],
        ));
        expect(reopened.findByTestId('output-final-output-trigger')?.props.accessibilityLabel).toContain(label);
        expect(reopened.findByTestId('later-trigger')?.props.accessibilityLabel).toContain(label);
        expect(reopened.getTextContent()).not.toContain('workflows.contentUnavailable');
        const [reopenedReport, reopenedInput] = reopened.root.findAllByType(DropdownMenu);
        expect(reopenedReport!.props.selectedId).toBe(reportId);
        expect(reopenedInput!.props.selectedId).toBe(inputId);
        expect(reopenedReport!.props.items).toContainEqual(expect.objectContaining({ id: reportId, title: label }));
        expect(reopenedInput!.props.items).toContainEqual(expect.objectContaining({ id: inputId, title: label }));
    });

    it('keeps an unavailable authored producer visible without rewriting it', async () => {
        const draft = createWorkflowEditorDraft({ draftId: 'missing', name: 'Review' });
        const finalOutput = { kind: 'result' as const, producer: { blockId: 'removed', scope: { kind: 'current' as const } }, path: ['summary'] };
        const onChange = vi.fn();
        const screen = await renderScreen(<WorkflowFinalOutputEditor draft={{ ...draft, finalOutput }} onChange={onChange} testIDPrefix="output" />);
        const select = screen.root.findByType(DropdownMenu);
        expect(select.props.items.find((item: { id: string }) => item.id === 'result:removed')).toMatchObject({ disabled: true });
        expect(select.props.selectedId).toBe('result:removed');
        expect(onChange).not.toHaveBeenCalled();
    });

    it('retains an in-progress dotted path while the controlled result binding updates', async () => {
        const initial = createWorkflowEditorDraft({ draftId: 'path', name: 'Review' });
        let current: WorkflowEditorDraft = { ...initial, finalOutput: { kind: 'result',
            producer: { blockId: initial.blocks[0]!.id, scope: { kind: 'current' } }, path: [] } };
        let replacePath = (_path: (string | number)[]) => {};
        function Host() {
            const [draft, setDraft] = React.useState(current);
            replacePath = (path) => setDraft({ ...draft, finalOutput: { ...current.finalOutput!, path } });
            return <WorkflowFinalOutputEditor draft={draft} testIDPrefix="path" onChange={(finalOutput) => {
                if (!finalOutput) return;
                current = { ...draft, finalOutput };
                setDraft(current);
            }} />;
        }
        const screen = await renderScreen(<Host />);
        await act(async () => screen.root.findByType(DropdownMenu).props.onOpenChange(true));
        const input = () => screen.findByTestId('path-final-output-path')!;
        await act(async () => input().props.onChangeText('summary'));
        await act(async () => input().props.onChangeText('summary.'));
        expect(input().props.value).toBe('summary.');
        await act(async () => input().props.onChangeText('summary.items.0'));
        expect(current.finalOutput?.path).toEqual(['summary', 'items', 0]);
        await act(async () => replacePath(['replacement']));
        expect(input().props.value).toBe('replacement');
    });
});
