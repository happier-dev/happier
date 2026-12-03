import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { Item } from '@/components/ui/lists/Item';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/modal/ModalProvider', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { WorkflowSubjectRuns } = await import('./WorkflowSubjectRuns');

afterEach(() => standardCleanup());

describe('Workflow runs for a selected subject', () => {
    it('updates one Run row per changed Run and presses through the current page handler', async () => {
        const runs = Array.from({ length: 25 }, (_, index) => createWorkflowRunSummaryFixture({ id: `run-${index}` }));
        const counter = createCommittedFiberRenderCounter();
        let root: ReturnType<typeof readTestRendererRoot> | undefined;
        const open = vi.fn();
        const loadMore = vi.fn();
        const render = (page: typeof runs) => <React.Profiler id="subject-runs"
            onRender={() => { if (root) counter.onCommitRoot(root()); }}>
            <WorkflowSubjectRuns read={{ kind: 'ready', runs: page, metadataByRunId: {}, hasMore: false }}
                onOpenRun={id => open(page.find(run => run.id === id))} onOpenWait={loadMore} onLoadMore={loadMore} />
        </React.Profiler>;
        const screen = await renderScreen(render(runs));
        root = readTestRendererRoot(screen.tree.root);
        const changed = { ...runs[0]!, state: 'failed' as const };
        counter.start();
        await screen.update(render([changed, ...runs.slice(1)]));
        counter.stop();
        expect(counter.read().rendersFor(Item)).toBe(1);
        await act(async () => screen.findByTestId('workflow-subject-runs:run-0')!.props.onPress());
        expect(open).toHaveBeenCalledExactlyOnceWith(changed);
    });

    it('opens the exact Run and only asks to start a workflow after a press', async () => {
        const open = vi.fn();
        const start = vi.fn();
        const loadMore = vi.fn();
        const run = createWorkflowRunSummaryFixture({ id: 'run-release-checks' });
        const screen = await renderScreen(<WorkflowSubjectRuns
            read={{ kind: 'ready', runs: [run], metadataByRunId: {}, hasMore: true }}
            onOpenRun={open} onOpenWait={vi.fn()} onStart={start} onLoadMore={loadMore}
        />);

        expect(open).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(loadMore).not.toHaveBeenCalled();
        const row = screen.findByTestId('workflow-subject-runs:run-release-checks');
        expect(row).not.toBeNull();
        await act(async () => row!.props.onPress());
        expect(open).toHaveBeenCalledExactlyOnceWith(run.id);
        await act(async () => screen.findByTestId('workflow-subject-runs:start')!.props.onPress());
        expect(start).toHaveBeenCalledTimes(1);
        await act(async () => screen.findByTestId('workflow-subject-runs:more')!.props.onPress());
        expect(loadMore).toHaveBeenCalledTimes(1);
    });

    it('keeps already read Runs visible offline and hides request controls until it reconnects', async () => {
        const start = vi.fn();
        const open = vi.fn();
        const run = createWorkflowRunSummaryFixture({ id: 'run-release-checks' });
        const screen = await renderScreen(<WorkflowSubjectRuns
            read={{ kind: 'offline', runs: [run], metadataByRunId: {}, hasMore: true }}
            onOpenRun={open} onOpenWait={vi.fn()} onStart={start} onLoadMore={vi.fn()}
        />);

        expect(screen.findByTestId('workflow-subject-runs:run-release-checks')).not.toBeNull();
        expect(screen.findByTestId('workflow-subject-runs:offline')).not.toBeNull();
        expect(screen.findByTestId('workflow-subject-runs:start')).toBeNull();
        expect(screen.findByTestId('workflow-subject-runs:more')).toBeNull();
    });

    it('opens the exact wait from the admitted page and removes it when the page settles it', async () => {
        const run = createWorkflowRunSummaryFixture({ id: 'run-release-checks' });
        const index = createWorkflowInvocationIndexFixture({ id: 'request-release-approval', runId: run.id, lifecycle: 'waiting_for_review' });
        const wait = WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: 1, progress: {
            kind: 'happier.workflow-progress.v1', blockKind: 'wait', invocationPath: { blockId: 'approval', scope: [] },
            attempt: index.attempt, logicalInvocationRecordId: index.id, wait: { waitKind: 'Release approval' },
            input: { document: { text: 'Can we release?', references: [], attachments: [] }, input: [] },
        } });
        const openWait = vi.fn();
        const callbacks = { onOpenRun: vi.fn(), onOpenWait: openWait, onStart: vi.fn(), onLoadMore: vi.fn() };
        const page = { kind: 'ready' as const, runs: [run], metadataByRunId: {}, hasMore: false };
        const screen = await renderScreen(<WorkflowSubjectRuns read={{ ...page, activeWaits: [wait] }} {...callbacks} />);

        const label = { accessibilityLabel: 'workflows.destination.history.review. Can we release?' };
        const ask = screen.findAllByProps(label).find(node => typeof node.props.onPress === 'function');
        expect(ask).toBeDefined();
        await act(async () => ask!.props.onPress());
        expect(openWait).toHaveBeenCalledExactlyOnceWith(run.id, index.id);

        await screen.update(<WorkflowSubjectRuns read={{ ...page, activeWaits: [] }} {...callbacks} />);
        expect(screen.findAllByProps(label)).toHaveLength(0);
        expect(screen.findByTestId(`workflow-subject-runs:${run.id}`)).not.toBeNull();
    });
});
