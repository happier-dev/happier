import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunItemsFixture } from '@/dev/testkit/fixtures/workflowRunItemsFixture';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { ModalProvider } from '@/modal';

import { WorkflowRunContent } from './WorkflowRunContent';
import { WorkflowRunItems, workflowGoesOverItems } from './WorkflowRunItems';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in items test'); },
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsModuleMock } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsModuleMock();
});
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key, params) => (params ? `${key}(${Object.values(params).join(', ')})` : key) });
});
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});

afterEach(async () => { await standardCleanup(); });

async function renderItems(fixture: ReturnType<typeof createWorkflowRunItemsFixture>, overrides: Partial<React.ComponentProps<typeof WorkflowRunContent>> = {}) {
    return renderScreen(<WorkflowRunContent run={fixture.run} definition={fixture.definition} invocations={fixture.invocations}
        invocationEvidenceById={fixture.invocationEvidenceById} canInspectExecution invocationsLoaded invocationHistoryComplete
        selectedInvocationId={null} onSelectInvocation={() => {}} firstFailedInvocationId={null} firstFailedInvocationResolution="resolved"
        view="items" onChangeView={() => {}} {...overrides} />, {
        wrapper: ({ children }) => <ModalProvider><AppPaneProvider>{children}</AppPaneProvider></ModalProvider>,
    });
}

describe('the items of a Run on its page', () => {
    it('counts only successful items against the recorded total and opens the exact step of a failed one', async () => {
        const onOpenItem = vi.fn();
        const { invocations, invocationEvidenceById } = createWorkflowRunItemsFixture({ total: 6, states: ['completed', 'failed', 'running', 'waiting_for_review'] });
        // Drawn on its own: inside the Run's page a card mounts once its place on screen has been measured.
        const screen = await renderScreen(<WorkflowRunItems invocations={invocations} invocationEvidenceById={invocationEvidenceById} canInspectExecution
            flowProjection={null} agentMarkForNode={() => null} historyComplete runEnded={false} phone onOpenItem={onOpenItem} testID="workflow-run-items" />);
        const text = screen.getTextContent(screen.findHostByTestId('workflow-run-items-group:pieces')!);
        expect(text).toContain('workStatus.items.done(1, 6)');
        // Items without a record have not started: they wait under their number.
        expect(text).toContain('workStatus.items.number(6)');
        const at = (word: string) => text.indexOf(word);
        expect(at('workStatus.pieces.needs_you')).toBeLessThan(at('Espresso cup, chalk'));
        expect(at('Espresso cup, chalk')).toBeLessThan(at('workStatus.pieces.working'));
        // It didn't come about and nobody goes on with it: it stopped, and its card says that it failed.
        expect(at('workStatus.pieces.stopped')).toBeLessThan(at('Espresso cup, sea'));
        expect(at('Espresso cup, sea')).toBeLessThan(at('workflows.invocationState.failed'));
        await screen.pressByTestIdAsync('workflow-run-items-card:1');
        expect(onOpenItem).toHaveBeenCalledWith('item-1-write');
    });

    it('keeps items nobody read yet out of every column and says how many there are', async () => {
        const onLoadMoreInvocations = vi.fn();
        const screen = await renderItems(createWorkflowRunItemsFixture({ total: 240, states: ['completed', 'running'] }),
            { invocationHistoryComplete: false, onLoadMoreInvocations });
        const text = screen.getTextContent(screen.findHostByTestId('workflow-run-items-group:pieces')!);
        expect(text).toContain('workStatus.items.done(1, 240)');
        expect(text).toContain('workStatus.items.more(238)');
        expect(text).not.toContain('workStatus.items.number(');
        await screen.pressByTestIdAsync('workflow-run-items-load-more');
        expect(onLoadMoreInvocations).toHaveBeenCalledOnce();
    });

    it('shows the executed item in Done and leaves a withheld item unread in a complete history', async () => {
        const { createTestWorkflowCoordinator, createInMemoryWorkflowCoordinatorStore } =
            await import('../../../../../cli/src/daemon/workflows/workflowCoordinator.testkit');
        const { definition: authored } = createWorkflowRunItemsFixture({ total: 0, states: [] });
        const loop = authored.blocks[0]!;
        if (loop.kind !== 'loop' || loop.repetition.kind !== 'items') throw new Error('Expected an item loop');
        const definition = {
            ...authored,
            inputs: [{ name: 'items', valueType: 'json' as const, required: false, default: ['Authored cup'] }],
            defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            blocks: [{ ...loop, repetition: { ...loop.repetition, items: { kind: 'input' as const, name: 'items' } } }],
        };
        const store = createInMemoryWorkflowCoordinatorStore();
        const coordinator = createTestWorkflowCoordinator({
            store,
            resolveWorkspace: async () => ({ ok: true, workspace: { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' } }),
            executeStep: async () => ({ kind: 'completed', result: 'checked' }),
        });
        expect(await coordinator.run({ runId: 'live-items', definition, inputs: { items: ['Executed cup', 'Private vase'] },
            executionTarget: { kind: 'session' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
        })).toMatchObject({ state: 'succeeded' });
        const rows = await Promise.all(store.list().map(row => store.readInvocationBindingRow(row.recordId)));
        const invocations = rows.flatMap(row => row ? [row.index] : []);
        // The authorized index is complete, but access to the second protected frame was withheld.
        const evidence = new Map(rows.flatMap(row => row && !(row.progress.frame?.source.kind === 'item'
            && row.progress.frame.source.index === '1') ? [[row.index.id, row] as const] : []));
        const screen = await renderScreen(<WorkflowRunItems invocations={invocations} invocationEvidenceById={evidence} canInspectExecution
            flowProjection={null} agentMarkForNode={() => null} historyComplete runEnded phone
            onOpenItem={() => {}} testID="workflow-run-items" />);
        const group = screen.findHostByTestId('workflow-run-items-group:pieces')!;
        const text = screen.getTextContent(group);
        expect(text).toContain('Executed cup');
        const done = screen.findHostByTestId('workflow-run-items-board:column:done')!;
        expect(screen.getTextContent(done)).toContain('workStatus.pieces.done');
        expect(text.indexOf('workStatus.pieces.done')).toBeLessThan(text.indexOf('Executed cup'));
        expect(text).not.toMatch(/Authored cup|Private vase/);
        expect(text).toContain('workStatus.items.more(1)');
        expect(screen.findHostByTestId('workflow-run-items-card:1')).toBeNull();
    });

    it('is offered only by a Run whose definition goes over items', () => {
        const { definition } = createWorkflowRunItemsFixture({ total: 1, states: [] });
        const plain = createWorkflowDefinitionFixture({ blocks: definition.blocks.flatMap(block => block.kind === 'loop' ? block.body : [block]) });
        expect(workflowGoesOverItems(definition)).toBe(true);
        expect(workflowGoesOverItems(plain)).toBe(false);
        expect(workflowGoesOverItems(plain, { child: definition })).toBe(true);
    });
});
