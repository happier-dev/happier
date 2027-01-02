/** @vitest-environment jsdom */
import { Dimensions } from 'react-native';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { ANALYTICS_SELECTION_READING_ACTION_V1, encodeAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { SharedSavedSecretListOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { HostedWorkerSecretPinV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AutomationDefinitionDetailSchema, AutomationDefinitionDetailsRequestSchema, AutomationDefinitionDetailsResponseSchema, AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationSharedChartCheckV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { MachineAgentInventoryItemSchema } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { PluginManifestV2Schema } from '@happier-dev/protocol/plugins/manifest';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentsListActionInputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ArtifactHttpReadV1Schema, ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { WorkflowRunsOnTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowMetricSeriesV1 } from '@happier-dev/protocol/workflows/workflowMetricSeriesV1';
import { WorkflowRunReadingsRequestV1Schema, WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WorkflowResolvedInputsV1Schema } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { ProjectDefinitionInspectOutputSchema } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { WorkspaceRefV1WriteSchema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createDatabaseStatementCheckSource, openDatabaseStatementCheck } from '@happier-dev/plugins-database-workbench/statement-check';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createSharedChartCheckHttpBoundary } from '@/dev/testkit/harness/sharedChartCheckHttpBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import type { DeploymentVersionView } from '@/components/projects/deployments/versions/deploymentVersionViews';
import { createVisitorVersion } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { WindowCheckRecord } from './useCheckEdit';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => route.params }).module);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const automations = createWorkflowAutomationHttpBoundary();
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { CheckForm, showExistingViewCheckSheet, showQualifiedCheckSheet, showViewCheckSheet, VIEW_CHECK_SHEET } = await import('./ViewCheckSheet');
const { HOME_CHANNEL } = await import('./useCheckEdit');
const { useCheckRunOwn } = await import('./CheckRunOwn');
const { AT_ONCE, defaultCheckSchedule } = await import('./viewCheck');
const { Modal } = await import('@/modal');
const { ViewCheckSpecimen } = await import('@/components/dev/viewCheck/ViewCheckSpecimen');
const { BUNDLED_CANONICAL_AGENT_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
const { refreshAcpCatalog } = await import('@/sync/engine/settings/acpCatalogEngine');
const { SessionGoalScriptConditions } = await import('@/components/sessions/workState/SessionGoalScriptConditions');
const { showScriptCheckSheet } = await import('./ScriptCheckSheet');
const { openMonitoringMetricCheck, projectMonitoringMetricChecks } = await import('./monitoringMetricChecks');
const { showCheckNumberPickSheet } = await import('./CheckNumberPickSheet');
const { addNumberCheck } = await import('./addNumberCheck');
const { showDiscussionCheckSheet } = await import('./DiscussionCheckSheet');
const { createWorkflowDefinition, deleteWorkflowDefinition, getWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { listWorkflowTriggerSets } = await import('@/sync/domains/workflows/workflowTriggerActions');
const { summary } = await import('@/sync/ops/discussions/discussionRepository.testkit');
const { storage } = await import('@/sync/domains/state/storage');
const { checkSpecimen } = await import('@/components/dev/deployments/MetricChecksSpecimen');

let close: (() => Promise<void>) | null = null;
afterEach(async () => { await close?.(); close = null; automations.clear(); route.params = {}; await account.reset(); });

/** The App's own window layer, with nothing drawn behind it. */
async function openApp(content?: React.ReactNode) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(<InjectedAuthProvider credentials={null}><ModalProvider>{content}</ModalProvider></InjectedAuthProvider>));
    close = async () => { await act(async () => root.unmount()); container.remove(); };
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const until = (condition: () => unknown) => vi.waitFor(async () => { await act(async () => {}); expect(condition(), document.body.textContent ?? '').toBeTruthy(); }, { timeout: 15_000 });
    return { find, until, text: () => document.body.textContent ?? '',
        press: async (id: string) => { await until(() => find(id)); await act(async () => find(id)!.click()); },
        type: async (id: string, value: string) => { await act(async () => {
            const field = find(id) as HTMLInputElement;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }); } };
}

const DAY = 86_400_000;
const ARTIFACT = 'daily-orders';
const MACHINE = 'orders-computer';

/** An Account with one saved View of daily orders and the computer that reads it. */
async function restoreOrders(values: readonly number[], counted?: number, features?: ReturnType<typeof createRootLayoutFeaturesResponse>, moreChannels: readonly Readonly<{ value: string; label: string }>[] = [],
    moreMachines: readonly ReturnType<typeof createMachineFixture>[] = []) {
    const today = Math.floor(Date.now() / DAY) * DAY;
    const periods = values.map((value, index) => ({ period: { from: today - (values.length - index) * DAY, to: today - (values.length - 1 - index) * DAY }, value,
        ...(counted === undefined ? {} : { sampleCount: counted }) }));
    const series: WorkflowMetricSeriesV1 = { periods, missingPeriods: [], provenance: { queryRef: { rowId: 'orders' }, completeness: { complete: true } } };
    const action = WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1;
    const sourceCustody = { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'views-build' } };
    const executionOrigin = { serverIdentityId: 'srv_orders', sourceRef: { machineId: MACHINE, pluginId: action.pluginId, sourceCustody } };
    const occurrenceId = 'orders-occurrence';
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1, projection: { v: 2, generation: 1,
        installedPackagesById: { [action.pluginId]: { id: action.pluginId, displayName: 'Data Views', version: '1.0.0', enabled: true,
            source: { kind: 'bundled', locator: action.pluginId }, occurrenceId, executionOrigin, sourceCustody, declaresContributionPoints: false } },
        agentsById: { claude: { id: 'claude', identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } },
        actionsById: Object.fromEntries([action, ANALYTICS_SELECTION_READING_ACTION_V1, { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.readAdmission }].map(action => [buildQualifiedPluginContributionKey(action), PluginProjectedActionV2Schema.parse({ id: action.localId, pluginId: action.pluginId, occurrenceId, executionOrigin,
            title: 'Read series', scopes: ['global'], surfaces: ['ui', 'plugin'], execution: { target: 'daemon' }, dangerLevel: 'safe', readOnly: true, available: true,
            authorization: { generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] } })])) } }));
    rpc.intercept(RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ, () => ({ ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } }));
    const availability = PluginAvailabilityActionHttpPathsV1;
    await account.restore({ accountId: 'orders-account', currentAccount: true, serverIdentityId: 'srv_orders', ...(features ? { features } : {}), httpAnswers: {
        [`POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`]: { select: raw => {
            WorkflowRunReadingsRequestV1Schema.parse(raw);
            return { body: WorkflowRunReadingsResultV1Schema.parse({ readingsByTriggerId: {} }) };
        } },
        [`POST ${availability['account.plugins.availability.materializations.read']}`]: { body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] } },
        [`POST ${availability['account.plugins.availability.intents.list']}`]: { select: body => {
            const { pluginIds, knownPluginIds } = PluginAvailabilityIntentsListActionInputV1Schema.parse(body);
            return { body: { availabilityCursor: 1, pluginIds: [], failedPluginIds: [], intentReads: (pluginIds ?? knownPluginIds ?? []).map(pluginId => ({ pluginId, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] } })) } };
        } },
    } });
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const artifact = encodeAnalyticsViewArtifact({ title: 'Orders', source: { kind: 'database-query', savedQuery: { ownerAccountId: scope.accountId, rowId: 'orders', revision: 1 } },
        presentation: { kind: 'chart', series: { periodColumn: 'day', measureColumn: 'orders', granularity: 'day' } } });
    account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture({ ...artifact, id: ARTIFACT, sourceServerId: scope.serverId, title: 'Orders',
        isDecrypted: true, ownerAccountId: scope.accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));
    const answer = (path: string) => account.home.answer(scope.serverId, path, { select: async (_body, request) => {
        const response = await automations.handle(new URL(request.url), request.init);
        if (!response) throw new Error('Expected the Automation boundary');
        return { status: response.status, body: await response.json() };
    } });
    for (const path of ['POST /v3/automations/query', 'GET /v3/automations', 'POST /v3/automations']) answer(path);
    let shared: readonly AutomationSharedChartCheckV1[] = [];
    let sharedRead: 'answers' | 'fails' | 'hangs' = 'answers';
    account.home.answer(scope.serverId, 'GET /v3/automations/shared-chart-checks', { select: async () => {
        if (sharedRead === 'hangs') await new Promise<never>(() => {});
        return sharedRead === 'fails' ? { status: 500, body: { error: 'internal' } } : { body: { checks: shared } };
    } });
    let unreadable = false;
    const invoked: unknown[] = [];
    const answers: unknown[] = [];
    let refusal: string | null = null;
    const boundary = await answerExternalActionAccountForHome(account.home, scope.serverId, { actionId: 'action.invoke', machineId: MACHINE, tokenEpoch: 0,
        execute: input => {
            if (JSON.stringify(input).includes(`"${ANALYTICS_VIEW_ACTION_IDS.readAdmission}"`)) return refusal ? { kind: 'view-only', refusal } : { kind: 'runnable', requesterAccountId: scope.accountId };
            if (unreadable) throw new Error('The database is off');
            invoked.push(input);
            return answers.length > 0 ? answers.shift() : series;
        } });
    await answerExternalActionAccountForHome(account.home, scope.serverId, { actionId: 'action.options.resolve', machineId: MACHINE, tokenEpoch: 0,
        execute: () => ({ actionId: null, fieldPath: null, optionsSourceId: 'notifications.channels.available', options: [{ value: 'builtin:expo_push', label: 'Push notifications' }, { value: 'email', label: 'Email' }, ...moreChannels] }) });
    await account.publishMachines(scope.serverId, [createMachineFixture({ id: MACHINE, activeAt: Date.now(), accessClass: 'full', access: boundary.machine.access,
        installationId: boundary.machine.installationId, installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey }), ...moreMachines]);
    return { invoked, answers,
        saveChart: (id: string, title: string, query: Extract<Parameters<typeof encodeAnalyticsViewArtifact>[0]['source'], { kind: 'product-analytics' }>['query'],
            collectorMachineId?: string) =>
            account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture({ ...encodeAnalyticsViewArtifact({ title,
                source: { kind: 'product-analytics', query, ...(collectorMachineId ? { collectorMachineId } : {}) }, presentation: { kind: 'chart', measure: 'uniqueActors' } }), id, sourceServerId: scope.serverId, title,
                isDecrypted: true, ownerAccountId: scope.accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 2, createdAt: 2, updatedAt: 2 }, scope.accountId)),
        readShared: (next: typeof sharedRead) => { sharedRead = next; },
        /** Somebody else keeps a check on this chart. */
        shareCheck: (check: AutomationSharedChartCheckV1, readRefusal: string | null = null) => {
            shared = [check];
            refusal = readRefusal;
            const consent = createSharedChartCheckHttpBoundary({ checkRef: check.checkRef, callerAccountId: scope.accountId, owns: false });
            for (const [path, response] of Object.entries(consent.answers)) account.home.answer(scope.serverId, path, response);
            return consent;
        }, loseNumbers: () => { unreadable = true; }, answerSet: (id: string) => { for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) answer(`${method} /v3/automations/${id}`); } };
}

it('sets a check from the numbers it shows, and opens that same check again', async () => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62, 65, 61, 60, 63, 62, 41, 40, 61, 62, 63, 64]);
    const app = await openApp();
    // A Board card nobody renamed carries its widget's general name; the check carries the View's own.
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Data View' }));
    await app.until(() => app.find('view-check.would'));
    // Three days below, two of them in a row: it would have told twice.
    await app.type('view-check.limit-field', '50');
    expect(app.find('view-check.would')?.textContent).toContain('It would have told you twice');
    expect(app.find('view-check.message')?.textContent).toContain('Orders is below 50');
    expect(app.find('view-check.message')?.textContent).toContain('It\'s 41. You wanted to know below 50.');
    // This App can't have the Home look, so the computer does, and nothing says that something is missing.
    expect(app.find('view-check.when')?.textContent).toContain('looks, while it is on');
    expect(app.find('view-check.status')).toBeNull();
    // What a look costs is asked where it says when it looks.
    expect(app.find('view-check-trigger-query-estimate')).toBeNull();
    await app.press('view-check.when');
    await app.until(() => app.find('view-check-trigger-query-estimate'));
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
    expect(automations.creates[0]).toMatchObject({ enabled: true, assignments: [expect.objectContaining({ machineId: MACHINE })] });
    // Its saved name stays as it is when the limit changes, so it holds no limit.
    expect(JSON.stringify(automations.creates[0])).toContain('"name":"Orders"');

    const [saved] = automations.rows.values();
    const [trigger] = saved!.triggers;
    orders.answerSet(saved!.id);
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.stop'));
    expect((app.find('view-check.limit-field') as HTMLInputElement).value).toBe('50');
    expect(app.find('view-check.workflow')).not.toBeNull();
    await app.until(() => app.find('view-check.would'));
    // It never looked, so stopping it is one press that can be taken back.
    await app.press('view-check.stop');
    await app.until(() => !automations.rows.get(saved!.id)?.triggers.some(item => item.id === trigger!.id));
    await app.press('view-check.undo');
    await app.until(() => [...automations.rows.values()].some(set => set.triggers.some(item => item.enabled)));
    const restored = [...automations.rows.values()].flatMap(set => set.triggers).find(item => item.id !== trigger!.id);
    expect(restored).toMatchObject({ chartRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } } });
});

/** Saves a check and pauses it, both through the window: only its trigger is off then, not its set. */
async function pauseSavedCheck(orders: Awaited<ReturnType<typeof restoreOrders>>, app: Awaited<ReturnType<typeof openApp>>) {
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '50');
    await app.press('view-check.submit');
    await app.until(() => automations.rows.size === 1 && !app.find('view-check.submit'));
    const id = [...automations.rows.keys()][0]!;
    orders.answerSet(id);
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.press('view-check.when');
    await app.press('view-check.on.switch');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    expect(automations.rows.get(id)).toMatchObject({ enabled: true, triggers: [{ enabled: false }] });
    return id;
}

it('brings a stopped check back as it was, paused and without its numbers', async () => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62]);
    const app = await openApp();
    const automationId = await pauseSavedCheck(orders, app);
    const paused = automations.rows.get(automationId)!;
    const [trigger] = paused.triggers;
    if (trigger?.kind !== 'schedule') throw new Error('Expected the saved check schedule');

    orders.loseNumbers();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.press('view-check.stop');
    await app.until(() => !automations.rows.get(automationId)?.triggers.some(item => item.id === trigger.id));
    await app.press('view-check.undo');
    const restored = () => [...automations.rows.values()].find(set => set.triggers.length > 0);
    await app.until(restored);
    expect(restored()).toMatchObject({
        triggers: [{ kind: 'schedule', schedule: trigger.schedule, enabled: false }],
        assignments: paused.assignments,
    });
});

it('switches a paused check on again with Save', async () => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62]);
    const app = await openApp();
    const id = await pauseSavedCheck(orders, app);
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    // Closed, the row that says when it looks also says that it doesn’t.
    expect(app.find('view-check.when')?.textContent).toContain('Paused');
    await app.press('view-check.when');
    await app.press('view-check.on.switch');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 2 && !app.find('view-check.submit'));
    expect(automations.rows.get(id)).toMatchObject({ enabled: true, triggers: [{ enabled: true }] });
});

it('opens the one check it was asked for, with no way to begin another there', async () => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62]);
    const app = await openApp();
    const automationId = await pauseSavedCheck(orders, app);
    const triggerId = automations.rows.get(automationId)!.triggers[0]!.id;
    await act(async () => showExistingViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders', automationId, triggerId, accountLifetime: captureActiveServerAccountScopeLifetime()! }));
    await app.until(() => app.find('view-check.stop'));
    expect(app.find('view-check.limit-field')).not.toBeNull();
    expect(app.find('view-check.another')).toBeNull();
});

it('sends the words somebody wrote after the number, and shows them again', async () => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62]);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '50');
    await app.type('view-check.words.field', 'Ask Mia.');
    expect(app.find('view-check.message')?.textContent).toContain('It\'s 47. Ask Mia.');
    await app.press('view-check.submit');
    await app.until(() => automations.rows.size === 1 && !app.find('view-check.submit'));
    orders.answerSet([...automations.rows.keys()][0]!);
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.words.field'));
    expect((app.find('view-check.words.field') as HTMLInputElement).value).toBe('Ask Mia.');
});

it('waits as long as the person chose, and asks for a least count only where the View counts', async () => {
    await restoreOrders([60, 62, 61, 64, 63, 47, 62, 65, 61, 60, 63, 62, 41, 40, 61, 62, 63, 64]);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '50');
    expect(app.find('view-check.readings:1')?.textContent).toContain('twice');
    await app.press('view-check.readings:2');
    expect(app.find('view-check.would')?.textContent).toContain('It would have told you once');
    expect(app.find('view-check.at-least')).toBeNull();
    // A second limit starts further out than the first, so it can be saved as it stands.
    await app.press('view-check.again');
    await app.press('view-check.worse.switch');
    expect(Number((app.find('view-check.second.field') as HTMLInputElement).value)).toBeLessThan(50);
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1);
    expect(JSON.stringify(automations.creates[0])).toContain('"consecutiveReadings":2');
    expect(JSON.stringify(automations.creates[0])).toContain('"severeThreshold":');
});

it('offers a retry when the saved chart’s collector is gone and another computer is connected', async () => {
    const orders = await restoreOrders([60, 62]);
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    orders.saveChart('visitors', 'Daily visitors', { operation: 'trend',
        input: { serverId: scope.serverId, environmentId: 'shop', since: 0, until: 7 * DAY, bucketMs: DAY } }, 'removed-collector');

    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: 'visitors', name: 'Daily visitors' }));
    await app.until(() => app.find('view-check.not-read'));
    expect(app.find('view-check.read-again')).not.toBeNull();
    expect(app.find('view-check.submit')?.getAttribute('aria-disabled')).toBe('true');
});

it('hands the crossing to the fields of a saved Automation, and shows nothing for one without fields', async () => {
    const orders = await restoreOrders([60, 62, 61, 47, 62, 65]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const { createCheckLookStep } = await import('./useCheckEdit');
    const step = { ...createCheckLookStep('Orders', true), execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
    const schedule = async (title: string, inputs: import('@happier-dev/protocol/workflows/workflowV1').WorkflowDefinitionV1['inputs'], values: Record<string, number>) => {
        const { definitionId } = await createWorkflowDefinition({ accountLifetime: lifetime, metadata: { title }, definition: { version: 1, inputs, defaults: {}, blocks: [step] } });
        const known = new Set(automations.rows.keys());
        await addWorkflowTrigger({ workflow: definitionId, project: { machineId: MACHINE, directory: '/work/orders' }, executionTarget: { kind: 'session' }, inputs: values,
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: DAY, scheduleExpr: null, timezone: 'UTC' } } }, { accountLifetime: lifetime });
        return [...automations.rows.keys()].find(id => !known.has(id))!;
    };
    const report = await schedule('Marketing report', [{ name: 'orderLimit', valueType: 'number', required: true }, { name: 'currentOrders', valueType: 'number', required: false },
        { name: 'day', valueType: 'json', required: false }], { orderLimit: 20 });
    const digest = await schedule('Morning digest', [], {});
    for (const id of automations.rows.keys()) orders.answerSet(id);
    const before = new Set(automations.rows.keys());
    const created = automations.creates.length;
    const app = await openApp();
    const open = async () => { await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' })); await app.until(() => app.find('view-check.would')); };
    const from = (name: string) => app.find(`view-check.own.from.${name}.trigger`)?.textContent ?? '';
    const canSave = () => app.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true';
    const choose = async (id: string) => {
        await app.press('view-check.own.workflow.trigger');
        await app.until(() => app.find(`view-check.own.workflow:automation:${id}`));
        await app.press(`view-check.own.workflow:automation:${id}`);
    };
    await open();
    await app.type('view-check.limit-field', '50');
    await app.press('view-check.then:run_own');
    await choose(digest);
    await app.until(canSave);
    expect(app.find('view-check.own.fields')).toBeNull();
    await choose(report);
    // What it was saved with stays; what it lacks gets what fits.
    await app.until(() => from('currentOrders').includes('The number'));
    expect(from('orderLimit')).toContain('Its saved value');
    expect(from('day')).toContain('The day');
    await app.press('view-check.own.from.orderLimit.trigger');
    await app.press('view-check.own.from.orderLimit:limit');
    await app.until(canSave);
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === created + 1 && !app.find('view-check.submit'));
    const id = [...automations.rows.keys()].find(candidate => !before.has(candidate))!;
    orders.answerSet(id);
    expect(await readFollowup(id)).toMatchObject({ kind: 'action', input: { automationId: { kind: 'literal', value: report } },
        metricReaction: { crossingInputs: { orderLimit: 'limit', currentOrders: 'value', day: 'period' } } });

    await open();
    await app.until(() => from('orderLimit').includes('Your limit'));
    for (const name of ['orderLimit', 'currentOrders', 'day']) {
        await app.press(`view-check.own.from.${name}.trigger`);
        await app.press(`view-check.own.from.${name}:fixed`);
    }
    expect(from('orderLimit')).toContain('Its saved value');
    expect(from('day')).toContain('Not set');
    await app.until(canSave);
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    const followup = await readFollowup(id);
    expect(followup?.kind === 'action' ? followup.metricReaction?.crossingInputs : null).toBeUndefined();
});

