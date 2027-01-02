import * as React from 'react';
import { act } from 'react-test-renderer';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmHostingProviderRefSchema, ScmLogListResponseSchema } from '@happier-dev/protocol/scm';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DeploymentVersionListResultV1Schema } from '@happier-dev/protocol';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import type { MultiSelectFieldProps } from '@/components/ui/forms/dropdown/MultiSelectField';
import { flushHookEffects, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

type MachineRpcRequest = Parameters<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc').machineRpcWithServerScope>[0];
const machineRpc = vi.hoisted(() => vi.fn<(request: MachineRpcRequest) => Promise<unknown>>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(machineRpc));

const { push } = vi.hoisted(() => ({ push: vi.fn<(href: unknown) => void>() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push } }).module;
});
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
    await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { t } = await import('@/text');
const { DeploymentInsights } = await import('../deployments/DeploymentInsights');
const { ProjectExperimentsBody } = await import('./ProjectExperimentsBody');

const GITHUB = ScmHostingProviderRefSchema.parse({ id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', repositoryWebUrl: 'https://github.com/shop/shop', nameWithOwner: 'shop/shop' });

afterEach(async () => {
    standardCleanup();
    push.mockClear();
    machineRpc.mockReset();
    await homes.reset();
});

it('reopens the selected Environment test from Project Experiments in the same detail as Insights', async () => {
    const serverIdentityId = `srv_${'9'.repeat(32)}`;
    const accountId = 'shop-owner';
    const projectSourceId = 'site';
    const serverId = await homes.addHome({
        serverIdentityId, currentAccount: true, name: 'Shop Home',
        serverUrl: 'https://experiments-project.test', accountId, accountEncryptionMode: 'plain',
    });
    const account = await captureLazyActionAccountContext(serverId);
    const key = 'checkout-offer';
    const now = Date.now();
    const environments = [
        { id: 'preview', name: 'Preview', choice: 'Preview offer' },
        { id: 'production', name: 'Production', choice: 'Production offer' },
    ];
    const headers: ReturnType<typeof createDeploymentEnvironmentHeaderV1>[] = [];
    for (const { id, name } of environments) {
        const environment = createDeploymentEnvironmentHeaderV1({ id, serverId: serverIdentityId, projectSourceId,
            owner: { kind: 'account', accountId }, createdByAccountId: accountId, contentArtifactId: `art-${id}` });
        const { revision } = await account.createArtifactDocument({
            artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content),
        });
        const header = { ...environment, contentHeaderVersion: revision.headerVersion, contentBodyVersion: revision.bodyVersion };
        headers.push(header);
        homes.answer(serverId, `/v1/deployments/environments/${id}`, { body: { ok: true, environment: header, targetLinks: [] } });
    }
    homes.answer(serverId, '/v1/deployments/environments', { select: (_input, request) => {
        const requested = new URL(request.url).searchParams.get('environmentIds')?.split(',');
        return { body: { ok: true, coverage: 'complete', nextCursor: null, items: headers.filter(({ id }) => !requested || requested.includes(id)) } };
    } });
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, {
        body: DeploymentVersionListResultV1Schema.parse({ items: environments.map(({ id, name, choice }) => ({
            environmentId: id, environmentName: name, production: id === 'production', key, mayChange: true,
            revision: 3, changedAtMs: now, content: null, lastAskedOnDay: null,
            serving: {
                originalVersionId: 'original', allowedOrigins: [],
                versions: [{ id: 'original', value: { kind: 'text', text: 'Original' } }, { id: 'challenger', value: { kind: 'text', text: choice } }],
                rules: [{ id: 'everyone', kind: 'everyone', versionId: 'challenger', off: false }],
                test: { id: `test-${id}`, round: 1, allocationRevision: 2, ruleId: 'everyone',
                    shares: [{ versionId: 'original', percent: 40 }, { versionId: 'challenger', percent: 60 }],
                    startedAtMs: now - 60_000, newVisitorsUntilMs: null, resultOnMs: null,
                    state: 'kept', endedAtMs: now, keptVersionId: 'challenger' },
            },
        })) }),
    });
    function Project() {
        const state = useServerCredentialAccountScopeBinding(serverId);
        return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
            <ProjectExperimentsBody isFocused workspaceRef={{ id: 'shop', serverId, machineId: 'local', rootPath: '/shop',
                createdAtMs: now, source: { sourceId: projectSourceId, revision: 1 } }} />
        </ServerCredentialAccountScopeBindingProvider>;
    }
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><ModalProvider><Project /></ModalProvider></InjectedAuthProvider>);
    try {
        // The window belongs to the Home of this Project, so it can also be saved there with days.
        await waitForHomeGovernance(() => expect(screen.findByTestId('experiments-new'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('experiments-new');
        await waitForHomeGovernance(() => expect(screen.findByTestId('experiment-start-options')).not.toBeNull());
        await screen.pressByTestIdAsync('experiment-start-measured:script');
        await screen.pressByTestIdAsync('experiment-start-options');
        await waitForHomeGovernance(() => expect(screen.findAllByTestId('experiment-start-when').length).toBeGreaterThan(0));
        const previewRow = () => screen.findAll((node) => (
            typeof node.props.accessibilityLabel === 'string' && node.props.accessibilityLabel.startsWith(key) && node.props.accessibilityLabel.endsWith(', Preview') && typeof node.props.onPress === 'function'
        )).at(-1);
        await waitForHomeGovernance(() => expect(previewRow(), screen.getTextContent()).toBeDefined());
        // Two places of one change read apart by what each one ended with.
        expect(screen.getTextContent()).toContain(t('visitorVersions.keptName', { name: 'Preview offer' }));
        expect(screen.getTextContent()).toContain(t('visitorVersions.keptName', { name: 'Production offer' }));
        await pressTestInstanceAsync(previewRow(), 'Preview visitor test');
        const href = push.mock.lastCall?.[0];
        expect(typeof href).toBe('string');
        const opened = new URL(String(href), 'https://experiments-project.test');
        expect(opened.searchParams.get('serverId')).toBe(serverIdentityId);
        expect(opened.searchParams.get('deploymentEnvironment')).toBe('preview');
        await screen.update(<InjectedAuthProvider credentials={null}><PluginSurfaceFocusEligibilityProvider active>
            <DeploymentInsights lifetime={account.accountLifetime} placement="page"
                subPath={opened.searchParams.get('deploymentInsights') ?? ''} columnVisible open={() => {}} />
        </PluginSurfaceFocusEligibilityProvider></InjectedAuthProvider>);
        await waitForHomeGovernance(() => {
            const choice = screen.findByTestId('visitor-test.version.challenger')?.props.accessibilityLabel;
            expect(choice, screen.getTextContent()).toContain('Preview offer');
        });
    } finally {
        await screen.unmount();
        account.dispose();
    }
});

it.each([
    { runCount: 2, roundCount: 2, warmIndex: false },
    { runCount: 2, roundCount: 20, warmIndex: false },
    { runCount: 20, roundCount: 2, warmIndex: false },
    { runCount: 20, roundCount: 20, warmIndex: false },
    { runCount: 2, roundCount: 2, warmIndex: true },
])('labels $runCount Runs from $roundCount visitor rounds each (warm index: $warmIndex)', async ({ runCount, roundCount, warmIndex }) => {
    const { Dimensions } = await import('react-native');
    const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
    const { WorkflowProgressEnvelopeV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
    const { WORKFLOW_RUN_STORAGE_HTTP_PATH: route } = await import('@happier-dev/protocol/workflows/workflowRunStorageV1');
    const { executeWorkflowVisitorPhaseV1, WorkflowVisitorRecordInputV1Schema } = await import('@happier-dev/protocol/workflows/workflowVisitorReleaseV1');
    const { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
        await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } =
        await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
    const { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } = await import('@happier-dev/protocol/workflows/workflowStarterOriginV1');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { selectWorkflowInvocationCurrentOpened, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
    const { ModalProvider } = await import('@/modal/ModalProvider');

    const accountId = 'shop-owner';
    const serverId = await homes.addHome({
        currentAccount: true, name: 'Shop Home', serverUrl: `https://workflow-experiments-${runCount}-${roundCount}-${warmIndex}.test`,
        accountId, accountEncryptionMode: 'plain', hostedEscrowEnabled: false,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previousScope = storage.getState().profileScope;
    storage.setState({ profileScope: account.accountLifetime.scope });
    const workspaceRef = { id: 'shop', serverId, machineId: 'local', rootPath: '/repo', createdAtMs: 1 };
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        body: createPlainProjectAccountRowListFixture({ workspaceRefs: [workspaceRef] }),
    });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
    const runs = Array.from({ length: runCount }, (_, index) => createWorkflowRunSummaryFixture({
        id: `visitor-${runCount}-${roundCount}-${warmIndex}-run-${index}`, ownerAccountId: accountId, machineId: workspaceRef.machineId,
        where: { workspaceRefId: workspaceRef.id, machineId: workspaceRef.machineId, directory: workspaceRef.rootPath },
        origin: { kind: 'direct' }, state: 'succeeded', starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
    }));
    const definition = createWorkflowDefinitionFixture({
        starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
        blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check the outcome', references: [], attachments: [] } }],
    });
    const runList = await createWorkflowRunListStorageFixture({ definition, runs, metadata: { title: 'Checkout offer' } });
    const rowsByRun = new Map(await Promise.all(runs.map(async ({ id: runId }) => {
        const rows = await Promise.all(Array.from({ length: roundCount }, async (_, ordinal) => {
            const id = `${runId}-record-${ordinal}`;
            const round = ordinal + 1;
            const index = createWorkflowInvocationIndexFixture({ id, runId, sequence: String(ordinal), lifecycle: 'completed' });
            const context = { nowMs: 1, runId };
            const versionId = `offer-${round}`;
            const previews = await executeWorkflowVisitorPhaseV1({
                phase: 'visitor_previews', planned: [{ id: versionId, branch: versionId, share: 50 }],
                baselineShare: 50, fallback: true, previews: [{ versionId, available: false }],
            }, context);
            if (!('ideas' in previews)) throw new Error('Expected the visitor preview result');
            const result = await executeWorkflowVisitorPhaseV1(WorkflowVisitorRecordInputV1Schema.parse({
                phase: 'visitor_record', address: { kind: 'visitors', serverId, environmentId: 'shop', key: 'offer' },
                endsAtMs: 86_400_000, round, previews: { ideas: previews.ideas },
            }), context);
            const progress = WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: index.attempt,
                logicalInvocationRecordId: id,
                invocationPath: { blockId: 'visitor-record', scope: [{ kind: 'iteration', blockId: 'visitor-rounds', index: ordinal }] },
                result,
            });
            return { index, envelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId,
                    recordId: id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
                progress,
            })) };
        }));
        return [runId, rows] as const;
    })));
    let openHistory = () => {};
    const historyOpened = new Promise<void>(resolve => { openHistory = resolve; });
    homes.answer(serverId, `POST ${route}`, { select: async raw => {
        const input = raw as { operation: string; runId: string; progressEnvelopes?: boolean };
        if (input.operation === 'list') {
            return { body: runList };
        }
        if (input.operation !== 'invocations.list') throw new Error(`Unexpected Workflow storage operation ${input.operation}`);
        const rows = rowsByRun.get(input.runId);
        if (!rows) throw new Error(`Unexpected Run ${input.runId}`);
        if (input.progressEnvelopes) await historyOpened;
        return { body: { invocations: rows.map(row => row.index), parentRevision: 1,
            ...(input.progressEnvelopes ? {
                progressEnvelopesByInvocationId: Object.fromEntries(rows.map(row => [row.index.id, row.envelope])),
                keyCensus: runList.keyCensusByRunId[input.runId],
            } : {}),
        } };
    } });
    function Project() {
        const state = useServerCredentialAccountScopeBinding(serverId);
        return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
            <ProjectExperimentsBody isFocused workspaceRef={workspaceRef} />
        </ServerCredentialAccountScopeBindingProvider>;
    }
    if (warmIndex) {
        const { refreshWorkflowRunInvocationHistory } = await import('@/sync/domains/workflows/workflowInvocationReads');
        await refreshWorkflowRunInvocationHistory({ runId: runs[0]!.id, accountLifetime: account.accountLifetime, signal: new AbortController().signal });
    }
    const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1100, height: 2400, scale: 1, fontScale: 1 });
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><ModalProvider><Project /></ModalProvider></InjectedAuthProvider>);
    const countOpened = () => [...rowsByRun.entries()].reduce((total, [runId, rows]) => {
        const retained = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, account.accountLifetime.scope)];
        return total + rows.filter(row => selectWorkflowInvocationCurrentOpened(retained, row.index.id) !== undefined).length;
    }, 0);
    try {
        await waitForHomeGovernance(() => {
            for (const { id } of runs) expect(screen.findByTestId(`experiments-entry-${id}`), screen.getTextContent()).not.toBeNull();
        });
        function rowText(id: string) {
            return screen.getTextContent(screen.findByTestId(`experiments-entry-${id}`)!);
        }
        const before = runs.map(({ id }) => rowText(id));
        expect(countOpened()).toBe(0);
        openHistory();
        await waitForHomeGovernance(() => expect(countOpened()).toBe(runCount * roundCount));
        const requests = homes.requestsFor(route).map(request => request.input as { operation: string; runId?: string; progressEnvelopes?: boolean });
        const listReads = requests.filter(request => request.operation === 'list').length;
        const historyReads = requests.filter(request => request.operation === 'invocations.list' && runs.some(run => run.id === request.runId));
        console.info('PROJECT-LIST counts', { runCount, roundCount, warmIndex, listReads, historyReads: historyReads.length,
            contentReads: historyReads.filter(request => request.progressEnvelopes).length, opened: countOpened() });
        expect(listReads).toBe(1);
        expect(historyReads).toHaveLength(runCount + Number(warmIndex));
        expect(before.map(text => [text.includes(t('experiments.byMeasurement')), text.includes(t('experiments.withVisitors'))]))
            .toEqual(runs.map(() => [false, false]));
        await waitForHomeGovernance(() => {
            expect(runs.map(({ id }) => {
                const after = rowText(id);
                return [after.includes(t('experiments.byMeasurement')), after.includes(t('experiments.withVisitors'))];
            })).toEqual(runs.map(() => [false, true]));
        });
    } finally {
        openHistory();
        await screen.unmount();
        viewport.mockRestore();
        storage.setState({ profileScope: previousScope });
        account.dispose();
    }
});

