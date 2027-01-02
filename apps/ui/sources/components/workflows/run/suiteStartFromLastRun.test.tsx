import { projectWorkflowRunMembershipV1, WorkflowActionInputSchemasV1, WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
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
const run = (index: number, state: 'running' | 'failed' | 'succeeded' | 'cancelled', sourceWorkflow: Readonly<{ workflow: string; branch?: string; checkout?: object }>, where: object = {}) => createWorkflowRunSummaryFixture({
    id: `00000000-0000-4000-8000-00000000000${index}`, state,
    finishedAt: state === 'running' ? null : `2026-12-29T04:0${9 - index}:00Z`, machineId: PROJECT.machineId, ownerAccountId: 'account-a', origin: { kind: 'direct' },
    sourceWorkflow: { digest: 'a'.repeat(64), path: sourceWorkflow.workflow.slice('repo:'.length), ...sourceWorkflow }, ...where } as Parameters<typeof createWorkflowRunSummaryFixture>[0]);
const checkout = (workspaceId: string) => ({ projectKey: 'shop',
    workspace: { serverId: 'srv-home', machineId: PROJECT.machineId, workspaceId, rootPath: `/${workspaceId}` } });
let runs: ReturnType<typeof run>[] = [];
const fileSource = { projectIdentity: 'shop', branch: 'main', normalizedRef: SUITE };

function replyToRunList(request: ReturnType<typeof WorkflowActionInputSchemasV1['workflow.run.list']['parse']>,
    entries: typeof runs, nextCursor?: string) {
    const rows = entries.filter(row => (!request.states || request.states.includes(row.state))
        && (request.sourceArtifactId === undefined || row.sourceArtifactId === request.sourceArtifactId)
        && (!request.runIds || request.runIds.includes(row.id))
        && (!request.repositoryWorkflows || (row.sourceWorkflow?.workflow === SUITE && row.sourceWorkflow.branch === 'main')));
    return { ok: true, result: WorkflowActionOutputSchemasV1['workflow.run.list'].parse({
        metadataByRunId: {}, ...(nextCursor === undefined ? {} : { nextCursor }),
        ...(request.projection === 'membership' ? { projection: 'membership', runs: rows.map(projectWorkflowRunMembershipV1),
            ...(request.repositoryWorkflows ? { repositoryWorkflowIndexByRunId: Object.fromEntries(rows.map(row => [row.id, 0])) } : {}) }
            : { runs: rows }),
    }) };
}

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
        if (actionId === 'workflow.run.list') {
            const request = WorkflowActionInputSchemasV1[actionId].parse(input);
            return replyToRunList(request, runs);
        }
        if (actionId === 'workflow.run.summaries') {
            const { runIds } = WorkflowActionInputSchemasV1[actionId].parse(input) as { runIds: string[] };
            return { ok: true, result: WorkflowActionOutputSchemasV1[actionId].parse({ runSummaries: runIds
                .map(runId => ({ runId, purpose: 'suite', workspaceRefId: 'shop', at: runs.find(run => run.id === runId)?.finishedAt,
                    memberResults: runId === LAST ? recorded.memberResults : [] })) }) };
        }
        if (actionId === 'workflow.run.get' && input.runId === LAST) return { ok: true, result: createWorkflowRunStepsFixture({
            runId: LAST, revision: 1, title: 'Nightly', definition: DEFINITION, unavailable: 'ineligible_state',
        }) };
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
const failedRow = { kind: 'exact', tests: [{ blockId: 'pay', scope: [{ kind: 'iteration', blockId: 'pay-rows', index: 1 }] }] };
const previousRunIds = [LAST, '00000000-0000-4000-8000-000000000006'];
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
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toEqual([{ runIds: previousRunIds }]));
        await screen.pressByTestIdAsync(CHIP);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('failed'))).not.toBeNull());
        expect(screen.findHostByTestId(ONE_SIZE)).not.toBeNull();

        // Filling in the start is not another question to Home.
        for (const account of ['s', 'sa', 'sam']) await act(async () => screen.findByType(WorkflowRunComposer).props.onChangeValues({ account }));
        expect(screen.findByType(WorkflowRunComposer).props.values).toMatchObject({ account: 'sam' });
        expect(calls('workflow.run.list')).toEqual([
            expect.objectContaining({ projection: 'membership', repositoryWorkflows: [fileSource] }),
            { runIds: [runs[1]!.id, ...previousRunIds] },
        ]);
        expect(calls('workflow.run.list')[0]).not.toHaveProperty('machineId');
        expect([calls('workflow.run.summaries'), calls('workflow.run.get')].map(list => list.length)).toEqual([1, 1]);

        await screen.pressByTestIdAsync(option('failed'));
        await screen.pressByTestIdAsync(RUN);
        await waitForHomeGovernance(() => expect(calls('workflow.run.start')).toMatchObject([
            { source: SOURCE, testSelection: failedRow }]));
    });

    it.each(['saved', 'file'] as const)('starts just the failed Phone from older %s history after a stop and a partial rerun', async (kind) => {
        const saved = '00000000-0000-4000-8000-000000000501';
        const [stopped, partial, phone, wrongCheckout, earlierVerdict] = [7, 8, 9, 2, 6].map(n =>
            run(n, n === 7 ? 'cancelled' : n === 8 || n === 6 ? 'succeeded' : 'failed',
                { workflow: SUITE, branch: 'main', checkout: checkout(n === 2 ? 'another-folder' : 'shop') }));
        const previous = execute.getMockImplementation()!;
        const fixture = createWorkflowSuiteRunFixture({ id: phone!.id, state: 'failed',
            sizes: [{ name: 'Desktop', width: 900, height: 700 }, { name: 'Phone', width: 390, height: 844 }],
            tests: [{ id: 'search', name: 'Search', outcome: 'passed', rows: [{ outcome: 'passed' }, { outcome: 'passed' }] },
                { id: 'pay', name: 'Pay', outcome: 'failed', rows: [{ outcome: 'passed' }, { outcome: 'failed' }] }] });
        const firstPage = [stopped!, wrongCheckout!, partial!, earlierVerdict!];
        const candidate = (entries: typeof runs) => kind === 'file' ? entries
            : entries.filter(entry => entry.id !== wrongCheckout!.id).map(entry => ({ ...entry, sourceArtifactId: saved }));
        execute.mockImplementation(async (id: string, input: Record<string, unknown>, ...options: unknown[]) => {
            if (id === 'workflow.run.get' && input.runId === phone!.id) return { ok: true, result: createWorkflowRunStepsFixture({
                runId: phone!.id, revision: 1, title: 'Nightly', definition: fixture.definition, unavailable: 'ineligible_state',
            }) };
            if (id === 'artifact.access.grants.list') return { ok: true, result: { artifactId: saved, ownerAccountId: 'account-a', access: 'owner', grants: [] } };
            if (id === 'workflow.run.list') {
                const request = WorkflowActionInputSchemasV1[id].parse(input);
                if (request.runIds) return replyToRunList(request, [...firstPage, phone!]);
                return replyToRunList(request, candidate(request.cursor ? [phone!] : firstPage),
                    request.cursor ? undefined : 'page-two');
            }
            if (id === 'workflow.run.summaries') {
                const request = WorkflowActionInputSchemasV1[id].parse(input);
                if ('sourceArtifactIds' in request) return { ok: true, result: WorkflowActionOutputSchemasV1[id].parse({
                    remainingSourceArtifactIds: [], summaries: [{ sourceArtifactId: saved, lastRun: null,
                        recent: [stopped!, partial!, phone!].map(row => ({ runId: row.id, state: row.state,
                            workflowCustodyState: 'settled', attentionRequired: false, failureUnseen: false, invocationAttentionRequired: false })),
                        needsYouCount: 0, needsYouRunId: null }],
                }) };
                if ('runIds' in request) return { ok: true, result: WorkflowActionOutputSchemasV1[id].parse({
                    runSummaries: request.runIds.map(runId => ({ runId, purpose: 'suite', at: runId === phone!.id
                        ? '2026-12-29T04:00:00Z' : runId === earlierVerdict!.id ? '2026-12-29T03:00:00Z' : '2026-12-29T05:00:00Z', workspaceRefId: 'shop',
                        memberResults: runId === phone!.id ? fixture.memberResults : runId === stopped!.id ? []
                            : runId === wrongCheckout!.id || runId === earlierVerdict!.id
                                ? fixture.memberResults.map(member => ({ ...member, outcome: 'passed' }))
                                : fixture.memberResults.map(member => ({ ...member, outcome: member.blockId === 'search' ? 'passed' : 'skipped' })),
                    })),
                }) };
            }
            return previous(id, input, ...options);
        });
        const onRun = vi.fn();
        const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}}
            definition={{ ...fixture.definition, defaults: DEFINITION.defaults }} workflowName="Nightly" machineId="machine-1" directory="/repo"
            {...(kind === 'saved' ? { sourceArtifactId: saved } : {
                repositoryCheckout: { ...PROJECT, workflow: SUITE, branch: 'main', workspaceId: 'shop' },
            })} onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />, { wrapper: Wrapper });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(RUN)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(CHIP);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('failed'))).not.toBeNull());
        await screen.pressByTestIdAsync(option('failed'));
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual({ kind: 'exact',
            tests: [{ blockId: 'pay', scope: [{ kind: 'iteration', blockId: 'browser-sizes', index: 1 }] }] });
    });

    async function openSavedHistory(params: {
        pages: typeof runs[];
        members: Map<string, typeof recorded.memberResults>;
        get: (runId: string) => Promise<unknown>;
    }) {
        const saved = '00000000-0000-4000-8000-000000000501';
        const previous = execute.getMockImplementation()!;
        execute.mockImplementation(async (id: string, input: Record<string, unknown>, ...options: unknown[]) => {
            if (id === 'workflow.run.list') {
                const { cursor, order } = WorkflowActionInputSchemasV1[id].parse(input);
                const index = cursor === undefined ? 0 : Number(cursor);
                // Home lists by creation unless the order of finish is asked for.
                const listed = params.pages.flat();
                if (order === 'finished_at') listed.sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''));
                const start = params.pages.slice(0, index).flat().length;
                return { ok: true, result: WorkflowActionOutputSchemasV1[id].parse({
                    projection: 'membership', metadataByRunId: {},
                    runs: listed.slice(start, start + params.pages[index]!.length).map(run => projectWorkflowRunMembershipV1({ ...run, sourceArtifactId: saved })),
                    ...(index + 1 < params.pages.length ? { nextCursor: String(index + 1) } : {}),
                }) };
            }
            if (id === 'workflow.run.summaries') {
                const request = WorkflowActionInputSchemasV1[id].parse(input);
                if ('runIds' in request) return { ok: true, result: WorkflowActionOutputSchemasV1[id].parse({
                    runSummaries: request.runIds.map(runId => ({ runId, purpose: 'suite',
                        at: params.pages.flat().find(run => run.id === runId)!.finishedAt,
                        memberResults: params.members.get(runId) ?? [] })),
                }) };
            }
            if (id === 'workflow.run.get') {
                const { runId } = WorkflowActionInputSchemasV1[id].parse(input);
                return params.get(runId);
            }
            if (id === 'artifact.access.grants.list') return { ok: true, result: { artifactId: saved, ownerAccountId: 'account-a', access: 'owner', grants: [] } };
            return previous(id, input, ...options);
        });
        const onRun = vi.fn();
        const screen = await renderScreen(<WorkflowRunComposer inputs={[]} values={{}} definition={DEFINITION}
            workflowName="Nightly" machineId="machine-1" directory="/repo" sourceArtifactId={saved}
            onChangeValues={() => {}} onRun={onRun} onCancel={() => {}} />, { wrapper: Wrapper });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(RUN)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(CHIP);
        return { screen, onRun };
    }

    const historicalDetail = (runId: string) => createWorkflowRunStepsFixture({
        runId, revision: 1, title: 'Nightly', definition: DEFINITION, unavailable: 'ineligible_state',
    });

    it.each([false, true])('finishes the page and follows its cursor only if the complete Run was narrowed (%s)', async (narrowed) => {
        const [full, laterFinish, older] = [5, 6, 8].map(n => run(n, 'failed', { workflow: SUITE }));
        const get = async (id: string) => {
            const detail = historicalDetail(id);
            const tests = [{ blockId: 'search' }, ...failedRow.tests];
            const testSelection = { request: { kind: 'exact', tests }, tests, testBlockIds: ['pay', 'search'] };
            return { ok: true, result: WorkflowActionOutputSchemasV1['workflow.run.get'].parse(id === full!.id && narrowed
                ? { ...detail, acceptedContext: { ...detail.acceptedContext, testSelection } } : detail) };
        };
        // A later-finishing Run on the same page still contributes its verdict.
        const late = { ...laterFinish!, finishedAt: '2026-12-29T05:00:00Z' };
        const { screen, onRun } = await openSavedHistory({
            pages: [[full!, late], [older!]], get,
            members: new Map([[full!.id, recorded.memberResults], [late.id, recorded.memberResults.filter(member => member.blockId === 'search')
                .map(member => ({ ...member, outcome: 'failed' }))]]),
        });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('failed'))).not.toBeNull());
        await screen.pressByTestIdAsync(option('failed'));
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual({ kind: 'exact', tests: [{ blockId: 'search' }, ...failedRow.tests] });
        expect(calls('workflow.run.list')).toHaveLength(narrowed ? 2 : 1);
    });

    it('offers a test that failed after the newest created full Run had passed', async () => {
        const passed = run(5, 'succeeded', { workflow: SUITE });
        const createdEarlier = { ...run(6, 'failed', { workflow: SUITE }), finishedAt: '2026-12-29T05:00:00Z' };
        const { screen, onRun } = await openSavedHistory({
            pages: [[passed], [createdEarlier]], get: async id => ({ ok: true, result: historicalDetail(id) }),
            members: new Map<string, typeof recorded.memberResults>([[passed.id, recorded.memberResults.map(member => ({ ...member, outcome: 'passed' as const }))],
                [createdEarlier.id, recorded.memberResults.filter(member => member.blockId === 'search').map(member => ({ ...member, outcome: 'failed' as const }))]]),
        });
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('failed'))).not.toBeNull());
        await screen.pressByTestIdAsync(option('failed'));
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual({ kind: 'exact', tests: [{ blockId: 'search' }] });
    });

    it('reads independent failed row definitions together and keeps the readable retry when one fails', async () => {
        const [phone, desktop] = [5, 6].map(n => run(n, 'failed', { workflow: SUITE }));
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        const get = vi.fn(async (id: string) => {
            if (id === phone!.id) return { ok: true, result: historicalDetail(id) };
            await blocked;
            return { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' };
        });
        // Desktop finishes later and is the first definition read. Neither Run covers all the rows.
        const laterDesktop = { ...desktop!, finishedAt: '2026-12-29T05:00:00Z' };
        const { screen, onRun } = await openSavedHistory({
            pages: [[laterDesktop, phone!]], get,
            members: new Map([[phone!.id, recorded.memberResults.filter(member => member.row?.at(-1)?.index === 1)],
                [laterDesktop.id, recorded.memberResults.filter(member => member.row?.at(-1)?.index === 0)
                    .map(member => ({ ...member, outcome: 'failed' }))]]),
        });
        try {
            await waitForHomeGovernance(() => expect(get.mock.calls.map(([id]) => id)).toEqual([desktop!.id, phone!.id]));
        } finally {
            release();
        }
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('failed'))).not.toBeNull());
        await screen.pressByTestIdAsync(option('failed'));
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual(failedRow);
    });

    it('knows an earlier Run, which named its checkout only where it ran', async () => {
        runs = [
            run(1, 'failed', { workflow: SUITE, branch: 'main' }, { where: { machineId: PROJECT.machineId, directory: '/other', workspaceRefId: 'another-folder' } }),
            run(5, 'failed', { workflow: SUITE, branch: 'main' }, { where: { machineId: PROJECT.machineId, directory: '/repo', workspaceRefId: 'shop' } }),
        ];
        await openFileStart();
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toEqual([{ runIds: [LAST] }]));
    });

    it('offers all tests and their names where only other copies of the file have run', async () => {
        runs = runs.slice(0, 4);
        const screen = await openFileStart();
        await waitForHomeGovernance(() => expect(calls('workflow.run.list')).toHaveLength(2));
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
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toEqual([{ runIds: previousRunIds }]));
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
        const definition = { ...recordedRun.definition, defaults: DEFINITION.defaults };
        execute.mockImplementation(async (actionId: string, input: Record<string, unknown>) => {
            if (actionId === 'workflow.run.list') {
                const run = runs.find(run => run.id === LAST)!;
                return replyToRunList(WorkflowActionInputSchemasV1[actionId].parse(input), [{ ...run, sourceArtifactId: SAVED }]);
            }
            if (actionId === 'workflow.run.summaries' && input.runIds) {
                await read;
                return { ok: true, result: WorkflowActionOutputSchemasV1[actionId].parse({
                    runSummaries: [{ runId: LAST, purpose: 'suite', workspaceRefId: 'shop', at: '2026-12-29T04:00:00Z', memberResults: recordedRun.memberResults }],
                }) };
            }
            if (actionId === 'workflow.run.get') return { ok: true, result: createWorkflowRunStepsFixture({
                runId: LAST, revision: 1, title: 'Nightly', definition, unavailable: 'ineligible_state',
            }) };
            if (actionId === 'artifact.access.grants.list') return { ok: true, result: { artifactId: SAVED, ownerAccountId: 'account-a', access: 'owner', grants: [] } };
            return answered(actionId, input);
        });
        const onRun = vi.fn();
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
        await screen.pressByTestIdAsync(option('["pay",["pay-rows",0]]'));
        expect(screen.findHostByTestId(CHIP)?.props.accessibilityLabel).toContain('workflowSuites.row');
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual({ kind: 'exact',
            tests: [{ blockId: 'pay', scope: [{ kind: 'iteration', blockId: 'pay-rows', index: 0 }] }] });
    });

    it('keeps the failed choice ticked and named when it sends an exact selection', async () => {
        const { screen, onRun, answer } = await open(one, sources.saved);
        await waitForHomeGovernance(() => expect(calls('workflow.run.summaries')).toContainEqual({ runIds: [LAST] }));
        await act(async () => answer());
        await screen.pressByTestIdAsync(CHIP);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(option('failed'))).not.toBeNull());
        await screen.pressByTestIdAsync(option('failed'));
        expect(screen.findHostByTestId(option('failed'))?.props.accessibilityState).toMatchObject({ selected: true });
        expect(screen.findHostByTestId(CHIP)?.props.accessibilityLabel).toContain('workflows.start.tests.failed');
        await screen.pressByTestIdAsync(RUN);
        expect(onRun.mock.lastCall?.[4]).toEqual(failedRow);
    });

    it('offers no choice where the one test runs once, or no Run could say its sizes', async () => {
        for (const [recordedRun, source] of [[plain, sources.saved], [plain, sources.file], [one, {}]] as const) {
            const { screen } = await open(recordedRun, source);
            expect(screen.findHostByTestId(CHIP)).toBeNull();
        }
        expect(calls('workflow.run.summaries')).toEqual([]);
    });
});