it('says what a further place of a Home check lacks when no computer can send there', async () => {
    await restoreOrders([60, 41]);
    await account.publishMachines(captureActiveServerAccountScopeLifetime()!.scope.serverId, []);
    const { useCheckEdit } = await import('./useCheckEdit');
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    const edit = await renderHook(() => useCheckEdit({ artifactId: ARTIFACT, name: 'Orders', record: null, homeLook: null, canApprove: true, periods: null,
        lifetime: captureActiveServerAccountScopeLifetime()!, read: { homeCanLook: true, machineId: null, source } }));
    try {
        await act(async () => { edit.getCurrent().onLimitChange(50); edit.getCurrent().setSendTo([{ channelId: 'email' }]); });
        expect(edit.getCurrent()).toMatchObject({ home: true, built: { ready: false }, missing: 'The other places need a connected computer' });
    } finally { await edit.unmount(); }
});

it('says the wait in its sentence, and rings a day that is past the limit but not enough yet', async () => {
    // The chart draws once it knows its room, which jsdom has none of.
    const measured = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(480);
    vi.stubGlobal('ResizeObserver', class {
        constructor(private readonly notify: ResizeObserverCallback) {}
        observe(target: Element) { queueMicrotask(() => this.notify([{ target, contentRect: { width: 480, height: 200 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)); }
        unobserve() {}
        disconnect() {}
    });
    try {
        await restoreOrders([60, 62, 61, 64, 63, 47, 62, 65, 61, 60, 63, 62, 41, 40, 61, 62, 63, 64]);
        const app = await openApp();
        await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
        await app.until(() => app.find('view-check.would'));
        await app.type('view-check.limit-field', '50');
        const rings = (kind: string) => document.querySelectorAll(`[data-testid^="view-check.${kind}-"]`).length;
        await app.until(() => rings('told') === 2);
        const words = () => app.text().replaceAll('\u00a0', ' ');
        expect(rings('waiting')).toBe(0);
        // The notice shows the day it would have told about, on its own small line.
        await app.until(() => app.find('view-check.message.curve.point'));
        expect(words()).not.toContain('two days in a row');
        await app.press('view-check.readings:2');
        expect(words()).toContain(', two days in a row');
        // The single day below and the first of the two are waiting; the second of the two tells.
        await app.until(() => rings('told') === 1 && rings('waiting') === 2);
    } finally { vi.unstubAllGlobals(); measured.mockRestore(); }
});

it('offers the least count for a View that counts what is behind its number', async () => {
    await restoreOrders([60, 62, 61, 64, 63, 47, 62], 340);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.press('view-check.at-least');
    expect(app.find('view-check.at-least.field')).not.toBeNull();
});

it('says why a further place cannot be chosen while every computer is off', async () => {
    const app = await openApp(<ViewCheckSpecimen scene="send-to" name="Orders" />);
    await app.until(() => app.find('send-to.off-off')?.textContent === 'Turn on one of your computers to choose these.');
    expect(app.find('send-to.home-off')).toBeNull();
});

it('shows the notice as it arrives, and names where it goes as chosen under Send to', async () => {
    await restoreOrders([60, 62, 61, 64, 63, 47, 62]);
    const app = await openApp();
    // The Home of an encrypted Account knows no number, so its notice shows none and no curve.
    const states = createRoot(document.createElement('div'));
    await act(async () => states.render(<ViewCheckSpecimen scene="home" name="Orders" />));
    await app.until(() => app.find('view-check.message')?.textContent?.includes('You wanted to know below'));
    expect(app.find('view-check.message.curve')).not.toBeNull();
    await act(async () => states.render(<ViewCheckSpecimen scene="home-sealed" name="Orders" />));
    await app.until(() => app.find('view-check.message')?.textContent?.includes('Your alert was reached'));
    expect(app.find('view-check.message.curve')).toBeNull();
    // An Agent that looks into a check of the Home has its own card there, too, encrypted or not.
    for (const scene of ['home-look', 'home-look-sealed']) {
        await act(async () => states.render(<ViewCheckSpecimen scene={scene} name="Orders" />));
        await app.until(() => app.find('view-check-look') && app.text().includes('in the same entry') === !scene.endsWith('sealed'));
    }
    // A saved Home check still tells the phone and the Inbox and offers additional channels.
    await act(async () => states.render(<ViewCheckSpecimen scene="home-saved" name="Orders" />));
    await app.until(() => app.find('view-check.to:email')?.getAttribute('aria-checked') === 'false');
    expect(app.text()).toContain('Your Home tells you');
    expect(app.find('view-check.to:phone')?.getAttribute('aria-checked')).toBe('true');
    await act(async () => states.unmount());
    await app.until(() => !app.find('view-check.message'));
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.where')?.textContent === 'On your phone and in your Inbox');
    // Every place is in view. A further one is told beside the usual two, which stay.
    const ticked = (id: string) => app.find(`view-check.to:${id}`)?.getAttribute('aria-checked');
    await app.until(() => app.find('view-check.to:email'));
    expect(['inbox', 'phone', 'email'].map(ticked)).toEqual(['true', 'true', 'false']);
    await app.press('view-check.to:email');
    await app.until(() => app.find('view-check.where')?.textContent === 'Phone, Inbox, Email');
    expect(['inbox', 'phone', 'email'].map(ticked)).toEqual(['true', 'true', 'true']);
    await app.press('view-check.to:email');
    await app.until(() => app.find('view-check.where')?.textContent === 'On your phone and in your Inbox');
});

it('keeps the Home as the reader when the Channels picker returns a Telegram recipient', async () => {
    await restoreOrders([60, 62, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { useCheckEdit } = await import('./useCheckEdit');
    const { useNotificationSendToChoice } = await import('../triggers/useNotificationSendToChoice');
    const { Modal } = await import('@/modal');
    const { HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1 } = await import('@happier-dev/channels-protocol/v1');
    const channelId = buildQualifiedPluginContributionKey(HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1);
    const destination = { connectionId: 'orders-telegram', endpoint: { kind: 'direct', audience: 'direct', id: '61894' } } as const;
    const show = vi.spyOn(Modal, 'show').mockReturnValue('check-recipient');
    const hook = await renderHook(() => {
        const check = useCheckEdit({ artifactId: ARTIFACT, name: 'Orders', record: null, lifetime, canApprove: true, periods: null,
            read: { source: { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' }, machineId: MACHINE, homeCanLook: true } });
        const choice = useNotificationSendToChoice({ selected: check.sendTo, onChange: next => check.setSendTo([...next]), machineId: MACHINE });
        return { check, choice };
    });
    try {
        expect(hook.getCurrent().check.home).toBe(true);
        await act(async () => { hook.getCurrent().check.onLimitChange(50); });
        let picked!: Promise<void>;
        await act(async () => { picked = hook.getCurrent().choice.toggle(channelId); });
        const call = show.mock.lastCall?.[0];
        if (!call || !('props' in call)) throw new Error('Expected the Channels picker to open');
        const { form } = call.props as Pick<Parameters<typeof import('@/components/plugins/actions/presentActionInputForm').presentActionInputForm>[0], 'form'>;
        await act(async () => {
            form.replaceInput({ channel: { channelId, destination } });
            await form.submit();
            await picked;
        });
        expect(hook.getCurrent().check.sendTo).toEqual([{ channelId, destination }]);
        expect(hook.getCurrent().check.home).toBe(true);
        expect(hook.getCurrent().check.homeChannel).toMatchObject({ destination, credential: null });
        expect(hook.getCurrent().check.built).toBeNull();
        const { HostedWorkerSecretPinV1Schema } = await import('@happier-dev/protocol/account/settings/savedSecretResourceContentV1');
        const credential = HostedWorkerSecretPinV1Schema.parse({ resourceId: '4aba6c97-0885-4efe-a3ab-588ca6768cf2', resourceRevision: 3 });
        await act(async () => { hook.getCurrent().check.homeChannel?.onCredentialChange(credential); });
        expect(hook.getCurrent().check.built).toMatchObject({ ready: true, delivery: { kind: 'alert', destination, credential } });
        await act(async () => { await hook.getCurrent().choice.toggle('email'); });
        expect(hook.getCurrent().check.home).toBe(true);
        expect(hook.getCurrent().check.homeChannel).toMatchObject({ destination, credential });
    } finally {
        await hook.unmount();
        show.mockRestore();
    }
});

/** The window with numbers a Home can read, over an Account whose Channels pick `destination` for Telegram. */
async function openHomeWindow(secrets: readonly Readonly<{ name: string; ref: string }>[], record: WindowCheckRecord | null = null,
    { reader = MACHINE, moreMachines }: Readonly<{ reader?: string | null; moreMachines?: readonly ReturnType<typeof createMachineFixture>[] }> = {}) {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62], undefined, undefined, [{ value: HOME_CHANNEL, label: 'Telegram' }], moreMachines);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    account.home.answer(lifetime.scope.serverId, 'GET /v1/account/saved-secrets/resources?includeHostedWorkerConsents=true', { body: SharedSavedSecretListOutputV1Schema.parse({
        resources: secrets.map(secret => ({ ...secret, source: 'shared_resource', relationship: 'owner', kind: 'token', revision: 3, materialStatus: 'ready', encryptionMode: 'plain',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
            hostedWorkerConsents: [{ service: 'always_on', purpose: 'telegram_automation_result' }] })) }) });
    const today = Math.floor(Date.now() / DAY) * DAY;
    const read: React.ComponentProps<typeof CheckForm>['read'] = { kind: 'ready', homeCanLook: true, machineId: reader,
        source: { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' },
        preview: { previewRange: { from: today - 2 * DAY, to: today }, series: { periods: [{ period: { from: today - 2 * DAY, to: today - DAY }, value: 60 }, { period: { from: today - DAY, to: today }, value: 41 }],
            provenance: { queryRef: { rowId: 'orders' }, completeness: { complete: true } } } } };
    const app = await openApp();
    const Window = (modal: CustomModalInjectedProps) => <CheckForm {...modal}
        artifactId={ARTIFACT} name="Orders" record={record} lifetime={lifetime} read={read} homeLook={null} retry={() => {}} sealed={false} canApprove />;
    await act(async () => { Modal.show({ component: Window, ...VIEW_CHECK_SHEET }); });
    await app.until(() => app.find(`view-check.to:${HOME_CHANNEL}`));
    return { ...app, orders, lifetime, status: () => app.find('view-check.status')?.textContent ?? null, canSave: () => app.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true' && !(app.find('view-check.submit') as HTMLButtonElement).disabled,
        chooseTelegram: async () => {
            // The Channels plugin's own list of chats stands beyond this window; what it returns is what counts here.
            const show = vi.spyOn(Modal, 'show').mockReturnValue('chats');
            try {
                await app.press(`view-check.to:${HOME_CHANNEL}`);
                await vi.waitFor(() => expect(show).toHaveBeenCalled());
                const { form } = (show.mock.lastCall![0] as unknown as { props: Pick<Parameters<typeof import('@/components/plugins/actions/presentActionInputForm').presentActionInputForm>[0], 'form'> }).props;
                await act(async () => { form.replaceInput({ channel: { channelId: HOME_CHANNEL, destination: TELEGRAM_CHAT } }); await form.submit(); });
            } finally { show.mockRestore(); }
            await app.until(() => app.find(`view-check.to:${HOME_CHANNEL}`)?.textContent?.includes('Mia'));
        } };
}
const optionNamed = (name: string) => [...document.querySelectorAll<HTMLElement>('[data-testid^="dropdown-option-"]:not([data-testid$=":scroll-frame"])')].find(option => option.textContent?.includes(name));
const TELEGRAM_CHAT = { connectionId: 'orders-telegram', endpoint: { kind: 'direct', audience: 'direct', id: '61894', label: 'Mia' } } as const;
const ORDERS_BOT = { name: 'Orders bot', ref: 'happier:shared-secret:v1:4aba6c97-0885-4efe-a3ab-588ca6768cf2' };
const TEAM_BOT = { name: 'Team bot', ref: 'happier:shared-secret:v1:5cba6c97-0885-4efe-a3ab-588ca6768cf3' };

it('lets the Home write to one Telegram chat once its saved secret is chosen, and says who looks for any further place', async () => {
    const app = await openHomeWindow([ORDERS_BOT, TEAM_BOT]);
    await app.type('view-check.limit-field', '50');
    await app.until(() => app.canSave());
    await app.chooseTelegram();
    // It stays with the Home, and Save says what it waits for.
    expect(app.find('view-check.when')?.textContent).toContain('your\u00a0Home\u00a0looks');
    expect(app.status()).toBe('Choose or save the token of your Telegram bot');
    expect(app.canSave()).toBe(false);
    await app.until(() => app.find('view-check.secret'));
    await app.press('view-check.secret');
    await app.until(() => optionNamed('Team bot'));
    await act(async () => optionNamed('Team bot')!.click());
    await app.until(() => app.canSave());
    expect(app.status()).toBeNull();
    expect(app.find('view-check.where')?.textContent).toContain('Telegram');
    expect(app.find('view-check.computer-sends')).toBeNull();
    await app.press('view-check.to:email');
    await app.until(() => app.find('view-check.to:email')?.getAttribute('aria-checked') === 'true');
    // The Home sends to Telegram itself, so only Email waits for a computer.
    expect(app.find('view-check.computer-sends')?.textContent).toMatch(/^Your Home keeps checking.*the message to Email goes out when .* is on\.$/u);
    expect(app.find('view-check.secret')).not.toBeNull();
    expect(app.find('view-check.when')?.textContent).toContain('your\u00a0Home\u00a0looks');
    expect(app.canSave()).toBe(true);
});

it('offers the computer where no token is saved for the Home', async () => {
    const app = await openHomeWindow([]);
    await app.type('view-check.limit-field', '50');
    await app.chooseTelegram();
    await app.until(() => app.find('view-check.secret.token'));
    expect(app.canSave()).toBe(false);
    await app.press('view-check.secret.instead');
    await app.until(() => app.find('view-check.computer-sends') && app.canSave());
    expect(app.find('view-check.secret.token')).toBeNull();
});

// jsdom has no scrolling; the open picker's list adjusts its own.
HTMLElement.prototype.scrollBy = () => {};
const STUDIO = 'studio-computer';
const studio = () => createMachineFixture({ id: STUDIO, activeAt: Date.now(), accessClass: 'full', metadata: createMachineMetadataFixture({ host: 'studio.local', displayName: 'Studio' }) });

it('lets a computer work for a check that only the Home can look at, and keeps the one that was chosen', async () => {
    const hosted = await import('@/sync/domains/workflows/hostedDataViewAutomation');
    // The approval stands in an installed App's own window.
    const approved = vi.spyOn(hosted, 'saveHostedDataViewAutomation').mockResolvedValue(true);
    try {
        const app = await openHomeWindow([], null, { reader: null, moreMachines: [studio()] });
        await restoreOrdersAgent(app.lifetime);
        await restoreOrdersAgent(app.lifetime, STUDIO);
        await app.type('view-check.limit-field', '50');
        await app.until(() => app.find('view-check.then:look'));
        for (const then of ['tell', 'look', 'improve', 'run_own']) expect(app.find(`view-check.then:${then}`)).not.toBeNull();
        await app.press('view-check.then:look');
        await app.until(() => app.find('view-check-look'));
        // jsdom has no layout, and a picker opens only beside an anchor it can measure.
        const measured = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 160, 40));
        try {
            await app.press('view-check.change-computer');
            await app.press(`view-check-computer-machine-option:${STUDIO}`);
        } finally { measured.mockRestore(); }
        await app.until(() => app.find('view-check.look.computer')?.textContent === 'Starts when Studio is on');
        // It only works for the check: the Home goes on looking, and nothing offers that computer instead.
        expect(app.find('view-check.when')?.textContent).toContain('your\u00a0Home\u00a0looks');
        await app.until(() => app.canSave());
        await app.press('view-check.submit');
        await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
        expect(approved).toHaveBeenCalledTimes(1);

        const [id] = [...automations.rows.keys()];
        app.orders.answerSet(id!);
        const list = () => listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: app.lifetime });
        const [set] = await list();
        const trigger = set?.triggers[0];
        if (trigger?.kind !== 'pluginEvent' || !trigger.homeViewCheck) throw new Error('Expected the Workflow that looks into the check');
        expect(set?.project?.machineId).toBe(STUDIO);

        const check = { automationId: trigger.homeViewCheck.automationId, triggerId: trigger.homeViewCheck.triggerId };
        const { useHomeCheckLook } = await import('./homeCheckLook');
        const { useCheckEdit } = await import('./useCheckEdit');
        const read = await renderHook(() => useHomeCheckLook(check, app.lifetime));
        await vi.waitFor(async () => { await act(async () => {}); expect(read.getCurrent()).toMatchObject({ kind: 'ready', look: { machineId: STUDIO } }); });
        const opened = read.getCurrent();
        const homeLook = opened.kind === 'ready' ? opened.look : null;
        await read.unmount();
        const record = { kind: 'window', looker: 'home', triggerId: check.triggerId,
            set: { automationId: check.automationId, revision: 1, enabled: true, triggers: [{ id: check.triggerId, enabled: true }] },
            value: { side: 'below', limit: 50, care: AT_ONCE, when: { ...defaultCheckSchedule('day'), timezone: 'UTC' } } } as unknown as WindowCheckRecord;
        const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
        const edit = await renderHook(() => useCheckEdit({ artifactId: ARTIFACT, name: 'Orders', record, homeLook, lifetime: app.lifetime, canApprove: true, periods: null,
            read: { homeCanLook: true, machineId: null, source } }));
        try {
            expect(edit.getCurrent()).toMatchObject({ home: true, then: 'look', machineId: null, workMachineId: STUDIO, changed: false });
            await act(async () => { edit.getCurrent().onWorkComputerChange(MACHINE); });
            // Another computer changes nothing about what the Home does, so there is nothing to approve.
            expect(edit.getCurrent()).toMatchObject({ home: true, machineId: null, workMachineId: MACHINE, changed: true, asks: null });
            await act(async () => { await expect(edit.getCurrent().save()).resolves.toBe(true); });
            expect(edit.getCurrent().changed).toBe(false);
        } finally { await edit.unmount(); }
        expect((await list()).map(({ automationId, project }) => [automationId, project?.machineId])).toEqual([[id, MACHINE]]);
    } finally { approved.mockRestore(); }
});

it('never lets the computer that works for a check look at a View it can\'t read', async () => {
    await restoreOrders([60, 41]);
    const { useCheckEdit } = await import('./useCheckEdit');
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    const edit = await renderHook(() => useCheckEdit({ artifactId: ARTIFACT, name: 'Orders', record: null, homeLook: null, canApprove: true, periods: null,
        lifetime: captureActiveServerAccountScopeLifetime()!, read: { homeCanLook: true, machineId: null, source } }));
    try {
        await vi.waitFor(async () => { await act(async () => {}); expect(edit.getCurrent().workMachineId).toBe(MACHINE); });
        await act(async () => { edit.getCurrent().onLimitChange(50); edit.getCurrent().setComputerInstead(true); });
        expect(edit.getCurrent()).toMatchObject({ home: true, machineId: null, byComputer: { ready: false }, built: { ready: true } });
    } finally { await edit.unmount(); }
});

it('only tells of a crossing of a View the Home keeps while the person has no computer', async () => {
    const app = await openHomeWindow([], null, { reader: null });
    await account.publishMachines(app.lifetime.scope.serverId, []);
    await app.type('view-check.limit-field', '50');
    await app.until(() => !app.find('view-check.then:look'));
    expect(app.find('view-check.message')).not.toBeNull();
    expect(app.find('view-check.change-computer')).toBeNull();
    expect(app.status()).toBeNull();
    expect(app.canSave()).toBe(true);
});

it('opens a check of the Home with its Telegram chat and secret, both to change, alongside further channels', async () => {
    const pin = HostedWorkerSecretPinV1Schema.parse({ resourceId: '4aba6c97-0885-4efe-a3ab-588ca6768cf2', resourceRevision: 3 });
    const triggerId = '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' as WindowCheckRecord['triggerId'];
    const record = { kind: 'window', looker: 'home', triggerId, set: { automationId: 'home-check', revision: 1, enabled: true, triggers: [{ id: triggerId, enabled: true }] },
        value: { side: 'below', limit: 50, care: AT_ONCE, when: { ...defaultCheckSchedule('day'), timezone: 'UTC' }, telegram: { destination: TELEGRAM_CHAT, credential: pin } } } as unknown as WindowCheckRecord;
    const app = await openHomeWindow([ORDERS_BOT, TEAM_BOT], record);
    expect(app.find(`view-check.to:${HOME_CHANNEL}`)?.getAttribute('aria-checked')).toBe('true');
    expect(app.find(`view-check.to:${HOME_CHANNEL}`)?.textContent).toContain('Mia');
    expect(app.find('view-check.to:email')).not.toBeNull();
    await app.until(() => app.find('view-check.secret')?.textContent?.includes('Orders bot'));
    expect(app.find('view-check.asks')).toBeNull();
    // Without the chat, and with it again: the Home asks for the approval, and the chat for its secret.
    await app.press(`view-check.to:${HOME_CHANNEL}`);
    await app.until(() => !app.find('view-check.secret') && app.find('view-check.asks'));
    await app.chooseTelegram();
    await app.until(() => app.status() === 'Choose or save the token of your Telegram bot');
});

it('says that a view without a number over time has nothing to check, and offers no start', async () => {
    await restoreOrders([1, 2, 3]);
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const table = encodeAnalyticsViewArtifact({ title: 'Customers', source: { kind: 'database-query', savedQuery: { ownerAccountId: scope.accountId, rowId: 'customers', revision: 1 } },
        presentation: { kind: 'table' } });
    account.home.artifacts(scope.serverId).replaceStoredRow(createPlainArtifactHttpFixture({ ...table, id: 'customers', sourceServerId: scope.serverId, title: 'Customers',
        isDecrypted: true, ownerAccountId: scope.accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: 'customers', name: 'Customers' }));
    await app.until(() => app.find('view-check.no-numbers'));
    expect(app.find('view-check.submit')).toBeNull();
});

it('sets a check from the one number a script reported, and opens that same check again', async () => {
    const orders = await restoreOrders([]);
    const app = await openApp();
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const reading = { kind: 'value' as const, measure: 'Kiln temperature', unit: '°C', subject: 'kiln', period: { from: 1, to: 2 }, value: 24, coverage: 'complete' as const };
    const source = { workspace: { serverId: lifetime.scope.serverId, workspaceId: 'shop', machineId: MACHINE, rootPath: '/shop' }, name: 'kiln',
        expectedReading: { measure: reading.measure, unit: reading.unit, subject: reading.subject } };
    await act(async () => showScriptCheckSheet({ source, once: { reading, at: Date.now() }, lifetime }));
    await app.until(() => app.find('view-check.script'));
    expect(app.find('view-check.script')?.textContent).toMatch(/From kiln.*24 °C/);
    await app.type('view-check.limit-field', '20');
    expect(app.find('view-check.message')?.textContent).toContain('Kiln temperature (°C) is below 20');
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
    // The notice carries the number of the script's own reading, which is where its later looks put it.
    expect(JSON.stringify(automations.creates[0])).toContain('["reading","value"]');

    const [id, saved] = [...automations.rows][0]!;
    // The App's own list has it at once.
    await app.until(() => id in storage.getState().automations);
    orders.answerSet(id);
    await act(() => openMonitoringMetricCheck({ ...checkSpecimen('kiln', 'Kiln temperature', [], []).row, automationId: id,
        triggerId: saved.triggers[0]!.id, destination: { kind: 'workflow_trigger' } }, lifetime));
    await app.until(() => app.find('view-check.stop'));
    expect((app.find('view-check.limit-field') as HTMLInputElement).value).toBe('20');
    expect(app.find('view-check.script')?.textContent).toContain('From kiln');
    await app.type('view-check.limit-field', '30');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
});

it.each([['°C', 'above 22', '22'], ['°F', null, null]] as const)('begins a check with the limit it was handed only for a number in the same unit: %s', async (unit, words, limit) => {
    await restoreOrders([]);
    const app = await openApp();
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const reading = { kind: 'value' as const, measure: 'Kiln temperature', unit: '°C', subject: 'kiln', period: { from: 1, to: 2 }, value: 20, coverage: 'complete' as const };
    const source = { workspace: { serverId: lifetime.scope.serverId, workspaceId: 'shop', machineId: MACHINE, rootPath: '/shop' }, name: 'kiln',
        expectedReading: { measure: reading.measure, unit: reading.unit, subject: reading.subject } };
    await act(async () => showScriptCheckSheet({ source, once: { reading, at: Date.now() }, lifetime, start: { rule: { side: 'above', limit: 22, unit } } }));
    await app.until(() => app.find('view-check.script'));
    const field = app.find('view-check.limit-field') as HTMLInputElement;
    if (limit === null) { expect(field.value).not.toBe('22'); return; }
    expect(field.value).toBe(limit);
    expect(app.find('view-check.message')?.textContent).toContain(words);
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1);
    expect(JSON.stringify(automations.creates[0])).toContain('22');
});

/** The accepted start of an experiment about orders, as the Home keeps it, and what stands under what it kept. */
async function openKeptOrders(extra: Readonly<Record<string, unknown>> = {}, shown: Readonly<{ visitors?: DeploymentVersionView; onBack?: () => void; waits?: boolean }> = {}) {
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { materializeWorkflowAcceptedSnapshotV1 } = await import('@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1');
    const { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } = await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
    const { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1 } = await import('@happier-dev/protocol/workflows/builtins/improveThroughExperiments');
    const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    const { ExperimentTellMe } = await import('@/components/experiments/ExperimentTellMe');
    const { EXPERIMENT_SCENES } = await import('@/components/dev/experiments/ExperimentPageSpecimen');
    const { accountId, serverId } = lifetime.scope;
    const directory = '/work/orders';
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'orders', serverId, machineId: MACHINE, rootPath: directory, createdAtMs: 1 }] });
    const inputs = WorkflowResolvedInputsV1Schema.parse({ objective: 'Orders', measurement: './measure-orders', mode: 'keep_trying', maxTries: 6, maxElapsedMs: 3_600_000,
        conditions: [{ kind: 'qualitative', id: 'pay', name: 'Paying works', words: 'Paying works', mustStay: true, proof: 'independent' }],
        goodEnough: { kind: 'measure', id: 'goal', name: 'Orders', mustStay: false, proof: 'self', measure: 'Orders', subject: 'Orders', unit: 'count', comparator: 'gt', target: '40', precision: 1 }, ...extra });
    const materialized = await materializeWorkflowAcceptedSnapshotV1({ roleOverrides: ['builder', 'second_opinion'].map(roleId => ({ roleId, engine: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity }) } })),
        definition: createWorkflowDefinitionFixture({ inputs: IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1.inputs, blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check it', references: [], attachments: [] } }] }),
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
        context: { source: { kind: 'inline' }, inputs, machineId: MACHINE, executionTarget: { kind: 'session' }, origin: { kind: 'direct' },
            workspaceTarget: { project: { machineId: MACHINE, directory, checkoutRootPath: directory } }, authorization: { principal: { kind: 'host' } } } });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const run = createWorkflowRunSummaryFixture({ id: 'kept-orders', ownerAccountId: accountId, machineId: MACHINE, origin: { kind: 'direct' }, state: 'succeeded',
        where: { workspaceRefId: 'orders', machineId: MACHINE, directory } });
    account.home.answer(serverId, `POST ${WORKFLOW_RUN_STORAGE_HTTP_PATH}`, { select: raw => {
        const request = raw as { operation?: string };
        if (request.operation !== 'get') return { body: WorkflowRunReadingsResultV1Schema.parse({ readingsByTriggerId: {} }) };
        return { body: { run, checkpointEnvelope: null, resultEnvelope: null,
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: run.id }, acceptedSnapshot: materialized.snapshot })),
            keyCensus: { runId: run.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain', visibleTeamId: null, dataEncryptionKey: null, callerDataEncryptionKey: null,
                recipients: [], ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } } } };
    } });
    const ended = EXPERIMENT_SCENES.ended!;
    const view = { ...ended, before: { ...ended.before, value: 30 }, tries: ended.tries.map(item => item.id === ended.bestId ? { ...item, value: 44 } : item),
        measure: { ...ended.measure, lowerIsBetter: false, target: 40, formatSpelled: String } };
    const visitors = { rounds: [], pictures: {}, now: { kind: 'kept', by: 'person', name: 'Calm', line: '', state: 'confirmed' } } as const;
    const app = await openApp(<ExperimentTellMe run={run} view={shown.visitors || shown.onBack ? { ...view, visitors } : view} experiment={null}
        accountLifetime={lifetime} inputs={inputs} waits={shown.waits} bringsBack={shown.onBack !== undefined}
        site={{ servesOriginal: false, version: shown.visitors, ...(shown.onBack ? { goBack: { state: 'offered', onPress: shown.onBack } } : {}) }} />);
    return { app, lifetime };
}
/** Stops the open check, which asks first because its row can't know whether it already looked. */
async function stopOpenCheck(app: Awaited<ReturnType<typeof openApp>>) {
    await app.press('view-check.stop');
    const confirm = () => [...document.querySelectorAll<HTMLElement>('[role="button"], button')].filter(node => node.textContent === 'Stop checking' && node.dataset.testid !== 'view-check.stop').at(-1);
    await app.until(confirm);
    await act(async () => confirm()!.click());
}
/** The Account's own role settings, which a saved experiment reads. */
function answerAccountRoles() {
    const roles = createPromptLibraryCatalogBoundary();
    for (const path of ['/v2/account/settings', '/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/role-overrides']) {
        account.home.answer(captureActiveServerAccountScopeLifetime()!.scope.serverId, 'GET ' + path, { select: async (_body, request) => {
            const response = await roles.handle(path, request.init);
            return { status: response!.status, body: await response!.json() };
        } });
    }
}
const ORDERS_CROSSING = { crossing: { period: { from: 0, to: DAY }, value: 41, name: 'Orders', link: { kind: 'data_view', artifactId: ARTIFACT, revision: 1 }, limit: 50, readings: [] } };

