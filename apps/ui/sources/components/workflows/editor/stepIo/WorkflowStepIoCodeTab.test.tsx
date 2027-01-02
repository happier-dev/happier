import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CodeEditorProps } from '@/components/ui/code/editor/codeEditorTypes';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { createWorkflowEditorReadable } from '../workflowEditorDraftStore';

// The code editor is a platform surface (Monaco / a WebView) that cannot mount in the test renderer.
vi.mock('@/components/ui/code/editor/CodeEditor', () => ({
    CodeEditor: (props: CodeEditorProps) => React.createElement('MockCodeEditor', props),
}));

const { WorkflowStepIoCodeTab } = await import('./WorkflowStepIoCodeTab');

async function renderTab(code: string, options: Readonly<{
    timeoutMs?: number;
    placement?: 'machine' | 'sandbox';
    machineLabel?: string;
    editable?: boolean;
}> = {}) {
    const draft = createWorkflowEditorDraft({
        draftId: 'triage',
        name: 'Triage',
        blocks: [{
            kind: 'code',
            id: 'fetch',
            name: 'Fetch',
            code,
            input: [],
            ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        }],
    });
    const draftStore = createWorkflowEditorReadable(draft);
    const onChange = vi.fn(draftStore.set);
    const screen = await renderScreen(
        <WorkflowStepIoCodeTab
            draftStore={draftStore}
            blockId="fetch"
            onChange={onChange}
            editable={options.editable !== false}
            {...(options.placement === undefined ? {} : { placement: options.placement })}
            {...(options.machineLabel === undefined ? {} : { machineLabel: options.machineLabel })}
            testIDPrefix="io"
        />,
    );
    return { screen, onChange };
}

describe('WorkflowStepIoCodeTab', () => {
    afterEach(standardCleanup);

    it('names the Machine it runs on once, and says when a sandbox uses its own compute', async () => {
        const onMachine = await renderTab('return {};', { machineLabel: 'dev-box' });
        expect(onMachine.screen.getTextContent().split('dev-box')).toHaveLength(2);
        standardCleanup();

        const sandbox = await renderTab('return {};', { placement: 'sandbox', machineLabel: 'dev-box' });
        expect(sandbox.screen.getTextContent()).not.toContain('dev-box');
        expect(sandbox.screen.getTextContent()).toContain('Uses sandbox compute');
        expect(sandbox.screen.getTextContent().toLowerCase()).not.toContain('free');
    });

    it('writes edits and exact time limits at once, then returns to the default when cleared', async () => {
        const { screen, onChange } = await renderTab('return 1;', { timeoutMs: 5_000 });
        const editor = screen.root.findByType('MockCodeEditor' as never);
        expect(editor.props).toMatchObject({ value: 'return 1;', language: 'javascript', changeDebounceMs: 0 });
        expect(screen.findHostByTestId('io-code-timeout')?.props.value).toBe('5 s');

        React.act(() => { editor.props.onChange('return 2;'); });
        expect(onChange.mock.lastCall?.[0].blocks[0]).toMatchObject({ code: 'return 2;', timeoutMs: 5_000 });

        await React.act(async () => { screen.changeTextByTestId('io-code-timeout', '1.501 s'); });
        expect(onChange.mock.lastCall?.[0].blocks[0]).toMatchObject({ code: 'return 2;', timeoutMs: 1501 });

        await React.act(async () => { screen.changeTextByTestId('io-code-timeout', ''); });
        expect(onChange.mock.lastCall?.[0].blocks[0]).not.toHaveProperty('timeoutMs');
        expect(screen.findHostByTestId('io-code-timeout')?.props).toMatchObject({ value: '', placeholder: '30 seconds' });
    });

    it('exposes the time limit as read-only when inspecting a Code step', async () => {
        const { screen } = await renderTab('return 1;', { timeoutMs: 1501, editable: false });
        expect(screen.findHostByTestId('io-code-timeout')?.props).toMatchObject({
            value: '1501 ms',
            editable: false,
        });
    });

    it('labels calls selected at runtime and shows the approval note', async () => {
        const { screen } = await renderTab('return await tools.call(input);');
        expect(screen.getTextContent()).toContain('Tool chosen at runtime');
        expect(screen.getTextContent()).toContain('still follows your approval settings');
        expect(screen.findByTestId('io-code-tools-empty')).toBeNull();
    });

    it('lists the calls it found with what still guards them, or says there are none', async () => {
        const used = await renderTab('return await happier["workflows.run.list"]({});');
        expect(used.screen.getTextContent()).toContain('workflows.run.list');
        expect(used.screen.getTextContent()).toContain('still follows your approval settings');
        standardCleanup();

        const none = await renderTab('return {};');
        expect(none.screen.findByTestId('io-code-tools-empty')).not.toBeNull();
    });
});
