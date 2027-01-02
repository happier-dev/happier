import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_WORKFLOW_CATALOG_V1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { Item } from '@/components/ui/lists/Item';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { describeWorkflowRunState } from '../presentation/workflowLifecyclePresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

const { getRun, push } = vi.hoisted(() => ({ getRun: vi.fn(), push: vi.fn() }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/sync/domains/workflows/workflowRunDetailActions', () => ({
    createWorkflowRunDetailActions: ({ accountLifetime }: { accountLifetime: ServerAccountScopeLifetime }) => ({
        getRun: (id: string, signal: AbortSignal, options: { includeUsage: boolean }) => getRun(accountLifetime, id, signal, options),
    }),
}));

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/modal/ModalProvider', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { WorkflowSubjectRuns } = await import('./WorkflowSubjectRuns');

const { WorkflowTaskTakeRun } = await import('./WorkflowTaskTakeRun');

afterEach(() => standardCleanup());

it('shows the Workflow that took the Task only after the current viewer opens that exact Run', async () => {
    const lifetime = (accountId: string): ServerAccountScopeLifetime => ({
        scope: { serverId: 'home', accountId },
        isCurrent: () => true,
        onRetire: () => ({ dispose() {} }),
    });
    const allowed = lifetime('owner');
    const denied = lifetime('other-viewer');
    primeServerFeaturesSnapshot({ serverId: allowed.scope.serverId, snapshot: {
        status: 'ready', features: createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }),
    } });
    const running = createWorkflowRunSummaryFixture({ id: 'private-fix-run' });
    const finished = createWorkflowRunSummaryFixture({ id: running.id, state: 'succeeded', revision: 2,
        updatedAt: '2026-09-08T10:01:00.000Z', finishedAt: '2026-09-08T10:01:00.000Z' });
    const detail = createWorkflowRunStepsFixture({
        runId: running.id, title: 'Private Fix', revision: running.revision, definition: BUILTIN_WORKFLOW_CATALOG_V1[0]!.definition,
    });
    let run = running;
    getRun.mockImplementation(async (viewer: ServerAccountScopeLifetime) => {
        if (viewer === denied) throw new Error('run_access_denied');
        return { ...detail, run };
    });

    const screen = await renderScreen(<WorkflowTaskTakeRun runId={run.id} accountLifetime={allowed} />);
    const row = 'workflow-task-started-by';
    const fact = (summary: typeof running) => ({ testID: row, title: 'sessionsList.library.startedBy',
        subtitle: `Private Fix · ${describeWorkflowRunState(summary).label}` });
    expect(screen.findAllByProps(fact(running)).length).toBeGreaterThan(0);
    expect(screen.findByTestId(`workflow-subject-runs:${run.id}`)).toBeNull();
    await act(async () => screen.findByTestId(row)!.props.onPress());
    expect(push).toHaveBeenCalledOnce();

    run = finished;
    await act(async () => publishHomeAccountChange(allowed.scope.serverId, [`workflow-run:${run.id}`]));
    expect(screen.findAllByProps(fact(finished)).length).toBeGreaterThan(0);

    await screen.update(<WorkflowTaskTakeRun runId={run.id} accountLifetime={denied} />);
    expect(getRun.mock.calls.map(([viewer, id, , options]) => ({ viewer, id, options }))).toEqual([
        { viewer: allowed, id: run.id, options: { includeUsage: false } },
        { viewer: allowed, id: run.id, options: { includeUsage: false } },
        { viewer: denied, id: run.id, options: { includeUsage: false } },
    ]);
    expect(screen.findByTestId('workflow-subject-runs')).toBeNull();
    expect(screen.findByTestId(row)).toBeNull();
});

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