it('offers to look at what an experiment kept, shows that check with the next experiment, and offers it again once it is gone', async () => {
    const orders = await restoreOrders([60, 62, 61]);
    answerAccountRoles();
    await restoreOrdersAgent(captureActiveServerAccountScopeLifetime()!);
    const { app, lifetime } = await openKeptOrders(ORDERS_CROSSING);
    await app.until(() => app.find('experiment-tell-me-start'));
    expect(app.find('experiment-tell-me')?.textContent).toContain('This can get worse again over time. I can look every morning.');
    expect(app.find('experiment-tell-me-start')?.textContent).toBe('Start checking');
    expect(app.find('experiment-tell-me-check')).toBeNull();

    // The window every check has, with what was good enough as its limit and the same experiment as what follows.
    await app.press('experiment-tell-me-start');
    await app.until(() => (app.find('view-check.limit-field') as HTMLInputElement | null)?.value === '40');
    expect(app.find('view-check.message') === null || app.text().includes('below 40')).toBe(true);
    await app.until(() => app.find('view-check.then:improve')?.getAttribute('aria-checked') === 'true');
    expect(app.find('view-check.improve.enough')?.textContent).toContain('40');
    expect(app.find('view-check.improve.stays')?.textContent).toContain('Paying works');
    await app.until(() => app.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true');
    await app.press('view-check.submit');
    await app.until(() => !app.find('view-check.submit') || app.find('view-check.status'));
    expect(app.find('view-check.status')?.textContent).toBeUndefined();
    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const [set] = await listWorkflowTriggerSets({ automationId: id! }, { accountLifetime: lifetime });
    const block = set?.target?.kind === 'inline' ? set.target.definition.blocks[2] : undefined;
    expect(block).toMatchObject({ kind: 'workflow', input: { goodEnough: { value: { target: '40' } }, maxTries: { value: 6 } } });
    expect(JSON.stringify(block)).not.toContain('"crossing":{"period"');

    await app.until(() => app.find('experiment-tell-me-check'));
    expect(app.find('experiment-tell-me-start')).toBeNull();
    const row = app.find('experiment-tell-me-check')!.textContent!;
    expect(row).toContain('Below 40');
    expect(row).toContain('Then it starts the next experiment, at most 6 tries, and tells you.');
    await app.press('experiment-tell-me-change');
    await app.until(() => app.find('view-check.stop'));
    expect((app.find('view-check.limit-field') as HTMLInputElement).value).toBe('40');
    await stopOpenCheck(app);
    await app.until(() => app.find('experiment-tell-me-start'));
    expect(app.find('experiment-tell-me-check')).toBeNull();
});

it('only tells when that was chosen, and reads so from the check', async () => {
    const orders = await restoreOrders([60, 62, 61]);
    await restoreOrdersAgent(captureActiveServerAccountScopeLifetime()!);
    const { app, lifetime } = await openKeptOrders(ORDERS_CROSSING);
    await app.press('experiment-tell-me-start');
    await app.until(() => app.find('view-check.then:improve')?.getAttribute('aria-checked') === 'true');
    await app.press('view-check.then:tell');
    await app.press('view-check.submit');
    await app.until(() => automations.rows.size === 1 && !app.find('view-check.submit'));
    orders.answerSet([...automations.rows.keys()][0]!);
    await app.until(() => app.find('experiment-tell-me-check'));
    expect(app.find('experiment-tell-me-check')?.textContent).toContain('Then it tells you.');

    // Paused until a day, it stays switched on and looks at nothing.
    const [id, saved] = [...automations.rows][0]!;
    automations.rows.set(id, AutomationDefinitionDetailSchema.parse({ ...saved, updatedAt: saved.updatedAt + 1, triggers: saved.triggers.map(trigger => ({ ...trigger, pausedUntil: Date.now() + DAY })) }));
    await act(async () => { await listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime }); });
    await app.until(() => app.find('experiment-tell-me-check')?.textContent?.includes('Paused'));
    expect(app.find('experiment-tell-me-check')?.textContent).not.toContain('tells you');
});

it('asks which number to look at where the experiment began with none, and fills its limit in', async () => {
    const orders = await restoreOrders([]);
    const { serverId } = captureActiveServerAccountScopeLifetime()!.scope;
    orders.saveChart('visitors', 'Visitors per day', { operation: 'trend', input: { serverId, environmentId: 'shop', since: 0, until: 7 * DAY, bucketMs: DAY } });
    const { app } = await openKeptOrders();
    await app.press('experiment-tell-me-start');
    await app.press('check-number.pick.visitors');
    await app.until(() => (app.find('view-check.limit-field') as HTMLInputElement | null)?.value === '40');
    expect(app.text()).toContain('below');
});

it('offers nothing while the change waits to be merged, and shows a check that is there all the same', async () => {
    const orders = await restoreOrders([60, 62, 61]);
    const first = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await first.until(() => first.find('view-check.would'));
    await first.type('view-check.limit-field', '40');
    await first.press('view-check.submit');
    await first.until(() => automations.rows.size === 1 && !first.find('view-check.submit'));
    const id = [...automations.rows.keys()][0]!;
    orders.answerSet(id);
    await close?.();
    const { app } = await openKeptOrders(ORDERS_CROSSING, { waits: true });
    await app.until(() => app.find('experiment-tell-me-check'));
    await app.press('experiment-tell-me-change');
    await stopOpenCheck(app);
    await app.until(() => !app.find('experiment-tell-me-check'));
    expect(app.find('experiment-tell-me')).toBeNull();
});

it('offers to count what visitors do every week once the site serves the kept version, beside the way back', async () => {
    const orders = await restoreOrders([]);
    const query = { operation: 'trend' as const, input: { serverId: 'srv_orders', environmentId: 'shop', since: 0, until: 7 * DAY, bucketMs: 7 * DAY, event: 'signup' } };
    orders.saveChart('signups', 'Signs up', query);
    const onBack = vi.fn();
    const before = await openKeptOrders({}, { onBack });
    expect(before.app.find('experiment-tell-me')).toBeNull();
    await close?.();
    const visitors = createVisitorVersion({ environmentId: 'shop', mainGoal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 7 * DAY, step: { event: 'signup' } } });
    const { app } = await openKeptOrders({}, { visitors, onBack });
    await app.until(() => app.find('experiment-tell-me-start'));
    expect(app.find('experiment-tell-me')?.textContent).toContain('People get used to a page. I can count every week.');
    await app.press('experiment-tell-me-back');
    expect(onBack).toHaveBeenCalledTimes(1);
    await app.press('experiment-tell-me-start');
    await app.until(() => app.find('view-check.when')?.textContent?.includes('Monday'));
});

it('shows the check the Home already keeps on what visitors do, instead of the offer', async () => {
    const orders = await restoreOrders([]);
    const query = { operation: 'trend' as const, input: { serverId: 'srv_orders', environmentId: 'shop', since: 0, until: 7 * DAY, bucketMs: 7 * DAY, event: 'signup' } };
    orders.saveChart('signups', 'Signs up', query);
    const visitors = createVisitorVersion({ environmentId: 'shop', mainGoal: { id: 'goal', kind: 'rate', unit: 'rate', direction: 'higher', windowMs: 7 * DAY, step: { event: 'signup' } } });
    const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: 'home-check', revision: 1, triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' });
    automations.rows.set('home-check', AutomationDefinitionDetailSchema.parse({ ...definition, enabled: true, name: 'Signs up', assignments: [],
        hostedDataViewArtifactId: 'signups', observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: {
            condition: { kind: 'threshold', threshold: 10, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
                series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
            destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16', endpoint: { kind: 'direct', audience: 'direct', id: '12345' } } } } }));
    orders.answerSet('home-check');
    const { app } = await openKeptOrders({}, { visitors });
    await app.until(() => app.find('experiment-tell-me-check'));
    expect(app.find('experiment-tell-me-check')?.textContent).toContain('Below 10');
    expect(app.find('experiment-tell-me-start')).toBeNull();
});

it('tells about new questions in a chosen Discussion, and opens that same check again', async () => {
    const orders = await restoreOrders([], undefined, createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } },
        capabilities: { serverIdentity: { serverIdentityId: 'srv_orders' } } }));
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { serverId, accountId } = lifetime.scope;
    const id = '018f768d-7a8a-7aa0-8d11-111111111111';
    const { title: _title, ...row } = summary(id, null, 3);
    const discussion = { ...row, ownerAccountId: accountId, titleContent: { t: 'plain', v: { v: 1, title: 'Spring market' } } };
    account.home.answer(serverId, 'GET /v1/discussions', { body: { discussions: [discussion], nextCursor: null } });
    account.home.answer(serverId, `GET /v1/discussions/${id}`, { body: { discussion } });
    const hour = 3_600_000;
    const asks = (seq: number, authorAccountId: string, hours: number) => ({ id: `question-${seq}`, discussionId: id, localId: null, seq, authorAccountId,
        accountActor: { v: 1, accountId: authorAccountId, profile: null }, producerV1: null, mentionedAccountIds: [accountId], createdAt: Date.now() - hours * hour,
        content: { t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant: { kind: 'account', accountId } }, { t: 'text', text: '\n' }, { t: 'text', text: 'Which stall?' }] } } });
    const answer = { ...asks(3, accountId, 1), id: 'answer', mentionedAccountIds: [], replyTarget: { kind: 'message', messageId: 'question-1' },
        content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'The blue one' }] } } };
    account.home.answer(serverId, `GET /v1/discussions/${id}/messages`, { body: { messages: [asks(1, 'mia', 5), asks(2, 'jonas', 2), answer], hasMoreOlder: false, messageSeq: 3 } });
    account.home.answer(serverId, 'POST /v1/user/profiles', { body: { users: [] } });
    const app = await openApp();
    await act(async () => { showCheckNumberPickSheet({ lifetime, onPick: () => {}, onPickScript: () => {}, onPickEvent: () => {},
        onPickDiscussion: discussion => showDiscussionCheckSheet({ discussion, lifetime }) }); });
    await app.press(`check-number.discussion.${id}`);
    // Mia has her answer; Jonas waits.
    await app.until(() => app.find('view-check.days'));
    expect(app.find('view-check.would')?.textContent).toMatch(/last two weeks: 2\. Without an answer: 1\./);
    expect(app.text()).toContain('Spring market');
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
    expect(JSON.stringify(automations.creates[0])).toContain('"change":"new_unanswered"');

    orders.answerSet([...automations.rows.keys()][0]!);
    const [row1] = projectMonitoringMetricChecks(await listWorkflowTriggerSets({ automationId: [...automations.rows.keys()][0]! }, { accountLifetime: lifetime }));
    expect(row1).toMatchObject({ sourceKind: 'list', name: 'Spring market' });
    await act(() => openMonitoringMetricCheck(row1!, lifetime));
    await app.until(() => app.find('view-check.stop'));
    // Now it says who waits.
    await app.until(() => app.find('view-check.open')?.children.length === 1);
    expect(app.find('view-check.change')?.textContent).toContain('has no answer');
    await app.type('view-check.title.field', 'Somebody asks');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    expect(JSON.stringify(automations.reconciles[0])).toContain('Somebody asks');
});