it.each([
    { offline: false, recheck: 2.4 },
    { offline: false, recheck: null },
    { offline: true, recheck: null },
])('offers the earlier kept version after a newer recheck (offline: $offline, recheck: $recheck)', async ({ offline, recheck }) => {
    const { Dimensions } = await import('react-native');
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
    const { WORKFLOW_RUN_STORAGE_HTTP_PATH: route } = await import('@happier-dev/protocol/workflows/workflowRunStorageV1');
    const { WorkflowRunStartRequestV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { createWorkflowDefinitionFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } =
        await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
    const { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } = await import('@happier-dev/protocol/workflows/workflowStarterOriginV1');
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { selectWorkflowInvocationCurrentOpened, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { ExperimentRunPage } = await import('@/components/experiments/ExperimentRunPage');
    const { createExperimentRoute } = await import('@/components/experiments/experimentRoute');
    const accountId = 'checkout-owner';
    const serverIdentityId = `srv_${(offline ? '1' : recheck === null ? '2' : '3').repeat(32)}`;
    const serverId = await homes.addHome({
        serverIdentityId, currentAccount: true, name: 'Checkout Home', serverUrl: `https://checkout-versions-${offline}-${recheck === null}.test`,
        accountId, accountEncryptionMode: 'plain', hostedEscrowEnabled: false,
    });
    const revisions = Array.from({ length: 50 }, (_, index) => (index + 16).toString(16).repeat(20));
    const [today, original, kept] = revisions as [string, string, string];
    const picked = revisions[37]!;
    const rejected = revisions[3]!;
    const workspaceRef = { id: 'checkout', serverId, machineId: 'local', rootPath: '/repo', createdAtMs: 1 };
    const response = ScmLogListResponseSchema.parse(offline ? { success: false, error: 'Machine offline' } : {
        success: true, entries: revisions.map((sha, index) => ({ sha, shortSha: sha.slice(0, 7),
            subject: `Update checkout ${index}`, authorName: 'A', authorEmail: 'a@example.test', timestamp: 1, body: '' })),
    });
    let answer = () => {};
    const answered = new Promise<void>(resolve => { answer = resolve; });
    machineRpc.mockImplementation(async ({ method }) => {
        if (method !== RPC_METHODS.SCM_LOG_LIST) return { success: false };
        await answered;
        return response;
    });
    const logCalls = () => machineRpc.mock.calls.map(([request]) => request).filter(({ method }) => method === RPC_METHODS.SCM_LOG_LIST);
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    storage.setState({ profileScope: account.accountLifetime.scope });
    homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        body: createPlainProjectAccountRowListFixture({ workspaceRefs: [workspaceRef] }),
    });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [workspaceRef] });
    const run = createWorkflowRunSummaryFixture({
        id: `retained-checkout-${offline}`, ownerAccountId: accountId, machineId: workspaceRef.machineId,
        where: { workspaceRefId: workspaceRef.id, machineId: workspaceRef.machineId, directory: workspaceRef.rootPath },
        origin: { kind: 'direct' }, state: 'succeeded', starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
    });
    const definition = createWorkflowDefinitionFixture({
        starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN,
        blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check the outcome', references: [], attachments: [] } }],
    });
    const rejectedRun = { ...run, id: `${run.id}-later` };
    const runList = await createWorkflowRunListStorageFixture({ definition, runs: [rejectedRun, run], metadata: { title: 'Checkout latency' } });
    const held = await retainedComparison(run, original, kept, 1);
    const refused = await retainedComparison(rejectedRun, kept, rejected, recheck, true);
    const byRunId = new Map([[run.id, held.rows], [rejectedRun.id, refused.rows]]);
    const historyReads = () => homes.requestsFor(route).filter(request => (request.input as { operation?: string }).operation === 'invocations.list');
    homes.answer(serverId, `POST ${route}`, { select: raw => {
        const input = raw as { operation: string; runId: string; progressEnvelopes?: boolean };
        if (input.operation === 'list') return { body: runList };
        const rows = byRunId.get(input.runId);
        if (input.operation !== 'invocations.list' || !rows) throw new Error('Unexpected Run history request');
        const progressEnvelopesByInvocationId = Object.fromEntries(rows.map(({ index, envelope }) => [index.id, envelope]));
        return { body: { invocations: rows.map(({ index }) => index), parentRevision: 1,
            ...(input.progressEnvelopes ? { progressEnvelopesByInvocationId, keyCensus: runList.keyCensusByRunId[input.runId] } : {}),
        } };
    } });
    const execute = vi.fn(async (input: unknown) => {
        const request = WorkflowRunStartRequestV1Schema.parse(input);
        return { admission: 'created', run: createWorkflowRunSummaryFixture({
            id: request.runId, ownerAccountId: accountId, machineId: workspaceRef.machineId, origin: { kind: 'direct' },
        }) };
    });
    if (!offline) {
        const external = await answerExternalActionAccountForHome(homes, serverId, {
            machineId: workspaceRef.machineId, actionId: 'workflow.run.start', tokenEpoch: 0, requesterInvocation: 'optional', execute,
        });
        const machine = { ...external.machineProjection, access: external.machine.access };
        storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: {} });
    }

    function Project() {
        const state = useServerCredentialAccountScopeBinding(serverId);
        return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
            <ProjectExperimentsBody isFocused workspaceRef={workspaceRef} />
        </ServerCredentialAccountScopeBindingProvider>;
    }
    const viewport = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1100, height: 2400, scale: 1, fontScale: 1 });
    const screen = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}><ModalProvider><Project /></ModalProvider></InjectedAuthProvider>);
    try {
        await waitForHomeGovernance(() => {
            const diagnostics = { workspaceRef, accountScope: account.accountLifetime.scope,
                runReads: homes.requestsFor(route).map(({ input }) => input) };
            expect(screen.findByTestId(`experiments-entry-${run.id}`), `${screen.getTextContent()} ${JSON.stringify(diagnostics)}`).not.toBeNull();
        });
        expect(screen.findByTestId('experiments-new'), screen.getTextContent()).not.toBeNull();
        await waitForHomeGovernance(() => {
            for (const [runId, rows] of byRunId) {
                const opened = storage.getState().workflowRunInvocationsByRunId[workflowRunStoreKey(runId, account.accountLifetime.scope)];
                for (const { index } of rows) expect(selectWorkflowInvocationCurrentOpened(opened, index.id)).toBeDefined();
            }
        });
        expect(historyReads()).toHaveLength(2);
        const rowText = (id: string) => screen.getTextContent(screen.findByTestId(`experiments-entry-${id}`)!);
        const heldHeadline = t('experiments.headlineBetter', { now: '1', before: '3 seconds' });
        await waitForHomeGovernance(() => {
            expect(rowText(run.id)).toContain(heldHeadline);
            expect(rowText(rejectedRun.id)).not.toContain(heldHeadline);
        });
        if (!offline) {
            await screen.pressByTestIdAsync(`experiments-entry-${run.id}`);
            expect(push).toHaveBeenLastCalledWith(createExperimentRoute(run.id, serverIdentityId));
            const noOp = () => {};
            const pageOf = (shown: typeof run) => renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}>
                <AppPaneProvider><ExperimentRunPage run={shown} accountLifetime={account.accountLifetime} title="Checkout latency"
                    definition={definition} maxTries={null} steps={null} stepsUnderTitle={() => null} inputs={{ mode: 'compare' }}
                    canAnswer={false} onOpenSession={noOp} onOpenCommit={noOp} onOpenReviewHref={noOp} onBack={noOp}
                    onOpenExperiments={noOp} /></AppPaneProvider>
            </InjectedAuthProvider>);
            const page = await pageOf(run);
            try {
                await waitForHomeGovernance(() => {
                    expect(page.getTextContent()).toContain(heldHeadline);
                    expect(page.getTextContent()).toContain(t('experiments.endHeldOwnCheck'));
                });
                // A check belongs to the Home that is open, and this one isn't yet.
                expect(page.findByTestId('experiment-tell-me')).toBeNull();
                const { getActiveServerSnapshot, setActiveServer } = await import('@/sync/domains/server/serverRuntime');
                const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
                await act(async () => {
                    await setActiveServer({ serverId, scope: 'device' });
                    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
                });
                await waitForHomeGovernance(() => expect(page.findByTestId('experiment-tell-me')).not.toBeNull());
                // What was kept goes on being looked at: the App says so itself, and the person says which number, in the window every check starts with.
                expect(page.getTextContent(page.findByTestId('experiment-tell-me')!)).toContain(t('experiments.tellMe.slower'));
                expect(page.findByTestId('experiment-tell-me-check')).toBeNull();
                await page.pressByTestIdAsync('experiment-tell-me-start');
                await waitForHomeGovernance(() => expect(screen.findByTestId('check-number.back')).not.toBeNull());
                await screen.pressByTestIdAsync('check-number.back');
            } finally {
                await page.unmount();
            }

            // One that belongs to a conversation offers it there, under the notice of its end, and not on its page.
            const ofSession = await pageOf({ ...run, origin: { kind: 'direct', originSessionId: 'lead' } });
            await waitForHomeGovernance(() => expect(ofSession.getTextContent()).toContain(t('experiments.endHeldOwnCheck')));
            expect(ofSession.findByTestId('experiment-tell-me')).toBeNull();
            await ofSession.unmount();
            const { WorkerUpdateCard } = await import('@/components/sessions/work/WorkerUpdateCard');
            const { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } = await import('@/dev/testkit');
            const notice = (runId: string, kind: 'app' | 'readOnly') => renderWithSessionTranscriptSource(<InjectedAuthProvider credentials={null}>
                <WorkerUpdateCard serverId={serverId} update={{ v: 1, workerKind: 'workflow_run', workerId: runId, ownerState: 'succeeded', wake: 'finished', headline: 'Workflow succeeded', canInspect: true }} />
            </InjectedAuthProvider>, { ...createTestSessionTranscriptSource({ sessionId: 'lead', serverId }), kind });
            for (const [runId, kind, offered] of [[run.id, 'app', true], [run.id, 'readOnly', false], [rejectedRun.id, 'app', false]] as const) {
                const card = await notice(runId, kind);
                await waitForHomeGovernance(() => expect(card.findByTestId('experiment-summary')).not.toBeNull());
                if (offered) await waitForHomeGovernance(() => expect(card.findByTestId('experiment-tell-me-start')).not.toBeNull());
                expect(card.findByTestId('experiment-tell-me') !== null, `${runId} ${kind}`).toBe(offered);
                if (offered) {
                    // Under the card of the result, and not in it.
                    const inCard = card.findByTestId(`worker-update:${runId}`)!;
                    expect(inCard.findAll((node) => node.props.testID === 'experiment-summary').length).toBeGreaterThan(0);
                    expect(inCard.findAll((node) => node.props.testID === 'experiment-tell-me')).toHaveLength(0);
                    await card.pressByTestIdAsync('experiment-tell-me-start');
                    await waitForHomeGovernance(() => expect(screen.findByTestId('check-number.back')).not.toBeNull());
                    await screen.pressByTestIdAsync('check-number.back');
                }
                await card.unmount();
            }
            // The conversation's Project knows its pull request: open, the change isn't in use yet; merged, it is.
            const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { createScmCapabilities } = await import('@happier-dev/protocol/scm');
            storage.getState().applySessions([createSessionFixture({ id: 'lead', serverId, metadata: { machineId: 'local', path: '/repo', host: 'local' } })]);
            const publish = (state: 'open' | 'merged') => act(async () => { storage.getState().updateSessionProjectScmSnapshot('lead', {
                projectKey: 'local:/repo', fetchedAt: Date.now(), repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git', remotes: [], worktrees: [] },
                capabilities: createScmCapabilities({ readStatus: true }), branch: { head: 'faster', upstream: null, ahead: 0, behind: 0, detached: false }, stashCount: 0, hasConflicts: false, entries: [],
                totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 },
                pullRequestStatus: { provider: GITHUB, headBranch: 'faster', baseBranch: 'main', authState: 'authenticated', checkedAt: Date.now(),
                    openPullRequest: { provider: GITHUB, number: 7, title: 'Faster checkout', url: 'https://github.com/shop/shop/pull/7', baseBranch: 'main', headBranch: 'faster', state } },
            }, serverId); });
            const { ExperimentConversationTellMe } = await import('@/components/experiments/ExperimentTellMe');
            const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
            await publish('open');
            const waiting = await renderScreenWithHappierUi(<InjectedAuthProvider credentials={null}>
                <ExperimentConversationTellMe run={{ ...run, origin: { kind: 'direct', originSessionId: 'lead' } }} view={EXPERIMENT_SCENES.ended!} experiment={null} accountLifetime={account.accountLifetime} />
            </InjectedAuthProvider>);
            await flushHookEffects({ cycles: 3 });
            expect(waiting.findByTestId('experiment-tell-me')).toBeNull();
            await publish('merged');
            await waitForHomeGovernance(() => expect(waiting.findByTestId('experiment-tell-me-start')).not.toBeNull());
            await waiting.unmount();
        }
        expect(logCalls()).toHaveLength(0);
        const historyReadsBeforeNew = historyReads().length;
        await screen.pressByTestIdAsync('experiments-new');
        await waitForHomeGovernance(() => expect(screen.findByTestId('experiment-start-options')).not.toBeNull());
        expect(logCalls()).toEqual([expect.objectContaining({ machineId: 'local', serverId,
            payload: expect.objectContaining({ cwd: '/repo', limit: 50, skip: 0 }) })]);
        // The computer has not answered yet, and the person already writes.
        await screen.pressByTestIdAsync('experiment-start-measured:script');
        await screen.pressByTestIdAsync('experiment-start-options');
        for (const [name, value] of Object.entries({ objective: 'Checkout latency', enough: '2', unit: 'seconds', script: './measure.sh' })) {
            await act(async () => { screen.findByTestId(`experiment-start-${name}`)!.props.onChangeText(value); });
        }
        const field = (testID: string) => screen.root.findAll(node => node.props.testID === testID && typeof node.props.onSelect === 'function')[0]!;
        const ways = () => (field('experiment-start-way').props.items as readonly { id: string }[]).map(({ id }) => id);
        expect(ways()).toEqual(['keep_trying', 'try_one_change']);
        await act(async () => { answer(); await answered; });
        if (offline) {
            await flushHookEffects();
            expect(ways()).toEqual(['keep_trying', 'try_one_change']);
            expect(screen.findByTestId('experiment-start-problem')).toBeNull();
        } else await waitForHomeGovernance(() => expect(ways()).toContain('compare'));
        expect(field('experiment-start-way').props.selectedId).toBe('keep_trying');
        expect(screen.findByTestId('experiment-start-objective')!.props.value).toBe('Checkout latency');
        expect(screen.findByTestId('experiment-start-script')!.props.value).toBe('./measure.sh');
        if (offline) return;

        await act(async () => { field('experiment-start-way').props.onSelect('compare'); });
        const chosen = () => revisions.filter(sha => screen.findByTestId(`experiment-start-version:${sha}`) !== null);
        expect(chosen()).toEqual([today]);
        const picker = () => screen.root.findAll(node => typeof node.props.onCommit === 'function' && Array.isArray(node.props.candidates))[0]!.props as MultiSelectFieldProps;
        const offers = () => picker().candidates;
        expect(offers()).toHaveLength(50);
        expect(offers()[0]).toMatchObject({ id: kept, title: 'Quicker checkout', subtitle: `1 s · ${kept.slice(0, 7)}` });
        expect(offers().find(({ id }) => id === rejected)?.title).toBe('Update checkout 3');
        expect(picker().selectedIds).toEqual([today]);
        await act(async () => { void picker().onCommit([kept, today, original, picked]); });
        await screen.pressByTestIdAsync(`experiment-start-version:${original}`);
        expect(chosen()).toEqual([today, kept, picked]);
        await screen.pressByTestIdAsync('experiment-start');
        await waitForHomeGovernance(() => expect(execute, screen.getTextContent()).toHaveBeenCalledTimes(1));
        const submitted = WorkflowRunStartRequestV1Schema.parse(execute.mock.calls[0]![0]);
        expect(submitted.inputs).toMatchObject({ mode: 'compare', objective: 'Checkout latency' });
        if (!held.invocation) throw new Error('Expected the earlier keep to have a confirmation invocation');
        expect(submitted.inputs?.versions).toEqual([
            { revision: today, name: `Update checkout 0 · ${today.slice(0, 7)}` },
            { revision: kept, name: 'Quicker checkout', invocations: [held.invocation] },
            { revision: picked, name: `Update checkout 37 · ${picked.slice(0, 7)}` },
        ]);
        expect(historyReads()).toHaveLength(historyReadsBeforeNew);
        expect(logCalls()).toHaveLength(1);
    } finally {
        await screen.unmount();
        viewport.mockRestore();
        storage.setState({ profileScope: previous.profileScope, machines: previous.machines, machineListByServerId: previous.machineListByServerId });
        account.dispose();
    }
});

