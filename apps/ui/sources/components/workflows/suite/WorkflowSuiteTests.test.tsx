import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import type { WorkflowRunAddressedSummariesResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { validateWorkflowEditorDraft } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { useControlledWorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';
import type { WorkflowRunWindow } from '../library/workflowLibraryReads';
import { describeWorkflowSuiteTestStatus } from '../run/workflowSuiteResult';
import { WorkflowSuitePage } from './WorkflowSuitePage';
import { WorkflowSuiteTests } from './WorkflowSuiteTests';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/workflows' }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { executeWorkflowAction } = vi.hoisted(() => ({ executeWorkflowAction: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => executeWorkflowAction,
}));

type SuiteRun = Parameters<typeof createWorkflowSuiteRunFixture>[0];
const DRAFT = { ...createWorkflowEditorDraft({ draftId: 'suite', name: 'Shop', blocks: ['signIn', 'search', 'checkout'].map((id) =>
    ({ kind: 'workflow', id, name: id, workflowRef: 'builtin:keep-going', input: {} })) }), purpose: 'suite' as const };

/** `runs`: newest first, as the list of last Runs hands them over. */
function Suite(props: Readonly<{ runs: readonly SuiteRun[] }>) {
    const made = props.runs.map((run) => createWorkflowSuiteRunFixture(run));
    return <WorkflowSuiteTests draftStore={useControlledWorkflowEditorDraftStore(DRAFT)} onChange={() => {}} onBlockRemoved={undefined} onSelect={() => {}}
        onOpenStep={() => {}} onEditSteps={() => {}} editable={false} issues={new Map()} composerScope={{ kind: 'machine', machineId: 'm1' }}
        runs={made.map(({ run }) => ({ id: run.id, summary: run }))} results={new Map(made.map(({ run, memberResults }) => [run.id, memberResults]))}
        currentWorkflowRef={null} accountLifetime={null} testIDPrefix="tests" />;
}
const FULL: SuiteRun = { id: 'full', state: 'failed', tests: [{ id: 'signIn', outcome: 'passed' }, { id: 'search', outcome: 'flaky' }, { id: 'checkout', outcome: 'failed' }] };

async function readLines(runs: readonly SuiteRun[]) {
    const screen = await renderScreen(<Suite runs={runs} />);
    return ['signIn', 'search', 'checkout'].map((id) => String(screen.findHostByTestId(`tests-line-${id}`)?.props.accessibilityLabel).split(' · '));
}

afterEach(() => standardCleanup());

it('keeps what a test last came to when the newest Run left it out', async () => {
    const full = await readLines([FULL]);
    expect(full.map((words) => words.length)).toEqual([2, 2, 2]);
    // "Run failed tests again": the two others are skipped there, and so is a Run stopped before its first test.
    const again = await readLines([
        { id: 'stopped', state: 'cancelled', tests: [{ id: 'signIn', outcome: 'not_run' }, { id: 'search', outcome: 'not_run' }, { id: 'checkout', outcome: 'not_run' }] },
        { id: 'again', state: 'succeeded', tests: [{ id: 'signIn', outcome: 'not_chosen' }, { id: 'search', outcome: 'not_chosen' }, { id: 'checkout', outcome: 'passed' }] },
        FULL,
    ]);
    const [passed, flaky] = [full[0]![1], full[1]![1]];
    expect(again.map((words) => words[1])).toEqual([passed, flaky, passed]);
    // Only the spoken name says the result is older; the row keeps its few words.
    expect(again.map((words) => words.length)).toEqual([3, 3, 3]);
});

it('shows one chosen test beside the older results, and an empty ring where a test never ran', async () => {
    const [signIn, search, checkout] = await readLines([
        { id: 'one', state: 'failed', tests: [{ id: 'search', outcome: 'failed' }] },
        { id: 'before', state: 'succeeded', tests: [{ id: 'signIn', outcome: 'passed' }, { id: 'search', outcome: 'passed' }, { id: 'checkout', outcome: 'not_chosen' }] },
    ]);
    const failed = (await readLines([FULL]))[2]![1];
    expect([signIn!.length, search, checkout]).toEqual([3, ['search', failed], ['checkout']]);
});

it('shows the older result for an omitted test while the suite Run history is collapsed', async () => {
    const runs = [0, 1, 2, 3].map((index) => createWorkflowSuiteRunFixture({
        id: `00000000-0000-4000-8000-00000000000${index}`,
        state: index === 3 ? 'failed' : 'succeeded',
        tests: index === 3 ? FULL.tests : [{ id: 'signIn', outcome: 'passed' }],
    }));
    const summaries: WorkflowRunAddressedSummariesResultV1['runSummaries'] = runs.map(({ run, memberResults }) => ({
        runId: run.id, purpose: 'suite', workspaceRefId: '00000000-0000-4000-8000-000000000099', memberResults: [...memberResults],
    }));
    executeWorkflowAction.mockReset();
    executeWorkflowAction.mockImplementation(async (actionId: string, input: { runIds: string[] }) => {
        expect(actionId).toBe('workflow.run.summaries');
        return { ok: true, result: { runSummaries: summaries.filter(({ runId }) => input.runIds.includes(runId)) } };
    });
    const accountLifetime = {
        scope: { serverId: 'server-1', accountId: 'account-1' },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    } satisfies ServerAccountScopeLifetime;
    const window: WorkflowRunWindow = {
        accountLifetime, serverId: 'server-1', status: 'loaded', failure: null,
        rows: runs.map(({ run }) => ({ id: run.id, summary: run, revision: run.revision, updatedAt: Date.parse(run.updatedAt), metadata: null, automation: null })),
        runIds: runs.map(({ run }) => run.id), failureNewsRunIds: [], knownAt: 1,
        hasMore: false, loadingMore: false, loadMoreFailed: false,
        retry: async () => undefined, loadMore: async () => undefined,
    };
    function Page() {
        return <WorkflowSuitePage draftStore={useControlledWorkflowEditorDraftStore(DRAFT)} readValidation={validateWorkflowEditorDraft}
            revealIssues={false} onChange={() => {}} onSelectBlock={() => {}} onOpenStep={() => {}} onEditSteps={() => {}}
            onOpenSuiteSettings={() => {}} editable={false} authoringFacts={undefined} composerScope={{ kind: 'machine', machineId: 'm1' }}
            currentWorkflowRef={null} accountLifetime={null} repositoryRuns={window} place={null} startingPlace={null} triggers={null} testIDPrefix="history" />;
    }

    const screen = await renderScreen(<Page />);
    expect(screen.findHostByTestId('history-suite-runs-all')).toBeTruthy();
    expect(screen.findHostByTestId(`history-suite-runs-${runs[3]!.run.id}`)).toBeFalsy();
    const label = screen.findHostByTestId('history-suite-tests-line-checkout')?.props.accessibilityLabel;
    expect(label).toContain(describeWorkflowSuiteTestStatus('failed').label);
    expect(executeWorkflowAction).toHaveBeenCalledTimes(1);
    expect(executeWorkflowAction).toHaveBeenCalledWith('workflow.run.summaries', { runIds: window.runIds }, expect.anything());
});