it('says that nothing was found only after every computer has answered', async () => {
    await restoreOrders([]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    let answer = () => {};
    const asked = new Promise<void>(resolve => { answer = resolve; });
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () => {
        await asked;
        return { protocolVersion: 1, projection: { v: 2, generation: 1, installedPackagesById: {}, familiesById: {} }, automationEligibleEvents: [] };
    });
    const app = await openApp();
    await act(async () => { showCheckNumberPickSheet({ lifetime, onPick: () => {}, onPickScript: () => {}, onPickEvent: () => {} }); });
    await app.until(() => app.find(`check-number.pick.${ARTIFACT}`));
    await app.type('check-number.search', 'nowhere');
    await app.until(() => !app.find(`check-number.pick.${ARTIFACT}`));
    expect(app.find('check-number.no-match')).toBeNull();
    expect(app.find('check-number.loading')).not.toBeNull();
    answer();
    await app.until(() => app.find('check-number.no-match'));
    expect(app.find('check-number.loading')).toBeNull();
});

it('keeps Back at the foot of the number picker on a phone', async () => {
    await restoreOrders([]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const window = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    const browser = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148');
    try {
        const app = await openApp();
        await act(async () => { showCheckNumberPickSheet({ lifetime, onPick: () => {}, onPickScript: () => {}, onPickDiscussion: () => {}, onPickEvent: () => {} }); });
        await app.until(() => app.find('check-number.back'));
        await app.press('check-number.back');
        await app.until(() => !app.find('check-number.back') && !app.find('check-number.search'));
    } finally { window.mockRestore(); browser.mockRestore(); }
});

it('tells about an event of a connected service or an MCP server, and opens that same check again', async () => {
    const orders = await restoreOrders([]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { createSourceProducedMcpEventFixture } = await import('../events/workflowMcpEvent.composed.testSupport');
    const { DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { showEventCheckSheet, EventCheckForm } = await import('./EventCheckSheet');
    const { stopMonitoringMetricCheck, resumeMonitoringMetricCheck } = await import('./monitoringMetricChecks');
    const mcp = await createSourceProducedMcpEventFixture({ serverId: 'incident-events', serverTitle: 'Incidents' });
    const eligible = (pluginId: string, localId: string, title: string) => DaemonContributionRegistryProjectionAutomationEligibleEventV1Schema.parse({ event: {
        id: `${pluginId}/${localId}`, identity: { pluginId, localId }, occurrenceId: `capture-${pluginId}`, sourceCustody: { kind: 'development', registeredRootId: 'root' },
        title, description: null, payloadSchema: { type: 'object', additionalProperties: false },
        automation: { v: 1, eligible: true, source: { sourceContractVersion: 1, supportedObservationTransports: ['checkpointedPull'],
            sourceConfigSchema: { type: 'object', additionalProperties: false }, setupActionRef: { pluginId, localId: 'setup' } } } },
        setupAction: { id: `${pluginId}/setup`, identity: { pluginId, localId: 'setup' }, occurrenceId: `capture-${pluginId}`, title: 'Set up', description: null,
            inputSchema: { type: 'object', additionalProperties: false }, inputHints: null } });
    const mail = { pluginId: 'acme.mail', localId: 'message-arrived' };
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1, projection: { v: 2, generation: 1,
        installedPackagesById: { [mail.pluginId]: { id: mail.pluginId, displayName: 'Mail', version: '1.0.0', enabled: true, source: { kind: 'path', locator: '/plugins/mail' } } }, familiesById: {} },
        automationEligibleEvents: [eligible(mail.pluginId, mail.localId, 'A message arrives'), mcp.entry,
            // Its checks have a window of their own.
            eligible(HEALTH_CHECK_EVENT_REFS_V1.failed.pluginId, HEALTH_CHECK_EVENT_REFS_V1.failed.localId, 'A check fails')] }));
    const app = await openApp();
    const picked = vi.fn();
    const open = () => act(async () => { showCheckNumberPickSheet({ lifetime, onPick: () => {}, onPickScript: () => {}, onPickDiscussion: () => {}, onPickEvent: event => { picked(event); showEventCheckSheet({ event, lifetime }); } }); });
    const row = ({ pluginId, localId }: Readonly<{ pluginId: string; localId: string }>) => `check-number.event.${pluginId}/${localId}`;
    // Somebody who brings a limit is asked for a number: an event has none to compare.
    await act(async () => { await addNumberCheck(lifetime); });
    await app.until(() => app.find(row(mail)));
    await app.press('check-number.back');
    await app.until(() => !app.find('check-number.back') && !app.find('check-number.search'));
    await act(async () => { await addNumberCheck(lifetime, { rule: { side: 'above', limit: 30, unit: 'ms' } }); });
    await app.until(() => app.find('check-number-sheet') && app.text().includes('Orders'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(app.find(row(mail))).toBeNull();
    await app.press('check-number.back');
    await app.until(() => !app.find('check-number.back') && !app.find('check-number.search'));
    await open();
    await app.until(() => app.find(row(mail)) && app.find(row(mcp.eventRef)));
    expect(app.find(row(mail))?.textContent).toContain('Mail');
    expect(app.find(row(HEALTH_CHECK_EVENT_REFS_V1.failed))).toBeNull();
    await app.type('check-number.search', 'incident');
    await app.until(() => !app.find(row(mail)) && app.find(row(mcp.eventRef)));
    await app.type('check-number.search', 'nowhere');
    await app.until(() => app.find('check-number.no-match') && !app.find('check-number.services'));
    await app.type('check-number.search', '');
    // A new event is set up first; leaving that saves nothing.
    await app.press(row(mail));
    await app.press('automation-plugin-event-cancel');
    await app.until(() => !app.find('automation-plugin-event-cancel'));
    expect(app.find('view-check.submit')).toBeNull();
    expect(automations.creates).toHaveLength(0);

    const watcher = { machineId: MACHINE, pluginId: mail.pluginId, materializationId: 'mail-1' };
    await act(async () => { Modal.show({ component: EventCheckForm, ...VIEW_CHECK_SHEET, props: { event: picked.mock.calls[0]![0], lifetime, history: null, source: { kind: 'pluginEvent' as const,
        value: { kind: 'pluginEvent' as const, enabled: true, eventRef: mail, sourceInstanceId: 'orders', sourceContractVersion: 1, sourceConfig: { folder: 'Orders' }, displayLabel: 'Orders inbox',
            filter: null, maximumObservationAgeMs: null, observationTransport: { kind: 'checkpointedPull' as const, watcherMaterializationRef: watcher } } } } }); });
    await app.until(() => app.find('view-check.source')?.textContent?.includes('Orders inbox'));
    // "Start checking" starts it; only a saved one can pause.
    expect(app.find('view-check.on')).toBeNull();
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
    expect(automations.creates[0]!.triggers).toMatchObject([{ trigger: { kind: 'pluginEvent', eventRef: mail, enabled: true } }]);

    const automationId = [...automations.rows.keys()][0]!;
    orders.answerSet(automationId);
    const readRow = async () => projectMonitoringMetricChecks(await listWorkflowTriggerSets({ automationId }, { accountLifetime: lifetime }))[0]!;
    expect(await readRow()).toMatchObject({ sourceKind: 'list', name: 'A message arrives', state: { kind: 'unavailable' } });
    await act(async () => openMonitoringMetricCheck(await readRow(), lifetime));
    await app.until(() => app.find('view-check.stop') && app.find('view-check.on')?.textContent?.includes('Checking'));
    expect(app.text()).toMatch(/Tell me when this happens:\s*A/u);
    // Only its private setup names the source.
    await app.until(() => app.find('view-check.source')?.textContent?.includes('From Orders inbox'));
    await act(async () => app.find('view-check.on.switch')!.click());
    await app.type('view-check.title.field', 'You have mail');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    expect(JSON.stringify(automations.reconciles[0])).toContain('You have mail');
    expect(await readRow()).toMatchObject({ state: { kind: 'stopped' } });
    await resumeMonitoringMetricCheck(await readRow(), lifetime);
    expect(await readRow()).toMatchObject({ state: { kind: 'unavailable' } });
    // Its private source couldn't be brought back, so the list's Stop keeps it.
    expect(await stopMonitoringMetricCheck(await readRow(), lifetime)).toMatchObject({ kind: 'stopped' });
    expect(await readRow()).toMatchObject({ state: { kind: 'stopped' } });
    await resumeMonitoringMetricCheck(await readRow(), lifetime);
    expect(await readRow()).toMatchObject({ state: { kind: 'unavailable' } });

    // The source is gone: the saved check still opens, says so and can be removed.
    const saved = automations.rows.get(automationId)!;
    automations.rows.set(automationId, { ...saved, triggers: saved.triggers.map((trigger): (typeof saved.triggers)[number] => trigger.kind !== 'pluginEvent' ? trigger : { ...trigger,
        sourceStatus: { automationId: saved.id, triggerId: trigger.id, triggerRevision: trigger.revision, eventRef: trigger.eventRef, sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse(trigger.sourceSelectorId),
            reporterMaterializationRef: watcher, reporterSourceCustody: { kind: 'development', registeredRootId: 'root' }, state: 'attention', code: 'mcp_event_source_unavailable',
            lastObservedAt: 1, lastDispositionAt: 1, nextRetryAt: null, observedCount: 1, admittedCount: 1, skippedCount: 0, revision: 1 } }) });
    await act(async () => openMonitoringMetricCheck(await readRow(), lifetime));
    await app.until(() => app.find(`session-work-trigger-history:${automationId}-observation`));
    // Its setup opens in the same window, and leaving it keeps the check in view.
    await app.press('view-check.source');
    await app.press('automation-plugin-event-cancel');
    await app.until(() => app.find('view-check.submit') && !app.find('automation-plugin-event-cancel'));
    await app.press('view-check.stop');
    const confirm = () => [...document.querySelectorAll<HTMLElement>('[role="button"], button')].filter(node => node.textContent === 'Stop checking' && node.dataset.testid !== 'view-check.stop').at(-1);
    await app.until(confirm);
    await act(async () => confirm()!.click());
    await app.until(() => automations.rows.size === 0);
});

it.each(['event-pick', 'event-no-match', 'event-none', 'event', 'event-saved', 'event-paused', 'event-watcher-off', 'event-gone'])('draws the %s window', async scene => {
    await restoreOrders([]);
    const app = await openApp(<ViewCheckSpecimen scene={scene} name="" />);
    await app.until(() => ({ 'event-pick': app.find('check-number.services'), 'event-no-match': /Nothing here is called \u201c.+\u201d\./u.test(app.text()), 'event-none': app.text().includes('no saved numbers') })[scene]
        ?? app.find('view-check.source'));
    if (scene === 'event-paused') expect(app.find('view-check.on')?.textContent).toContain('Paused');
    if (scene === 'event-watcher-off') expect(app.text()).toContain('Studio Mac');
});

async function restoreOrdersAgent(lifetime: NonNullable<ReturnType<typeof captureActiveServerAccountScopeLifetime>>, machineId = MACHINE) {
    // Claude is ready on that computer, so it is who looks unless the person says otherwise.
    machineAgentInventoryStore.publish(serverAccountScopedResourceKey(lifetime.scope, 'machine-agents', machineId), { status: 'ready', lastCheckedAt: 1,
        items: [MachineAgentInventoryItemSchema.parse({ agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] })] });
    account.home.answer(lifetime.scope.serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'absent' } });
    await act(async () => refreshAcpCatalog(lifetime.scope));
}

it('asks an Agent to look into a crossing, and shows who and what again', async () => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62, 65, 61, 60]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    await restoreOrdersAgent(lifetime);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '50');
    expect(app.find('view-check.message')).not.toBeNull();
    await app.press('view-check.then:look');
    // The message still comes first; now the Agent and what it is told stand in its place.
    await app.until(() => app.find('view-check-look'));
    expect(app.find('view-check.message')).toBeNull();
    expect(app.find('view-check.look.computer')?.textContent).toContain('Starts when');
    // The computer that looks at the number also does the work.
    expect(app.find('view-check.change-computer')).toBeNull();
    // Who looks is the Agent this computer offers; nobody has to choose one first.
    await app.until(() => app.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true');
    await app.press('view-check.no-number.switch');
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));

    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const [set] = await listWorkflowTriggerSets({ automationId: id! }, { accountLifetime: lifetime });
    const blocks = set?.target?.kind === 'inline' ? set.target.definition.blocks : [];
    expect(blocks.map(block => block.kind)).toEqual(['action', 'action', 'step']);
    expect(blocks[1]).toMatchObject({ onlyWhen: { notifyOnMissingUpdates: true } });
    expect(blocks[2]).toMatchObject({ metricReaction: { name: 'Orders', notifyBlockId: blocks[1]!.id }, document: { text: expect.stringContaining('Orders went past its limit') },
        execution: { permissionMode: 'read-only', agentTarget: { identity: { localId: 'claude' } } } });
    expect(projectMonitoringMetricChecks([set!])).toMatchObject([{ looksInto: { blockId: blocks[2]!.id, agentId: 'claude' } }]);

    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check-look'));
    expect(app.find('view-check.then:look')?.getAttribute('aria-checked')).toBe('true');
    // Back to the message alone: the step goes with it.
    await app.press('view-check.then:tell');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    expect(JSON.stringify(automations.reconciles[0])).not.toContain('metricReaction');
});

it('runs a Workflow of the person\'s own at a crossing with what goes into its fields, keeps that through another answer, and shows it again', async () => {
    const orders = await restoreOrders([60, 62, 61, 47, 62, 65]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const definition = { version: 1 as const, defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }, blocks: [{ kind: 'step' as const, id: 'write', document: { text: 'Write the report.', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } }],
        inputs: [{ name: 'orderLimit', valueType: 'number' as const, required: true }, { name: 'currentOrders', valueType: 'number' as const, required: true },
            { name: 'chart', valueType: 'json' as const, required: false }, { name: 'heading', valueType: 'string' as const, required: true, presentation: { title: 'Heading' } }] };
    const { definitionId } = await createWorkflowDefinition({ accountLifetime: lifetime, metadata: { title: 'Marketing report' }, definition });
    const saved = await getWorkflowDefinition({ definitionId, accountLifetime: lifetime });
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '50');
    expect(app.find('view-check.then:run_own')).not.toBeNull();
    await app.press('view-check.then:run_own');
    const save = () => app.find('view-check.submit')!;
    // Nothing is chosen for the person, and until something is there is nothing to save.
    await app.until(() => save().getAttribute('aria-disabled') === 'true');
    expect(app.find('view-check.status')?.textContent).toContain('Choose what runs');
    await app.press('view-check.own.workflow.trigger');
    await app.press(`view-check.own.workflow:${definitionId}`);
    const from = (name: string) => app.find(`view-check.own.from.${name}.trigger`)?.textContent ?? '';
    // What fits by its name is filled in, and the one field nobody can guess is named.
    await app.until(() => from('orderLimit').includes('Your limit'));
    expect(from('currentOrders')).toContain('The number');
    expect(from('chart')).toContain('The chart');
    expect(app.find('view-check.status')?.textContent).toBe('Still empty: Heading');
    expect(save().getAttribute('aria-disabled')).toBe('true');
    await app.until(() => app.find('view-check.own.input-heading'));
    await act(async () => {
        const field = app.find('view-check.own.input-heading') as HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'This week');
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await app.until(() => save().getAttribute('aria-disabled') !== 'true');
    // The message still comes first, and the Workflow follows it.
    expect(app.find('view-check.message')?.textContent).toMatch(/below 50.*Marketing report/su);
    await app.press('view-check.then:tell');
    expect(app.find('view-check.own')).toBeNull();
    await app.press('view-check.then:run_own');
    expect(from('orderLimit')).toContain('Your limit');
    expect((app.find('view-check.own.input-heading') as HTMLTextAreaElement).value).toBe('This week');
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));

    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const [set] = await listWorkflowTriggerSets({ automationId: id! }, { accountLifetime: lifetime });
    expect(set?.target).toMatchObject({ definition: { blocks: [expect.anything(), expect.anything(), { kind: 'workflow', workflowRef: definitionId,
        input: { heading: { kind: 'literal', value: 'This week' } }, metricReaction: { crossingInputs: { orderLimit: 'limit', currentOrders: 'value', chart: 'view' } } }] } });
    expect(projectMonitoringMetricChecks([set!])).toMatchObject([{ looksInto: { workflowRef: definitionId } }]);

    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => from('orderLimit').includes('Your limit'));
    expect(app.find('view-check.then:run_own')?.getAttribute('aria-checked')).toBe('true');
    await app.until(() => app.find('view-check.own.workflow.trigger')?.textContent?.includes('Marketing report'));
    // An optional field can go without, and that is all that changes.
    await app.press('view-check.own.from.chart.trigger');
    await app.press('view-check.own.from.chart:fixed');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    const [changed] = await listWorkflowTriggerSets({ automationId: id! }, { accountLifetime: lifetime });
    const last = changed?.target?.kind === 'inline' ? changed.target.definition.blocks[2] : undefined;
    expect(last?.kind === 'workflow' ? last.metricReaction?.crossingInputs : null).toEqual({ orderLimit: 'limit', currentOrders: 'value' });

    // It stayed the person's own, untouched. Once they delete it, the check says so instead of running nothing.
    expect(await getWorkflowDefinition({ definitionId, accountLifetime: lifetime })).toEqual(saved);
    await deleteWorkflowDefinition({ definitionId, confirmed: true, accountLifetime: lifetime });
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.own.gone'));
    // It is said once, where something else can be chosen; the check can still be stopped.
    expect(app.text().match(/isn\u2019t there any more/gu)).toHaveLength(1);
    expect(app.find('view-check.stop')).not.toBeNull();
    expect(app.find('view-check.submit')?.getAttribute('aria-disabled')).toBe('true');
    await app.press('view-check.then:tell');
    await app.until(() => app.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true');
});

it.each([
    ['own-reopened', /Orders now.*The number.*Limit.*Your limit/su], ['own-missing', /Still empty: Orders now, Heading/u], ['own-gone', /isn\u2019t there any more/u],
    ['page-told-own', /Marketing report is done.*Orders fell on Tuesday.*See what it returned/su], ['page-told-own-running', /Marketing report is running/u],
    ['home-own', /comes in the same entry.*Orders now.*The number.*Limit.*Your limit/su], ['home-own-sealed', /What it returns stands with the check/u],
    ['page-crossing-own', /Marketing report is done.*Orders fell on Tuesday.*See what it returned/su],
    ['inbox-own', /Marketing report is done.*Orders fell on Tuesday/su],
    ['own-script', /orders:report.*It finds value, limit, period, view in/su], ['own-script-gone', /This script isn\u2019t in the Project/u],
    ['own-prompt', /Why did it drop\?.*The Agent also gets/su], ['own-prompt-gone', /This prompt isn\u2019t there any more/u],
    ['number-own-prompt', /Why did it drop\?.*The Agent also gets the number, your limit and the day\./su], ['number-own-script', /orders:report.*It finds value, limit, period in/su],
    ['own-prompt-no-agent', /Choose the Agent that looks into it/u],
    ['own-automation', /What goes into its fields.*Orders now.*The number.*Limit.*Its saved value.*Day.*The day.*Chart.*Not set.*Starts when/su],
    ['home-own-automation', /Marketing report.*Orders now.*The number.*Limit.*Its saved value/su],
    ['home-own-script', /orders:report.*Starts when/su], ['home-own-prompt', /Why did it drop\?.*Starts when/su],
])('shows a check that runs something of one\'s own (%s)', async (scene, words) => {
    const app = await openApp(<ViewCheckSpecimen scene={scene} name="Orders" />);
    await app.until(() => words.test(app.text()));
    // It stays theirs: nothing says that a check changes it, and nothing asks to improve what it returned.
    expect(app.find('number-check.improve')).toBeNull();
});

