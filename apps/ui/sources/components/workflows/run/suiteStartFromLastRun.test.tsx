import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowSuiteRunFixture } from '@/dev/testkit/fixtures/workflowSuiteRunFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { authoringMemoryDefaults } from '@/sync/store/domains/authoringMemory';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

/** The choice of a suite's tests knows its last Run: of a file in a repository that is the last Run of this very copy. */

const router = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => router.module);
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }));
const windowSize = vi.hoisted(() => ({ width: 800, height: 900, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' },
    { Dimensions: { get: () => windowSize }, useWindowDimensions: () => windowSize }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// The DOM menu SDK is outside the native renderer; Modal state stays real.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: async () => { throw new Error('Machine RPC unavailable in this fixture'); },
}));
// React Test Renderer has no DOM anchor or portal.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal,
        { maxHeight: 800, maxWidth: 520, placement: 'bottom' }));
// The computer and Home answer Actions here; every decision of the App stays real.
const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => execute,
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { WorkflowRunComposer } = await import('./WorkflowRunComposer');
const { WorkflowStartDetailsBody } = await import('./WorkflowStartDetails');
const { useNewSessionWorkflowStart } = await import('@/components/sessions/new/hooks/useNewSessionWorkflowStart');

const SUITE = 'repo:.happier/workflows/nightly.yaml';
const PROJECT = { machineId: 'machine-1', directory: '/repo', workspaceRefId: 'shop' };
const SOURCE = { kind: 'repo', workflow: SUITE } as const;
const LAST = '00000000-0000-4000-8000-000000000005';
const recorded = createWorkflowSuiteRunFixture({ id: LAST, state: 'failed', tests: [
    { id: 'search', name: 'Search', outcome: 'passed' },
    { id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed' }, { outcome: 'failed' }] },
] });
const DEFINITION = { ...recorded.definition, inputs: [{ name: 'account', valueType: 'string' as const, required: false }],
    defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } };

/** Newest first: what this computer ran lately. Only the last two are the copy on `main` in this folder. */
const run = (index: number, state: 'running' | 'failed' | 'succeeded', sourceWorkflow: Readonly<{ workflow: string; branch?: string; checkout?: object }>, where: object = {}) => createWorkflowRunSummaryFixture({
    id: `00000000-0000-4000-8000-00000000000${index}`, state, machineId: PROJECT.machineId, ownerAccountId: 'account-a', origin: { kind: 'direct' },
    sourceWorkflow: { digest: 'a'.repeat(64), path: sourceWorkflow.workflow.slice('repo:'.length), ...sourceWorkflow }, ...where } as Parameters<typeof createWorkflowRunSummaryFixture>[0]);
const checkout = (workspaceId: string) => ({ projectKey: 'shop',
    workspace: { serverId: 'srv-home', machineId: PROJECT.machineId, workspaceId, rootPath: `/${workspaceId}` } });
let runs: ReturnType<typeof run>[] = [];

const calls = (actionId: string) => execute.mock.calls.filter(([id]) => id === actionId).map(([, input]) => input);
let previousAppliedSnapshot = getAppliedActiveServerSnapshot();
let previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
function Wrapper({ children }: React.PropsWithChildren) {
    return <AppPaneProvider><ModalProvider>{children}</ModalProvider></AppPaneProvider>;
}

beforeEach(async () => {
    previousAppliedSnapshot = getAppliedActiveServerSnapshot();
    previousRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
    await home.reset();
    const serverId = await home.addHome({ name: 'Repository starts', serverUrl: 'https://repository-starts.test', accountId: 'account-a' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    installShippedNativeFrameScheduler();
    storage.setState({ profileScope: { serverId, accountId: 'account-a' }, settingsScope: { serverId, accountId: 'account-a' },
        settingsVersion: 1, isDataReady: true, isSessionDraftsReady: true, settings: settingsDefaults, authoringMemory: authoringMemoryDefaults,
        machines: { 'machine-1': createMachineFixture({ id: 'machine-1' }) }, machineListByServerId: {} });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: PROJECT.workspaceRefId, projectKey: 'shop', serverId,
        machineId: PROJECT.machineId, rootPath: PROJECT.directory, label: null, createdAtMs: 1, lastOpenedAtMs: null }] });
    runs = [
        run(1, 'failed', { workflow: SUITE, branch: 'feature', checkout: checkout('shop') }),
        run(2, 'failed', { workflow: SUITE, branch: 'main', checkout: checkout('another-folder') }),
        run(3, 'failed', { workflow: 'repo:.happier/workflows/other.yaml', branch: 'main', checkout: checkout('shop') }),
        run(4, 'running', { workflow: SUITE, branch: 'main', checkout: checkout('shop') }),
        run(5, 'failed', { workflow: SUITE, branch: 'main', checkout: checkout('shop') }),
        run(6, 'succeeded', { workflow: SUITE, branch: 'main', checkout: checkout('shop') }),
    ];
    execute.mockReset().mockImplementation(async (actionId: string, input: Record<string, unknown>) => {
        const file = { workflow: SUITE, path: SUITE.slice('repo:'.length), digest: 'a'.repeat(64), consent: 'trusted' };
        if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [], repoWorkflows: [{ ...file, status: 'available', title: 'Nightly', purpose: 'suite' }] } };
        if (actionId === 'workflow.definition.get') return { ok: true, result: { ...file, branch: 'main', yaml: 'kind: happier.workflow',
            document: { kind: 'happier.workflow', version: 1, title: 'Nightly', definition: DEFINITION } } };
        if (actionId === 'workflow.run.list') return { ok: true, result: { runs, metadataByRunId: {} } };
        if (actionId === 'workflow.run.summaries') return { ok: true, result: { runSummaries: (input.runIds as string[])
            .map(runId => ({ runId, purpose: 'suite', workspaceRefId: 'shop', memberResults: recorded.memberResults })) } };
        return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
    });
});
afterEach(async () => {
    await standardCleanup();
    await home.reset();
    publishAppliedActiveServerSnapshot(previousAppliedSnapshot, previousRuntimeAvailable);
});

