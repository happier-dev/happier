import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DeploymentVersionListResultV1Schema } from '@happier-dev/protocol';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { pressTestInstanceAsync } from '@/dev/testkit/render/renderScreen';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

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

afterEach(async () => {
    standardCleanup();
    push.mockClear();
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
    const history = Promise.withResolvers<void>();
    homes.answer(serverId, `POST ${route}`, { select: async raw => {
        const input = raw as { operation: string; runId: string; progressEnvelopes?: boolean };
        if (input.operation === 'list') {
            return { body: runList };
        }
        if (input.operation !== 'invocations.list') throw new Error(`Unexpected Workflow storage operation ${input.operation}`);
        const rows = rowsByRun.get(input.runId);
        if (!rows) throw new Error(`Unexpected Run ${input.runId}`);
        if (input.progressEnvelopes) await history.promise;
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
        history.resolve();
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
        history.resolve();
        await screen.unmount();
        viewport.mockRestore();
        storage.setState({ profileScope: previousScope });
        account.dispose();
    }
});