/** Two checkouts on the check's computer and one elsewhere, and the scripts the Project declares. */
async function answerProject(serverId: string, names: () => readonly string[]) {
    applyProjectAccountRowsFixture(storage, { workspaceRefs: ([['shop', MACHINE, '/shop'], ['docs', MACHINE, '/docs'], ['far', 'another-computer', '/far']] as const).map(([id, machine, rootPath]) =>
        WorkspaceRefV1WriteSchema.parse({ id, serverId, machineId: machine, rootPath, createdAtMs: 1, lastOpenedAtMs: 1 })) });
    await answerExternalActionAccountForHome(account.home, serverId, { actionId: 'projects.inspect', machineId: MACHINE, tokenEpoch: 0, requesterInvocation: 'none', execute: () => {
        const manifest = { version: 1, scripts: Object.fromEntries(names().map(name => [name, { execution: 'portable', source: { kind: 'command', command: `pnpm ${name}` } }])) };
        return ProjectDefinitionInspectOutputSchema.parse({ revision: 'one', importCandidates: [],
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
            definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: { status: 'valid', diagnostics: [], manifest } },
            effectiveDefinition: { effectiveManifest: manifest, origins: [] } });
    } });
}

/** The saved check as its Home has it now, and its last block, which is what follows the message. */
async function readFollowup(automationId: string) {
    const [set] = await listWorkflowTriggerSets({ automationId }, { accountLifetime: captureActiveServerAccountScopeLifetime()! });
    return set?.target?.kind === 'inline' ? set.target.definition.blocks[2] : undefined;
}

it('runs a script of a Project at a crossing, shows it again, takes another one, and says when it is gone', async () => {
    const orders = await restoreOrders([60, 62, 61, 47, 62, 65]);
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    let names = ['orders:report', 'stock:check'];
    await answerProject(scope.serverId, () => names);
    const app = await openApp();
    const open = async () => { await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' })); await app.until(() => app.find('view-check.would')); };
    const blocked = () => app.find('view-check.submit')?.getAttribute('aria-disabled') === 'true';
    const said = () => app.find('view-check.status')?.textContent;
    const chosen = (field: string) => app.find(`view-check.own.${field}.trigger`)?.textContent ?? '';
    await open();
    await app.type('view-check.limit-field', '50');
    await app.press('view-check.then:run_own');
    expect(app.text()).toContain('Workflow or script');
    await app.press('view-check.own.workflow.trigger');
    await app.press('view-check.own.workflow:script');
    await app.until(() => said() === 'Choose the Project of the script');
    expect(blocked()).toBe(true);
    await app.press('view-check.own.project-checkout.trigger');
    const checkout = (id: string) => document.querySelector<HTMLElement>(`[data-testid^="view-check.own.project-checkout:"][data-testid$=":${id}"]`);
    await app.until(() => checkout('shop'));
    // It runs on the check's computer, so a checkout elsewhere isn't offered.
    expect(checkout('far')).toBeNull();
    await act(async () => checkout('shop')!.click());
    await app.until(() => said() === 'Choose the script');
    expect(blocked()).toBe(true);
    await app.press('view-check.own.script-script.trigger');
    await app.press('view-check.own.script-script:script:orders:report');
    await app.until(() => !blocked());
    expect(app.find('view-check.own.handed')?.textContent).toBe('It finds value, limit, period, view in HAPPIER_SCRIPT_INPUT.');
    expect(app.find('view-check.own.returns')?.textContent).toContain('orders:report');
    // Only somebody who lets scripts ask first reads that each crossing waits for them.
    expect(app.find('view-check.own.asks')).toBeNull();
    const { settings } = storage.getState();
    await act(async () => storage.setState({ settings: { ...settings, actionsSettingsV1: { v: 1, actions: { 'projects.script.run': { approvalRequiredSurfaces: ['agent'] } } } } } as never));
    await app.until(() => app.find('view-check.own.asks')?.textContent === 'Each crossing waits for your yes.');
    await act(async () => storage.setState({ settings }));
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const block = (name: string) => ({ kind: 'action', input: { workspace: { kind: 'literal', value: { machineId: MACHINE, rootPath: '/shop' } }, selection: { kind: 'literal', value: { kind: 'named', name } } },
        metricReaction: { crossingInputs: { value: 'value', limit: 'limit', period: 'period', view: 'view' } } });
    expect(await readFollowup(id!)).toMatchObject(block('orders:report'));

    await open();
    await app.until(() => chosen('script-script').includes('orders:report'));
    expect(chosen('project-checkout')).toContain('shop');
    await app.press('view-check.own.script-script.trigger');
    await app.press('view-check.own.script-script:script:stock:check');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    expect(await readFollowup(id!)).toMatchObject(block('stock:check'));

    names = ['orders:report'];
    await open();
    await app.until(() => app.find('view-check.own.gone')?.textContent?.includes('This script isn\u2019t in the Project.'));
    expect(blocked()).toBe(true);
});

it('asks for a script Project when the check runs on a Machine Pool', async () => {
    await restoreOrders([60, 47]);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected an active Account');
    const project = WorkflowRunsOnTargetV1Schema.parse({ directory: '~', sessionPlacement: {
        kind: 'pool', homeId: lifetime.scope.serverId, poolId: '8f1c2d34-5a6b-4c7d-8e9f-0a1b2c3d4e5e',
    } });
    const picker = await renderHook(() => useCheckRunOwn({
        own: null, saved: null, enabled: true, lifetime, onConfigure: () => false, onSaved: () => false,
        checkId: undefined, name: 'Orders', home: false, project,
    }));
    try {
        await act(async () => { picker.getCurrent().choose('script'); });
        expect(picker.getCurrent().script?.workspace).toBeNull();
        expect(picker.getCurrent().problem).toBe('Choose the Project of the script');
    } finally {
        await picker.unmount();
    }
});

it('starts a script from the Project the check already has', async () => {
    await restoreOrders([60, 47]);
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [WorkspaceRefV1WriteSchema.parse({ id: 'shop', serverId: scope.serverId, machineId: 'specimen', rootPath: '/work/shop', createdAtMs: 1, lastOpenedAtMs: 1 })] });
    const app = await openApp(<ViewCheckSpecimen scene="improve" name="Orders" />);
    await app.press('view-check.then:run_own');
    await app.press('view-check.own.workflow.trigger');
    await app.press('view-check.own.workflow:script');
    await app.until(() => app.find('view-check.status')?.textContent === 'Choose the script');
});

it('gives a saved prompt to an Agent at a crossing, and keeps the Agent with another prompt', async () => {
    const orders = await restoreOrders([60, 62, 61, 47, 62, 65]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { scope } = lifetime;
    await restoreOrdersAgent(lifetime);
    const library = account.home.artifacts(scope.serverId);
    const PROMPTS = { drop: '018f768d-7a8a-7aa0-8d11-333333333333', team: '018f768d-7a8a-7aa0-8d11-444444444444' };
    for (const [id, title] of [[PROMPTS.drop, 'Why did it drop?'], [PROMPTS.team, 'Write to the team']] as const) {
        library.replaceStoredRow(createPlainArtifactHttpFixture({ id, title, sourceServerId: scope.serverId, header: { kind: 'prompt_doc.v2', title }, body: JSON.stringify({ v: 1, markdown: title }),
            isDecrypted: true, ownerAccountId: scope.accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));
    }
    const app = await openApp();
    const open = async () => { await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' })); await app.until(() => app.find('view-check.would')); };
    const blocked = () => app.find('view-check.submit')?.getAttribute('aria-disabled') === 'true';
    const chosen = () => app.find('view-check.own.workflow.trigger')?.textContent ?? '';
    await open();
    await app.type('view-check.limit-field', '50');
    await app.press('view-check.then:run_own');
    await app.press('view-check.own.workflow.trigger');
    await app.press(`view-check.own.workflow:prompt:${PROMPTS.drop}`);
    // Its words are the prompt's own, so the Agent's card has nothing to write; the usual Agent is there already.
    await app.until(() => app.find('view-check-look-step-investigate-saved-prompt'));
    expect(app.find('view-check-look-step-investigate-prompt')).toBeNull();
    await app.until(() => !blocked());
    expect(app.find('view-check.own.handed')?.textContent).toContain('the number, your limit, the day and the chart');
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const block = (promptArtifactId: string) => ({ kind: 'step', promptArtifactId, document: { text: '' }, execution: { permissionMode: 'read-only', agentTarget: { kind: 'agent', identity: { localId: 'claude' } } },
        metricReaction: { crossingInputs: { value: 'value', limit: 'limit', period: 'period', view: 'view' } } });
    expect(await readFollowup(id!)).toMatchObject(block(PROMPTS.drop));

    await open();
    await app.until(() => chosen().includes('Why did it drop?'));
    await app.press('view-check.own.workflow.trigger');
    await app.press(`view-check.own.workflow:prompt:${PROMPTS.team}`);
    await app.until(() => !blocked() && chosen().includes('Write to the team'));
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    expect(await readFollowup(id!)).toMatchObject(block(PROMPTS.team));
});

it('offers an Automation of a saved Workflow once, by its name and when it starts, and none that belongs to a check or a Session', async () => {
    const orders = await restoreOrders([60, 62, 61, 47, 62, 65]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const { findHomeCheckLookSet, saveHomeCheckLook } = await import('./homeCheckLook');
    const { createCheckLookStep } = await import('./useCheckEdit');
    const step = { ...createCheckLookStep('Orders', true), execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
    const daily = { kind: 'schedule' as const, enabled: true, schedule: { kind: 'interval' as const, everyMs: DAY, scheduleExpr: null, timezone: 'UTC' } };
    const schedule = async (title: string) => {
        const { definitionId } = await createWorkflowDefinition({ accountLifetime: lifetime, metadata: { title }, definition: { version: 1, inputs: [], defaults: {}, blocks: [step] } });
        const known = new Set(automations.rows.keys());
        await addWorkflowTrigger({ workflow: definitionId, project: { machineId: MACHINE, directory: '/work/orders' }, executionTarget: { kind: 'session' }, inputs: {}, trigger: daily }, { accountLifetime: lifetime });
        return [...automations.rows.keys()].find(id => !known.has(id))!;
    };
    const report = await schedule('Marketing report');
    const row = automations.rows.get(report)!;
    automations.rows.set(report, { ...row, triggers: [...row.triggers, { ...row.triggers[0]!, id: AutomationTriggerIdSchema.parse('5b0c5a0e-5f0e-4b60-9c7b-0d8a3f6f1c22') }] });
    const inSession = await schedule('Session digest');
    automations.rows.set(inSession, { ...automations.rows.get(inSession)!, scopeSessionId: 'session-one' });
    const check = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };
    await saveHomeCheckLook(check, { stored: null, step, name: 'Visitors', machineId: MACHINE,
        source: { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' } }, lifetime);
    for (const id of automations.rows.keys()) orders.answerSet(id);
    expect(findHomeCheckLookSet(await listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime }), check)).toBeDefined();
    const before = new Set(automations.rows.keys());

    const app = await openApp();
    const open = async () => { await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' })); await app.until(() => app.find('view-check.would')); };
    const offered = () => [...document.querySelectorAll('[data-testid^="view-check.own.workflow:automation:"]')].map(item => item.getAttribute('data-testid')).filter(id => !id?.endsWith(':scroll-frame'));
    await open();
    await app.type('view-check.limit-field', '50');
    await app.press('view-check.then:run_own');
    await app.press('view-check.own.workflow.trigger');
    const item = `view-check.own.workflow:automation:${report}`;
    await app.until(() => app.find(item)?.textContent?.includes('Marketing report'));
    expect(app.find(item)?.textContent).toContain('Every 24 hours · 1 more');
    expect(offered()).toEqual([item]);
    // Nor does the Workflow that looks into the other check stand among the person's own.
    expect(app.text()).not.toContain('Visitors');
    await app.press(item);
    await app.until(() => app.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true');
    await app.press('view-check.submit');
    await app.until(() => [...automations.rows.keys()].some(id => !before.has(id)) && !app.find('view-check.submit'));
    const id = [...automations.rows.keys()].find(key => !before.has(key))!;
    orders.answerSet(id);
    expect(await readFollowup(id)).toMatchObject({ kind: 'action', input: { automationId: { kind: 'literal', value: report } } });

    await open();
    await app.until(() => app.find('view-check.own.workflow.trigger')?.textContent?.includes('Marketing report'));
    await app.press('view-check.own.workflow.trigger');
    await app.until(() => app.find(item));
    // The check itself isn't there either.
    expect(offered()).toEqual([item]);
});

it('offers what starts by itself beside the Workflows, and runs it without fields', async () => {
    const app = await openApp(<ViewCheckSpecimen scene="own-reopened" name="Orders" />);
    await app.until(() => app.find('view-check.own.fields'));
    await app.press('view-check.own.workflow.trigger');
    await app.press('view-check.own.workflow:automation:specimen-digest');
    await app.until(() => app.find('view-check.own.workflow.trigger')?.textContent?.includes('Morning digest'));
    expect(app.find('view-check.own.fields')).toBeNull();
    expect(app.find('view-check.own.returns')?.textContent).toContain('Morning digest');
    expect(app.find('view-check.submit')?.getAttribute('aria-disabled')).not.toBe('true');
});

it.each([
    ['improve', false, false], ['improve-visitors', true, false], ['home-improve', false, false], ['home-improve-visitors', true, false], ['home-improve-sealed', false, true],
])('shows what was set up for "Try to improve it" (%s)', async (scene, visitors, sealed) => {
    const app = await openApp(<ViewCheckSpecimen scene={scene} name="Orders" />);
    await app.until(() => app.find('view-check.improve'));
    expect(app.find('view-check.then:improve')?.getAttribute('aria-checked')).toBe('true');
    const row = (id: string) => app.find(`view-check.improve.${id}`)?.textContent ?? null;
    expect(row('enough')).toMatch(visitors ? /12 of 100/u : /60 orders/u);
    expect(row('stays')).toContain('Page speed ·\u00a0What it says about price');
    expect(row('experiment')).toMatch(/Orders.*Change/u);
    expect(row('who')).toBe(visitors ? 'Who sees them50 of 100 visitors' : null);
    if (visitors) expect(row('long')).toMatch(/^For how long.*week$/iu);
    else expect(row('long')).toBeNull();
    expect(app.text().includes('in the same entry')).toBe(!sealed);
    // No command, file or id of what it runs.
    expect(app.text()).not.toMatch(/pnpm|specimen|checkout-test/u);
});

it('says why no visitors can answer, and that only a suggestion is what looking into it gives', async () => {
    const app = await openApp(<ViewCheckSpecimen scene="home-look" name="Orders" />);
    await app.press('view-check.then:improve');
    expect(app.find('view-check.improve.experiment')?.textContent).toContain('Set up');
    expect(app.find('view-check.improve.enough')).toBeNull();
    await app.press('view-check.improve.far.trigger');
    await app.until(() => app.text().includes('No version of this app is online yet'));
    await app.press('view-check.improve.far:suggest');
    await app.until(() => app.find('view-check.then:look')?.getAttribute('aria-checked') === 'true');
});

it.each([
    { remove: false, otherTrigger: false },
    { remove: false, otherTrigger: true },
    { remove: true, otherTrigger: false },
    { remove: true, otherTrigger: true },
])('cleans up a Computer Improve Workflow only when unused (Stop: $remove, another trigger: $otherTrigger)', async ({ remove, otherTrigger }) => {
    const orders = await restoreOrders([60, 41]);
    const roles = createPromptLibraryCatalogBoundary();
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { storage } = await import('@/sync/domains/state/storage');
    for (const path of ['/v2/account/settings', '/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/role-overrides']) {
        account.home.answer(lifetime.scope.serverId, 'GET ' + path, { select: async (_body, request) => {
            const response = await roles.handle(path, request.init);
            return { status: response!.status, body: await response!.json() };
        } });
    }
    storage.getState().applySettingsLocal({ favoriteDirectories: ['/work/orders'] });
    await restoreOrdersAgent(lifetime);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '50');
    await app.press('view-check.then:improve');
    // Chosen, but nothing is set up yet: it can't be saved, and says what is missing.
    expect(app.find('view-check.submit')?.getAttribute('aria-disabled')).toBe('true');
    expect(app.text()).toContain('Set up the experiment first');
    await app.press('view-check.improve.set-up');
    await app.until(() => app.find('experiment-start-window'));
    // Without a way to measure it, an Agent is asked to find one first.
    expect(app.find('experiment-start')?.textContent).toBe('Ask an agent');
    expect((app.find('experiment-start-objective') as HTMLTextAreaElement).value).toBe('Orders');
    expect((app.find('experiment-start-enough') as HTMLInputElement).value).toBe('50');
    await app.press('agent-input-path-chip');
    await app.press('path-selection-list:path-root:option:favorite:/work/orders');
    await app.press('experiment-start-measured:script');
    await app.type('experiment-start-unit', 'orders');
    await app.type('experiment-start-script', './measure-orders');
    await app.press('experiment-start-options');
    await app.until(() => app.find('check-improve-role-builder-engine')?.textContent?.includes('Claude'));
    await app.until(() => {
        const start = app.find('experiment-start');
        return start && start.getAttribute('aria-disabled') !== 'true';
    });
    // It belongs to the check now; nothing starts here.
    expect(app.find('experiment-start')?.textContent).toBe('Done');
    await app.press('experiment-start');
    await app.until(() => !app.find('experiment-start-window'));
    expect(automations.rows.size).toBe(0);
    expect(app.find('view-check.improve.enough')?.textContent).toMatch(/Good enough is.*50 orders/u);
    // Looking at the other choices doesn't lose what was set up.
    await app.press('view-check.then:look');
    await app.press('view-check.then:improve');
    expect(app.find('view-check.improve.enough')?.textContent).toContain('50 orders');
    await app.press('view-check.submit');
    await app.until(() => !app.find('view-check.submit') || app.find('view-check.status'));
    expect(app.find('view-check.status')?.textContent).toBeUndefined();
    expect(automations.rows.size).toBe(1);

    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const [set] = await listWorkflowTriggerSets({ automationId: id! }, { accountLifetime: lifetime });
    const block = set?.target?.kind === 'inline' ? set.target.definition.blocks[2] : undefined;
    expect(block).toMatchObject({ kind: 'workflow' });
    if (block?.kind !== 'workflow') throw new Error('Expected the saved experiment Workflow');
    const definitionId = block.workflowRef;
    expect(block.input).not.toHaveProperty('measurement');
    const { readSavedExperimentCommandsV1 } = await import('@happier-dev/protocol/workflows/builtins/improveThroughExperiments');
    const saved = await getWorkflowDefinition({ definitionId, accountLifetime: lifetime });
    expect(saved.definition.starterOrigin).toBe('builtin:improve-through-experiments');
    expect(readSavedExperimentCommandsV1(saved.definition)).toEqual({ measurement: './measure-orders' });

    let scheduleId: string | undefined;
    if (otherTrigger) {
        const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
        const { readCheckWorkflowInputs } = await import('./viewCheck');
        const inputs = readCheckWorkflowInputs(block)?.inputs;
        if (!inputs || !set?.project) throw new Error('Expected the saved experiment inputs and project');
        const scheduled = await addWorkflowTrigger({ workflow: definitionId, project: set.project, executionTarget: { kind: 'session' }, inputs,
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: DAY, scheduleExpr: null, timezone: 'UTC' } } }, { accountLifetime: lifetime });
        scheduleId = scheduled.set.automationId;
        orders.answerSet(scheduleId);
    }
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.stop'));
    expect(app.find('view-check.then:improve')?.getAttribute('aria-checked')).toBe('true');
    expect(app.find('view-check.improve.enough')?.textContent).toContain('50 orders');
    await app.press('view-check.improve.set-up');
    await app.until(() => app.find('experiment-start-window'));
    expect((app.find('experiment-start-script') as HTMLInputElement).value).toBe('./measure-orders');
    expect((app.find('experiment-start-enough') as HTMLInputElement).value).toBe('50');
    await app.press('experiment-start-cancel');
    if (remove) {
        await app.press('view-check.stop');
        await app.until(() => app.find('view-check.undo'));
        expect(automations.rows.get(id!)?.triggers ?? []).toHaveLength(0);
    } else {
        await app.press('view-check.then:tell');
        await app.press('view-check.submit');
        await app.until(() => !app.find('view-check.submit'));
        const [changed] = await listWorkflowTriggerSets({ automationId: id! }, { accountLifetime: lifetime });
        expect(changed?.target).toMatchObject({ kind: 'inline', definition: { blocks: [expect.anything(), expect.anything()] } });
    }
    const originalWorkflow = getWorkflowDefinition({ definitionId, accountLifetime: lifetime });
    if (scheduleId) {
        await expect(originalWorkflow).resolves.toMatchObject({ definitionId });
        const [schedule] = await listWorkflowTriggerSets({ automationId: scheduleId }, { accountLifetime: lifetime });
        expect(schedule).toMatchObject({ target: { kind: 'workflow', ref: definitionId }, triggers: [{ kind: 'schedule', enabled: true }] });
    } else {
        await expect(originalWorkflow).rejects.toThrow();
    }
    if (remove) {
        await app.press('view-check.undo');
        await app.until(() => !app.find('view-check.undo'));
        const sets = await listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime });
        const restored = sets.find(candidate => candidate.automationId !== scheduleId && candidate.triggers.length > 0);
        const nested = restored?.target?.kind === 'inline' ? restored.target.definition.blocks[2] : undefined;
        if (nested?.kind !== 'workflow') throw new Error('Expected the restored Improve Workflow');
        if (scheduleId) expect(nested.workflowRef).toBe(definitionId);
        const workflow = await getWorkflowDefinition({ definitionId: nested.workflowRef, accountLifetime: lifetime });
        expect(readSavedExperimentCommandsV1(workflow.definition)).toEqual({ measurement: './measure-orders' });
    }
});

it('configures a reopened script experiment to use the selected Visitors answer', async () => {
    await restoreOrders([60, 41]);
    const roles = createPromptLibraryCatalogBoundary();
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    for (const path of ['/v2/account/settings', '/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/role-overrides']) {
        account.home.answer(lifetime.scope.serverId, 'GET ' + path, { select: async (_body, request) => {
            const response = await roles.handle(path, request.init);
            return { status: response!.status, body: await response!.json() };
        } });
    }
    await restoreOrdersAgent(lifetime);
    const app = await openApp();
    const { openCheckImproveStart } = await import('./CheckLookInto');
    const onConfigure = vi.fn(() => true);
    const answer = { kind: 'visitors', serverId: lifetime.scope.serverId, environmentId: 'website', key: 'checkout' } as const;
    const goal = { id: 'conversion', unit: 'percent', direction: 'higher', kind: 'rate', windowMs: 86_400_000, step: { event: 'checkout' } } as const;
    await act(async () => openCheckImproveStart({
        setup: { objective: 'Orders', unit: 'orders', comparator: 'gt', goodEnough: '50', mustStay: [], note: '' },
        saved: { inputs: { objective: 'Orders', measurement: './measure-orders',
            goodEnough: { kind: 'measure', id: 'orders', name: 'Orders', mustStay: false, proof: 'self',
                measure: 'orders', subject: 'checkout', unit: 'orders', comparator: 'gt', target: '50', precision: 0 } },
            project: { machineId: MACHINE, directory: '/work/orders' }, roles: [] },
        visitorSubject: { answer, goal, site: {} }, machineId: MACHINE, accountLifetime: lifetime, onConfigure,
    }));
    await app.until(() => app.find('experiment-start-window'));
    expect((app.find('experiment-start-script') as HTMLInputElement).value).toBe('./measure-orders');
    await app.press('experiment-start-source.trigger');
    await app.press('experiment-start-source:visitors');
    await app.press('experiment-start');
    expect(onConfigure).toHaveBeenCalledWith(expect.objectContaining({
        inputs: expect.objectContaining({ answer, comparison: { goal, furtherGoals: [], limits: [] } }),
    }));
});

it('keeps what looks into a check of the Home in a Workflow of its own, and finds it again by its check', async () => {
    const orders = await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { findHomeCheckLookSet, saveHomeCheckLook, useHomeCheckLook } = await import('./homeCheckLook');
    const { createCheckLookStep } = await import('./useCheckEdit');
    const check = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };
    const step = { ...createCheckLookStep('Orders', true), execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
    // The number is read when the Agent starts, so the words name none.
    expect(step.document).toMatchObject({ text: expect.stringContaining('Orders went past its limit. Find out why'), references: [] });
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    await saveHomeCheckLook(check, { stored: null, step, name: 'Orders', machineId: MACHINE, source }, lifetime);
    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const list = () => listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime });
    expect(findHomeCheckLookSet(await list(), { ...check, automationId: 'another' })).toBeUndefined();
    expect(findHomeCheckLookSet(await list(), check)).toMatchObject({ automationId: id, triggers: [{ homeViewCheck: { ...check, viewId: ARTIFACT, viewRevision: 1 } }] });

    const read = await renderHook(() => useHomeCheckLook(check, lifetime));
    await vi.waitFor(async () => { await act(async () => {}); expect(read.getCurrent()).toMatchObject({ kind: 'ready', look: { machineId: MACHINE, step: { id: 'investigate', document: step.document } } }); });
    const opened = read.getCurrent();
    const stored = opened.kind === 'ready' ? opened.look : null;
    if (!stored?.step) throw new Error('Expected the Home check to have a saved step');
    expect(stored.saved.definition.homeViewCheck).toEqual({ ...check, ...source });
    const words = { ...stored.step, document: { text: 'Say what changed.', references: [], attachments: [] } };
    await saveHomeCheckLook(check, { stored, step: words, name: 'Orders', machineId: MACHINE, source }, lifetime);
    const changed = await getWorkflowDefinition({ definitionId: stored.saved.definitionId, accountLifetime: lifetime });
    expect(changed.definition).toMatchObject({ homeViewCheck: check, blocks: [{ document: { text: 'Say what changed.' } }] });
    await read.unmount();
});