const RUN = 'workflow-run-inputs-run';
const CHIP = 'workflow-run-inputs-tests-chip';
const option = (id: string) => `${CHIP}:${id}`;
const ONE_SIZE = option('["pay",["pay-rows",1]]');

async function openFileStart(project: typeof PROJECT | Omit<typeof PROJECT, 'workspaceRefId'> = PROJECT) {
    const screen = await renderScreen(<WorkflowStartDetailsBody source={SOURCE} project={project}
        accountLifetime={captureActiveServerAccountScopeLifetime()} onStarted={() => {}} />, { wrapper: Wrapper });
    await waitForHomeGovernance(() => expect(screen.findHostByTestId(RUN)?.props.disabled).toBe(false));
    return screen;
}

describe('choosing which tests of a repository suite a start runs', () => {
    it('offers what failed last time and the single sizes from the newest ended Run of this copy, read once', async () => {
        const screen = await openFileStart();
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toEqual([{ runIds: [LAST] }]));
        await screen.pressByTestIdAsync(CHIP);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('failed'))).not.toBeNull());
        expect(screen.findHostByTestId(ONE_SIZE)).not.toBeNull();

        // Filling in the start is not another question to Home.
        for (const account of ['s', 'sa', 'sam']) await act(async () => screen.findByType(WorkflowRunComposer).props.onChangeValues({ account }));
        expect(screen.findByType(WorkflowRunComposer).props.values).toMatchObject({ account: 'sam' });
        expect([calls('workflow.run.list'), calls('workflow.run.summaries')].map(list => list.length)).toEqual([1, 1]);

        await screen.pressByTestIdAsync(option('failed'));
        await screen.pressByTestIdAsync(RUN);
        await waitForHomeGovernance(() => expect(calls('workflow.run.start')).toMatchObject([
            { source: SOURCE, testSelection: { kind: 'failed_in_run', runId: LAST } }]));
    });

    it('knows an earlier Run, which named its checkout only where it ran', async () => {
        runs = [
            run(1, 'failed', { workflow: SUITE }, { where: { machineId: PROJECT.machineId, directory: '/other', workspaceRefId: 'another-folder' } }),
            run(5, 'failed', { workflow: SUITE }, { where: { machineId: PROJECT.machineId, directory: '/repo', workspaceRefId: 'shop' } }),
        ];
        await openFileStart();
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toEqual([{ runIds: [LAST] }]));
    });

    it('offers all tests and their names where only other copies of the file have run', async () => {
        runs = runs.slice(0, 4);
        const screen = await openFileStart();
        await waitForHomeGovernance(() => expect(calls('workflow.run.list')).toHaveLength(1));
        await screen.pressByTestIdAsync(CHIP);
        expect(screen.findHostByTestId(option('["pay"]'))).not.toBeNull();
        expect([option('failed'), ONE_SIZE].map(id => screen.findHostByTestId(id))).toEqual([null, null]);
        expect(calls('workflow.run.summaries')).toEqual([]);
    });

    it('offers and sends the same choice from New', async () => {
        const panelProps = { selectedMachineId: PROJECT.machineId, selectedPath: PROJECT.directory, setSessionPrompt: () => {},
        } as unknown as Parameters<typeof useNewSessionWorkflowStart>[0]['panelProps'];
        const hook = await renderHook(() => useNewSessionWorkflowStart({ panelProps, prompt: '' }), { wrapper: Wrapper });
        const content = hook.getCurrent().chip.collapsedContentPopover?.renderContent;
        const pickerNode = typeof content === 'function' ? content({ requestClose: () => {}, maxHeight: 420 }) : null;
        if (!React.isValidElement(pickerNode)) throw new Error('Workflow picker is missing');
        const picker = await renderScreen(pickerNode, { wrapper: Wrapper });
        await waitForHomeGovernance(() => expect(picker.findByTestId(`workflow-choice:${SUITE}`)).not.toBeNull());
        await picker.pressByTestIdAsync(`workflow-choice:${SUITE}`);
        await waitForHomeGovernance(() => expect(hook.getCurrent().composer).not.toBeNull());
        const screen = await renderScreen(<>{hook.getCurrent().composer}</>, { wrapper: Wrapper });
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toEqual([{ runIds: [LAST] }]));
        await screen.pressByTestIdAsync(CHIP);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(ONE_SIZE)).not.toBeNull());
        await screen.pressByTestIdAsync(ONE_SIZE);
        await screen.pressByTestIdAsync(RUN);
        await waitForHomeGovernance(() => expect(calls('workflow.run.start')).toMatchObject([{ source: SOURCE, testSelection: { kind: 'exact',
            tests: [{ blockId: 'pay', scope: [{ kind: 'iteration', blockId: 'pay-rows', index: 1 }] }] } }]));
    });
});