async function retainedComparison(
    run: import('@happier-dev/protocol/workflows/workflowProgressV1').WorkflowRunSummaryV1,
    original: string,
    kept: string,
    recheck: number | null,
    followsKept = false,
) {
    const { StrictJsonValueSchema } = await import('@happier-dev/protocol/json/strictJsonValue');
    const { MACHINES_COMMAND_RUN_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { WorkflowProgressEnvelopeV1Schema } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
    const { WorkflowRevisionAddressedReadingV1Schema } = await import('@happier-dev/protocol/workflows/workflowReadingV1');
    const { executeWorkflowExperimentV1, WorkflowExperimentInputV1Schema } = await import('@happier-dev/protocol/workflows/workflowExperimentV1');
    const { createWorkflowInvocationIndexFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
        await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const rows: { index: ReturnType<typeof createWorkflowInvocationIndexFixture>; progress: ReturnType<typeof WorkflowProgressEnvelopeV1Schema.parse> }[] = [];
    function record(blockId: string, result: unknown) {
        const sequence = String(rows.length);
        const id = `${run.id}-${blockId}-${sequence}`;
        const index = createWorkflowInvocationIndexFixture({ id, runId: run.id, sequence, lifecycle: 'completed' });
        rows.push({ index, progress: WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: index.attempt,
            logicalInvocationRecordId: id, invocationPath: { blockId, scope: [] }, result,
        }) });
    }
    const firstMeasurements = [original, kept].map((revision, position) => {
        const id = `${run.id}-reading-${position}`;
        const index = createWorkflowInvocationIndexFixture({ id, runId: run.id, sequence: String(position), lifecycle: 'completed' });
        const invocation = { runId: run.id, invocationRecordId: id, invocationAttempt: index.attempt };
        const reading = WorkflowRevisionAddressedReadingV1Schema.parse({
            source: { invocation, revision, environment: 'bench', runner: 'runner' },
            reading: { kind: 'value', measure: 'p95', subject: 'checkout', unit: 's', period: { from: 100, to: 200 },
                value: position === 0 ? (followsKept ? 1 : 3) : (followsKept ? 0.7 : 1),
                coverage: 'complete' },
        });
        rows.push({ index, progress: WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: index.attempt, logicalInvocationRecordId: id,
            invocationPath: { blockId: 'compare-measure', scope: [{ kind: 'iteration', blockId: 'compare-trials', index: position }] },
            execution: { kind: 'action', actionId: MACHINES_COMMAND_RUN_ACTION_ID_V1, localInputId: id, actionRequestId: id, input: { command: './measure.sh' } },
            reading,
        }) });
        return { reading, version: { revision, name: position === 0 ? 'Original checkout' : 'Quicker checkout', invocations: [invocation] } };
    });
    const evaluate = (input: unknown) => executeWorkflowExperimentV1(WorkflowExperimentInputV1Schema.parse(input), async address => {
        const row = rows.find(({ index }) => index.id === address.invocationRecordId && index.runId === address.runId && index.attempt === address.invocationAttempt);
        return row && { row, readRun: async () => { throw new Error('The previous comparison uses measured readings'); } };
    }, async () => undefined);
    const versions = firstMeasurements.map(entry => entry.version);
    const admitted = await evaluate({ phase: 'prepare_compare', versions, objective: 'Checkout latency', repeats: 1,
        measurement: './measure.sh', confirmation: './check.sh', confirmationReset: '', goodEnough: null, aimFor: '',
        conditions: [{ kind: 'measure', id: 'speed', name: 'Checkout latency', measure: 'p95', unit: 's', subject: 'checkout',
            comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' }],
    });
    if (!admitted || !('versions' in admitted)) throw new Error('Expected admitted comparison versions');
    const { conditions, repeats, versions: prepared } = admitted;
    const compared = await evaluate({ phase: 'evaluate_compared', conditions, repeats, versions: prepared, keepVersion: kept });
    const selected = await evaluate({ phase: 'select', compared, compareRule: admitted });
    if (!selected || !('selection' in selected)) throw new Error('Expected the previous comparison to select a version');
    const first = firstMeasurements[1]!.reading;
    const repeat = recheck === null ? null : WorkflowRevisionAddressedReadingV1Schema.parse({
        source: { ...first.source, invocation: { ...first.source.invocation, invocationRecordId: `${run.id}-confirmed` } },
        reading: { ...first.reading, value: recheck },
    });
    if (repeat) {
        const { invocationRecordId: id } = repeat.source.invocation;
        const index = createWorkflowInvocationIndexFixture({ id, runId: run.id, sequence: String(rows.length), lifecycle: 'completed' });
        rows.push({ index, progress: WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: index.attempt, logicalInvocationRecordId: id,
            invocationPath: { blockId: 'confirm-measure', scope: [] }, reading: repeat,
        }) });
    }
    const measurements = repeat ? [{ results: { 'confirm-measure-evidence': repeat } }] : [];
    const confirmed = await evaluate({ phase: 'confirm', selection: selected.selection, measurements });
    if (!confirmed || !('keptVersion' in confirmed)) throw new Error('Expected a confirmation');
    if (followsKept) {
        expect(confirmed).toMatchObject({ status: recheck === null ? 'not_known' : 'did_not_hold',
            keptVersion: { status: 'none' }, chosenReadings: [first], readings: repeat ? [repeat] : [] });
    } else {
        expect(confirmed).toMatchObject({ status: 'held', keptVersion: { status: 'kept' } });
    }
    record('evaluate-compared', StrictJsonValueSchema.parse(JSON.parse(JSON.stringify(compared))));
    record('confirm', confirmed);
    record('experiment-result', await evaluate({ phase: 'finish', mode: 'compare', keptVersion: confirmed.keptVersion,
        ...('confirmationStatus' in confirmed ? { confirmationStatus: confirmed.confirmationStatus } : {}) }));
    return { invocation: repeat?.source.invocation, rows: rows.map(({ index, progress }) => ({
        index, envelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId: run.ownerAccountId, runId: run.id,
                recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal, attempt: index.attempt },
            progress,
        })),
    })) };
}