const companionCheck = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };

it.each([
    { count: 2, unreadable: false }, { count: 20, unreadable: false }, { count: 2, unreadable: true },
])('reads just the editor and Delete companion with $count other checks (unreadable: $unreadable)', async ({ count, unreadable }) => {
    await restoreOrders([60, 41]);
    const setup = captureActiveServerAccountScopeLifetime()!;
    const { prepareHomeCheckLookRemoval, saveHomeCheckLook, useHomeCheckLook } = await import('./homeCheckLook');
    const { createCheckLookStep } = await import('./useCheckEdit');
    const step = { ...createCheckLookStep('Orders', true), execution: { permissionMode: 'read-only' as const,
        agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    const checks = [companionCheck, ...Array.from({ length: count }, (_, index) => ({
        // The first unrelated trigger belongs to the same Automation as the selected trigger.
        automationId: index === 0 ? companionCheck.automationId : `other-check-${index}`,
        triggerId: `3f1d4b0a-52f5-4c0e-8c1e-${String(index).padStart(12, '0')}`,
    }))];
    for (const [index, check] of checks.entries()) {
        await saveHomeCheckLook(check, { stored: null, step, name: `Orders ${index}`, machineId: MACHINE, source }, setup);
    }
    const workflows = [...automations.rows.values()].map(row => {
        const artifact = row.workflowDefinitionId && account.home.artifacts(setup.scope.serverId).read(row.workflowDefinitionId);
        if (!artifact) throw new Error('Expected the saved companion Workflow');
        return artifact;
    });
    const [selected, other] = workflows;
    if (!selected || !other) throw new Error('Expected a selected and an unrelated companion');
    const knownWorkflows = new Set(workflows.map(workflow => workflow.id));

    // Give each entry point the persisted state of a fresh device, without write receipts or the other entry point's reads.
    for (const phase of ['editor', 'delete'] as const) {
        await account.reset();
        await restoreOrders([60, 41]);
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const { serverId } = lifetime.scope;
        const artifacts = account.home.artifacts(serverId);
        for (const workflow of workflows) artifacts.replaceStoredRow(workflow);
        if (unreadable) artifacts.requireTeamSignIn(other.id, 'different-team');

        const lists: Array<{ source: unknown; rows: number }> = [];
        for (const route of ['POST /v3/automations/query', 'GET /v3/automations']) {
            account.home.answer(serverId, route, { select: async (raw, request) => {
                const response = await automations.handle(new URL(request.url), request.init);
                if (!response) throw new Error('Expected the Automation boundary');
                const body: unknown = await response.json();
                const page = (raw && typeof raw === 'object' && 'details' in raw ? AutomationDefinitionDetailsResponseSchema : AutomationDefinitionListResponseSchema).safeParse(body);
                if (page.success) {
                    const detail = AutomationDefinitionDetailsRequestSchema.safeParse(raw);
                    lists.push({ source: detail.success ? detail.data.homeViewCheckSource : undefined, rows: page.data.automations.length });
                }
                return { status: response.status, body };
            } });
        }
        const start = account.home.requests.length;
        if (phase === 'editor') {
            const editor = await renderHook(() => useHomeCheckLook({ ...companionCheck }, lifetime));
            try {
                await vi.waitFor(() => expect(editor.getCurrent()).toMatchObject({
                    kind: 'ready', look: { saved: { definitionId: selected.id }, step: { document: step.document } },
                }));
                await editor.rerender();
            } finally { await editor.unmount(); }
        } else {
            expect(await prepareHomeCheckLookRemoval(companionCheck, lifetime)).toBeDefined();
        }
        const workflowReads = account.home.requests.slice(start).flatMap(({ path, method, input }) => {
            const route = path.split('?')[0];
            if (route === '/v1/artifacts/read' && method === 'POST') {
                const batch = ArtifactReadBatchHttpInputV1Schema.parse(input);
                const ids = batch.artifactIds.filter(id => knownWorkflows.has(id));
                return ids.length ? [{ ids, headers: 'projection' in batch }] : [];
            }
            const id = /^\/v1\/artifacts\/([^/]+)$/.exec(route ?? '')?.[1];
            return method === 'GET' && id && knownWorkflows.has(id) ? [{ ids: [id], headers: false }] : [];
        });
        const bodies = [...new Set(workflowReads.filter(read => !read.headers).flatMap(read => read.ids))];
        if (!unreadable) console.info('CHECK-93', JSON.stringify({ count, phase, lists: lists.length,
            rows: lists.reduce((total, list) => total + list.rows, 0), workflowRequests: workflowReads.length, bodies: bodies.length }));
        expect.soft(lists, phase).toEqual([{ source: companionCheck, rows: 1 }]);
        expect.soft([...new Set(workflowReads.flatMap(read => read.ids))], phase).toEqual([selected.id]);
        expect.soft(bodies, phase).toEqual([selected.id]);
    }
});

it.each(['empty', 'refused', 'retired'] as const)('settles an %s companion read for the editor and Delete', async outcome => {
    await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { prepareHomeCheckLookRemoval, useHomeCheckLook } = await import('./homeCheckLook');
    const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
        errorCode: 'credential_scope_denied', httpStatus: 403 };
    if (outcome === 'refused') {
        account.home.answer(lifetime.scope.serverId, 'POST /v3/automations/query', {
            status: 403, body: { error: 'credential_scope_denied', failureCause },
        });
    } else if (outcome === 'retired') {
        await account.reset();
    }
    const start = account.home.requests.length;
    const editor = await renderHook(() => useHomeCheckLook(companionCheck, lifetime));
    try {
        if (outcome === 'retired') {
            await expect(prepareHomeCheckLookRemoval(companionCheck, lifetime)).rejects.toMatchObject({
                name: 'WorkflowActionError', rawCode: 'action_account_scope_changed',
            });
            expect(account.home.requests.slice(start)).toEqual([]);
        } else if (outcome === 'refused') {
            await vi.waitFor(() => expect(editor.getCurrent()).toEqual({ kind: 'closed' }));
            await expect(prepareHomeCheckLookRemoval(companionCheck, lifetime)).rejects.toMatchObject({
                name: 'WorkflowActionError', code: 'run_access_denied', failure: { failureCause },
            });
        } else {
            await vi.waitFor(() => expect(editor.getCurrent()).toEqual({ kind: 'ready', look: null }));
            await expect(prepareHomeCheckLookRemoval(companionCheck, lifetime)).resolves.toBeUndefined();
        }
    } finally { await editor.unmount(); }
});

it('saves Slack alone on a Home companion and deletes it when Slack is removed', async () => {
    const orders = await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID } = await import('@happier-dev/protocol/account/notifications/notifyMeV1');
    const { findHomeCheckLookSet, saveHomeCheckLook, useHomeCheckLook } = await import('./homeCheckLook');
    const { useCheckEdit } = await import('./useCheckEdit');
    const check = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    const slack = { channelId: 'fixture.alerts/slack' };
    const inbox = { channelId: BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID };
    const read = { homeCanLook: true, machineId: MACHINE, source };
    const props = { artifactId: ARTIFACT, name: 'Orders', lifetime, canApprove: true, periods: null, read };
    const edit = await renderHook(() => useCheckEdit({ ...props, record: null, homeLook: null }));
    try {
        await act(async () => {
            edit.getCurrent().onLimitChange(50);
            edit.getCurrent().setSendTo([slack, inbox]);
        });
        expect(edit.getCurrent().home).toBe(true);
        const { computerSendTo } = edit.getCurrent();
        expect(computerSendTo).toEqual([slack]);
        await saveHomeCheckLook(check, { stored: null, step: null, name: props.name, machineId: MACHINE, source,
            homeThreshold: { direction: 'below', threshold: 50 }, sendTo: computerSendTo }, lifetime);
    } finally { await edit.unmount(); }

    for (const id of automations.rows.keys()) orders.answerSet(id);
    const open = await renderHook(() => useHomeCheckLook(check, lifetime));
    try {
        await vi.waitFor(async () => { await act(async () => {}); expect(open.getCurrent()).toMatchObject({ kind: 'ready' }); });
        const opened = open.getCurrent();
        if (opened.kind !== 'ready' || !opened.look) throw new Error('Expected the notification companion to reopen');
        const { look } = opened;
        expect(look.sendTo).toEqual([slack]);
        expect(look.saved.definition.blocks).toMatchObject([{
            kind: 'action', input: { channels: { kind: 'literal', value: [slack.channelId] } },
        }]);
        const record = { kind: 'window', looker: 'home', triggerId: check.triggerId,
            set: { automationId: check.automationId, revision: 1, enabled: true, triggers: [{ id: check.triggerId, enabled: true }] },
            value: { side: 'below', limit: 50, care: AT_ONCE, when: { ...defaultCheckSchedule('day'), timezone: 'UTC' } } } as unknown as WindowCheckRecord;
        const reopen = await renderHook(() => useCheckEdit({ ...props, record, homeLook: look }));
        try {
            expect(reopen.getCurrent().sendTo).toEqual([slack]);
            await act(async () => { reopen.getCurrent().setSendTo([inbox]); });
            expect(reopen.getCurrent().home).toBe(true);
            expect(reopen.getCurrent().changed).toBe(true);
            await act(async () => { await expect(reopen.getCurrent().save()).resolves.toBe(true); });
        } finally { await reopen.unmount(); }
        expect(findHomeCheckLookSet(await listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime }), check)).toBeUndefined();
        await expect(getWorkflowDefinition({ definitionId: look.saved.definitionId, accountLifetime: lifetime })).rejects.toThrow();
    } finally { await open.unmount(); }
});

it('lists a further place on the page of a Home check, and says of nobody that they look into it', async () => {
    const orders = await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { saveHomeCheckLook } = await import('./homeCheckLook');
    const check = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };
    const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: check.automationId, revision: 1, triggerId: check.triggerId });
    automations.rows.set(check.automationId, AutomationDefinitionDetailSchema.parse({ ...definition, enabled: true, name: 'Orders', assignments: [],
        hostedDataViewArtifactId: ARTIFACT, observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: {
            condition: { kind: 'threshold', threshold: 50, direction: 'below', seasonality: 'none', cooldownMs: 900_000,
                series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
            destination: { connectionId: '38ab58f5-3db7-4e56-8e55-741a57e2cc16', endpoint: { kind: 'direct', audience: 'direct', id: '12345' } } } } }));
    await saveHomeCheckLook(check, { stored: null, step: null, name: 'Orders', machineId: MACHINE,
        source: { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' },
        homeThreshold: { direction: 'below', threshold: 50 }, sendTo: [{ channelId: 'email' }] }, lifetime);
    for (const id of automations.rows.keys()) orders.answerSet(id);
    route.params = { automation: check.automationId, trigger: check.triggerId };
    const { NumberCheckPage } = await import('./NumberCheckPage');
    const app = await openApp(<NumberCheckPage />);
    await app.until(() => app.find('number-check.to:email'));
    expect(app.find('number-check.to:email')?.textContent).toBe('Email');
    expect(app.find('view-check.computer-sends')?.textContent).toMatch(/the message to Email goes out when .* is on\.$/u);
    expect(app.find('number-check.follows')?.textContent).toBe('This uses no AI.');
    expect(app.text()).not.toMatch(/Agent|look(?:s|ing|ed)? into it|what it found|what it returns/u);
});

it('reopens and changes the saved Workflow of a Home check, then removes only the companion', async () => {
    const orders = await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
    const { findHomeCheckLookSet, saveHomeCheckLook, useHomeCheckLook } = await import('./homeCheckLook');
    const { createCheckLookStep } = await import('./useCheckEdit');
    const step = { ...createCheckLookStep('Orders', true), execution: { permissionMode: 'read-only' as const,
        agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
    const made = await createWorkflowDefinition({ accountLifetime: lifetime, metadata: { title: 'Review orders' },
        definition: { version: 1, inputs: [{ name: 'orders', valueType: 'number', required: true }], defaults: {}, blocks: [step] } });
    const check = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    const ownWorkflow = { workflowRef: made.definitionId, inputs: {}, crossingInputs: { orders: 'value' as const } };
    const edit = { step: null, ownWorkflow, name: 'Orders', machineId: MACHINE, source,
        homeThreshold: { direction: 'below' as const, threshold: 45 } };
    await saveHomeCheckLook(check, { ...edit, stored: null }, lifetime);
    for (const id of automations.rows.keys()) orders.answerSet(id);
    const open = async () => {
        const hook = await renderHook(() => useHomeCheckLook(check, lifetime));
        try {
            await vi.waitFor(async () => { await act(async () => {}); expect(hook.getCurrent()).toMatchObject({ kind: 'ready' }); });
            const read = hook.getCurrent();
            return read.kind === 'ready' ? read.look : null;
        } finally { await hook.unmount(); }
    };
    const stored = await open();
    expect(stored?.ownWorkflow).toEqual(ownWorkflow);
    const before = await getWorkflowDefinition({ definitionId: made.definitionId, accountLifetime: lifetime });
    const changed = { ...ownWorkflow, crossingInputs: { orders: 'limit' as const } };
    await saveHomeCheckLook(check, { ...edit, stored, ownWorkflow: changed, homeThreshold: { ...edit.homeThreshold, threshold: 42 } }, lifetime);
    const reopened = await open();
    expect(reopened?.ownWorkflow).toEqual(changed);
    expect(reopened?.saved.definitionId).toBe(stored?.saved.definitionId);
    expect(reopened?.saved.definition.blocks[0]).toMatchObject({ metricReaction: { homeThreshold: { threshold: 42 } } });
    await saveHomeCheckLook(check, { ...edit, stored: reopened, ownWorkflow: undefined }, lifetime);
    expect(findHomeCheckLookSet(await listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime }), check)).toBeUndefined();
    await expect(getWorkflowDefinition({ definitionId: made.definitionId, accountLifetime: lifetime })).resolves.toEqual(before);
});