describe('a suite of one test', () => {
    const SAVED = '00000000-0000-4000-8000-000000000501';
    const one = createWorkflowSuiteRunFixture({ id: LAST, state: 'failed',
        tests: [{ id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed' }, { outcome: 'failed' }] }] });
    const plain = createWorkflowSuiteRunFixture({ id: LAST, state: 'failed', tests: [{ id: 'pay', name: 'Pay', outcome: 'failed' }] });
    const sources = { saved: { sourceArtifactId: SAVED }, file: { repositoryCheckout: { ...PROJECT, workflow: SUITE, branch: 'main', workspaceId: 'shop' } } };

    async function open(recordedRun: typeof one, source: object) {
        let answer = () => {};
        const read = new Promise<void>(resolve => { answer = resolve; });
        const answered = execute.getMockImplementation()!;
        execute.mockImplementation(async (actionId: string, input: Record<string, unknown>) => {
            if (actionId === 'workflow.run.summaries' && input.runIds) {
                await read;
                return { ok: true, result: { runSummaries: [{ runId: LAST, purpose: 'suite', workspaceRefId: 'shop', memberResults: recordedRun.memberResults }] } };
            }
            if (actionId === 'workflow.run.summaries') return { ok: true, result: { remainingSourceArtifactIds: [], summaries: [{ sourceArtifactId: SAVED,
                lastRun: null, recent: [{ runId: LAST, state: 'failed', workflowCustodyState: 'settled',
                    attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false }], needsYouCount: 0, needsYouRunId: null }] } };
            if (actionId === 'artifact.access.grants.list') return { ok: true, result: { artifactId: SAVED, ownerAccountId: 'account-a', access: 'owner', grants: [] } };
            return answered(actionId, input);
        });
        const onRun = vi.fn();
        const definition = { ...recordedRun.definition, defaults: DEFINITION.defaults };
        const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} definition={definition}
            workflowName="Nightly" machineId="machine-1" directory="/repo" {...source} onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />, { wrapper: Wrapper });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(RUN)?.props.disabled).toBe(false));
        return { screen, onRun, answer };
    }

    it.each(['saved', 'file'] as const)('offers its sizes from a choice that stands there before the last Run is read: a %s suite', async (kind) => {
        const { screen, onRun, answer } = await open(one, sources[kind]);
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toContainEqual({ runIds: [LAST] }));
        expect(screen.findHostByTestId(CHIP)?.props.accessibilityLabel).toContain('Pay');
        await screen.pressByTestIdAsync(CHIP);
        expect(screen.findHostByTestId(option('all'))).not.toBeNull();
        expect(screen.findHostByTestId(ONE_SIZE)).toBeNull();
        await act(async () => answer());
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(ONE_SIZE)).not.toBeNull());
        expect(screen.findHostByTestId(option('failed'))).not.toBeNull();
        expect(screen.findHostByTestId(CHIP)?.props.accessibilityLabel).toContain('Pay');
        await screen.pressByTestIdAsync(ONE_SIZE);
        // The chip now names the one size instead of the whole test.
        expect(screen.findHostByTestId(CHIP)?.props.accessibilityLabel).toContain('workflowSuites.row');
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual({ kind: 'exact', tests: [{ blockId: 'pay', scope: [{ kind: 'iteration', blockId: 'pay-rows', index: 1 }] }] });
    });

    it('offers no choice where the one test runs once, or no Run could say its sizes', async () => {
        for (const [recordedRun, source] of [[plain, sources.saved], [plain, sources.file], [one, {}]] as const) {
            const { screen } = await open(recordedRun, source);
            expect(screen.findHostByTestId(CHIP)).toBeNull();
        }
        expect(calls('workflow.run.summaries')).toEqual([]);
    });
});