it.each([true, false])('keeps a replaced Workflow of a Home check only when it has a trigger of the person\u2019s own: %s', async hasOwnTrigger => {
    const orders = await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const roles = createPromptLibraryCatalogBoundary();
    for (const path of ['/v2/account/settings', '/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/role-overrides']) {
        account.home.answer(lifetime.scope.serverId, 'GET ' + path, { select: async (_body, request) => {
            const response = await roles.handle(path, request.init);
            return { status: response!.status, body: await response!.json() };
        } });
    }
    await restoreOrdersAgent(lifetime);
    const { findHomeCheckLookSet, saveHomeCheckLook, useHomeCheckLook } = await import('./homeCheckLook');
    const { createCheckLookStep } = await import('./useCheckEdit');
    const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const { EMPTY_EXPERIMENT_START_DRAFT } = await import('@/components/experiments/experimentStartDraft');
    const { writeExperimentStartInputs } = await import('@/components/experiments/experimentStartInputs');
    const { WorkflowResolvedInputsV1Schema } = await import('@happier-dev/protocol/workflows/workflowReferenceV1');
    const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
    const inputs = WorkflowResolvedInputsV1Schema.parse(writeExperimentStartInputs({ heading: null, now: null, versions: [] }, { ...EMPTY_EXPERIMENT_START_DRAFT,
        objective: 'Orders', comparator: 'gte', goodEnough: '50', unit: 'orders', measurement: './measure-orders', afterRound: 'ask_me' }, {}, undefined, 'crossing'));
    const check = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };
    const step = { ...createCheckLookStep('Orders', true), execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    await saveHomeCheckLook(check, { stored: null, step, name: 'Orders', machineId: MACHINE, source }, lifetime);
    const [id] = [...automations.rows.keys()];
    orders.answerSet(id!);
    const list = () => listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime });
    const target = findHomeCheckLookSet(await list(), check)?.target;
    if (target?.kind !== 'workflow') throw new Error('Expected a saved Workflow for the Home check');
    const definitionId = target.ref;
    if (hasOwnTrigger) {
        await addWorkflowTrigger({ workflow: definitionId, project: { machineId: MACHINE, directory: '/work/orders' }, executionTarget: { kind: 'session' }, inputs: {},
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: DAY, scheduleExpr: null, timezone: 'UTC' } } }, { accountLifetime: lifetime });
        for (const setId of automations.rows.keys()) if (setId !== id) orders.answerSet(setId);
    }
    const open = async () => {
        const read = await renderHook(() => useHomeCheckLook(check, lifetime));
        await vi.waitFor(async () => { await act(async () => {}); expect(read.getCurrent()).toMatchObject({ kind: 'ready', look: { machineId: MACHINE } }); });
        const opened = read.getCurrent();
        await read.unmount();
        return opened.kind === 'ready' ? opened.look! : null;
    };
    const save = async (next: typeof inputs) => {
        await saveHomeCheckLook(check, { stored: await open(), step: null, name: 'Orders', machineId: MACHINE, source, improve: {
            project: { machineId: MACHINE, directory: '/work/orders' }, inputs: next,
            roles: ['builder', 'second_opinion'].map(roleId => ({ roleId, engine: { agentTargetKey: buildBackendTargetKeyV2(step.execution.agentTarget) } })) } }, lifetime);
        for (const setId of automations.rows.keys()) orders.answerSet(setId);
        const set = findHomeCheckLookSet(await list(), check);
        if (set?.target?.kind !== 'workflow') throw new Error('Expected a saved experiment Workflow for the Home check');
        return { ...set, target: set.target };
    };
    const experiment = await save(inputs);
    expect(experiment.target.ref).not.toBe(definitionId);
    const old = getWorkflowDefinition({ definitionId, accountLifetime: lifetime });
    if (hasOwnTrigger) {
        await expect(old).resolves.toMatchObject({ definitionId });
        expect((await list()).filter(set => set.triggers.length > 0 && set.target?.kind === 'workflow' && set.target.ref === definitionId)).toHaveLength(1);
        return;
    }
    await expect(old).rejects.toThrow();
    // Another note keeps the Workflow; another command is another Workflow.
    const noted = await save({ ...inputs, note: 'Look at mobile first.' });
    expect(noted).toMatchObject({ target: { ref: experiment.target.ref }, context: { inputs: { note: 'Look at mobile first.' } } });
    const remeasured = await save({ ...inputs, measurement: './measure-orders --daily' });
    expect(remeasured.target.ref).not.toBe(experiment.target.ref);
    await expect(getWorkflowDefinition({ definitionId: experiment.target.ref, accountLifetime: lifetime })).rejects.toThrow();
});

it.each([
    { taken: 'look', hasOwnTrigger: true }, { taken: 'look', hasOwnTrigger: false },
    { taken: 'check', hasOwnTrigger: true }, { taken: 'check', hasOwnTrigger: false },
])('keeps the Workflow of a removed $taken only with a trigger of the person\u2019s own: $hasOwnTrigger', async ({ taken, hasOwnTrigger }) => {
    const orders = await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    await restoreOrdersAgent(lifetime);
    const { findHomeCheckLookSet, prepareHomeCheckLookRemoval, saveHomeCheckLook, useHomeCheckLook } = await import('./homeCheckLook');
    const { createCheckLookStep } = await import('./useCheckEdit');
    const { addWorkflowTrigger } = await import('@/sync/domains/workflows/workflowTriggerActions');
    const check = { automationId: 'home-check', triggerId: '3f1d4b0a-52f5-4c0e-8c1e-6e1f7f0a9b11' };
    const step = { ...createCheckLookStep('Orders', true), execution: { permissionMode: 'read-only' as const, agentTarget: { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } } };
    const source = { viewRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' as const };
    await saveHomeCheckLook(check, { stored: null, step, name: 'Orders', machineId: MACHINE, source }, lifetime);
    for (const setId of automations.rows.keys()) orders.answerSet(setId);
    const list = () => listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime: lifetime });
    const target = findHomeCheckLookSet(await list(), check)?.target;
    if (target?.kind !== 'workflow') throw new Error('Expected a saved Workflow for the Home check');
    const definitionId = target.ref;
    if (hasOwnTrigger) {
        await addWorkflowTrigger({ workflow: definitionId, project: { machineId: MACHINE, directory: '/work/orders' }, executionTarget: { kind: 'session' }, inputs: {},
            trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'interval', everyMs: DAY, scheduleExpr: null, timezone: 'UTC' } } }, { accountLifetime: lifetime });
        for (const setId of automations.rows.keys()) orders.answerSet(setId);
    }
    if (taken === 'check') {
        await (await prepareHomeCheckLookRemoval(check, lifetime))!.remove();
    } else {
        const read = await renderHook(() => useHomeCheckLook(check, lifetime));
        await vi.waitFor(async () => { await act(async () => {}); expect(read.getCurrent().kind).toBe('ready'); });
        const opened = read.getCurrent();
        await read.unmount();
        await saveHomeCheckLook(check, { stored: opened.kind === 'ready' ? opened.look : null, step: null, name: 'Orders', machineId: MACHINE, source }, lifetime);
    }
    expect(findHomeCheckLookSet(await list(), check)).toBeUndefined();
    const kept = getWorkflowDefinition({ definitionId, accountLifetime: lifetime });
    if (!hasOwnTrigger) { await expect(kept).rejects.toThrow(); return; }
    await expect(kept).resolves.toMatchObject({ definitionId });
    expect((await list()).flatMap(set => set.target?.kind === 'workflow' && set.target.ref === definitionId ? set.triggers : []))
        .toMatchObject([{ kind: 'schedule', enabled: true }]);
});

it('carries the statement preview reason from the Workflow Action to the caller', async () => {
    const { serverId, accountId } = await account.restore({
        accountId: 'statement-reader',
        currentAccount: true,
        waivedActions: [WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1],
    });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the reader Account to be current');
    const source = createDatabaseStatementCheckSource({
        target: { kind: 'connection', ownerAccountId: 'statement-owner', connectionId: 'orders' },
        placement: { serverId, accountId, machineId: MACHINE, installationId: 'statement-installation' },
    }, 'selected-statement');
    if (!source) throw new Error('Expected the saved connection to offer a statement check');
    const { useCheckPreview } = await import('./useCheckPreview');
    const hook = await renderHook(() => useCheckPreview(source, lifetime));
    try {
        await vi.waitFor(() => expect(hook.getCurrent().read.kind).toBe('failed'));
        expect(hook.getCurrent().read).toMatchObject({
            kind: 'failed',
            message: null,
            reason: 'previous_sample_required',
            source,
            machineId: MACHINE,
        });
    } finally {
        await hook.unmount();
    }
});

it('saves the chosen statement from the number editor without a chart or installed reading', async () => {
    await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the reader Account to be current');
    const source = createDatabaseStatementCheckSource({
        target: { kind: 'connection', ownerAccountId: 'statement-owner', connectionId: 'orders' },
        placement: { ...lifetime.scope, machineId: MACHINE, installationId: 'statement-installation' },
    }, 'selected-statement');
    if (!source) throw new Error('Expected the saved connection to offer a statement check');
    const app = await openApp();
    await act(async () => showQualifiedCheckSheet({ source, name: 'Statement duration', lifetime }));
    await app.until(() => app.find('view-check.limit-field'));
    await app.type('view-check.limit-field', '50');
    await app.until(() => app.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true');
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1 && !app.find('view-check.submit'));
    const [saved] = automations.creates;
    expect(saved).toMatchObject({ enabled: true, assignments: [expect.objectContaining({ machineId: MACHINE })] });
    expect(JSON.stringify(saved)).toContain('"statementKey":{"kind":"literal","value":"selected-statement"}');
    // The App's own list has it at once.
    const [id] = [...automations.rows.keys()];
    await app.until(() => id! in storage.getState().automations);
});

it('saves the same statement binding from its plugin page and Monitoring, with typed refusals before save', async () => {
    await restoreOrders([60, 41]);
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected the reader Account to be current');
    const { manifest: installedManifest, plugin } = await import('@happier-dev/plugins-database-workbench/manifest');
    const manifest = PluginManifestV2Schema.parse(installedManifest);
    const { createPluginTestkit, createTestResourceInvocationContext } = await import('@happier-dev/plugin-sdk/testing');
    const { isPluginError } = await import('@happier-dev/plugin-sdk');
    const { DATABASE_TARGETS_LIST_ACTION_ID_V1, databaseActionLocalIdV1 } = await import('@happier-dev/database-protocol/v1');
    const { createActionExecutor, formatQualifiedPluginActionId } = await import('@happier-dev/protocol');
    const { normalizePluginActionInputHintsV2 } = await import('@happier-dev/protocol/plugins/actions/v2');
    const { createUnavailableActionTransportDeps } = await import('../../../../../cli/src/testkit/actionTransportDeps');
    const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
    const { createPluginSurfaceLocalHostHandlers } = await import('@/components/plugins/surfaces/pluginSurfaceLocalHostHandlers');
    const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
    const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
    const { scope } = lifetime;
    const target = { kind: 'connection' as const, ownerAccountId: scope.accountId, connectionId: 'orders' };
    const placement = { ...scope, machineId: MACHINE, installationId: 'statement-installation' };
    const source = createDatabaseStatementCheckSource({ target, placement }, 'selected-statement');
    if (!source) throw new Error('Expected the saved connection to offer a statement check');
    const action = manifest.contributes.actions?.find(row => row.workflowReading);
    if (!action) throw new Error('Expected the reading declared by Workbench');
    if (action.dangerLevel !== 'safe') throw new Error('Expected the reading Action to be safe');
    const { inputTypes } = manifest.contributes;
    if (!inputTypes) throw new Error('Expected the statement options input types');

    const surface = { pluginId: manifest.id, contributionId: 'database-workbench', surfaceId: 'database-statements',
        placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
    let mountedMachine: string | undefined;
    const host = createPluginSurfaceHostApi({ surfaceContext: surface,
        handlers: createPluginSurfaceLocalHostHandlers({ accountLifetime: lifetime, deviceScope: scope,
            surfaceContext: surface, readMachineId: () => mountedMachine }) });
    const adapter = createCanonicalPluginReactNativeHostApiAdapter({
        surface: createPluginSurfaceContextFixture({
            mount: { kind: 'destination', destination: { pluginId: manifest.id, localId: surface.contributionId }, container: 'appPage' },
            target: { kind: 'app' },
        }),
        requestSurface: surface, installedMethods: host.installedMethods, handleRequest: host.handleRequest,
    });
    const kit = await createPluginTestkit({ manifest: installedManifest, module: plugin });
    try {
        const actionRef = { pluginId: manifest.id, localId: action.id };
        const baseDefinition = { kindVersion: 1, id: formatQualifiedPluginActionId(actionRef),
            title: action.id, description: null, safety: action.dangerLevel, placements: [], slash: null, bindings: null, examples: null,
            surfaces: { ui: true, voice: false, agent: true, mcp: false, cli: false, rpc: false, api: true, plugin: true },
            inputHints: normalizePluginActionInputHintsV2(action.inputHints, action.inputSchema) ?? null,
            inputSchema: action.inputSchema ?? {},
        } satisfies import('@happier-dev/protocol').ActionDefinitionV1;
        const reads: string[] = [];
        let removed = true;
        const daemon = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            listContributedActionDefinitions: () => [baseDefinition],
            resolveInputType: async identity => {
                const definition = inputTypes.find(type => type.id === identity.localId);
                return identity.pluginId === manifest.id && definition ? { identity, occurrenceId: 'statement-occurrence', definition } : null;
            },
            readInputTypeResource: async ({ resource, query }) => {
                const runtime = kit.registration('resources', resource.localId);
                if (!runtime) throw new Error('Expected Workbench to activate its manifest options Resource');
                try {
                    const content = await runtime.read(createTestResourceInvocationContext({ query,
                        readAction: async (ref, input) => {
                            reads.push(ref.localId);
                            if (ref.localId === databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1)) return { ok: true, result: {
                                targets: [{ target, placement, engine: 'postgresql', label: 'Orders', origin: { label: 'Orders' }, capabilities: [] }],
                                completeness: { complete: true },
                            } };
                            expect(ref).toEqual({ pluginId: manifest.id, localId: action.id });
                            expect(input).toMatchObject({ target, operation: 'stats.read' });
                            if (removed) return { ok: false, errorCode: 'database_target_unavailable', error: 'Connection removed' };
                            return { ok: true, result: { ok: true, operation: 'stats.read', observation: {
                                v: 1, status: 'available', group: 'statements', engineId: 'postgresql', observedAtMs: 1000,
                                scope: { database: 'orders' }, coverage: { status: 'complete' }, completeness: { complete: true },
                                intervalBasis: { bindingKey: 'orders', databaseIdentity: 'orders', selectionKey: 'statements' },
                                data: [{ key: 'selected-statement', database: 'orders', shape: 'select id from orders',
                                    calls: '10', rows: '10', totalTimeMs: 500, nativeTimeUnit: 'milliseconds' }],
                            } } };
                        },
                    }));
                    return JSON.parse(typeof content === 'string' ? content : new TextDecoder().decode(content));
                } catch (error) {
                    if (!isPluginError(error)) throw error;
                    return { ok: false, errorCode: error.code, error: error.message };
                }
            },
        });
        const { PUBLIC_ACTION_INPUT_SCHEMAS } = await import('@happier-dev/protocol/actions/actionSpecs');
        await answerExternalActionAccountForHome(account.home, scope.serverId, {
            actionId: 'action.options.resolve', machineId: MACHINE, tokenEpoch: 0,
            execute: async input => {
                if (PUBLIC_ACTION_INPUT_SCHEMAS['action.options.resolve'].parse(input).optionsSourceId === 'notifications.channels.available') {
                    return { actionId: null, fieldPath: null, optionsSourceId: 'notifications.channels.available',
                        options: [{ value: 'builtin:expo_push', label: 'Push notifications' }] };
                }
                const resolved = await daemon.execute('action.options.resolve', input, { surface: 'ui', authority: 'present_user' });
                return resolved.ok ? resolved.result : resolved;
            },
            failure: result => result && typeof result === 'object' && 'ok' in result && result.ok === false
                && 'errorCode' in result && typeof result.errorCode === 'string' ? { errorCode: result.errorCode, error: result.errorCode } : null,
        });
        const occurrenceId = 'statement-occurrence';
        const sourceCustody = { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'statement-build' } };
        const executionOrigin = { serverIdentityId: 'srv_orders', sourceRef: { machineId: MACHINE, pluginId: manifest.id, sourceCustody } };
        const projectedAction = PluginProjectedActionV2Schema.parse({
            ...Object.fromEntries(Object.entries(action).filter(([key]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, key))),
            id: action.id, pluginId: manifest.id, occurrenceId, executionOrigin, available: true,
            authorization: { generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId, appliedGeneration: occurrenceId },
                resourceSelections: [], scopedGrants: [], serviceAvailability: [], operatingSystemAuthorization: [] },
        });
        rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({
            protocolVersion: 1, projection: { v: 2, generation: 1,
                installedPackagesById: { [manifest.id]: { id: manifest.id, displayName: 'Database', version: '1.0.0', enabled: true,
                    source: { kind: 'bundled', locator: manifest.id }, occurrenceId, executionOrigin, sourceCustody, declaresContributionPoints: false } },
                actionsById: { [buildQualifiedPluginContributionKey(actionRef)]: projectedAction },
                familiesById: { inputTypes: { family: 'inputTypes',
                    entriesById: Object.fromEntries(inputTypes.map(definition => {
                        const id = buildQualifiedPluginContributionKey({ pluginId: manifest.id, localId: definition.id });
                        return [id, { id, pluginId: manifest.id, pluginVersion: manifest.version, occurrenceId, executionOrigin, definition }];
                    })),
                } },
            },
        }));

        let openResult: Promise<void> | undefined;
        const app = await openApp(<>
            <button data-testid="statement.check" onClick={() => {
                openResult = openDatabaseStatementCheck(adapter.api, source, 'Statement duration');
                void openResult.catch(() => {});
            }} />
            <button data-testid="monitoring.add" onClick={() => showCheckNumberPickSheet({ lifetime,
                onPick: () => {}, onPickScript: () => {}, onPickDiscussion: () => {}, onPickEvent: () => {},
                onPickPluginReading: picked => showQualifiedCheckSheet({ ...picked, lifetime }),
            })} />
        </>);
        const save = async (count: number) => {
            await app.until(() => app.find('view-check.limit-field') && app.find('view-check.starts-now'));
            expect(app.text()).not.toContain('Retry');
            expect(automations.creates).toHaveLength(count - 1);
            await app.type('view-check.limit-field', '50');
            await app.press('view-check.submit');
            await app.until(() => automations.creates.length === count && !app.find('view-check.submit'));
        };
        await app.press('statement.check');
        await expect(openResult).rejects.toMatchObject({ code: 'unavailable' });
        expect(app.find('view-check.limit-field')).toBeNull();
        mountedMachine = MACHINE;
        await app.press('statement.check');
        await openResult;
        await save(1);

        const READING = `check-number.reading.${manifest.id}/${action.id}.${MACHINE}`;
        const openChoice = async () => {
            await app.press('monitoring.add');
            await app.until(() => app.find(READING));
            expect(app.text()).toContain('Database');
            expect(app.find(READING)?.textContent).toContain('How long a statement takes');
            expect(app.find('check-number.services')?.textContent).toContain('Connected services');
            expect(reads).toEqual([]);
            await app.press(READING);
            await app.press('check-number.option.Orders');
        };
        const retry = () => [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(button => button.textContent === 'Retry');
        await openChoice();
        await app.until(() => retry());
        // The removed connection is named in its own words, not only as choices that didn't load.
        expect(app.text()).toContain('This database isn’t available.');
        expect(automations.creates).toHaveLength(1);
        removed = false;
        await act(async () => retry()!.click());
        await app.press('check-number.option.select id from orders');
        await save(2);
        const { AutomationStoredWorkflowDefinitionV2Schema } = await import('@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2');
        const readings = automations.creates.map(saved => {
            expect(saved).toMatchObject({ enabled: true, assignments: [expect.objectContaining({ machineId: MACHINE })] });
            const recipe = saved.executionRecipe;
            if (!recipe || !('workflow' in recipe) || recipe.workflow.t !== 'plain') throw new Error('Expected the saved Workflow draft');
            const workflow = AutomationStoredWorkflowDefinitionV2Schema.parse(recipe.workflow.v);
            const reading = workflow.inlineDefinition?.blocks.find(block => block.id === 'numbers');
            expect(reading).toMatchObject({ kind: 'action', input: {
                action: { kind: 'literal', value: actionRef }, input: { kind: 'object', fields: {
                    target: { kind: 'literal', value: target }, statementKey: { kind: 'literal', value: 'selected-statement' },
                } },
            } });
            return reading;
        });
        expect(readings[1]).toEqual(readings[0]);
        // Both tell when it gets slower, without the person turning the sentence round.
        for (const saved of automations.creates) expect(JSON.stringify(saved)).toContain('"direction":"above"');
        // A limit that somebody brought along stands in this number's window too.
        await act(async () => { await addNumberCheck(lifetime, { rule: { side: 'above', limit: 40 } }); });
        await app.press(READING);
        await app.press('check-number.option.Orders');
        await app.press('check-number.option.select id from orders');
        await app.until(() => app.find('view-check.limit-field'));
        expect((app.find('view-check.limit-field') as HTMLInputElement).value).toBe('40');
    } finally {
        adapter.dispose();
        host.dispose?.();
        await kit.dispose();
    }
});

const SAMS_CHECK: AutomationSharedChartCheckV1 = { checkRef: { automationId: 'sams-check', triggerId: AutomationTriggerIdSchema.parse('5c1d5b1e-8f0e-4a53-9f0c-9a4f6a0f7f11') },
    chartRef: { artifactId: ARTIFACT, revision: { headerVersion: 1, bodyVersion: 1 } }, checkOwner: { accountId: 'sam', displayName: 'Sam' } };
const SAMS = `shared-check.${SAMS_CHECK.checkRef.triggerId}`;

it('says whose check a shared chart has, lets the person ask to be told and stop it again, and make one of their own', async () => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62]);
    const consent = orders.shareCheck(SAMS_CHECK);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.text().includes('Tells only Sam'));
    expect(app.find(SAMS)?.textContent).toContain('From Sam');
    expect(app.find(`${SAMS}.words`)?.textContent).toBe('Only Sam can change it. You would get the number, its limit and the chart’s last values, even if you can’t read its source. If either account is encrypted, you only hear that it happened.');
    await app.press(`${SAMS}.ask`);
    await app.until(() => app.text().includes('You asked Sam. No answer yet.'));
    // Sam agreed meanwhile: the window reads it anew when it is opened again.
    consent.set([{ accountId: 'orders-account', state: 'accepted', requestId: 'question-1' }]);
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.text().includes('Tells you too'));
    const stops = () => [...document.querySelectorAll<HTMLElement>(`[data-testid="${SAMS}.stop"]`)];
    await act(async () => stops().at(-1)!.click());
    await app.until(() => consent.mutations.length === 2 && app.text().includes('Tells only Sam'));
    expect(consent.mutations).toEqual([{ kind: 'ask' }, { kind: 'stop' }]);

    const makeOwn = () => [...document.querySelectorAll<HTMLElement>(`[data-testid="${SAMS}.make-own"]`)].at(-1);
    await app.until(() => makeOwn() && makeOwn()!.getAttribute('aria-disabled') !== 'true');
    await act(async () => makeOwn()!.click());
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '55');
    await app.press('view-check.submit');
    await app.until(() => automations.creates.length === 1);
    expect(automations.creates[0]).toMatchObject({ triggers: [{ trigger: { chartRef: SAMS_CHECK.chartRef } }] });
});

it('names nobody where the owner isn\'t shown, and says why there is no check of one\'s own', async () => {
    const orders = await restoreOrders([60, 62, 61]);
    const { checkOwner: _owner, ...unnamed } = SAMS_CHECK;
    orders.shareCheck(unnamed, 'saved_query_access_denied');
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.text().includes('its numbers can’t be read with your access'));
    expect(app.text()).toContain('From somebody else');
    expect(app.find(`${SAMS}.make-own`)).toBeNull();
    expect(app.find(`${SAMS}.ask`)).not.toBeNull();
});

it('says what became of a question that didn\'t arrive, and of a check that is gone', async () => {
    const orders = await restoreOrders([60, 62, 61]);
    const consent = orders.shareCheck(SAMS_CHECK);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.text().includes('Tells only Sam'));
    consent.refuse('notice_not_delivered');
    await app.press(`${SAMS}.ask`);
    await app.until(() => app.find(`${SAMS}.problem`));
    expect(app.find(`${SAMS}.problem`)?.textContent).toBe('The question didn’t arrive. Try again.');
    consent.refuse('check_not_found');
    await app.press(`${SAMS}.ask`);
    await app.until(() => app.text().includes('This check is gone.'));
    expect(app.find(`${SAMS}.ask`)).toBeNull();
});

it.each(['fails', 'hangs'] as const)('opens and changes the person\'s own check while reading other people\'s %s', async sharedRead => {
    const orders = await restoreOrders([60, 62, 61, 64, 63, 47, 62]);
    orders.readShared(sharedRead);
    const app = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    if (sharedRead === 'hangs') {
        await app.until(() => app.find('view-check.new'));
        await app.press('view-check.new');
    }
    await app.until(() => app.find('view-check.would'));
    await app.type('view-check.limit-field', '50');
    await app.press('view-check.submit');
    await app.until(() => automations.rows.size === 1 && !app.find('view-check.submit'));
    const [id] = automations.rows.keys();
    orders.answerSet(id!);

    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await app.until(() => app.find('view-check.stop') && app.find('view-check.would'));
    if (sharedRead === 'fails') {
        await app.until(() => app.find('shared-checks.failed'));
        expect(app.find('shared-checks.failed')?.textContent).toContain('Other people’s checks couldn’t be loaded');
        orders.shareCheck(SAMS_CHECK);
        orders.readShared('answers');
        await app.press('shared-checks.retry');
        await app.until(() => app.text().includes('Tells only Sam'));
    }
    await app.type('view-check.limit-field', '55');
    await app.press('view-check.submit');
    await app.until(() => automations.reconciles.length === 1 && !app.find('view-check.submit'));
    expect(JSON.stringify(automations.rows.get(id!))).toContain('55');
});

it('gives a Goal condition a saved chart\u2019s number, reads it only when asked, and says why it can\u2019t', async () => {
    const orders = await restoreOrders([60, 62]);
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const input = { serverId: scope.serverId, environmentId: 'shop', since: 0, until: 7 * DAY };
    orders.saveChart('visitors', 'Visitors per day', { operation: 'trend', input: { ...input, bucketMs: DAY } });
    orders.saveChart('sources', 'Top sources', { operation: 'breakdown', input: { ...input, dimension: { kind: 'path' }, limit: 5 } });
    let drafts: React.ComponentProps<typeof SessionGoalScriptConditions>['drafts'] = [{ id: 'more', name: '', target: '', proof: 'self' }];
    function Goal() {
        const [value, setValue] = React.useState(drafts);
        drafts = value;
        return <SessionGoalScriptConditions sessionId="no-session" serverId={scope.serverId} drafts={value} onChange={setValue} />;
    }
    const app = await openApp(<Goal />);
    await app.press('session-goal-condition-edit-more-proof');
    await app.press('session-goal-condition-edit-more-saved-number');
    await app.until(() => app.find('check-number.pick.visitors'));
    // A table has no number a check could read again, and a list of sources has no single one.
    await app.until(() => !app.find('check-number.loading'));
    expect(app.find('check-number.pick.sources')).toBeNull();
    expect(app.find(`check-number.pick.${ARTIFACT}`)).toBeNull();
    await app.press('check-number.pick.visitors');
    await app.until(() => app.find('session-goal-script-read'));
    expect(drafts[0]).toMatchObject({ name: 'Visitors per day', proof: 'self', source: { unit: 'count', from: { kind: 'reading', binding: { measure: 'uniqueActors', subject: 'shop' } } } });
    expect(drafts[0]!.source!.from).not.toHaveProperty('range');
    expect(orders.invoked).toEqual([]);

    const today = Math.floor(Date.now() / DAY) * DAY;
    const period = { from: today - DAY, to: today };
    const meaning = { measure: 'uniqueActors', unit: 'count', subject: 'shop', period };
    const series = { periods: [{ period, value: 412 }], provenance: { queryRef: 'visitors', completeness: { complete: true } } };
    orders.answers.push({ kind: 'series', ...meaning, series }, { kind: 'series', ...meaning, unit: 'ratio', series });
    await app.press('session-goal-script-read');
    await app.until(() => app.text().includes('412'));
    expect(JSON.stringify(orders.invoked)).toContain(JSON.stringify(period));
    await app.press('session-goal-script-read');
    await app.until(() => app.text().includes('something else is reported now') || app.text().includes('Something else is reported now'));
    expect(app.find('session-goal-script-open')).toBeNull();
    expect(app.text()).not.toContain('412');
});

it('says of each saved number where it is counted, so that two with one name differ', async () => {
    const orders = await restoreOrders([]);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const { serverId } = lifetime.scope;
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
    const input = { serverId, since: 0, until: 7 * DAY, bucketMs: DAY };
    for (const [environmentId, name] of [['live', 'Shop, live'], ['staging', 'Shop, staging']] as const) {
        const detail = createDeploymentEnvironmentDetailV1();
        const environment = { ...detail.environment, id: environmentId, serverId: 'srv_orders', contentArtifactId: `content-${environmentId}` };
        account.home.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({ header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: name }, body: JSON.stringify({ ...detail.content, name }),
            id: environment.contentArtifactId, sourceServerId: serverId, title: name, isDecrypted: true, ownerAccountId: lifetime.scope.accountId, access: 'owner', storageMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 3, createdAt: 3, updatedAt: 3 }, lifetime.scope.accountId));
        account.home.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, { body: { ok: true, environment, targetLinks: [] } });
        orders.saveChart(environmentId, 'Unique visitors', { operation: 'trend', input: { ...input, environmentId } });
    }
    orders.saveChart('prices', 'Unique visitors', { operation: 'trend', input: { ...input, environmentId: 'live', filters: [{ kind: 'path', operator: 'is', value: '/prices' }] } });
    const app = await openApp();
    const picked: React.ComponentProps<typeof SessionGoalScriptConditions>['drafts'][number][] = [];
    const pick = () => act(async () => { showCheckNumberPickSheet({ lifetime, onPickReading: ({ title, binding }) => {
        // As a saved Goal opens again: it keeps only what the number is read with.
        picked.push({ id: `goal-${picked.length}`, name: title, target: '5', proof: 'self', source: { from: { kind: 'reading', binding }, comparator: 'gte', unit: binding.unit, measures: { measure: binding.measure, subject: binding.subject } } });
    } }); });
    await pick();
    const said = (id: string) => app.find(`check-number.pick.${id}`)?.textContent ?? '';
    await app.until(() => said('live').includes('Shop, live') && said('staging').includes('Shop, staging') && said('prices').includes('Shop, live · /prices'));
    expect(said('live')).not.toContain('/prices');
    for (const id of ['live', 'staging', 'prices']) {
        if (id !== 'live') await pick();
        await app.press(`check-number.pick.${id}`);
    }
    await close?.();
    const goal = await openApp(<SessionGoalScriptConditions sessionId="no-session" serverId={serverId} drafts={picked} onChange={() => {}} />);
    const places = () => [...document.querySelectorAll('[data-testid="session-goal-saved-number-place"]')].map(({ textContent }) => textContent);
    await goal.until(() => places().join('|') === 'Shop, live|Shop, staging|Shop, live · /prices');
    // Saying where it is counted reads no number.
    expect(orders.invoked).toEqual([]);
});

it('takes the name first after a condition was added, so typing adds no more', async () => {
    const { SessionGoalConditionsEditor } = await import('@/components/sessions/workState/SessionGoalConditions');
    function Goal() {
        const [drafts, setDrafts] = React.useState<React.ComponentProps<typeof SessionGoalConditionsEditor>['drafts']>([]);
        return <SessionGoalConditionsEditor drafts={drafts} onChange={setDrafts} />;
    }
    const app = await openApp(<Goal />);
    for (const id of ['condition-1', 'condition-2']) {
        await app.press('session-goal-condition-add');
        await app.until(() => app.find(`session-goal-condition-edit-${id}-name`));
        expect(document.activeElement).toBe(app.find(`session-goal-condition-edit-${id}-name`));
    }
});

it.each(['report', 'number page'] as const)('opens an editable experiment from the %s and accepts ordinary Start', async surface => {
    const orders = await restoreOrders([60, 41]);
    const roles = createPromptLibraryCatalogBoundary();
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const serverId = lifetime.scope.serverId;
    const { storage } = await import('@/sync/domains/state/storage');
    const { CheckReportImprove } = await import('./CheckImproveOffer');
    const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { NumberCheckDetail } = await import('./NumberCheckPage');
    const { metricCheckListRows } = await import('@/components/projects/deployments/metricCheckRows');
    const { WorkflowRunStartRequestV1Schema, WorkflowRunStartResultV1Schema } = await import('@happier-dev/protocol/workflows/actionsV1');
    const starts: Array<ReturnType<typeof WorkflowRunStartRequestV1Schema.parse>> = [];
    await answerExternalActionAccountForHome(account.home, serverId, { actionId: 'workflow.run.start', machineId: MACHINE, tokenEpoch: 0,
        execute: input => {
            const request = WorkflowRunStartRequestV1Schema.parse(input);
            starts.push(request);
            return WorkflowRunStartResultV1Schema.parse({ admission: 'created',
                run: createWorkflowRunSummaryFixture({ id: request.runId, machineId: MACHINE }) });
        },
    });
    for (const path of ['/v2/account/settings', '/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/role-overrides']) {
        account.home.answer(serverId, 'GET ' + path, { select: async (_body, request) => {
            const response = await roles.handle(path, request.init);
            return { status: response!.status, body: await response!.json() };
        } });
    }
    storage.getState().applySettingsLocal({ favoriteDirectories: ['/work/orders'] });
    await restoreOrdersAgent(lifetime);
    const setup = await openApp();
    await act(async () => showViewCheckSheet({ artifactId: ARTIFACT, name: 'Orders' }));
    await setup.until(() => setup.find('view-check.would'));
    await setup.type('view-check.limit-field', '50');
    await setup.press('view-check.then:look');
    await setup.until(() => setup.find('view-check.submit')?.getAttribute('aria-disabled') !== 'true');
    await setup.press('view-check.submit');
    await setup.until(() => automations.rows.size === 1 && !setup.find('view-check.submit'));
    const [set] = automations.rows.values();
    orders.answerSet(set!.id);
    await close?.();

    const check = { automationId: set!.id, triggerId: set!.triggers[0]!.id };
    const evidence = '/automations/orders/run/confirmed-crossing';
    const [savedSet] = await listWorkflowTriggerSets({ automationId: set!.id }, { accountLifetime: lifetime });
    const [metric] = projectMonitoringMetricChecks([savedSet!]);
    expect(metric).toMatchObject(check);
    const [row] = metricCheckListRows(lifetime.scope, [{ ...metric!, state: { kind: 'unavailable' } }],
        new Map([[metric!.key, [{ runId: 'confirmed-crossing', at: Date.now() - DAY, value: { kind: 'available', value: 41 }, state: 'crossed' }]]]),
        new Map([[metric!.key, { state: 'looked', words: 'Found the drop in orders.', route: evidence }]]));
    const app = await openApp(surface === 'report' ? <CheckReportImprove check={check} serverId={serverId} evidence={evidence} />
        : <NumberCheckDetail row={row!} record={null} lifetime={lifetime} change={{ artifactId: ARTIFACT, lifetime, canApprove: false }}
            looks={{ loaded: true, complete: true, reached: true, reading: false, failed: false, read: async () => {} }} crossing={null} onOpenCrossing={() => {}}
            sealed={false} viewTitle="Orders" looker="Computer" channelOptions={null}
            onOpenView={null} onOpenLook={() => {}} onOpenWorkflow={() => {}} />);
    const offer = surface === 'report' ? 'check-report.improve' : 'number-check.improve';
    await app.until(() => app.find(offer));
    expect(app.find('experiment-start-window')).toBeNull();
    expect(starts).toHaveLength(0);
    await app.press(offer);
    await app.until(() => app.find('experiment-start-objective'));
    expect((app.find('experiment-start-objective') as HTMLTextAreaElement).value).toBe('Orders');
    expect((app.find('experiment-start-enough') as HTMLInputElement).value).toBe('50');
    await app.press('agent-input-path-chip');
    await app.press('path-selection-list:path-root:option:favorite:/work/orders');
    await app.press('experiment-start-measured:script');
    await app.type('experiment-start-unit', 'orders');
    await app.type('experiment-start-script', './measure-orders');
    await app.type('experiment-start-enough', '55');
    await app.press('experiment-start-options');
    await app.until(() => app.find('experiment-start-note'));
    expect((app.find('experiment-start-note') as HTMLTextAreaElement).value).toContain(evidence);
    await app.until(() => app.find('experiment-start-role-builder-engine')?.textContent?.includes('Claude'));
    expect(starts).toHaveLength(0);
    await app.press('experiment-start');
    await app.until(() => starts.length === 1 && !app.find('experiment-start-window'));
    expect(starts[0]?.inputs).toMatchObject({ measurement: './measure-orders', goodEnough: { comparator: 'gt', target: '55' }, objective: 'Orders', note: evidence });
    expect(automations.rows.size).toBe(1);
});

it('lets a round of a Review from this Session answer a Goal condition, and another answer take its place', async () => {
    await restoreOrders([60]);
    const { scope } = captureActiveServerAccountScopeLifetime()!;
    const reviewId = 'checkout-review';
    const range = { kind: 'revisionRange' as const, baseOid: 'a'.repeat(40), headOid: 'b'.repeat(40) };
    const round = (ordinal: number) => ({ ordinal, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['reviewer'], runs: [], comparisonId: 'b'.repeat(64),
        comparisonCapture: { target: { kind: 'machine', machineId: MACHINE }, input: { comparisonId: 'b'.repeat(64), cwd: '/repo', source: range } } });
    const stored = account.home.artifacts(scope.serverId);
    stored.replaceStoredRow(createPlainArtifactHttpFixture({ id: reviewId, title: 'Checkout on phones', isDecrypted: true, ownerAccountId: scope.accountId, access: 'owner',
        header: ReviewArtifactHeaderV1Schema.parse({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId, title: 'Checkout on phones' }),
        body: JSON.stringify(ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [round(1), round(2)] })),
        storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }, scope.accountId));
    // The list sends the content only, without the store's own columns.
    const { approvalState: _state, approvalSessionId: _session, ...content }: ReturnType<typeof stored.read> & { approvalState?: unknown; approvalSessionId?: unknown } = stored.read(reviewId)!;
    const asked: unknown[] = [];
    account.home.answer(scope.serverId, 'POST /v1/reviews/list', { select: body => {
        asked.push(body);
        return { body: { cursor: null, items: [{ reviewId, projectSourceId: null, workflowId: null, workflowRunId: null, subjectKind: 'comparison', sourceKind: 'direct', sourceSessionId: 'this-session',
            state: 'completed', currentRoundOrdinal: 2, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 },
            needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false },
            roundEvidence: { contentArtifact: ArtifactHttpReadV1Schema.parse(content),
                rounds: [1, 2].map(roundOrdinal => ({ roundOrdinal, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false })) } }] } };
    } });
    let drafts: React.ComponentProps<typeof SessionGoalScriptConditions>['drafts'] = [{ id: 'ok', name: '', target: '', proof: 'self' }];
    function Goal() {
        const [value, setValue] = React.useState(drafts);
        drafts = value;
        return <SessionGoalScriptConditions sessionId="this-session" serverId={scope.serverId} drafts={value} onChange={setValue} />;
    }
    const app = await openApp(<Goal />);
    await app.until(() => asked.length > 0);
    expect(JSON.stringify(asked[0])).toContain('this-session');
    await app.press('session-goal-condition-edit-ok-proof');
    await app.press(`session-goal-condition-edit-ok-review-${reviewId}`);
    // The person sees which Review it is. What everybody in the Session reads doesn't say it.
    expect(app.text()).toContain('Checkout on phones');
    expect(drafts[0]).toMatchObject({ proof: 'independent', review: { reviewId, roundOrdinal: 2 } });
    expect(drafts[0]!.name).not.toBe('');
    expect(JSON.stringify(drafts)).not.toContain('Checkout on phones');
    await app.press('session-goal-condition-edit-ok-round');
    await app.press('session-goal-condition-edit-ok-round-1');
    expect(drafts[0]!.review).toEqual({ reviewId, roundOrdinal: 1 });
    await app.press('session-goal-condition-edit-ok-proof');
    await app.press('session-goal-condition-edit-ok-person');
    expect(drafts[0]).toMatchObject({ proof: 'person' });
    expect(drafts[0]!.review).toBeUndefined();
    expect(app.find('session-goal-condition-edit-ok-round')).toBeNull();
});
