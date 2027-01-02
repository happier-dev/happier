import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { db } from '../../../../../server/sources/storage/db';
import { inTx } from '../../../../../server/sources/storage/inTx';
import { createLightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '../../../../../server/sources/testkit/machineAccessGrant.testkit';
import { startSocket } from '../../../../../server/sources/app/api/socket';
import { getOrCreateServerIdentityId } from '../../../../../server/sources/app/serverIdentity/serverIdentity';
import { buildCurrentCliClientCompatibilitySocketAuth } from '../../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '../../../../../cli/src/testkit/actionTransportDeps';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { auth } from '../../../../../server/sources/app/auth/auth';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerExternalActionRoutes } from '../../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { registerMachineAdmissionRoutes } from '../../../../../server/sources/app/api/routes/machines/registerMachineAdmissionRoutes';
import { installAxiosFastifyAdapter } from '../../../../../cli/src/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '../../../../../cli/src/testkit/backends/requesterCurrentnessSocketHarness';
import { readOrCreateInstallationIdentity } from '../../../../../cli/src/daemon/identity/store';
import { createTempDir, removeTempDir } from '../../../../../cli/src/testkit/fs/tempDir';
import { ApiMachineClient } from '../../../../../cli/src/api/apiMachine';
import { createApiSessionSocketStub } from '../../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { createDaemonSessionAccountActionExecutor } from '../../../../../cli/src/daemon/agentRuntime/createDaemonSessionAccountActionExecutor';
import { createDaemonSessionAccountActionAuthorizationPreparer } from '../../../../../cli/src/daemon/startup/createDaemonSessionAccountActionAuthorizationPreparer';
import {
    createRequesterSessionCredentialCustody,
    resolveRequesterSessionBootstrapFromCustody,
} from '../../../../../cli/src/daemon/sessionEncryption/requesterSessionCredentials';
import { projectAgentRuntimeDaemonServiceTurnWitnessV1 } from '../../../../../cli/src/agent/runtime/session/process/agentRuntimeDaemonServiceTurnWitness';
import * as React from 'react';
import { Dimensions } from 'react-native';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { aggregateUsageContributionCosts } from '@happier-dev/protocol/usage/usageAggregation';
import { projectUsageContributionTotals } from '@happier-dev/protocol/usage/usageActivityProjectionFacts';
import { getStorage } from '@/sync/domains/state/storage';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getUsageQueryBatchKey, getUsageQueryKey, normalizeUsageQuery, normalizeUsageQueryBatchInput } from '@happier-dev/protocol/inputs/usageQuery';
import { ProviderAccountUsagePageProjectionWriteV1Schema, QualifiedProviderAccountUsageHistoryRequestV4Schema } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH, QualifiedConnectedServiceUsageSourceResolveV4Schema, type QualifiedConnectedServiceUsageSourceV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { formatBrokerQuotaFreshnessHeader } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { buildWidgetSurfaceArtifactHeaderV1, buildWidgetSurfaceArtifactIdV1, WidgetAreaLayoutV1Schema,
    WIDGET_SURFACE_ARTIFACT_KIND_V1, type WidgetAreaLayoutV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { renderScreen, standardCleanup, flushHookEffects, findAllHostTestInstances, pressTestInstanceAsync } from '@/dev/testkit';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { allowRealServerSocketBoundary, configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createLayoutArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { serveProviderUsageCoverage } from '@/dev/testkit/harness/providerUsageCoverageHttpBoundary';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { planSyncActionsFromChanges, plannedChangesAffectUsageAccounting, plannedChangesAffectUsageQuery } from '@/sync/runtime/orchestration/changesPlanner';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { invalidateUsageQueryResources } from '@/sync/api/account/usageQueryResource';
import * as usageResources from '@/sync/api/account/usageQueryResource';
import * as homeChanges from '@/sync/runtime/orchestration/homeAccountChange';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { CurrentUiContextProvider, useOptionalCurrentUiContextReader, type CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { createCurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';
import { executeCurrentUiContextAction, registerCurrentUiContextActionPort } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { SelectionListFilterChip } from '@/components/ui/selectionList/SelectionListFilterChips';
import { Text } from '@/components/ui/text/Text';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { PluginInlineSurfaceHost } from '@/components/plugins/surfaces';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { widgetInstalledPackage, widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { WidgetAreaLayoutBar } from '@/components/widgets/area/WidgetAreaLayoutBar';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usageSourceTitle } from '@/sync/domains/usage/usageLabels';
import { SurfaceFreshnessLine, type SurfaceFreshnessAction } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { ItemRowActions, type ItemRowActionsProps } from '@/components/ui/lists/ItemRowActions';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { WidgetSurface } from '@/components/widgets/surface/WidgetSurface';
import type { UsageWidgetBodyInput } from './widgets/UsageWidgetBody';

import { UsagePeriodSummaryWidget } from './widgets/UsagePeriodSummaryWidget';
import { UsageCoachWidget } from './widgets/UsageCoachWidget';
import { UsageWidgetPage } from './UsageWidgetPage';
import { buildUsageRouteParams, resolveUsagePageInitialFilters, type UsageRouteWritableParams } from './usageRouteParams';
import { describeUsageWidgetSlotValue, type UsageWidgetPageScope } from './usageWidgetPageContext';
import { createUsageWidgetPresets, USAGE_SESSION_WIDGET_AREA, USAGE_SESSION_WIDGET_PRESET_ID, USAGE_WIDGET_PRESET_IDS } from './usageWidgetPresets';
import * as usageAnalytics from '@/sync/api/account/usageAnalytics';
import * as usageWidgetResource from './useUsageWidgetResource';
import { UsageCostFactsWidget } from './widgets/UsageCostFactsWidget';
import { UsageRhythmWidget } from './widgets/UsageRhythmWidget';
import { UsageFilterBar } from './UsageFilterBar';
import { UsageProjectLedgerWidget } from './widgets/UsageProjectLedgerWidget';
import { HappierDataMetric, HappierDataRows, HappierDataTable, UsageDayInAgents, UsageDaylight, UsagePeriodSummaryBody, UsageSkyOfDays, UsageWeekTide } from '@happier-dev/plugin-ui/presentation';
import * as pluginResource from '@happier-dev/plugin-ui/advanced';
import { usageQaAccountingFixture } from '@/dev/testkit/fixtures/usageQaAccountingFixture';
import { getUsagePeriodDefinition } from '@/sync/api/account/usagePeriods';
import { t } from '@/text';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { expectHomePageReadCosts } from '@/dev/testkit/harness/expectHomePageReadCosts';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createClientActionReverseDispatcher } from '../../../../../cli/src/session/actions/clientActionReverseDispatch';
import { createActionToolExecutorBridge } from '../../../../../cli/src/agent/tools/happierTools/createActionToolExecutorBridge';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui/currentUiContext';
import { USAGE_SESSION_EVIDENCE_PATH, UsageSessionEvidenceRequestSchema,
    type UsageSessionEvidenceResponse } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { createUsageSessionFactRecordsV1, projectSessionUsageWorkEvidence } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from '@happier-dev/protocol/connect/account-usage-primitives';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { ClientActionReverseRuntime } from '@/components/appShell/runtime/ClientActionReverseRuntime';
import { createMachineFixture, createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { ANSWERING_CLIENT_RPC_PREFIX_V1, SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { Socket } from 'socket.io-client';
import { currentUiContextCommandClientRpcMethod, currentUiContextReadClientRpcMethod, UiActionDispatchRequestV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';

/** The reasons the page header's Details opened, one entry per line. */
function openedHeaderReasons(screen: Pick<Awaited<ReturnType<typeof renderScreen>>, 'findAll'>): readonly string[] {
    return screen.findAll(node => typeof node.type === 'string' && /^usage-page\.header\..+\.reasons$/.test(node.props.testID ?? ''))
        .flatMap(node => node.findAllByType(Text).map(line => String(line.props.children)));
}

const currentRoute = vi.hoisted(() => ({ segments: ['(app)', 'settings', 'usage'], params: {} as Record<string, string>, reset: () => {} }));

const usageBodyPlatform = vi.hoisted(() => ({
    web: null as typeof import('./widgets/UsageWidgetBodyHost.web')['UsageWidgetBody'] | null,
}));
// Select the same host Metro selects on web, while keeping the page and binder real.
vi.mock('./widgets/UsageWidgetBodyHost', async importOriginal => {
    const native = await importOriginal<typeof import('./widgets/UsageWidgetBodyHost')>();
    return { UsageWidgetBody: (props: UsageWidgetBodyInput) =>
        React.createElement(usageBodyPlatform.web ?? native.UsageWidgetBody, props) };
});


vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const route = createExpoRouterMock({ pathname: '/settings/usage',
        segments: () => currentRoute.segments, params: () => currentRoute.params });
    currentRoute.reset = route.resetParams;
    return route.module;
});

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const fixtureTokens = {
    input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15,
} satisfies UsageAnalyticsQueryResponse['totals']['tokens'];
const totals: UsageAnalyticsQueryResponse['totals'] = { eventCount: 1,
    tokens: fixtureTokens,
    cost: { reportedUsd: 1, estimatedUsd: 0, currency: 'USD' } };
const accounting: UsageAnalyticsQueryResponse = { v: 1, totals, breakdowns: {
    machine: ['machine-a', 'machine-b', 'machine-c', ...Array.from({ length: 24 }, (_, index) => `machine-${index}`)].map(key => ({ key, ...totals })),
    source: ['native', 'runtime', 'legacy'].map(key => ({ key, ...totals })),
    // These journeys choose named Projects; R140 folds nameless anchors into one option.
    project: ['project-a', 'project-b', 'project-c', ...Array.from({ length: 24 }, (_, index) => `project-${index}`)]
        .map(key => ({ key, label: `Project ${key}`, ...totals })),
}, engineTimeline: [{ bucketStartMs: 1000, bucketEndMs: 2000,
    leaders: ['claude:remote', 'codex:local', 'pi'].map(key => ({ key, ...totals })) }] };
let home: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
let reader: CurrentUiContextReader | null = null;
let unregister: (() => void) | undefined;
let socketBoundary: ReturnType<typeof installDisconnectedServerSocketBoundary> | undefined;

// Existing filter journeys keep all cards in their measured viewport; viewport admission has its own journey below.
async function renderMeasuredPage(element: React.ReactElement, width = 1000) {
    const contentGeometry = { focus: () => undefined, measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, 0, width, 300) };
    const scrollGeometry = { getInnerViewRef: () => contentGeometry };
    const screen = await renderScreen(element, {
        createNodeMock: (node: Readonly<{ props: Record<string, unknown> }>) =>
            node.props.testID === 'usage-page' ? scrollGeometry : contentGeometry,
    });
    await act(async () => screen.findByTestId('usage-page')!.props.onLayout?.({
        nativeEvent: { layout: { x: 0, y: 0, width, height: 900 } },
    }));
    return screen;
}

function CurrentContextPort() {
    reader = useOptionalCurrentUiContextReader();
    React.useEffect(() => {
        if (!reader) return;
        const current = reader;
        unregister = registerCurrentUiContextActionPort((surface, hostAction) => createCurrentUiContextVoiceToolPort({
            reader: current, invocationSurface: surface, hostAction, readProjection: () => null, readNavigationBinding: () => null,
        }));
        return unregister;
    }, [reader]);
    return null;
}

// Route feedback is a genuine input boundary: both entry routes echo their owned
// filter/view params while an asynchronous mounted command is still settling.
function RoutedUsagePage({ sessionId, initialParams }: Readonly<{ sessionId?: string; initialParams?: Record<string, string | undefined> }>) {
    const [params, setParams] = React.useState<Record<string, string | undefined>>(initialParams ?? { layoutId: 'overview', period: '7days' });
    const initialFilters = React.useMemo(() => resolveUsagePageInitialFilters(params), [params]);
    const onLayoutChange = React.useCallback((layoutId: string) => setParams(current => ({ ...current, layoutId })), []);
    const onFiltersChange = React.useCallback((filters: Parameters<typeof buildUsageRouteParams>[0]) => {
        const { layoutId: _layoutId, ...owned } = buildUsageRouteParams(filters);
        setParams(current => ({ ...current, ...owned }));
    }, []);
    return <UsageWidgetPage sessionId={sessionId} initialFilters={initialFilters}
        onFiltersChange={onFiltersChange} onLayoutChange={onLayoutChange} />;
}


/** The page scope one filter shows: its chip's selection, which the bar reads from the mounted page context. */
/**
 * One connected plan with a settled, empty allowance read: the Plans cards that depend on a plan stay on the page
 * (with none connected the page leaves them out, 82 follow-up).
 */
function connectedPlanFixture(accountId = 'work', metered = false) {
    const nowMs = Date.now();
    const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId };
    const source = { bindingKind: 'account' as const, ref };
    const recordKey = { providerId: 'codex', accountSubjectId: ref.accountId, subjectKind: 'account', quotaScope: 'account' } as const;
    const record = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
        providerId: 'codex', accountSubject: { kind: 'providerSubject', id: ref.accountId }, observedAtMs: nowMs, fetchedAtMs: nowMs,
        staleAfterMs: 600_000, source: 'providerHttp', confidence: 'confirmed', state: metered ? 'loaded_data' : 'loaded_empty', meters: metered
            ? [{ meterId: 'weekly', label: 'Weekly', used: 40, limit: 100, utilizationPct: 40, unit: 'requests',
                status: 'ok', resetsAt: nowMs + 86_400_000, resetAtMs: nowMs + 86_400_000, windowDurationMs: 604_800_000 }]
            : [] });
    return {
        record, source,
        profile: { connectedAccountsV4: [{ ref, status: 'connected' as const, authenticationModeId: 'manual', revisionSemantics: 'revisioned' as const,
            credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] }] },
        route(path: string): Response | undefined {
            if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1)
                return Response.json({ status: 'deleted', revision: 1 });
            if (path === '/v4/connect/qualified/provider-account-usage/sources/resolve') return Response.json({ source,
                recordId: record.recordId, providerAccountId: ref.accountId, fetchedAt: nowMs, staleAfterMs: 600_000 });
            if (path === '/v4/connect/qualified/provider-account-usage/record')
                return Response.json({ content: { t: 'plain', v: record }, metadata: { fetchedAt: nowMs, staleAfterMs: 600_000, status: 'ok' }, sources: [source] });
            if (path === '/v4/connect/qualified/provider-account-usage/history') return Response.json({ entries: [], nextCursor: null });
            if (path === '/v4/connect/qualified/provider-account-usage/day-summaries') return Response.json({ summaries: [], missingDays: [] });
            return undefined;
        },
    };
}

function shownScope(filters: React.ComponentProps<typeof UsageFilterBar>['scopeFilters'], field: string): readonly string[] {
    return filters.find((filter) => filter.field === field)?.selected ?? [];
}

describe('mounted Usage page scope commands', () => {
    afterEach(async () => {
        currentRoute.segments = ['(app)', 'settings', 'usage'];
        currentRoute.params = {};
        vi.restoreAllMocks();
        standardCleanup(); unregister?.(); unregister = undefined; reader = null;
        retireActiveServerAccountScopeLifetime(); invalidateUsageQueryResources(); await home?.dispose(); home = undefined;
        socketBoundary?.dispose(); socketBoundary = undefined;
    });

    it('keeps Overview entries, projections and subscriptions bounded across twenty settled period and filter switches', async () => {
        const { Session: InspectorSession } = await import('node:inspector');
        const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
        const { SessionSystemRecordStoredUpsertRequestSchema } = await import('@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes');
        vi.spyOn(Date, 'now').mockReturnValue(1_791_749_300_000);
        const fixture = usageQaAccountingFixture();
        let observationRevision = 0;
        const fixtureSessionIds = [...new Set(fixture.contributions!.flatMap(row => row.sessionId ? [row.sessionId] : []))];
        const fixtureMachineIds = [...new Set(fixture.contributions!.flatMap(row => row.machineId ? [row.machineId] : []))];
        const machines = Array.from({ length: 62 }, (_, index) => createMachineFixture({
            id: fixtureMachineIds[index] ?? `retention-machine-${index}`, activeAt: Date.now(),
        }));
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-overview-retention.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v1/machines') return Response.json(machines.map(machine =>
                    createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })));
                if (request.method === 'PUT' && /^\/v2\/sessions\/[^/]+\/system-records$/.test(request.path)) {
                    const { address, content } = SessionSystemRecordStoredUpsertRequestSchema.parse(request.body);
                    return Response.json({ record: { address, content, id: 'sysrec_1', revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
                        createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() } });
                }
                if (request.path === '/v2/usage/query') return Response.json({ ...fixture,
                    // A corrected observation timestamp changes the facts without
                    // changing the captured cohort's dimensions, totals or buckets.
                    contributions: fixture.contributions!.map((row, index) => index === 0
                        ? { ...row, observedAtMs: row.observedAtMs + observationRevision } : row),
                });
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const input = UsageSessionEvidenceRequestSchema.parse(request.body);
                    const requests = input.requests.map(demand => ({ query: demand.query,
                        sessionIds: demand.sessionIds ?? fixtureSessionIds }));
                    return Response.json({ requests, results: [...new Set(requests.flatMap(demand => demand.sessionIds))].map(id => ({
                        sessionId: id,
                        detail: { status: 200, body: { session: createPlainSessionWithDisplayRecordFixture({ id, seq: 1 }) } },
                        turns: { status: 200, body: { v: 1, sessionId: id, updatedAt: Date.now(), turns: [] } },
                        messageEvidence: { acceptedInputs: [] }, messagesComplete: true,
                    })) });
                }
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const entries: WeakRef<usageResources.UsageQueryResourceEntry>[] = [];
        const projections: WeakRef<object>[] = [];
        const results: WeakRef<object>[] = [];
        const accountingGenerations: WeakRef<object>[] = [];
        const retiredOverviewAnswers: Array<{ replacedAt: number; accounting: WeakRef<object>; result: WeakRef<object> }> = [];
        let replacedResult: WeakRef<object> | undefined;
        const subscriptions: WeakRef<object>[] = [];
        const resourceKeys = new Set<string>();
        const seen = new WeakSet<object>();
        const observe = <T extends object>(values: WeakRef<T>[], value: T) => {
            if (!seen.has(value)) { seen.add(value); values.push(new WeakRef(value)); }
        };
        // Observation only: execute every real owner and retain only weak handles.
        // Clear spy histories before GC; they otherwise retain arguments/results themselves.
        const getStore = usageResources.getUsageQueryResourceStore;
        const resourceObservation = vi.spyOn(usageResources, 'getUsageQueryResourceStore').mockImplementation((...args) => {
            const store = getStore(...args);
            return { ...store, getEntry(...entryArgs) {
                const reference = entryArgs[0];
                const isUsageQuery = typeof reference !== 'string' && 'hostRead' in reference && reference.hostRead === 'usage.query';
                if (isUsageQuery)
                    resourceKeys.add(getUsageQueryBatchKey(reference.input));
                const entry = store.getEntry(...entryArgs);
                observe(entries, entry);
                return { ...entry, getSnapshot() {
                    const snapshot = entry.getSnapshot();
                    if (isUsageQuery && snapshot.value) {
                        observe(results, snapshot.value);
                        for (const slice of usageResources.decodeUsageQueryResource(snapshot.value).results)
                            if (slice.accounting) observe(accountingGenerations, slice.accounting);
                    }
                    return snapshot;
                }, async refresh(...refreshArgs) {
                    const previous = entry.getSnapshot().value;
                    const refreshed = await entry.refresh(...refreshArgs);
                    if (isUsageQuery && previous && refreshed.value !== previous) replacedResult = new WeakRef(previous);
                    return refreshed;
                } };
            } };
        });
        const buildView = usageAnalytics.buildUsageAnalyticsViewModel;
        const projectionObservation = vi.spyOn(usageAnalytics, 'buildUsageAnalyticsViewModel').mockImplementation((...args) => {
            const view = buildView(...args);
            observe(projections, view);
            return view;
        });
        const subscribe = homeChanges.subscribeHomeAccountChange;
        const subscriptionObservation = vi.spyOn(homeChanges, 'subscribeHomeAccountChange').mockImplementation((...args) => {
            observe(subscriptions, args[0]);
            return subscribe(...args);
        });
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedUsagePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const summary = () => screen.findAllByType(UsagePeriodSummaryWidget)[0]?.props.slice;
        const settle = async (period: string) => {
            try {
                await waitForHomeGovernance(() => {
                    expect(summary()?.requestedQuery.period.relative).toBe(period);
                    expect(summary()?.shownQuery?.period.relative).toBe(period);
                    expect(summary()?.requestedQuery.machines).toEqual(shownScope(screen.findByType(UsageFilterBar).props.scopeFilters, 'machines'));
                    expect(summary()?.shownQuery?.machines).toEqual(summary()?.requestedQuery.machines);
                    expect(summary()?.pending).toBe(false);
                    expect(summary()?.accounting).toBeDefined();
                });
            } catch (error) {
                console.info('USAGE-OVERVIEW-UNSETTLED', JSON.stringify({ wantedPeriod: period,
                    period: summary()?.requestedQuery.period.relative, machineFilters: summary()?.requestedQuery.machines.length,
                    pending: summary()?.pending, accounting: !!summary()?.accounting,
                    sources: summary()?.sources.map((state: { source: string; status: string }) => ({
                        sourceKind: state.source.split(':')[0], status: state.status })),
                    accountingReads: home!.httpRequests.filter(request => request.path === '/v2/usage/query').length,
                    evidenceReads: home!.httpRequests.filter(request => request.path === USAGE_SESSION_EVIDENCE_PATH).length }));
                throw error;
            }
            await flushHookEffects({ cycles: 20 });
            return getUsageQueryKey(summary()!.requestedQuery);
        };
        const inspector = new InspectorSession();
        inspector.connect();
        const counts: Array<{ switch: number; resourceKeys: number; entries: number; results: number; accounting: number;
            retiredResults: number; retiredAccounting: number; projections: number; subscriptions: number }> = [];
        const pendingResources = () => entries.filter(value => {
            const entry = value.deref();
            return entry !== undefined && entry.getSnapshot().pending !== 'idle';
        }).length;
        const forceCollection = async () => {
            // Neither the idle reads nor any spy history should root these objects.
            await new Promise<void>(resolve => setImmediate(resolve));
            resourceObservation.mockClear(); projectionObservation.mockClear(); subscriptionObservation.mockClear();
            await new Promise<void>((resolve, reject) => inspector.post('HeapProfiler.collectGarbage', error => error ? reject(error) : resolve()));
        };
        try {
            let requestId = await settle('7days');
            for (let index = 1; index <= 20; index++) {
                const period = index % 2 ? '30days' : '7days';
                await act(async () => { await screen.findByType(UsageFilterBar).props.onPeriodChange(period); });
                // The mounted chooser toggles an actual fixture Machine every second
                // visit, exercising four warmed period/scope combinations.
                if (index % 2 === 0) {
                    const filter = screen.findByType(UsageFilterBar).props.scopeFilters
                        .find((filter: { field: string }) => filter.field === 'machines');
                    await act(async () => { await filter.select(fixtureMachineIds[0]!); });
                }
                const settledRequest = await settle(period);
                console.info('USAGE-OVERVIEW-SETTLED', index);
                expect(settledRequest, 'a completed control invocation must settle its replacement query').not.toBe(requestId);
                requestId = settledRequest;
                const prior = new WeakRef(summary()!.accounting);
                replacedResult = undefined;
                // Replacing facts prevents a cached revisit from hiding a retired
                // result/projection lifetime. Refresh goes through the widget's owner.
                observationRevision++;
                await act(async () => { await screen.findAllByType(UsagePeriodSummaryWidget)[0]!.props.model.refresh(); });
                await settle(period);
                expect(summary()!.accounting).not.toBe(prior.deref());
                expect(replacedResult, 'refresh must replace its Resource result').toBeDefined();
                if (index > 8) retiredOverviewAnswers.push({ replacedAt: index, accounting: prior, result: replacedResult! });
                // A settled card can still share its Resource with a pending read.
                // Compare lifetimes once the resource owners complete those reads.
                if (index % 4 !== 0) continue;
                await waitForHomeGovernance(() => expect(pendingResources()).toBe(0));
                await forceCollection();
                // Give each replaced answer another full visit of all four scopes.
                const retired = retiredOverviewAnswers.filter(value => value.replacedAt <= index - 4);
                counts.push({ switch: index, resourceKeys: resourceKeys.size, entries: entries.filter(value => value.deref() !== undefined).length,
                    results: results.filter(value => value.deref() !== undefined).length,
                    accounting: accountingGenerations.filter(value => value.deref() !== undefined).length,
                    retiredResults: retired.filter(value => value.result.deref() !== undefined).length,
                    retiredAccounting: retired.filter(value => value.accounting.deref() !== undefined).length,
                    projections: projections.filter(value => value.deref() !== undefined).length,
                    subscriptions: subscriptions.filter(value => value.deref() !== undefined).length });
            }
            console.info('USAGE-OVERVIEW-RETENTION', JSON.stringify({ machines: machines.length, contributions: fixture.contributions?.length,
                events: fixture.totals.eventCount, counts }));
            const warmed = counts[1]!;
            for (const current of counts.slice(2)) {
                expect(current.resourceKeys, 'the repeated Overview workload must reuse its warmed query entries').toBe(warmed.resourceKeys);
                expect(current.retiredResults, 'replaced Overview Resource results must collect after revisiting their scope').toBe(0);
                expect(current.retiredAccounting, 'replaced Overview accounting must collect after revisiting its scope').toBe(0);
            }
            // One checkpoint can catch a reader that is still live. Retention raises every later checkpoint.
            const settled = (kind: 'entries' | 'projections' | 'subscriptions') => Math.min(...counts.slice(2).map(count => count[kind]));
            expect(settled('entries'), 'retired Overview Resource facades must not accumulate').toBeLessThanOrEqual(warmed.entries);
            expect(settled('projections'), 'superseded Overview analytics projections must not accumulate').toBeLessThanOrEqual(warmed.projections);
            expect(settled('subscriptions'), 'retired Overview source subscriptions must not accumulate').toBeLessThanOrEqual(warmed.subscriptions);
        } finally {
            inspector.disconnect();
            resourceObservation.mockRestore(); projectionObservation.mockRestore(); subscriptionObservation.mockRestore();
            await screen.unmount();
        }
    // Twenty mounted reads with the captured cohort exceed the suite's
    // single-journey 60s deadline (the initial run completed four switches).
    }, 300_000);

    it.each(['agents', 'named', 'unnamed', 'unnamed-omitted', 'unnamed-ranked'] as const)('selects Agents and folded Projects after route feedback and updates the Work ledger (%s)', async selection => {
        const fixture = usageQaAccountingFixture();
        const unnamed = ['a'.repeat(64), 'b'.repeat(64)];
        // A ranked response is not a name registry: keep its one named anchor visible.
        const projects = ['named-project', ...unnamed, ...(selection === 'unnamed-ranked' ? [] : ['other-project']), null];
        const unfilteredProjectCount = selection === 'unnamed-ranked' ? 2 : 3;
        const contributions = projects.map((projectKey, index) => ({ ...fixture.contributions![0]!,
            id: `selection-${index}`, projectKey, agentId: index === 3 ? 'codex' : 'claude',
            // Keep the named bucket above the truncated chart's token frontier.
            ...(selection === 'unnamed-ranked' ? { tokens: { input: index === 0 ? 100 : 10,
                output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: index === 0 ? 100 : 10 },
                tokenCategories: undefined } : {}),
            observedAtMs: Date.now(), sessionId: null, turnId: null }));
        const totalsFor = (rows: typeof contributions) => projectUsageContributionTotals(rows, aggregateUsageContributionCosts(rows, 'auto'));
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-route-filter-selection.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
                    // The HTTP contract indexes absent Project keys as "unknown" (usageQueryFilters).
                    const rows = contributions.filter(row => (!query.filters?.projectKeys?.length || query.filters.projectKeys.includes(row.projectKey ?? 'unknown'))
                        && (!query.filters?.agentIds?.length || query.filters.agentIds.includes(row.agentId)));
                    return Response.json({ v: 1, totals: totalsFor(rows), contributions: rows,
                        scopeKeys: [{ dimension: 'project', keys: [...new Set(rows.map(row => row.projectKey ?? 'unknown'))] }], breakdowns: {
                        agent: [...new Set(rows.map(row => row.agentId))].map(key => ({ key, ...totalsFor(rows.filter(row => row.agentId === key)) })),
                        // The ranked chart omits an unnamed key and the absent-Project bucket.
                        project: [...new Set(rows.map(row => row.projectKey))].flatMap(projectKey =>
                            projectKey === null && selection === 'unnamed-omitted'
                                || selection === 'unnamed-ranked' && (projectKey === unnamed[1] || projectKey === null) ? [] : [{ key: projectKey ?? 'unknown', ...totalsFor(rows.filter(row => row.projectKey === projectKey)),
                                ...(projectKey === null ? { label: 'Unknown project' } : !unnamed.includes(projectKey)
                                    ? { label: projectKey === 'named-project' ? 'Named project' : 'Other project' } : {}) }]),
                    }, engineTimeline: [{ bucketStartMs: 1000, bucketEndMs: 2000,
                        leaders: [...new Set(rows.map(row => row.agentId))].map(key => ({ key, ...totalsFor(rows.filter(row => row.agentId === key)) })) }] });
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        function Page() {
            const [params, setParams] = React.useState<Record<string, string | undefined>>({ layoutId: 'work', period: '7days' });
            const initialFilters = React.useMemo(() => resolveUsagePageInitialFilters(params), [params]);
            const onFiltersChange = React.useCallback((filters: Parameters<typeof buildUsageRouteParams>[0]) => {
                const { layoutId: _layoutId, ...owned } = buildUsageRouteParams(filters);
                setParams(current => ({ ...current, ...owned }));
            }, []);
            return <UsageWidgetPage initialFilters={initialFilters} onFiltersChange={onFiltersChange} />;
        }
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><Page />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const chip = (field: string) => screen.findAllByType(SelectionListFilterChip).find(node => node.props.filter.id === field)!.props.filter;
        // The Work view draws the ledger twice: as a flow, and as the table read here.
        const ledgerTable = () => screen.findAllByType(UsageProjectLedgerWidget).find(node => node.props.presentation?.style !== 'workFlow')!;
        const ledger = () => ledgerTable().findByType(HappierDataTable).props.rows;
        await waitForHomeGovernance(() => expect(ledger()).toHaveLength(unfilteredProjectCount));
        // A period selection echoes through the real route/state owner before any scope selection.
        await act(async () => { await screen.findByType(UsageFilterBar).props.onPeriodChange('30days'); });
        await flushHookEffects({ cycles: 40 });
        await waitForHomeGovernance(() => expect(chip('agents').options.some((row: { id: string }) => row.id === 'claude')).toBe(true));
        const unnamedRow = ledger().find((row: readonly unknown[]) => row[0] === t('usage.board.work.unknownProject'));
        expect(unnamedRow).toBeDefined();
        for (const [field, label, count, keys] of [
            ['agents', 'Claude', 2, ['claude']],
            ['projects', 'Named project', 1, ['named-project']],
            ['projects', t('usage.board.work.unknownProject'), 1, [...unnamed, 'unknown']],
        ] as const) {
            if ((field === 'agents' ? 'agents' : label === t('usage.board.work.unknownProject') ? 'unnamed' : 'named') !== selection.replace(/-(omitted|ranked)$/, '')) continue;
            const option = chip(field).options.find((row: { id: string; label: string }) => field === 'agents' ? row.id === 'claude' : row.label === label)!;
            expect(option, JSON.stringify(chip(field).options.map(({ id, label }: { id: string; label: string }) => ({ id, label })))).toBeDefined();
            await screen.pressByTestIdAsync(chip(field).testID);
            await flushHookEffects({ cycles: 10 });
            expect(reader!.readCurrentUiContext()!.commands.some(command => command.title === `${chip(field).label}: ${option.label}`),
                'The foreground menu withholds the page descriptor').toBe(false);
            if (selection === 'agents') {
                const scope = { serverId: server.id, accountId: 'account-a' };
                const settings = getStorage().getState().settings;
                await act(async () => {
                    getStorage().getState().applySettingsForScope(scope, { ...settings,
                        actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                            actions: { 'ui.current_context.command.invoke': { disabledSurfaces: ['ui'] } } }),
                    }, 2);
                });
                await screen.pressByTestIdAsync(`${chip(field).testID}:${option.id}`);
                await flushHookEffects({ cycles: 10 });
                expect(chip(field).active, 'The menu still requires ordinary Action admission').toBe(false);
                expect(ledger()).toHaveLength(3);
                await act(async () => {
                    getStorage().getState().applySettingsForScope(scope, settings, 3);
                });
            }
            await screen.pressByTestIdAsync(`${chip(field).testID}:${option.id}`);
            await flushHookEffects({ cycles: 40 });
            expect(chip(field).valueLabel).toBe(option.label);
            expect(chip(field).selectedIds.has(option.id)).toBe(true);
            await waitForHomeGovernance(() => expect(ledger()).toHaveLength(count));
            if (selection.startsWith('unnamed')) expect(ledger()[0], 'Selecting the folded group preserves its entire unfiltered row total').toEqual(unnamedRow);
            // The page scope carries the exact keys (a folded Project group expands to every key in it); the widgets read it.
            expect(ledgerTable().props.query[field]).toEqual([...keys]);
            const all = chip(field).options[0]!;
            await screen.pressByTestIdAsync(`${chip(field).testID}:${all.id}`);
            await screen.pressByTestIdAsync(chip(field).testID);
            await flushHookEffects({ cycles: 40 });
            await waitForHomeGovernance(() => expect(ledger()).toHaveLength(unfilteredProjectCount));
        }
    });
    it('I-B5 renders the same Project titles as the Usage Action for the same accounting and checkout facts', async () => {
        const { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const { createProjectAccountRowCipherV1 } = await import('@happier-dev/protocol/projects/projectAccountRowCipherV1');
        const { WorkspaceRefV1Schema } = await import('@happier-dev/protocol/workspaces/workspaceRefV1');
        const dev = '3ca2700f-c0a8-440f-be06-cb4f3f51cb01';
        const build = 'eadc2422-b42b-478d-97b1-af9b530d5f08';
        const machines = [[dev, 'Dev'], [build, 'Build']].map(([id, displayName]) => {
            const machine = createMachineFixture({ id });
            return createPlainMachineRowFixture({ id, accountId: 'account-a', machine: {
                ...machine, metadata: machine.metadata && { ...machine.metadata, displayName },
            } });
        });
        const unnamed = 'unknown';
        const projectKeys = ['tmp-dev', 'tmp-build-dev', 'tmp-build-other', 'app', unnamed];
        const value: UsageAnalyticsQueryResponse = { v: 1, totals,
            scopeKeys: [{ dimension: 'project', keys: projectKeys, projectMachines: [
                { key: projectKeys[0]!, machineIds: [dev] }, { key: projectKeys[1]!, machineIds: [build] },
                { key: projectKeys[2]!, machineIds: [build] }, { key: projectKeys[3]!, machineIds: [dev] },
            ] }], breakdowns: { project: projectKeys.map((key, index) => ({ key, ...totals,
                label: index < 3 ? 'tmp' : key === 'app' ? 'App' : 'Unknown project',
            })) } };
        const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: length => new Uint8Array(length) });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-project-titles.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v1/machines') return Response.json(machines);
                if (request.path === '/v2/usage/query') return Response.json(value);
                if (request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`) {
                    const serverId = home!.homes.a!.id;
                    const rows = [[projectKeys[0], dev, '/work/tmp'], [projectKeys[1], build, '/work/Dev/tmp'], [projectKeys[2], build, '/work/Other/tmp'], ['app', dev, '/work/repo']]
                        .map(([projectKey, machineId, rootPath]) => {
                            const ref = WorkspaceRefV1Schema.parse({ id: `checkout-${projectKey}`, projectKey, serverId, machineId, rootPath, createdAtMs: 1 });
                            const key = { kind: 'workspace-ref' as const, serverId, id: ref.id };
                            return { key, revision: 1, content: cipher.seal({ key, value: ref }) };
                        });
                    return Response.json({ status: 'listed', coverage: 'complete', rows });
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedUsagePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const chip = () => screen.findAllByType(SelectionListFilterChip).map(node => node.props.filter).find(filter => filter.id === 'projects')!;
        await waitForHomeGovernance(() => {
            expect(chip().options).toHaveLength(projectKeys.length + 1);
            expect(getStorage().getState().projectAccountRows?.workspaceRefs).toHaveLength(4);
            expect(getStorage().getState().machines[dev]?.metadata?.displayName).toBe('Dev');
        });
        await screen.pressByTestIdAsync(chip().testID);
        await flushHookEffects({ cycles: 10 });
        const pageTitles = chip().options.slice(1).map((option: { id: string }) => {
            const row = screen.findHostByTestId(`${chip().testID}:${option.id}`)!;
            return React.Children.toArray(row.findAllByType(Text)[0]!.props.children).join('');
        });
        const action = await createDefaultActionExecutor().execute('action.options.resolve',
            { actionId: 'usage.query', optionsSourceId: 'usage.filters.projects' },
            { surface: 'agent', authority: 'account_automation', serverId: server.id });
        expect(action.ok).toBe(true);
        if (!action.ok) throw new Error(action.error);
        const choices = (action.result as { options: { value: string; label: string }[] }).options;
        expect.soft(pageTitles).toEqual(['tmp · Dev', 'tmp · /work/Dev/tmp', 'tmp · Other', 'App', t('usage.board.work.unknownProject')]);
        expect.soft(choices.map(choice => choice.label)).toEqual(pageTitles);
        expect(choices.map(choice => choice.value)).toEqual(projectKeys);
    });

    it('applies foreground cost-basis choices to the page query through route feedback', async () => {
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-cost-basis-selection.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json({ ...accounting,
                    totals: { ...totals, cost: { ...totals.cost, estimatedUsd: 2, apiEquivalentUsd: 3 } } });
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedUsagePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const chip = () => screen.findAllByType(SelectionListFilterChip).find(node => node.props.filter.id === 'costBasis')!.props.filter;
        const bodyQueries = () => screen.findAllByType(UsagePeriodSummaryWidget).map(node => normalizeUsageQuery(node.props.query));
        await waitForHomeGovernance(() => expect(chip().options.map((option: { id: string }) => option.id))
            .toEqual(['auto', 'reported', 'estimated', 'api_equivalent']));
        expect(chip().selectedId).toBe('auto');
        expect(chip().valueLabel).toBe(t('usage.board.page.costBasisReported'));
        expect(bodyQueries().length).toBeGreaterThan(0);
        expect(bodyQueries().every(query => query.costBasis === 'auto')).toBe(true);
        for (const basis of ['estimated', 'reported', 'api_equivalent', 'auto'] as const) {
            await screen.pressByTestIdAsync(chip().testID);
            await flushHookEffects({ cycles: 10 });
            const pageTitle = describeUsageWidgetSlotValue('costBasis', basis);
            expect(reader!.readCurrentUiContext()!.commands.some(command => command.title === pageTitle),
                'The foreground chooser withholds the page command').toBe(false);
            await screen.pressByTestIdAsync(`${chip().testID}:${basis}`);
            await flushHookEffects({ cycles: 40 });
            expect(chip().selectedId).toBe(basis);
            expect(screen.findByType(UsageFilterBar).props.costBasis).toBe(basis);
            expect(screen.findByType(UsageWidgetPage).props.initialFilters.costMode).toBe(basis);
            await waitForHomeGovernance(() => {
                const queries = bodyQueries();
                expect(queries.length).toBeGreaterThan(0);
                expect(queries.every(query => query.costBasis === basis)).toBe(true);
            });
        }
    });
    it.each([{ selection: 'period' }, { selection: 'filter' }] as const)('retains native $selection callers through actual page layout admission', async ({ selection }) => {
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-origin-layout.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedUsagePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const machineFilter = () => screen.findAllByType(SelectionListFilterChip).map(node => node.props.filter)
            .find(filter => filter.id === 'machines');
        await waitForHomeGovernance(() => expect(machineFilter()?.options.some((option: { id: string }) => option.id === 'machine-a')).toBe(true));
        await flushHookEffects({ cycles: 40 });
        const settings = getStorage().getState().settings;
        getStorage().setState({ settings: { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
            actions: { 'usage.query': { disabledSurfaces: ['agent'] } } }) } });
        const posts = () => home!.httpRequests.filter(request => request.path === '/v2/usage/query' || request.path === '/v2/usage/query-batch').length;
        const before = posts();
        const invoke = async (title: string) => {
            const command = reader!.readCurrentUiContext()!.commands.find(row => row.title === title);
            expect(command).toBeDefined();
            await act(async () => {
                expect(await createDefaultActionExecutor().execute('ui.current_context.command.invoke',
                    { commandId: command!.id }, { surface: 'agent', authority: 'account_automation' })).toMatchObject({ ok: true });
            });
            await flushHookEffects({ cycles: 40 });
        };
        try {
            if (selection === 'period') {
                await invoke(t(getUsagePeriodDefinition('30days').translationKey));
                expect(screen.findByType(UsageFilterBar).props.period).toEqual({ relative: '30days' });
            } else {
                const filter = machineFilter()!;
                const option = filter.options.find((value: { id: string }) => value.id === 'machine-a')!;
                await invoke(`${filter.label}: ${option.label}`);
                expect(shownScope(screen.findByType(UsageFilterBar).props.scopeFilters, 'machines')).toEqual(['machine-a']);
            }
            expect.soft(posts(), `${selection} layout admission cannot acquire under UI authority`).toBe(before);
            expect.soft(screen.findAllByType(SurfaceStateCard).some(node => node.props.diagnosticCode === 'action_disabled')).toBe(true);
        } finally { getStorage().setState({ settings }); }
    });
    it('offers one Clear beside a narrowing scope that puts every scope back (lab fidelity D17)', async () => {
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-scope-clear.test', accountId: 'account-a' }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedUsagePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const filters = () => screen.findAllByType(SelectionListFilterChip).map(node => node.props.filter);
        const chip = (id: string) => filters().find(filter => filter.id === id);
        await waitForHomeGovernance(() => expect(chip('machines')?.options
            .some((option: { id: string }) => option.id === 'machine-a')).toBe(true));
        await flushHookEffects({ cycles: 40 });
        // Nothing narrows the page yet: there is nothing to clear.
        expect(chip('clear')).toBeUndefined();
        await act(async () => { await chip('machines')!.onChange('machine-a'); });
        await waitForHomeGovernance(() => expect(chip('machines')?.active).toBe(true));
        expect(chip('clear')).toBeDefined();
        await act(async () => { chip('clear')!.onClear(); });
        await waitForHomeGovernance(() => expect(chip('machines')?.active).toBe(false));
        expect(chip('clear')).toBeUndefined();
    });

    it('clears a Session-scoped account link back to the whole Account in one press, keeping its period', async () => {
        const linkedSession = 'session-from-link';
        const accountingReads: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>[] = [];
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-session-clear.test', accountId: 'account-a' }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    accountingReads.push(UsageAnalyticsQueryRequestSchema.parse(request.body));
                    return Response.json(accounting);
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        // The Session drill's account link: Overview, scoped to one Session and Today.
        const initialParams = { layoutId: 'overview', scope: JSON.stringify({ session: linkedSession, period: { relative: 'today' } }) };
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedUsagePage initialParams={initialParams} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const chip = (id: string) => screen.findAllByType(SelectionListFilterChip).map(node => node.props.filter).find(filter => filter.id === id);
        const captions = () => screen.findAllByType(WidgetFrame).map(frame => frame.props.source).filter((source): source is string => typeof source === 'string');
        const today = t(getUsagePeriodDefinition('today').translationKey);
        const sessionCaption = `${t('usage.board.page.thisSession')} · ${today}`;
        await waitForHomeGovernance(() => expect(accountingReads.some(read => read.filters?.sessionIds?.[0] === linkedSession)).toBe(true));
        // The Session narrows the page like any scope: one tinted chip that clears in one press.
        await waitForHomeGovernance(() => expect(chip('session')?.onClear).toBeTypeOf('function'));
        expect(chip('session')?.active).toBe(true);
        // The chip says "This session" once; cards reading it don't repeat it with the period (82 #9).
        await waitForHomeGovernance(() => expect(captions().length).toBeGreaterThan(0));
        expect(captions()).not.toContain(sessionCaption);
        const readsBefore = accountingReads.length;
        await act(async () => { chip('session')!.onClear(); });
        // The Session caption goes; the period stays, said once by the period chip (design clarity 1203 §3.4).
        await waitForHomeGovernance(() => {
            expect(captions()).not.toContain(sessionCaption);
            expect(screen.findAllByType(SegmentedTabBar).find(bar => bar.props.testIDPrefix === 'usage-filters.period')?.props.activeTabId).toBe('today');
        });
        expect(chip('session')).toBeUndefined();
        const after = accountingReads.slice(readsBefore);
        expect(after.length).toBeGreaterThan(0);
        expect(after.every(read => read.filters?.sessionIds === undefined), 'the cleared Session leaves every new read').toBe(true);
    });

    it('retains unchanged offered filter command IDs while a new period read is pending', async () => {
        let readStarted = createDeferred<void>();
        let readGate = createDeferred<void>();
        let holdRead = false;
        let responseAccounting = accounting;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-period-command-continuity.test', accountId: 'account-a' }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    if (holdRead) { readStarted.resolve(); await readGate.promise; }
                    return Response.json(responseAccounting);
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        let rerender = () => {};
        function Page() {
            const [, setRevision] = React.useState(0);
            rerender = () => setRevision(revision => revision + 1);
            return <RoutedUsagePage />;
        }
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><Page />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const filters = () => screen.findAllByType(SelectionListFilterChip).map(node => node.props.filter);
        await waitForHomeGovernance(() => expect(filters().find(filter => filter.id === 'machines')?.options
            .some((option: { id: string }) => option.id === 'machine-a')).toBe(true));
        await flushHookEffects({ cycles: 40 });
        // Field and option ID establish meaning; titles only locate that option's public descriptor.
        const offered = () => [...filters().filter(filter => ['agents', 'machines', 'projects', 'sources'].includes(filter.id))
            .flatMap(filter => filter.options.map((option: { id: string; label: string }) => ({
                key: JSON.stringify([filter.id, option.id]), title: `${filter.label}: ${option.label}`,
            }))), ...screen.findByType(UsageFilterBar).props.costBasisOptions.map((basis: UsageWidgetPageScope['costBasis']) => ({
                key: JSON.stringify(['costBasis', basis]),
                title: describeUsageWidgetSlotValue('costBasis', basis),
            }))];
        const ids = (choices: ReturnType<typeof offered>) => {
            const seen = new Map<string, number>();
            return Object.fromEntries(choices.map(choice => {
                const index = seen.get(choice.title) ?? 0;
                seen.set(choice.title, index + 1);
                return [choice.key, reader!.readCurrentUiContext()!.commands.filter(command => command.title === choice.title)[index]?.id ?? null];
            }));
        };
        const choices = offered();
        const initial = ids(choices);
        expect(Object.values(initial).every(id => id !== null)).toBe(true);
        const registrations = new Map<string, { title: string; description?: string }>();
        const initialCommands = reader!.readCurrentUiContext()!.commands;
        const initialCommandIds = new Set(initialCommands.map(command => command.id));
        const stop = reader!.subscribe(() => {
            for (const command of reader!.readCurrentUiContext()?.commands ?? []) {
                if (!initialCommandIds.has(command.id)) registrations.set(command.id, {
                    title: command.title, ...(command.description ? { description: command.description } : {}),
                });
            }
        });
        try {
            for (let count = 0; count < 3; count++) {
                await act(async () => rerender());
                await flushHookEffects({ cycles: 10 });
            }
            expect(registrations.size, 'unchanged page rerenders create zero new executable command addresses').toBe(0);
            expect(ids(choices)).toEqual(initial);
            holdRead = true;
            let refreshed: Promise<void> | undefined;
            try {
                await act(async () => { refreshed = screen.findAllByType(UsagePeriodSummaryWidget)[0]!.props.model.refresh(); });
                await readStarted.promise;
                await flushHookEffects({ cycles: 20 });
                expect(ids(choices), 'same-period pending refresh preserves offered command IDs').toEqual(initial);
            } finally {
                holdRead = false;
                await act(async () => { readGate.resolve(); await refreshed; });
            }
            await waitForHomeGovernance(() => expect(ids(choices)).toEqual(initial));
            expect(registrations.size, `unchanged refreshed facts create zero new executable command addresses: ${JSON.stringify({
                added: [...registrations.values()], initial: initialCommands.filter(command => [...registrations.values()]
                    .some(added => added.title === command.title)).map(({ title, description }) => ({ title, description })),
            })}`).toBe(0);
            readStarted = createDeferred<void>();
            readGate = createDeferred<void>();
            holdRead = true;
            let pending: ReturnType<typeof ids>;
            let pendingPublicIds = new Set<string>();
            try {
                await act(async () => { screen.findByType(UsageFilterBar).props.onPeriodChange('today'); });
                await readStarted.promise;
                await flushHookEffects({ cycles: 20 });
                pending = ids(choices);
                pendingPublicIds = new Set(reader!.readCurrentUiContext()!.commands.map(command => command.id));
            } finally {
                holdRead = false;
                await act(async () => readGate.resolve());
            }
            await waitForHomeGovernance(() => expect(offered()).toEqual(choices));
            const settled = ids(choices);
            const settledPublicIds = new Set(reader!.readCurrentUiContext()!.commands.map(command => command.id));
            const counts = { before: initialCommandIds.size, pending: pendingPublicIds.size, settled: settledPublicIds.size,
                removedWhilePending: [...initialCommandIds].filter(id => !pendingPublicIds.has(id)).length,
                newAfterSettled: [...settledPublicIds].filter(id => !initialCommandIds.has(id)).length };
            expect({ withdrawn: choices.filter(choice => pending[choice.key] !== initial[choice.key]).length,
                reminted: choices.filter(choice => settled[choice.key] !== initial[choice.key]).length },
            `unchanged offered choices survive pending and settled period reads; public IDs ${JSON.stringify(counts)}`)
                .toEqual({ withdrawn: 0, reminted: 0 });
            // A settled empty inventory is a genuine membership change, not a pending read.
            responseAccounting = { ...accounting, breakdowns: {}, engineTimeline: [] };
            await act(async () => { await screen.findByType(UsageFilterBar).props.onPeriodChange('30days'); });
            await waitForHomeGovernance(() => expect(filters().filter(filter => ['agents', 'machines', 'projects', 'sources'].includes(filter.id))
                .every(filter => filter.options.length === 1)).toBe(true));
            expect(reader!.resolveCurrentUiCommand(initial[JSON.stringify(['machines', 'machine-a'])]!)).toBeNull();
        } finally {
            stop();
            readGate.resolve();
        }
    });

    it.each([
        { entry: 'settings', sessionId: undefined, readFails: false, pendingCommandRegistration: false },
        { entry: 'Session', sessionId: 'session-usage-parity', readFails: false, pendingCommandRegistration: false },
        { entry: 'settings with failed document read', sessionId: undefined, readFails: true, pendingCommandRegistration: false },
        { entry: 'Session with pending command registration', sessionId: 'session-usage-parity', readFails: false, pendingCommandRegistration: true },
    ])('publishes and executes view, range and scope commands from the mounted $entry Usage entry', async ({ sessionId, readFails, pendingCommandRegistration }) => {
        currentRoute.segments = sessionId ? ['(app)', 'session', '[id]', 'usage'] : ['(app)', 'settings', 'usage'];
        currentRoute.params = sessionId ? { id: sessionId } : {};
        const sockets: Socket[] = [];
        socketBoundary = installDisconnectedServerSocketBoundary(socket => {
            sockets.push(socket);
            configureConnectedServerSocketBoundary(socket);
        });
        const readGate = createDeferred<void>();
        let holdRead = false;
        let heldReads = 0;
        const machine = createMachineFixture({ id: 'usage-command-machine', activeAt: Date.now() });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-entry-parity.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === '/v1/machines' ? Response.json([createPlainMachineRowFixture({ id: machine.id, accountId: 'account-a', machine })])
                : request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
                : request.path === '/v2/usage/query' ? Response.json(accounting)
                : request.path.startsWith('/v1/artifacts/') && holdRead
                    ? (heldReads++, readGate.promise.then(() => readFails
                        ? Response.json({ error: 'database_transaction_timeout' }, { status: 503 }) : undefined))
                : createPlainMachineReadHttpResponseFixture(request.path, { method: request.method, body: JSON.stringify(request.body) }, 'account-a')
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const registered = new Set<string>();
        const register = vi.spyOn(apiSocket, 'registerMachineScopedRpcHandler');
        // Both routes admit this same page; the Session route supplies its hydrated Session id.
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><ClientActionReverseRuntime /><RoutedUsagePage sessionId={sessionId} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await waitForHomeGovernance(() => expect(screen.findAllByType(WidgetSurface).length).toBeGreaterThan(0));
        await flushHookEffects({ cycles: 40 });
        const socket = sockets.slice().reverse().find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
        if (!socket) throw new Error('Mounted Usage has no reverse receiver');
        for (const [machineId, method] of register.mock.calls) registered.add(`${machineId}:${method}`);
        vi.spyOn(socket, 'emit').mockImplementation((event, ...args) => {
            const payload: unknown = args[0];
            if (payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string') {
                if (event === SOCKET_RPC_EVENTS.REGISTER) registered.add(payload.method);
                if (event === SOCKET_RPC_EVENTS.UNREGISTER) registered.delete(payload.method);
            }
            return socket;
        });
        // Connected-client RPC is the wire boundary; native MCP argument binding,
        // CLI reverse dispatch and the answering App's Action executor remain real.
        const caller = createActionExecutor({ clientActionExecute: createClientActionReverseDispatcher(() => ({
            hasConnectedClientRpcHandler: method => registered.has(`${machine.id}:${method}`),
            callConnectedClientRpc: async (method, payload, options) => {
                // reload112 seq55–60: this socket answers current-context reads while
                // the command-specific room is unavailable. Hold only that network
                // registration; the mounted publisher and reverse receiver stay real.
                if (pendingCommandRegistration && reader!.readCurrentUiContext()!.commands.some(command =>
                    method === currentUiContextCommandClientRpcMethod(command.id))) {
                    return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
                }
                if (!registered.has(`${machine.id}:${method}`)) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
                options.onIssued();
                const result = await new Promise<unknown>(resolve => {
                    for (const receive of socket.listeners(SOCKET_RPC_EVENTS.REQUEST)) {
                        receive({ method: `${machine.id}:${method}`, params: JSON.parse(JSON.stringify(payload)) }, resolve);
                    }
                });
                return { ok: true, result };
            },
        })) });
        const bridge = createActionToolExecutorBridge({ surface: 'mcp', isActionEnabled: () => true,
            executor: { execute: async (actionId, input, context) => {
                const result = await caller.execute(actionId, input, context);
                return result.ok ? { ok: true, result: result.result ?? null } : result;
            } } });
        const invoke = async (title: string) => {
            const read = await bridge.executeActionByToolName('action_execute', { actionId: 'ui.current_context.read',
                input: { clientId: 'mounted-usage' } }, sessionId ?? 'native-session');
            expect(read, JSON.stringify(read)).toMatchObject({ ok: true });
            if (!read.ok) throw new Error('Native current-context read failed');
            const command = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(command => command.title === title);
            expect(command, `mounted command: ${title}`).toBeDefined();
            let pending!: ReturnType<typeof bridge.executeActionByToolName>;
            act(() => { pending = bridge.executeActionByToolName('action_execute', { actionId: 'ui.current_context.command.invoke',
                input: { clientId: 'mounted-usage', commandId: command!.id } }, sessionId ?? 'native-session'); });
            // Native dispatch does not hold a React act transaction open across
            // the read. Let the effect republish before checking its completion.
            await flushHookEffects({ cycles: 30 });
            if (holdRead) {
                try {
                    expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('costs');
                    expect(heldReads).toBeGreaterThan(0);
                } finally { readGate.resolve(); }
            }
            const outcome = await pending;
            expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
            await flushHookEffects({ cycles: 30 });
        };
        const toolbar = () => screen.findByType(UsageFilterBar).props;
        // R134 (895758270b): a Session owns one dedicated view; Account view switching belongs to settings.
        const viewNames = sessionId ? [t('usage.sessionUsage')]
            : screen.findByType(WidgetAreaLayoutBar).props.layouts.map((view: { name: string }) => view.name);
        expect(reader?.readCurrentUiContext()?.commands.map(command => command.title)).toEqual(expect.arrayContaining(viewNames));
        if (sessionId) {
            expect(screen.findAllByType(WidgetAreaLayoutBar)).toHaveLength(0);
            expect(reader!.readCurrentUiContext()!.detail).toContain(USAGE_SESSION_WIDGET_PRESET_ID);
            expect(reader!.readCurrentUiContext()!.commands.some(command => command.title === t('usage.presets.costs'))).toBe(false);
        }
        await invoke(t(getUsagePeriodDefinition('30days').translationKey));
        expect(toolbar().period).toEqual({ relative: '30days' });
        const filters = toolbar().scopeFilters;
        expect(filters.map((filter: { field: string }) => filter.field)).toEqual(sessionId ? [] : ['sources', 'agents', 'machines', 'projects']);
        expect(reader!.readCurrentUiContext()!.commands.map(command => command.title)).toEqual(expect.arrayContaining(
            filters.flatMap((filter: { title: string; options: readonly { label: string }[] }) => filter.options.map(option => `${filter.title}: ${option.label}`))));
        if (!sessionId) {
            const sourceFilter = filters.find((filter: { field: string }) => filter.field === 'sources');
            const source = sourceFilter.options.find((option: { id: string }) => option.id === 'native');
            await invoke(`${sourceFilter.title}: ${source.label}`);
            expect(shownScope(toolbar().scopeFilters, 'sources')).toEqual(['native']);
        }
        await invoke(t('usage.board.page.costBasisReported'));
        expect(toolbar().costBasis).toBe('reported');
        if (!sessionId) {
            holdRead = true;
            await invoke(t('usage.presets.costs'));
            await waitForHomeGovernance(() => expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('costs'));
            expect(reader!.readCurrentUiContext()!.detail).toContain('costs');
        }
    });

    it('reads the opened Session Usage route from its qualified Home including its Plans and Sources', async () => {
        const sessionId = 'same-usage-session';
        const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const plans = [connectedPlanFixture('work', true), connectedPlanFixture('backup', true)];
        const plan = plans[0]!;
        const fixtureForSource = (source: QualifiedConnectedServiceUsageSourceV4 | null) =>
            plans.find(candidate => source?.bindingKind === 'account' && source.ref.accountId === candidate.source.ref.accountId) ?? plan;
        const fixtureForRecord = (recordId: string) => plans.find(candidate => candidate.record.recordId === recordId) ?? plan;
        const { UsageCapacityWidget } = await import('./widgets/UsageCapacityWidget');
        const { QualifiedConnectedAccountGroupV4Schema } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
        const service = plan.profile.connectedAccountsV4[0]!.ref.service;
        const pool = { service, groupId: 'alpha-pool' };
        let savedLayout: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        const amounts = { alpha: 37, beta: 82 } as const;
        socketBoundary = installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
        const artifacts = {
            alpha: createArtifactStoreBoundary({ ownerAccountId: () => 'account-alpha', encryptionMode: 'plain' }),
            beta: createArtifactStoreBoundary({ ownerAccountId: () => 'account-beta', encryptionMode: 'plain' }),
        };
        home = await serveActionHomes({ homes: [
            { key: 'alpha', serverUrl: 'https://qualified-usage-alpha.test', accountId: 'account-alpha', profile: {
                connectedAccountsV4: plans.flatMap(candidate => candidate.profile.connectedAccountsV4), connectedAccountGroupsV4: [QualifiedConnectedAccountGroupV4Schema.parse({
                    v: 1, ref: pool, displayName: 'Alpha pool', policy: {},
                    activeConnectedAccountId: 'work', incarnation: 'group-row:alpha-pool', generation: 1,
                    runtimeStateRevision: 1, state: {}, createdAt: 0, updatedAt: 0, members: plans.map((candidate, index) => ({
                        v: 1, connectedAccountId: candidate.source.ref.accountId, priority: index + 1,
                        enabled: true, createdAt: 0, updatedAt: 0, state: {},
                    })),
                })],
            } },
            { key: 'beta', serverUrl: 'https://qualified-usage-beta.test', accountId: 'account-beta' },
        ], route: request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
            }));
            if (request.path === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(createSessionFixture({
                id: sessionId, metadata: { name: `Session on ${request.home}`, path: '/repo', host: 'dev' },
            })));
            if (request.path === `/v1/sessions/${sessionId}/turns`) return Response.json({ v: 1, sessionId, updatedAt: 1, turns: [] });
            if (request.path === `/v1/sessions/${sessionId}/messages` || request.path === `/v2/sessions/${sessionId}/messages`)
                return Response.json({ messages: [], nextCursor: null, hasNext: false });
            if (request.path === '/v2/usage/query') {
                expect(request.accountId).toBe(`account-${request.home}`);
                expect(UsageAnalyticsQueryRequestSchema.parse(request.body).filters?.sessionIds).toEqual([sessionId]);
                const tokens = request.home === 'alpha' ? amounts.alpha : amounts.beta;
                return Response.json({ v: 1, totals: { ...totals, tokens: { ...totals.tokens, input: tokens, output: 0, total: tokens } } });
            }
            if (request.home === 'alpha') {
                if (request.path === '/v2/usage/sources/import-coverage') return Response.json({ imports: [{
                    machineId: 'alpha-sources-machine', agentId: 'codex', recordCount: 6,
                    firstObservedAtMs: 1, lastObservedAtMs: 2, lastReceivedAtMs: 3,
                }] });
                if (savedLayout && request.path.startsWith('/v1/artifacts'))
                    return savedLayout.request(request.url, { method: request.method, body: JSON.stringify(request.body) });
                if (request.path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: 1,
                    content: { t: 'plain', v: { v: 1, entries: [{ v: 1, subject: { kind: 'group', ...pool }, label: 'Alpha pool' }] } } });
                const coverage = serveProviderUsageCoverage(request, {
                    resolve: source => {
                        const { record, source: binding } = fixtureForSource(source);
                        return { source: binding, recordId: record.recordId, providerAccountId: binding.ref.accountId,
                            fetchedAt: record.fetchedAtMs, staleAfterMs: record.staleAfterMs };
                    },
                    readRecord: id => {
                        const { record, source } = fixtureForRecord(id);
                        return { content: { t: 'plain', v: record },
                            metadata: { fetchedAt: record.fetchedAtMs, staleAfterMs: record.staleAfterMs, status: 'ok' }, sources: [source] };
                    },
                });
                if (coverage) return coverage;
                const allowance = plan.route(request.path);
                if (allowance) return allowance;
            }
            const accountArtifacts = request.home === 'alpha' ? artifacts.alpha : artifacts.beta;
            return accountArtifacts.handle(request.url.toString(), { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
                ?? createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search,
                    { method: request.method, headers: request.headers }) ?? undefined;
        } });
        const { alpha, beta } = home.homes;
        if (!alpha || !beta) throw new Error('Both Session Usage fixture Homes must be available');
        publishAppliedActiveServerSnapshot({ serverId: beta.id, serverUrl: beta.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const surface: WidgetSurfaceRefV1 = { serverId: alpha.id, accountId: 'account-alpha',
            owner: { kind: 'corePage', pageId: 'usage', area: USAGE_SESSION_WIDGET_AREA, layoutId: USAGE_SESSION_WIDGET_PRESET_ID } };
        const { createUsageSessionWidgetPresets } = await import('./usageWidgetPresets');
        const presets = [...createUsageWidgetPresets(), ...createUsageSessionWidgetPresets()];
        const firstCard = (id: string) => {
            const group = presets.find(preset => preset.id === id)?.items[0];
            if (group?.kind !== 'group') throw new Error(`Expected the ${id} preset group`);
            return group.children[0]!;
        };
        const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface,
            items: [firstCard(USAGE_SESSION_WIDGET_PRESET_ID), firstCard('plans'), firstCard('sources')] });
        savedLayout = createLayoutArtifactHttpBoundary('account-alpha', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
            kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
        savedLayout.seed(layout);
        getStorage().getState().applyMachines([createMachineFixture({
            id: 'alpha-sources-machine', metadata: createMachineMetadataFixture({ displayName: 'Alpha sources machine' }),
        })], false, { sourceServerId: alpha.id, sourceAccountId: 'account-alpha' });
        const { default: SessionUsageRoute } = await import('@/app/(app)/session/[id]/usage');
        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl(beta.serverUrl);
        if (!credentials) throw new Error('The focused Usage fixture Account is unavailable');
        const route = (serverId: string) => <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <DestinationInstanceHost key={serverId} tabId="qualified-session-usage"
                    ref={{ kind: 'sessionDetails', params: { id: sessionId, serverId, metric: 'tokens' } }}
                    pathname={`/session/${sessionId}/usage`} focused visible stackOwned>
                    <SessionUsageRoute />
                </DestinationInstanceHost>
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>;
        const renderedTotals = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAllByType(WidgetFrame)
            .find(frame => frame.props.title === t('usage.widgets.usage_session_value'))
            ?.findAllByType(HappierDataMetric).map(metric => String(metric.props.value));
        for (const [name, server] of [['alpha', alpha], ['beta', beta]] as const) {
            const first = home.requests.length;
            const firstHttp = home.httpRequests.length;
            const screen = await renderScreen(route(server.id), {
                createNodeMock: (node: Readonly<{ props: Record<string, unknown> }>) => {
                    const content = { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, 0, 1000, 300) };
                    return node.props.testID === 'usage-page' ? { getInnerViewRef: () => content } : content;
                },
            });
            try {
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('usage-page')).not.toBeNull());
                await act(async () => screen.findByTestId('usage-page')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } } }));
                const reads = () => home!.requests.slice(first).filter(request => request.path === '/v2/usage/query');
                await waitForHomeGovernance(() => expect(reads().map(read => `${read.home}:${read.accountId}`),
                    screen.getTextContent()).toContain(`${name}:account-${name}`));
                const batches = home!.httpRequests.slice(firstHttp).filter(request => request.path === '/v2/usage/query-batch');
                expect(new Set(batches.map(read => `${read.home}:${read.accountId}`))).toEqual(new Set([`${name}:account-${name}`]));
                expect(new Set(reads().map(read => `${read.home}:${read.accountId}`))).toEqual(new Set([`${name}:account-${name}`]));
                await waitForHomeGovernance(() => expect(renderedTotals(screen)).toContainEqual(expect.stringContaining(String(amounts[name]))));
                if (name === 'alpha') {
                    await waitForHomeGovernance(() => {
                        expect(screen.getTextContent()).toContain('Alpha sources machine');
                        expect(screen.findByType(UsageCapacityWidget).props.slice.pools).toEqual([
                            expect.objectContaining({ group: pool, memberAccountIds: ['work', 'backup'] }),
                        ]);
                        expect(screen.getTextContent()).toContain('60%');
                    });
                }
            } finally { await screen.unmount(); }
        }
    });

    it.each([undefined, '7days'] as const)('names the admitted period on the settled Session Usage page (%s)', async period => {
        const sessionId = 'session-usage-captions';
        const accountingReads: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>[] = [];
        currentRoute.segments = ['(app)', 'session', '[id]', 'usage'];
        currentRoute.params = { id: sessionId, ...(period ? { period } : {}) };
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-session-captions.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    accountingReads.push(UsageAnalyticsQueryRequestSchema.parse(request.body));
                    return Response.json(accounting);
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage sessionId={sessionId} initialFilters={resolveUsagePageInitialFilters(currentRoute.params)} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const scope = t('usage.board.page.thisSession');
        const periodCaption = period ? `${scope} · ${t(getUsagePeriodDefinition(period).translationKey)}` : scope;
        await waitForHomeGovernance(() => {
            const frames = screen.findAllByType(WidgetFrame);
            const models = frames.find(frame => frame.props.title === t('usage.board.page.dimensionModel'));
            const sessionValue = frames.find(frame => frame.props.title === t('usage.widgets.usage_session_value'));
            // The page already says it is this Session, so a card with a period names only the period.
            expect(models?.props.source).toBe(period ? t(getUsagePeriodDefinition(period).translationKey) : scope);
            const summary = sessionValue?.findAllByType(HappierDataMetric).find(metric => metric.props.label?.endsWith(` · ${periodCaption}`));
            // The figure leads with its unit, then the scope it covers.
            expect(summary).toBeDefined();
        });
        expect(accountingReads.some(read => read.filters?.sessionIds?.[0] === sessionId
            && (typeof read.dateRange?.startMs === 'number') === Boolean(period))).toBe(true);
        expect(accountingReads.filter(read => read.breakdowns?.length === 4
            && read.breakdowns.includes('agent') && read.breakdowns.includes('machine')
            && read.breakdowns.includes('project') && read.breakdowns.includes('source')),
        'a Session route has no consumer for unfiltered scope choices').toHaveLength(0);
    });

    it.each([
        { page: 'Session', metric: 'cost', stored: undefined, expected: 'cost', phone: false },
        { page: 'Session', metric: 'cost', stored: 'tokens', expected: 'cost', phone: true },
        { page: 'Session', metric: undefined, stored: 'cost', expected: 'cost', phone: false },
        { page: 'Account', metric: 'cost', stored: undefined, expected: 'cost', phone: false },
        { page: 'Account', metric: 'cost', stored: 'tokens', expected: 'cost', phone: false },
        { page: 'Account', metric: 'invalid', stored: 'cost', expected: 'cost', phone: false },
    ] as const)('applies the visit lens to $page (link $metric, saved $stored)', async ({ page, metric, stored, expected, phone }) => {
        if (phone) vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
        const sessionId = page === 'Session' ? 'route-metric-session' : undefined;
        const layoutId = sessionId ? USAGE_SESSION_WIDGET_PRESET_ID : 'overview';
        const scopedPeriod = page === 'Account' && metric === 'cost' && stored === undefined;
        const params = { layoutId, ...(sessionId ? { id: sessionId } : {}), ...(metric ? { metric } : {}),
            ...(scopedPeriod ? { scope: JSON.stringify({ period: { relative: '30days' } }) } : {}) };
        currentRoute.segments = sessionId ? ['(app)', 'session', '[id]', 'usage'] : ['(app)', 'settings', 'usage'];
        currentRoute.params = params;
        const contribution = { ...usageQaAccountingFixture().contributions![0]!,
            sessionId: sessionId ?? 'account-metric-session', turnId: 'first-turn',
            observedAtMs: Date.now() - 1000, tokens: totals.tokens, cost: totals.cost, eventCount: 1 };
        const response = { ...accounting, contributions: [contribution] };
        const artifactPath = 'https://usage-route-metric.test';
        let artifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: artifactPath, accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(response);
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const input = UsageSessionEvidenceRequestSchema.parse(request.body);
                    const requests = input.requests.map(demand => ({ query: demand.query,
                        sessionIds: demand.sessionIds ?? [contribution.sessionId] }));
                    return Response.json({ requests, results: [...new Set(requests.flatMap(demand => demand.sessionIds))].map(id => ({
                        sessionId: id,
                        detail: { status: 200, body: { session: createPlainSessionWithDisplayRecordFixture({ id, seq: 1 }) } },
                        turns: { status: 200, body: { v: 1, sessionId: id, updatedAt: Date.now(), turns: [] } },
                        messageEvidence: { acceptedInputs: [] }, messagesComplete: true,
                    })) });
                }
                if (artifact && request.path.startsWith('/v1/artifacts'))
                    return artifact.request(request.url, { method: request.method, body: JSON.stringify(request.body) });
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        if (stored) {
            const surface: WidgetSurfaceRefV1 = { serverId: server.id, accountId: 'account-a',
                owner: { kind: 'corePage', pageId: 'usage', area: sessionId ? 'session' : 'main', layoutId } };
            const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [
                { kind: 'widget', instance: { v: 1, id: 'saved-metric',
                    definition: { kind: 'builtin', id: sessionId ? 'usage_session_value' : 'usage_period_summary' },
                    bindings: {
                        session: { kind: 'context', slot: 'session' },
                        period: { kind: 'context', slot: 'period' },
                        costBasis: { kind: 'context', slot: 'costBasis' },
                        metric: { kind: 'value', value: stored },
                    },
                } },
            ] });
            artifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
                kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
                buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
            artifact.seed(layout);
        }
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        let reflectedParams: UsageRouteWritableParams | undefined;
        function Visit({ initialParams }: Readonly<{ initialParams: Parameters<typeof resolveUsagePageInitialFilters>[0] }>) {
            const [routeParams, setRouteParams] = React.useState(initialParams);
            const onFiltersChange = React.useCallback((filters: Parameters<typeof buildUsageRouteParams>[0]) => {
                const { layoutId: _layout, ...owned } = buildUsageRouteParams(filters);
                setRouteParams(previous => ({ ...previous, ...owned }));
                reflectedParams = { layoutId, ...owned };
            }, []);
            return <UsageWidgetPage sessionId={sessionId} initialFilters={resolveUsagePageInitialFilters(routeParams)} onFiltersChange={onFiltersChange} />;
        }
        const visit = (initialParams: Parameters<typeof resolveUsagePageInitialFilters>[0], key: string) =>
            <InjectedAuthProvider credentials={credentials}>
                <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                    <CurrentContextPort />
                    <Visit key={key} initialParams={initialParams} />
                </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
            </InjectedAuthProvider>;
        let screen = await renderMeasuredPage(visit(params, 'open'));
        const readLens = () => screen.findAllByType(SegmentedTabBar)
            .find(bar => bar.props.testIDPrefix === 'usage-filters.metric')?.props.activeTabId;
        const turnRows = () => screen.findAllByType(HappierDataRows).find(rows => rows.props.testID?.endsWith('.turns'));
        const sessionRows = (lens: 'cost' | 'tokens') => {
            expect(readLens()).toBe(lens);
            expect(turnRows()?.props.columns[1]?.label).toBe(t(lens === 'cost' ? 'usage.cost' : 'usage.tokens'));
            expect(turnRows()?.props.rows[0]?.[1]).toBe(lens === 'cost' ? 1 : 15);
        };
        if (sessionId) {
            await waitForHomeGovernance(() => expect(turnRows()?.props.rows).toHaveLength(1));
            expect.soft(readLens()).toBe(expected);
            expect.soft(turnRows()?.props.columns[1]?.label).toBe(t(expected === 'cost' ? 'usage.cost' : 'usage.tokens'));
            expect.soft(turnRows()?.props.rows[0]?.[1]).toBe(expected === 'cost' ? 1 : 15);
            if (phone && readLens() === expected) {
                await screen.pressByTestIdAsync('usage-filters.metric:tokens');
                await waitForHomeGovernance(() => sessionRows('tokens'));
                expect(reflectedParams?.metric).toBe('tokens');
                await screen.pressByTestIdAsync('usage-filters.metric:cost');
                await waitForHomeGovernance(() => sessionRows('cost'));
                expect(reflectedParams?.metric).toBe('cost');
                expect(artifact?.writes).toEqual([]);
                await screen.unmount();
                screen = await renderMeasuredPage(visit({ ...params, ...reflectedParams }, 'reload'));
                await waitForHomeGovernance(() => sessionRows('cost'));
            }
        } else {
            const summary = () => screen.findAllByType(UsagePeriodSummaryBody)[0];
            await waitForHomeGovernance(() => expect(summary()?.props.hero).toBeDefined());
            expect.soft(readLens()).toBe(expected);
            expect.soft(summary()?.props.hero.label).toBe(t(expected === 'cost' ? 'usage.cost' : 'usage.tokens'));
            expect.soft(summary()?.props.hero.value).toBe(expected === 'cost' ? 1 : 15);
            if (scopedPeriod) {
                // The period chip says it once; cards reading the same period don't repeat it (design clarity 1203 §3.4).
                expect(screen.findAllByType(SegmentedTabBar)
                    .find(bar => bar.props.testIDPrefix === 'usage-filters.period')?.props.activeTabId).toBe('30days');
            }
        }
        expect(artifact?.writes ?? []).toEqual([]);
    });

    async function mountMetricLayout(visit: boolean, options: Readonly<{
        busyRhythm?: boolean; untouchedPreset?: boolean; readAccounting?: () => UsageAnalyticsQueryResponse;
    }> = {}) {
        const layoutId = 'overview';
        const plugin = { pluginId: 'example.usage', localId: 'summary' };
        const projection = widgetProjectionOf([{
            ...plugin, target: 'app', title: 'Installed usage',
            inputs: { fields: [{ path: 'query.metric', title: 'Metric', widget: 'select', contextMode: 'own', required: true,
                options: [{ value: 'tokens', label: 'Tokens' }, { value: 'cost', label: 'Cost' }] }] },
            inputSchema: { type: 'object', required: ['query'], additionalProperties: false,
                properties: { query: { type: 'object', required: ['metric'], additionalProperties: false,
                    properties: { metric: { type: 'string', enum: ['tokens', 'cost'] } } } } },
        }], { [plugin.pluginId]: widgetInstalledPackage(plugin.pluginId, 'Example usage') });
        let artifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-metric-placement.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(options.readAccounting?.() ?? accounting);
                if (options.readAccounting && request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const input = UsageSessionEvidenceRequestSchema.parse(request.body);
                    const evidence: UsageSessionEvidenceResponse = {
                        requests: input.requests.map(({ query }) => ({ query, sessionIds: [] })), results: [],
                    };
                    return Response.json(evidence);
                }
                if (request.path.startsWith('/v1/artifacts') && artifact) return artifact.request(request.url, {
                    method: request.method, body: request.body === undefined ? undefined : JSON.stringify(request.body),
                });
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const surface: WidgetSurfaceRefV1 = { serverId: server.id, accountId: 'account-a',
            owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId } };
        const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: visit ? [
            { kind: 'widget', instance: { v: 1, id: 'installed-usage', definition: { kind: 'installed', surface: plugin },
                bindings: { 'query.metric': { kind: 'value', value: 'cost' } } } },
        ] : [
            { kind: 'widget', instance: { v: 1, id: 'machine-chart', definition: { kind: 'builtin', id: 'machine_metric' },
                bindings: { metric: { kind: 'value', value: 'cpu' } } } },
            { kind: 'widget', instance: { v: 1, id: 'usage-summary', definition: { kind: 'builtin', id: 'usage_period_summary' },
                bindings: { metric: { kind: 'value', value: 'tokens' }, period: { kind: 'context', slot: 'period' },
                    costBasis: { kind: 'context', slot: 'costBasis' }, session: { kind: 'context', slot: 'session' } } } },
            ...(options.busyRhythm ? [{ kind: 'widget' as const, instance: { v: 1 as const, id: 'usage-sky', definition: { kind: 'builtin' as const, id: 'usage_rhythm' },
                bindings: { style: { kind: 'value' as const, value: 'sky' }, metric: { kind: 'value' as const, value: 'busy' },
                    period: { kind: 'context' as const, slot: 'period' }, costBasis: { kind: 'context' as const, slot: 'costBasis' },
                    session: { kind: 'context' as const, slot: 'session' } } } }] : []),
        ] });
        artifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
            kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
        if (!options.untouchedPreset) artifact.seed(layout);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        currentRoute.params = { layoutId, ...(visit ? { metric: 'cost' } : {}) };
        function Page() {
            const lifetime = captureActiveServerAccountScopeLifetime();
            return <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: projection,
                pluginBrowserProjection: null, phase: 'current', interactionEnabled: true, machineId: 'machine-a',
                serverId: server.id, platform: 'web', accountLifetime: lifetime, clientExecutableActivation: { status: 'ready' },
                reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} }}>
                <CurrentContextPort />
                {options.untouchedPreset ? <RoutedUsagePage initialParams={{ layoutId, scope: JSON.stringify({
                    period: { relative: '30days' }, costBasis: 'auto',
                }) }} /> : <UsageWidgetPage initialFilters={resolveUsagePageInitialFilters(currentRoute.params)} />}
            </AppShellPluginUiProjectionValueProvider>;
        }
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider><Page /></CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        return { screen, artifact };
    }

    it('refreshes the mounted stock Usage widget through the answering client and retains its layout', async () => {
        let inputTokens = fixtureTokens.input;
        const { screen, artifact } = await mountMetricLayout(false, { busyRhythm: true, readAccounting: () => ({
            ...accounting, totals: { ...totals, tokens: { ...totals.tokens, input: inputTokens, total: inputTokens + fixtureTokens.output } },
        }) });
        const summary = () => screen.findAllByType(UsagePeriodSummaryBody)[0]?.props.hero?.value;
        await waitForHomeGovernance(() => expect(summary()).toBe(15));
        const placement = screen.findAllByType(WidgetSurface).find(widget => widget.props.instance.id === 'usage-summary')!;
        const ref = { surface: placement.props.scope, instanceId: placement.props.instance.id };
        const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
        const receive = createUiClientActionReverseHandler({ ...ref.surface, isCurrent: () => true });
        const refresh = async (target = ref) => (await receive({ v: 1, actionId: 'widgets.item.refresh', input: { ref: target },
            context: { surface: 'mcp', authority: 'account_automation' },
        }, { signal: new AbortController().signal })).execution;
        const sibling = () => screen.findAllByType(WidgetSurface).find(widget => widget.props.instance.id === 'usage-sky')?.props.instance;
        const admittedSibling = sibling();
        expect(admittedSibling).toBeDefined();
        const saved = artifact?.layout();
        const reads = () => home!.httpRequests.filter(request => request.path === '/v2/usage/query' || request.path === '/v2/usage/query-batch').length;
        const beforeForeign = reads();
        await expect(refresh({ ...ref, surface: { ...ref.surface, accountId: 'account-b' } })).resolves.toMatchObject({ ok: false });
        expect(reads()).toBe(beforeForeign);
        for (const later of [72, 131]) {
            inputTokens = later;
            const firstRead = home!.httpRequests.length;
            let result: Awaited<ReturnType<typeof refresh>> | undefined;
            await act(async () => { result = await refresh(); });
            const paths = home!.httpRequests.slice(firstRead).map(({ path }) => path);
            expect(result, `Refresh requests: ${paths.join(', ')}`).toEqual({ ok: true, result: { status: 'refreshed', ref } });
            expect(paths).toContain('/v2/usage/query-batch');
            await waitForHomeGovernance(() => expect(summary()).toBe(later + fixtureTokens.output));
            expect(sibling()).toEqual(admittedSibling);
            expect(artifact?.layout()).toEqual(saved);
        }
        expect(artifact?.writes).toHaveLength(0);
        await screen.unmount();
        const beforeUnmounted = reads();
        await expect(refresh()).resolves.toMatchObject({ ok: false, errorCode: 'widget_area_layout_owner_unavailable' });
        expect(reads()).toBe(beforeUnmounted);
    });

    // Review 77B V4: How you work's Sky reads busy time beside a Tokens card; the lens showed Tokens | Cost with neither
    // selected. A widget on a measure outside the lens leaves the lens on the measure its own widgets read.
    it('keeps the lens on Tokens beside a widget that reads busy time', async () => {
        const { screen } = await mountMetricLayout(false, { busyRhythm: true });
        await waitForHomeGovernance(() => {
            const bar = screen.findByType(UsageFilterBar).props;
            expect(bar.metricPending).toBe(false);
            expect(bar.metric).toBe('tokens');
        });
    });

    it.each([false, true])('changes the viewer accounting lens without reading or writing layout Artifacts (untouched preset: %s)', async (untouchedPreset) => {
        const { screen, artifact } = await mountMetricLayout(false, { untouchedPreset });
        const artifactRequests = () => home!.httpRequests.filter(request => request.path.startsWith('/v1/artifacts'));
        const settingsWrites = () => home!.httpRequests.filter(request => request.method !== 'GET' && request.path.endsWith('/account/settings'));
        await waitForHomeGovernance(() => {
            expect(screen.findByType(UsageFilterBar).props.metricPending).toBe(false);
            expect(screen.findHostByTestId('usage-filters.metric:cost')).toBeTruthy();
            expect(screen.findByType(UsageFilterBar).props.metric).toBe('tokens');
        });
        await flushHookEffects({ cycles: 20 });
        const saved = artifact.layout();
        const before = artifactRequests().length;
        const settingsWritesBefore = settingsWrites().length;
        const scope = { serverId: home!.homes.a!.id, accountId: 'account-a' };
        const { settings, settingsVersion, applySettingsForScope } = getStorage().getState();
        const nextVersion = (settingsVersion ?? 0) + 1;
        await act(async () => {
            applySettingsForScope(scope, { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'ui.current_context.command.invoke': { disabledSurfaces: ['ui'] } },
            }) }, nextVersion);
        });
        await screen.pressByTestIdAsync('usage-filters.metric:cost');
        await flushHookEffects({ cycles: 10 });
        expect(screen.findByType(UsageFilterBar).props.metric).toBe('tokens');

        await act(async () => {
            applySettingsForScope(scope, settings, nextVersion + 1);
        });
        await screen.pressByTestIdAsync('usage-filters.metric:cost');
        await waitForHomeGovernance(() => {
            const bar = screen.findByType(UsageFilterBar).props;
            expect(bar.metricPending).toBe(false);
            expect(bar.metric).toBe('cost');
        });
        await flushHookEffects({ cycles: 20 });
        expect.soft(artifactRequests().slice(before).map(({ method, path }) => ({ method, path }))).toEqual([]);
        expect.soft(artifact.writes).toHaveLength(0);
        expect.soft(artifact.layout()).toEqual(saved);
        expect(settingsWrites()).toHaveLength(settingsWritesBefore);
    });

    it('delivers the visit accounting lens to the installed card through toolbar and agent without writing its layout', async () => {
        const { screen, artifact } = await mountMetricLayout(true);
        const cardInput = () => screen.findAllByType(PluginInlineSurfaceHost)
            .find(host => host.props.placement.pluginId === 'example.usage')?.props.launchInput;
        await waitForHomeGovernance(() => expect(cardInput()).toMatchObject({ query: { metric: 'cost' } }));
        await screen.pressByTestIdAsync('usage-filters.metric:tokens');
        await waitForHomeGovernance(() => expect(cardInput()).toMatchObject({ query: { metric: 'tokens' } }));
        const command = reader!.readCurrentUiContext()!.commands.find(row => row.title === t('usage.cost'))!;
        expect(command).toBeDefined();
        await act(async () => {
            expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
                input: { commandId: command.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true });
        });
        await waitForHomeGovernance(() => expect(cardInput()).toMatchObject({ query: { metric: 'cost' } }));
        expect(artifact.writes).toEqual([]);
        expect(artifact.layout().items).toMatchObject([{ instance: { bindings: { 'query.metric': { kind: 'value', value: 'cost' } } } }]);
    });

    it('says once, under the page chrome, that the Home cannot be reached while bodies have nothing to show', async () => {
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-unreachable.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json({ error: 'unavailable' }, { status: 503 });
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage initialFilters={{ layoutId: 'costs', period: '7days', metric: 'cost', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId('usage-page.unread.retry')).not.toBeNull());
        await act(async () => { getStorage().setState({ endpointStatus: 'offline', socketStatus: 'disconnected', endpointReason: null, syncError: null }); });
        await waitForHomeGovernance(() => expect(screen.findAllByTestId('home-unreachable').length).toBeGreaterThan(0));
        expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
        // The line takes the header's facts slot: no card is inserted between the header and the views, so the tabs
        // and the last-read bodies keep their place (acceptance #16, 60 px push).
        const header = screen.findAllByType(PageHeader).find(node => node.props.testID === 'usage-page.header')!;
        expect(header.findAll(node => node.props?.testID === 'home-unreachable').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('home-unreachable').filter(node => !header.findAll(inner => inner === node).length)).toHaveLength(0);
        expect(screen.findAllHostsByTestId('usage-page.header.failed')).toHaveLength(0);
        expect(screen.findAllHostsByTestId('usage-page.header.retry')).toHaveLength(0);
        // The cause is said once: the views bar and the area defer to the line.
        expect(screen.findAllByTestId('usage-views.readFailed')).toHaveLength(0);
        expect(screen.findAllByTestId('usage-area.unavailable')).toHaveLength(0);
    });

    it.each([['sources', 'usage-area.widget.sources:group:0:widget:1'], ['plans', 'usage-area.widget.plans:group:0:widget:3']] as const)(
        'holds the cost-basis chip from first paint until accounting answers (%s: N4 at 390, the 40 px drop at 1440)', async (layoutId, widgetTestId) => {
        // The chip followed only Tokens/Cost widgets while pending, but its choices follow every usage read: on Sources it
        // arrived with the first read and pushed the whole page down a phone line (42 px). On Plans, the allowance-only
        // widgets (Capacity, Projections, Resets) said "accounting answered" before Plan fit's accounting had: the row
        // dropped 40 px and came back with the choices. The choices' own owner decides both.
        const plan = connectedPlanFixture();
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: `https://usage-basis-hold-${layoutId}.test`, accountId: 'account-a',
            profile: plan.profile }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                    features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
                }));
                const planResponse = plan.route(request.path);
                if (planResponse) return planResponse;
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return new Promise<Response>(() => {});
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage initialFilters={{ layoutId, period: '7days', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        await waitForHomeGovernance(() => expect(screen.findAllByTestId(widgetTestId).length).toBeGreaterThan(0));
        await flushHookEffects({ cycles: 20 });
        expect(screen.findByType(UsageFilterBar).props.costBasisPending).toBe(true);
        // A read in flight is not a gap: the amber coverage dot waits for an answer.
        expect(screen.findByType(UsageFilterBar).props.coverageIncomplete).toBe(false);
    });

    it.each([
        { layoutId: 'costs', failures: ['scm_read_failed'], retryable: true },
        { layoutId: 'work', failures: ['scm_read_failed'], retryable: true },
        { layoutId: 'work', failures: [RPC_ERROR_CODES.FORBIDDEN], retryable: false, phone: true },
        { layoutId: 'work', failures: [RPC_ERROR_CODES.FORBIDDEN, 'scm_read_failed'], retryable: true },
        { layoutId: 'work', failures: ['scm_read_failed'], retryable: true, targetFailure: 'no-linked-outcomes' },
        { layoutId: 'work', failures: ['scm_read_failed', 'scm_read_failed'], retryable: true, targetFailure: 'overlapping' },
        { layoutId: 'work', failures: [], retryable: true, targetFailure: 'initial-503' },
        { layoutId: 'work', failures: [], retryable: true, targetFailure: 'refresh-503' },
        { layoutId: 'work', failures: [], retryable: false, targetFailure: 'older-home' },
    ] as const)('shows settled Work recovery on $layoutId with Retry $retryable ($failures $targetFailure)', async test => {
        const { layoutId, failures, retryable } = test;
        const phone = 'phone' in test && test.phone;
        const targetFailure = 'targetFailure' in test ? test.targetFailure : undefined;
        const overlapping = targetFailure === 'overlapping';
        const noLinkedOutcomes = targetFailure === 'no-linked-outcomes' || overlapping;
        let targetRefreshFailed = false;
        if (phone) vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const [{ installSessionActionRpcBoundary }, { createHydratedPlainMachineFixture, createPlainMachineReadHttpResponseFixture },
            { publishMachineInventoryForTest }, { ScmWorkEvidenceReadRequestSchema, ScmWorkEvidenceReadResponseSchema },
            { createPlainSessionWithDisplayRecordFixture }, { createSessionReadBatchHttpBoundary }] = await Promise.all([
            import('@/dev/testkit/harness/sessionActionRpcBoundary'), import('@/dev/testkit/fixtures/machineFixtures'),
            import('@/dev/testkit/harness/machinePresence'), import('@happier-dev/protocol/scm'),
            import('@/dev/testkit/fixtures/sessionDisplayFixtures'), import('@/dev/testkit/harness/sessionReadBatchHttpBoundary'),
        ]);
        const deferredWork = layoutId === 'costs' ? createDeferred<void>() : null;
        if (deferredWork) onTestFinished(() => deferredWork.resolve());
        const machineId = `gap-machine-${layoutId}`;
        const read = `gap-read-${layoutId}`;
        const unread = new Map(failures.map((code, index) => [`gap-unread-${index}`, code]));
        const sessions = [read, ...unread.keys()];
        let layoutArtifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        // The daemon replies with one admitted link and the typed cause for each unread Session.
        const workRequests = installSessionActionRpcBoundary(async request => {
            if (deferredWork) await deferredWork.promise;
            return ScmWorkEvidenceReadResponseSchema.parse({ sessions: ScmWorkEvidenceReadRequestSchema.parse(request.params)
            .sessions.map(session => unread.has(session.sessionId) ? { sessionId: session.sessionId, status: 'error', errorCode: unread.get(session.sessionId) }
                : { sessionId: session.sessionId, status: 'partial', pullRequestsRead: true, branchEvidence: [], evidence: noLinkedOutcomes ? [] : [{ sessionId: session.sessionId,
                    turnId: 'turn', repositoryKey: 'repo', checkpointRef: 'checkpoint', checkpointCommitSha: 'a'.repeat(40), commitSha: 'b'.repeat(40),
                    attributionScope: 'no_happier_checkpoint_overlap_observed', pullRequest: { provider: { id: 'forge', kind: 'github', displayName: 'Forge',
                        baseUrl: 'https://github.com', nameWithOwner: 'owner/repo', urlSafety: { allowedSchemes: ['https:'] } }, number: 1, title: 'Linked',
                        url: 'https://github.com/owner/repo/pull/1', baseBranch: 'main', headBranch: 'feature', state: 'merged' } }] }) });
        });
        const nowMs = Date.now();
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const sessionRecordsByPath = new Map(sessions.map(id => [`/v2/sessions/${id}`,
            createPlainSessionWithDisplayRecordFixture({
                id, active: true, activeAt: nowMs, updatedAt: nowMs,
                metadata: { machineId, path: '/repo', host: 'test', homeDir: '/home/test' },
            }),
        ]));
        const sessionReads = createSessionReadBatchHttpBoundary(request => {
            const session = sessionRecordsByPath.get(request.path);
            return session ? Response.json({ session }) : undefined;
        });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: `https://usage-work-gap-${layoutId}.test`, accountId: 'account-a' }],
            route: async request => {
                if (request.path === '/v2/sessions/read-batch') {
                    if (targetFailure === 'older-home') return Response.json({ error: 'not_found' }, { status: 404 });
                    if (targetRefreshFailed || targetFailure === 'initial-503') {
                        return Response.json({ code: 'database_transaction_timeout' }, { status: 503 });
                    }
                }
                const sessionAnswer = await sessionReads.handle(request);
                if (sessionAnswer) return sessionAnswer;
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    const selected = overlapping ? UsageAnalyticsQueryRequestSchema.parse(request.body).filters?.sessionIds : undefined;
                    const contributions = sessions.filter(id => !selected || selected.includes(id)).map(sessionId => ({
                        id: `cost-${sessionId}`, observedAtMs: nowMs - 60_000, sessionId, turnId: 'turn' as string | null,
                        agentId: null, modelId: null, machineId: null, projectKey: null, workspaceId: null, source: null,
                        tokens: accounting.totals.tokens, cost: accounting.totals.cost,
                    }));
                    if (noLinkedOutcomes) contributions.push({ ...contributions[0]!, id: 'no-turn-cost', turnId: null });
                    return Response.json({ ...accounting, contributions });
                }
                if (request.path === '/v2/usage/query-batch') return undefined;
                if (request.path.startsWith('/v1/artifacts') && layoutArtifact) return layoutArtifact.request(request.url, {
                    method: request.method, body: request.body === undefined ? undefined : JSON.stringify(request.body),
                });
                return createPlainMachineReadHttpResponseFixture(request.path, { method: request.method,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }, 'account-a', { activeAt: nowMs, presenceProtocolVersion: 1 })
                    ?? artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        const scope = { serverId: server.id, accountId: 'account-a' };
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        if (overlapping) {
            publishAppliedActiveServerRuntimeAvailability(true);
            const surface: WidgetSurfaceRefV1 = { ...scope, owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId } };
            const followed = Object.fromEntries(['period', 'agents', 'machines', 'projects', 'sources', 'session', 'costBasis']
                .map(slot => [slot, { kind: 'context' as const, slot }]));
            const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [
                { kind: 'widget', instance: { v: 1, id: 'all-work', definition: { kind: 'builtin', id: 'usage_project_ledger' },
                    bindings: { ...followed, metric: { kind: 'value', value: 'tokens' } } } },
                { kind: 'widget', instance: { v: 1, id: 'selected-work', definition: { kind: 'builtin', id: 'usage_project_ledger' },
                    bindings: { ...followed, metric: { kind: 'value', value: 'tokens' },
                        session: { kind: 'value', value: sessions.slice(0, 2) } } } },
            ] });
            layoutArtifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
                kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
                buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
            layoutArtifact.seed(layout);
        }
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        await publishMachineInventoryForTest(scope, [createHydratedPlainMachineFixture({ id: machineId, accountId: 'account-a',
            machine: { activeAt: nowMs, presenceProtocolVersion: 1 } })]);
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage initialFilters={{ layoutId, period: '7days', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        if (deferredWork) {
            const outcomesId = 'usage-area.widget.costs:group:0:widget:5';
            const { UsageOutcomesWidget } = await import('./widgets/UsageOutcomesWidget');
            await waitForHomeGovernance(() => {
                expect(workRequests).toHaveLength(1);
                expect(screen.findAllByType(UsageCostFactsWidget)[0]?.props.slice.accounting?.totals.eventCount).toBeGreaterThan(0);
                expect(screen.findByTestId(`${outcomesId}.frame`)).toBeNull();
                expect(screen.findByTestId('usage-page.header.reading')).toBeNull();
            });
            deferredWork.resolve();
            await waitForHomeGovernance(() => expect(screen.findAllByType(UsageOutcomesWidget)[0]?.props.slice.work?.outcomes)
                .toEqual([expect.objectContaining({ pullRequest: expect.objectContaining({ number: 1 }) })]));
            expect(workRequests).toHaveLength(1);
        }
        // Every visible Work Retry, by test ID: the header's, or one at a ledger total.
        const retries = () => [...new Set(screen.findAll(node => typeof node.props?.testID === 'string'
            && (node.props.testID === 'usage-page.header.retry' || node.props.testID.endsWith('.workRetry'))).map(node => node.props.testID as string))];
        const notice = () => screen.findAllByType(SurfaceFreshnessLine).find(line =>
            line.props.testID?.startsWith('usage-page.header.') && line.props.asOf != null);
        const details = () => notice()?.props.actions?.find((action: SurfaceFreshnessAction) => action.testID?.endsWith('.detail')) as SurfaceFreshnessAction | undefined;
        const openDetails = async () => {
            const action = details();
            expect(action).toBeDefined();
            await act(async () => { action!.onPress(); });
        };
        if (overlapping) {
            await waitForHomeGovernance(() => {
                const ledgers = screen.findAllByType(UsageProjectLedgerWidget);
                const failedCounts = ledgers.map(ledger => {
                    const { sources }: UsageQueryResultSlice = ledger.props.slice;
                    return sources.find(source => source.source === 'work')?.unreadSessions?.failed;
                });
                expect(failedCounts.sort(), screen.getTextContent()).toEqual([1, 2]);
                expect(details()).toBeDefined();
            });
            expect(retries()).toEqual(['usage-page.header.retry']);
            await openDetails();
            const expanded = openedHeaderReasons(screen).join('\n');
            const missingTurn = t('usage.board.work.reason_missing_turn');
            expect(expanded?.split(missingTurn)).toHaveLength(2);
            for (const count of [1, 2]) {
                expect.soft(expanded).not.toContain(t('usage.board.work.workUnreadOther', { count, formattedCount: String(count) }));
            }
            expect(expanded).toContain(t('usage.board.work.workUnreadOtherSome'));
            return;
        }
        if (targetFailure === 'older-home') {
            const newer = t('usage.board.page.coverageNeedsNewerServer', { sources: usageSourceTitle('work') });
            await waitForHomeGovernance(() => expect(details()).toBeDefined());
            expect(screen.getTextContent()).not.toContain(newer);
            await openDetails();
            expect(screen.getTextContent()).toContain(newer);
            expect(retries()).toEqual([]);
            return;
        }
        if (targetFailure === 'initial-503' || noLinkedOutcomes) {
            const { UsageOutcomesWidget } = await import('./widgets/UsageOutcomesWidget');
            const ledger = () => screen.findAllByType(UsageProjectLedgerWidget)[0];
            const outcomes = () => screen.findAllByType(UsageOutcomesWidget)[0];
            await waitForHomeGovernance(() => {
                expect(ledger()?.props.slice.sources).toContainEqual(expect.objectContaining({
                    source: 'work', status: noLinkedOutcomes ? 'partial' : 'error',
                }));
                expect(outcomes()).toBeUndefined();
                expect(details()).toBeDefined();
            });
            expect(retries()).toEqual(['usage-page.header.retry']);
            const dependency = t('usage.board.page.workAppearsWhenRead');
            expect(screen.getTextContent()).not.toContain(dependency);
            expect(notice()?.props.reason).toBe(t('usage.board.sources.coverageUnknown'));
            if (!noLinkedOutcomes) {
                expect(ledger()!.props.slice.workSummary).toBeUndefined();
                await openDetails();
                expect(screen.getTextContent()).toContain(dependency);
                return;
            }
            const missingTurn = t('usage.board.work.reason_missing_turn');
            const work: UsageQueryResultSlice['work'] = ledger()!.props.slice.work;
            expect(work?.allocations.map(row => row.reason)).toContain('missing_turn');
            expect(screen.getTextContent()).not.toContain(missingTurn);
            await openDetails();
            expect(screen.getTextContent()).toContain(dependency);
            expect(openedHeaderReasons(screen)).toContain(`${t('usage.widgets.usage_project_ledger')}: ${missingTurn}`);
            expect(screen.getTextContent()).toContain(t('usage.board.work.workUnreadOther', { count: 1, formattedCount: '1' }));
            return;
        }
        if (targetFailure === 'refresh-503') {
            const { UsageOutcomesWidget } = await import('./widgets/UsageOutcomesWidget');
            const outcome = () => screen.findAllByType(UsageOutcomesWidget)[0];
            const linked = [expect.objectContaining({ pullRequest: expect.objectContaining({ number: 1, title: 'Linked' }) })];
            await waitForHomeGovernance(() => expect(outcome()?.props.slice.work?.outcomes).toEqual(linked));
            targetRefreshFailed = true;
            await act(async () => { await outcome()!.props.model.refresh(); });
            await waitForHomeGovernance(() => expect(outcome()?.props.slice.sources).toContainEqual(expect.objectContaining({
                source: 'work', status: 'stale', errorCode: 'database_transaction_timeout',
            })));
            expect(outcome()?.props.slice.work?.outcomes).toEqual(linked);
            expect(retries()).toEqual(['usage-page.header.retry']);
            return;
        }
        const witnessed = t('usage.board.page.coverageWitnessed', { sources: usageSourceTitle('work') });
        await waitForHomeGovernance(() => {
            expect(details()).toBeDefined();
            expect(retries()).toEqual(retryable ? ['usage-page.header.retry'] : []);
        });
        await openDetails();
        expect(screen.getTextContent()).toContain(witnessed);
        expect(screen.getTextContent()).not.toContain(t('usage.board.page.workNotRead'));
    });

    it.each([1280, 390])('settles one failed Usage batch and renders one explicit Retry at %ipx', async width => {
        let attempts = 0;
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-read-retry.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
                : request.path === '/v2/usage/query-batch' && ++attempts === 1
                    ? Response.json({ error: 'service_unavailable' }, { status: 503 })
                : request.path === '/v2/usage/query' ? Response.json(accounting)
                : request.path === '/v2/usage/query-batch' ? undefined
                : artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><UsageWidgetPage initialFilters={{ layoutId: 'costs', period: '7days', metric: 'cost', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>, width);
        const retryFact = () => screen.findHostByTestId('usage-page.unread.retry');
        await waitForHomeGovernance(() => expect(retryFact()).not.toBeNull());
        expect(screen.findAllHostsByTestId('usage-page.header.failed')).toHaveLength(0);
        expect(screen.findByTestId('usage-page.header.retry')).toBeNull();
        expect(screen.findByType(PageHeader).props.meta, 'the notice replaces the facts line').toBeUndefined();
        await flushHookEffects({ cycles: 20 });
        expect(attempts).toBe(1);
        const command = reader!.readCurrentUiContext()!.commands.find(command => command.title === t('usage.board.page.retryRead'));
        expect(command, 'the visible read Retry has a mounted command').toBeDefined();
        await screen.pressByTestIdAsync('usage-page.unread.retry');
        await waitForHomeGovernance(() => expect(screen.findAllByType(UsageCostFactsWidget)[0]?.props.slice.accounting?.totals).toEqual(totals));
        await flushHookEffects({ cycles: 20 });
        expect(attempts).toBe(2);
        expect(retryFact()).toBeNull();
        expect(reader!.readCurrentUiContext()!.commands.find(row => row.id === command!.id)).toBeUndefined();
    });

    it('discloses a Home Activity credential refusal without offering Retry', async () => {
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-activity-scope.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
                : request.path === '/v2/usage/query' ? Response.json(accounting)
                : request.path === '/v2/usage/query-batch' ? undefined
                : request.path === USAGE_SESSION_EVIDENCE_PATH
                    ? Response.json({ error: 'credential_scope_denied' }, { status: 403 })
                    : artifacts.handle(request.url.toString(), { method: request.method })
                        ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort />
                <UsageWidgetPage initialFilters={{ layoutId: 'how-you-work', period: '7days', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        await waitForHomeGovernance(() => {
            expect(screen.findHostByTestId('usage-page.header.scopeRefused')).not.toBeNull();
        });
        expect(screen.getTextContent()).toContain(t('usage.board.page.scopeReadRefused'));
        expect(screen.findHostByTestId('usage-page.header.retry')).toBeNull();
        expect(screen.findHostByTestId('usage-page.header.historyAction')).toBeNull();
        expect(reader!.readCurrentUiContext()!.commands.some(command => command.title === t('usage.board.page.retryRead'))).toBe(false);
    });

    it.each(['request-wide refusal', 'ordinary partial'] as const)('reads scoped Coach transcripts on request and returns to settled Overview with a %s', async variant => {
        const refused = variant === 'request-wide refusal';
        const nowMs = 1_710_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
        const id = 'admitted-before-transcripts';
        const sessions = new Map(Array.from({ length: 1_000 }, (_, index) => {
            const sessionId = index === 0 ? id : `other-session-${index}`;
            return [sessionId, createPlainSessionWithDisplayRecordFixture({ id: sessionId, seq: 1, active: false,
                createdAt: nowMs - 1000, updatedAt: nowMs - 100 })];
        }));
        const machines = Array.from({ length: 600 }, (_, index) => createPlainMachineRowFixture({
            id: `coach-machine-${index}`, accountId: 'account-a',
        }));
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const transcriptRequests: Array<readonly string[]> = [];
        const transcriptPath = `${USAGE_SESSION_EVIDENCE_PATH} (transcript)`;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-late-refusal.test', accountId: 'account-a' }],
            route: request => {
                const demands = request.path === USAGE_SESSION_EVIDENCE_PATH
                    ? UsageSessionEvidenceRequestSchema.parse(request.body).requests : undefined;
                const readsTranscript = demands?.some(demand => demand.query.includeTranscriptEvidence);
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v1/machines') return Response.json(machines);
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (demands) {
                    const selected = demands.map(demand => ({ query: demand.query, sessionIds: (demand.sessionIds
                        ?? demand.candidateSessionIds ?? [...sessions.keys()]).filter(sessionId => sessions.has(sessionId)
                        && (!demand.query.session || demand.query.session.includes(sessionId))) }));
                    if (readsTranscript) {
                        transcriptRequests.push(selected.filter(row => row.query.includeTranscriptEvidence).flatMap(row => row.sessionIds));
                        if (refused) return Response.json({ error: 'credential_scope_denied' }, { status: 403 });
                    }
                    return Response.json({ requests: selected, results: [...new Set(selected.flatMap(row => row.sessionIds))].map(sessionId => ({
                        sessionId,
                        detail: { status: 200, body: { session: sessions.get(sessionId)! } },
                        turns: { status: 200, body: { v: 1, sessionId, updatedAt: nowMs, turns: [{
                            turnId: 'turn', agentId: 'codex', status: 'completed', startedAt: nowMs - 900,
                            terminalAt: nowMs - 600, updatedAt: nowMs,
                        }] } }, ...(readsTranscript ? { messageEvidence: { acceptedInputs: [] }, messagesComplete: false } : {}),
                    })) });
                }
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const { captureUiUsageQueryAccountContext, getUiUsageHistoryState } = await import('@/sync/api/account/usageQueryResource');
        const overviewId = buildWidgetSurfaceArtifactIdV1({ serverId: server.id, accountId: 'account-a',
            owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'overview' } });
        const layoutReadPath = 'Overview layout read';
        const element = <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort />
                <UsageWidgetPage initialFilters={resolveUsagePageInitialFilters({
                    layoutId: 'overview', period: 'today', scope: JSON.stringify({ session: [id] }),
                })} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>;
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const select = async (screen: Awaited<ReturnType<typeof renderScreen>>, view: 'overview' | 'coach') => {
            await act(async () => screen.findByType(WidgetAreaLayoutBar).props.onSelect(view));
        };
        await expectHomePageReadCosts({
            home: { get requests() {
                return home!.httpRequests.map(request => {
                    if (request.path === '/v1/artifacts/read'
                        && ArtifactReadBatchHttpInputV1Schema.parse(request.body).artifactIds.includes(overviewId)) return { path: layoutReadPath };
                    if (request.method === 'GET' && request.path === `/v1/artifacts/${overviewId}`) return { path: layoutReadPath };
                    if (request.path === USAGE_SESSION_EVIDENCE_PATH
                        && UsageSessionEvidenceRequestSchema.parse(request.body).requests.some(demand => demand.query.includeTranscriptEvidence))
                        return { path: transcriptPath };
                    return request;
                });
            } },
            mount: () => renderMeasuredPage(element),
            cold: { [transcriptPath]: 0, [layoutReadPath]: 1 },
            returning: { [transcriptPath]: 0, [layoutReadPath]: 0 },
            // Machine presence and Session transcript retention have local timers in this census.
            checkIdleTimers: false,
            settled: screen => {
                const summary = screen.findAllByType(UsagePeriodSummaryWidget)[0]?.props.slice;
                expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('overview');
                expect(summary?.howYouWork?.intervals?.agentTimeMs).toBe(300);
                expect(screen.findAllByType(UsageCoachWidget)[0]?.props.slice.coach).toBeDefined();
            },
            leave: async screen => {
                await select(screen, 'coach');
                const coach = () => screen.findByType(UsageCoachWidget).props;
                const historyAction = 'usage-page.header.historyAction';
                await waitForHomeGovernance(() => expect(screen.findHostByTestId(historyAction)).not.toBeNull());
                expect(transcriptRequests).toEqual([]);
                await screen.pressByTestIdAsync(historyAction);
                await waitForHomeGovernance(() => {
                    const context = captureUiUsageQueryAccountContext(credentials)!;
                    const state = getUiUsageHistoryState(context, coach().slice.shownQuery);
                    if (refused) expect(state).toMatchObject({ status: 'partial', errorCode: 'credential_scope_denied' });
                    else expect(state).toMatchObject({ progress: { notRead: 1 } });
                    expect(transcriptRequests).toEqual([[id]]);
                    expect(state.status).not.toBe('reading');
                });
                expect(transcriptRequests).toEqual([[id]]);
                const checks = `${coach().testID}.checks`;
                const checksHeader = `${checks}-header`;
                await screen.pressByTestIdAsync(checksHeader);
                expect(screen.findHostByTestId(checksHeader)?.props.accessibilityState?.expanded).toBe(true);
                expect(screen.findHostByTestId(`${checks}.list`)).not.toBeNull();
                for (const capability of ['file_identity_version_reads', 'compaction_events', 'loop_operation_outcomes'] as const) {
                    expect(screen.getTextContent()).toContain(t(`usage.board.coach.capability_${capability}`));
                }
                if (refused) {
                    expect(screen.findHostByTestId('usage-page.header.retry')).toBeNull();
                    expect(screen.findHostByTestId(historyAction)).toBeNull();
                    const details = screen.findAllByType(TechnicalDetailsDisclosure)
                        .find(node => node.props.testID === 'usage-page.header.scopeRefused.technicalDetails');
                    expect(details?.props.lines).toContainEqual(expect.objectContaining({ value: 'credential_scope_denied' }));
                } else {
                    expect(screen.findHostByTestId('usage-page.header.scopeRefused')).toBeNull();
                }
                await screen.pressByTestIdAsync(checksHeader);
                expect(screen.findHostByTestId(checksHeader)?.props.accessibilityState?.expanded).toBe(false);
                expect(transcriptRequests).toEqual([[id]]);
            },
            returnTo: screen => select(screen, 'overview'),
        });
        expect(transcriptRequests).toEqual([[id]]);
    });

    it.each(['Period summary only', 'compact Overview', 'full Coach', 'foreign Session pin'] as const)('scopes Read now for unconverted Today history in %s', async view => {
        const nowMs = 1_710_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
        const { SessionSystemRecordStoredUpsertRequestSchema } = await import('@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes');
        const id = 'unconverted-history';
        const session = createPlainSessionWithDisplayRecordFixture({ id, seq: 1, active: false, createdAt: nowMs - 1000, updatedAt: nowMs - 100 });
        const foreignPin = view === 'foreign Session pin';
        const fullCoach = view === 'full Coach';
        const summaryOnly = foreignPin || view === 'Period summary only';
        const layoutId = foreignPin ? USAGE_SESSION_WIDGET_PRESET_ID : summaryOnly ? 'summary-only' : fullCoach ? 'coach' : 'overview';
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        let layoutArtifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        const transcriptRequests: Array<readonly string[]> = [];
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-compact-history.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (request.path === `/v2/sessions/${id}/system-records` && request.method === 'PUT') {
                    const write = SessionSystemRecordStoredUpsertRequestSchema.parse(request.body);
                    return Response.json({ record: { ...write, id: 'sysrec_1', revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
                        createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() } });
                }
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const { requests } = UsageSessionEvidenceRequestSchema.parse(request.body);
                    const selected = requests.map(row => ({ query: row.query, sessionIds: row.sessionIds ?? [id] }));
                    const transcript = selected.filter(row => row.query.includeTranscriptEvidence);
                    if (transcript.length) transcriptRequests.push(transcript.flatMap(row => row.sessionIds));
                    return Response.json({ requests: selected, results: [{ sessionId: id,
                        detail: { status: 200, body: { session } },
                        turns: { status: 200, body: { v: 1, sessionId: id, updatedAt: nowMs, turns: [{ turnId: 'turn', agentId: 'codex',
                            status: 'completed', startedAt: nowMs - 900, terminalAt: nowMs - 600, updatedAt: nowMs }] } },
                        ...(transcript.length ? { messagesComplete: true, messageEvidence: { coach: { detail: { coverage: 'complete',
                            mcpUsage: [{ v: 1, evidenceId: 'binding-window', sessionId: id, turnId: 'turn', observedAtMs: nowMs - 600,
                                window: { startMs: nowMs - 900, endMs: nowMs - 600 }, coverage: 'complete', bindings: [{ serverId: 'mcp-server',
                                    bindingId: 'binding', bindingRevision: 20, serverRevision: 10, catalogRevision: 40, toolCallCount: 0, schemaBytes: null }] }],
                        } } } } : {}),
                    }] });
                }
                if (layoutArtifact && request.path.startsWith('/v1/artifacts')) {
                    return layoutArtifact.request(request.url, { method: request.method, body: JSON.stringify(request.body) });
                }
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        if (summaryOnly) {
            const surface: WidgetSurfaceRefV1 = { serverId: server.id, accountId: 'account-a',
                owner: { kind: 'corePage', pageId: 'usage', area: foreignPin ? USAGE_SESSION_WIDGET_AREA : 'main', layoutId } };
            const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [{ kind: 'widget', instance: {
                v: 1, id: 'summary', definition: { kind: 'builtin', id: 'usage_period_summary' },
                bindings: { metric: { kind: 'value', value: 'tokens' }, period: { kind: 'context', slot: 'period' },
                    costBasis: { kind: 'context', slot: 'costBasis' },
                    session: foreignPin ? { kind: 'value', value: [id] } : { kind: 'context', slot: 'session' } },
            } }] });
            layoutArtifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
                kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
                buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
            layoutArtifact.seed(layout);
        }
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider><CurrentContextPort />
                <UsageWidgetPage sessionId={foreignPin ? 'opened-session' : undefined}
                    initialFilters={resolveUsagePageInitialFilters({ layoutId, period: 'today', scope: JSON.stringify({ session: [id] }) })} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const coach = () => screen.findAllByType(UsageCoachWidget)[0]?.props;
        const mcpEvaluation = () => {
            const detail: UsageQueryResultSlice['coach'] = coach()?.slice.coach;
            return detail?.evaluations.find(row => row.detectorId === 'mcp_overhead');
        };
        const finding = () => screen.findHostByTestId(`${coach()?.testID}.finding.mcp_overhead`);
        await waitForHomeGovernance(() => {
            if (fullCoach) expect(coach()?.slice.howYouWork?.intervals?.agentTimeMs).toBe(300);
            else expect(screen.findByType(UsagePeriodSummaryWidget).props.slice.howYouWork?.intervals?.agentTimeMs).toBe(300);
            if (summaryOnly) expect(coach()).toBeUndefined();
        });
        expect(transcriptRequests).toEqual([]);
        if (!summaryOnly) expect(mcpEvaluation()).toMatchObject({ status: 'insufficient_evidence' });
        expect(finding()).toBeNull();
        const action = 'usage-page.header.historyAction';
        if (foreignPin) {
            expect(screen.findByType(UsagePeriodSummaryWidget).props.slice.shownQuery.session).toEqual([id]);
            expect(screen.findHostByTestId(action)).toBeNull();
            return;
        }
        await waitForHomeGovernance(() => {
            expect(screen.findHostByTestId(action)).not.toBeNull();
            expect(screen.getTextContent()).toContain(t('usage.board.page.historyNotRead', { count: '1' }));
            expect(screen.getTextContent()).toContain(t('usage.board.page.historyReadNow'));
        });
        await screen.pressByTestIdAsync(action);
        await waitForHomeGovernance(() => {
            expect(transcriptRequests).toEqual([[id]]);
            expect(screen.findHostByTestId(action)).toBeNull();
            if (!summaryOnly) {
                expect(mcpEvaluation()).toMatchObject({ status: 'finding', finding: { summaryCode: 'unused_mcp_binding_observed' } });
                expect(finding()).not.toBeNull();
            }
        });
        if (fullCoach) {
            const findingId = `${coach()?.testID}.finding.mcp_overhead`;
            await screen.pressByTestIdAsync(`${findingId}.why-header`);
            expect(screen.findHostByTestId(`${findingId}.evidence`)).not.toBeNull();
            expect(transcriptRequests).toEqual([[id]]);
        }
    });

    it.each([
        { cause: 'quota', width: 1440 },
        { cause: 'one unread allowance among eleven read', width: 1440 },
        { cause: 'quota and accounting', width: 1440 },
        { cause: 'ownership refusal', width: 1440 },
        { cause: 'ownership refusal', width: 390 },
        { cause: 'ownership refusal with two Limits', width: 1440 },
        { cause: 'ownership refusal and saved Views failure', width: 1440 },
    ] as const)('owns the Plans read notice for $cause at $width px', async ({ cause, width }) => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        let failed = true;
        const partialAllowances = cause === 'one unread allowance among eleven read';
        const accountingFails = cause === 'quota and accounting';
        const viewsFail = cause === 'ownership refusal and saved Views failure';
        const twoLimits = cause === 'ownership refusal with two Limits';
        let ownershipRefused = cause === 'ownership refusal' || twoLimits || viewsFail;
        let layoutArtifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        let ownershipReads = 0;
        let savedViewsFailed = viewsFail;
        let savedViewsReads = 0;
        const nowMs = Date.now();
        const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
        const source = { bindingKind: 'account' as const, ref };
        const recordKey = { providerId: 'codex', accountSubjectId: ref.accountId, subjectKind: 'account', quotaScope: 'account' } as const;
        const record = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'codex', accountSubject: { kind: 'providerSubject', id: ref.accountId }, observedAtMs: nowMs, fetchedAtMs: nowMs,
            staleAfterMs: 600_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_empty', meters: [] });
        const otherAccounts = partialAllowances ? Array.from({ length: 11 }, (_, i) => {
            const accountId = `read-${i}`;
            const accountRef = { ...ref, accountId };
            const key = { ...recordKey, accountSubjectId: accountId };
            return {
                ref: accountRef,
                source: { ...source, ref: accountRef },
                record: ProviderAccountUsageSnapshotV1Schema.parse({ ...record, recordKey: key,
                    recordId: buildProviderAccountUsageRecordId(key), accountSubject: { kind: 'providerSubject', id: accountId },
                    state: 'loaded_data', meters: [{ meterId: 'weekly', label: 'Weekly', usedPct: 40, utilizationPct: 40,
                        used: null, limit: null, unit: 'count', status: 'ok', resetsAt: nowMs + 86_400_000,
                        resetAtMs: nowMs + 86_400_000, windowDurationMs: 7 * 86_400_000 }] }),
            };
        }) : [];
        const resolveAllowance = (requested: QualifiedConnectedServiceUsageSourceV4 | null) => {
            const account = requested?.bindingKind === 'account'
                ? otherAccounts.find(candidate => candidate.ref.accountId === requested.ref.accountId) : undefined;
            return account ? { source: account.source, recordId: account.record.recordId,
                providerAccountId: account.ref.accountId, fetchedAt: nowMs, staleAfterMs: record.staleAfterMs }
                : { source, recordId: record.recordId, providerAccountId: ref.accountId, fetchedAt: nowMs, staleAfterMs: record.staleAfterMs };
        };
        const readAllowance = (recordId: string) => {
            const account = otherAccounts.find(candidate => candidate.record.recordId === recordId);
            if (failed && !account) return 'read_failed' as const;
            return { content: { t: 'plain' as const, v: account?.record ?? record },
                metadata: { fetchedAt: nowMs, staleAfterMs: record.staleAfterMs, status: 'ok' as const }, sources: [account?.source ?? source] };
        };
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-plans-read-retry.test', accountId: 'account-a',
            profile: { connectedAccountsV4: [ref, ...otherAccounts.map(account => account.ref)].map(accountRef => ({
                ref: accountRef, status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
                credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] })) } }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                    features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
                }));
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return failed && accountingFails
                    ? Response.json({ error: 'unavailable' }, { status: 503 }) : Response.json(accounting);
                if (request.path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || request.path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1)
                    return Response.json({ status: 'deleted', revision: 1 });
                if (request.path === '/v4/connect/qualified/provider-account-usage/sources/resolve') {
                    ownershipReads += 1;
                    const requested = partialAllowances ? parseQualifiedConnectedAccountV4StructuredQueryValue(
                        QualifiedConnectedServiceUsageSourceResolveV4Schema, request.url.searchParams.get('source')) : null;
                    return ownershipRefused ? Response.json({ error: 'ownership_unproven' }, { status: 409 })
                        : Response.json(resolveAllowance(requested));
                }
                const coverage = serveProviderUsageCoverage(request, {
                    resolve: requested => {
                        ownershipReads += 1;
                        return ownershipRefused ? { error: 'ownership_unproven' } : resolveAllowance(requested);
                    },
                    readRecord: readAllowance,
                });
                if (coverage) return coverage;
                if (request.path === '/v4/connect/qualified/provider-account-usage/record') {
                    const record = readAllowance(request.url.searchParams.get('recordId')!);
                    return record === 'read_failed'
                        ? Response.json({ error: 'provider_account_usage_read_failed' }, { status: 503 }) : Response.json(record);
                }
                if (request.path === '/v4/connect/qualified/provider-account-usage/history') {
                    if (request.method === 'PUT') {
                        ProviderAccountUsagePageProjectionWriteV1Schema.parse(request.body);
                        return Response.json({ success: true });
                    }
                    const query = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedProviderAccountUsageHistoryRequestV4Schema,
                        request.url.searchParams.get('query'));
                    return 'projection' in query ? Response.json({ projection: null, complete: false }) : Response.json({ entries: [], nextCursor: null });
                }
                if (request.path === '/v4/connect/qualified/provider-account-usage/day-summaries') return Response.json({ summaries: [], missingDays: [] });
                if (request.path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                if (request.path === '/v1/artifacts' && request.method === 'GET' && request.url.searchParams.get('kind') === 'widget_area_layout') {
                    savedViewsReads += 1;
                    if (savedViewsFailed) return Response.json({ error: 'database_transaction_timeout' }, { status: 503 });
                }
                if (layoutArtifact && request.path.startsWith('/v1/artifacts'))
                    return layoutArtifact.request(request.url, { method: request.method, body: JSON.stringify(request.body) });
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const firstLimits = 'limits-z';
        const secondLimits = 'limits-a';
        if (twoLimits) {
            const surface: WidgetSurfaceRefV1 = { serverId: server.id, accountId: 'account-a',
                owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'plans' } };
            const group = createUsageWidgetPresets().find(preset => preset.id === 'plans')?.items[0];
            if (group?.kind !== 'group') throw new Error('Expected the Plans preset group');
            const limits = group.children[0]!;
            const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [firstLimits, secondLimits]
                .map(id => ({ ...limits, instance: { ...limits.instance, id } })) });
            layoutArtifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
                kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
                buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
            layoutArtifact.seed(layout);
        }
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><UsageWidgetPage initialFilters={{ layoutId: 'plans', period: '7days', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>, width);
        const retryControls = () => screen.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === t('common.retry'));
        const retryIds = () => retryControls().map(node => node.props.testID);
        const limitsRetryId = (id: string) => `usage-area.widget.${id}.body.state.reason-action`;
        let limitsRetry = limitsRetryId(twoLimits ? firstLimits : 'plans:group:0:widget:0');
        const noticeId = 'usage-page.header.failed';
        const ownershipCauses = () => screen.getTextContent().match(/confirm (?:account )?ownership/gi) ?? [];
        if (ownershipRefused) {
            // Wait for the real source refusal to reach Limits before inspecting page chrome.
            await waitForHomeGovernance(() => expect(retryIds()).toContain(limitsRetry));
            if (viewsFail) {
                await waitForHomeGovernance(() => expect(screen.findHostByTestId('usage-page.header.viewsRetry')).not.toBeNull());
                expect(screen.findHostByTestId('usage-page.header.viewsFailed-text')?.props.accessibilityLabel)
                    .toContain(t('usage.board.page.viewsReadFailed'));
                expect(retryIds()).toEqual(['usage-page.header.viewsRetry', limitsRetry]);
                const readsBeforeRetry = savedViewsReads;
                savedViewsFailed = false;
                await screen.pressByTestIdAsync('usage-page.header.viewsRetry');
                await waitForHomeGovernance(() => {
                    expect(savedViewsReads).toBeGreaterThan(readsBeforeRetry);
                    expect(screen.findHostByTestId('usage-page.header.viewsFailed')).toBeNull();
                });
            }
            expect.soft(ownershipCauses()).toHaveLength(1);
            expect.soft(screen.findHostByTestId(noticeId)).toBeNull();
            expect(retryIds()).toEqual([limitsRetry]);

            if (twoLimits) {
                expect(screen.getTextContent()).toContain(t('usage.board.plans.capacityNoneConnectedPromise'));
                const menu = screen.findAllByType(ItemRowActions)
                    .find(node => node.props.overflowTriggerTestID === `usage-area.widget.${firstLimits}.menuTrigger`);
                const actions: ItemRowActionsProps['actions'] | undefined = menu?.props.actions;
                const removeLimits = actions?.find(action => action.id === 'remove')?.onPress;
                if (!removeLimits) throw new Error('Expected a working Remove action on the leading Limits card');
                await act(async () => { removeLimits(); });
                limitsRetry = limitsRetryId(secondLimits);
                await waitForHomeGovernance(() => {
                    expect(screen.findHostByTestId(`usage-area.widget.${firstLimits}`)).toBeNull();
                    expect(ownershipCauses()).toHaveLength(1);
                    expect(retryIds()).toEqual([limitsRetry]);
                });
            }

            const readsBeforeRetry = ownershipReads;
            ownershipRefused = false;
            failed = false;
            await screen.pressByTestIdAsync(limitsRetry);
            await waitForHomeGovernance(() => {
                expect(ownershipReads).toBeGreaterThan(readsBeforeRetry);
                expect(ownershipCauses()).toHaveLength(0);
                expect(retryIds()).toHaveLength(0);
            });
            return;
        }
        if (partialAllowances) {
            const header = () => {
                const props = screen.findAllByType(SurfaceFreshnessLine).find(line =>
                    line.props.testID?.startsWith('usage-page.header.') && line.props.asOf != null)?.props;
                return props && { reason: props.reason, glyph: props.glyph, tone: props.tone };
            };
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain(t('usage.board.plans.capacityAccounts', { count: 11 }));
                expect(retryIds()).toContain('usage-page.header.retry');
                expect(header()).toBeDefined();
            });
            const plansHeader = header();
            await act(async () => screen.findByType(WidgetAreaLayoutBar).props.onSelect('sources'));
            await waitForHomeGovernance(() => {
                expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('sources');
                expect(header()).toEqual(plansHeader);
            });
            return;
        }
        const pageRetry = accountingFails ? 'usage-page.unread.retry' : 'usage-page.header.retry';
        await waitForHomeGovernance(() => {
            if (accountingFails) {
                expect(screen.findHostByTestId('usage-page.unread')).not.toBeNull();
                expect(screen.findByTestId('usage-page.cards')?.props.accessibilityElementsHidden).toBe(true);
                expect(screen.findHostByTestId('usage-page.header.retry')).toBeNull();
                expect(retryIds()).toContain(pageRetry);
            } else {
                expect(screen.findHostByTestId(noticeId)).toBeNull();
                // Limits says its siblings' "Not read"; the header's Retry is the one recovery (USAGE 346 D15).
                expect(retryIds()).toEqual([pageRetry]);
                expect(screen.findHostByTestId(limitsRetry.replace(/\.reason-action$/, '.notRead'))).not.toBeNull();
                const pageRetryTitle = t('usage.board.page.retryRead');
                const retries = reader!.readCurrentUiContext()!.commands
                    .filter(command => command.title === pageRetryTitle || command.title === t('common.retry'));
                expect(retries.map(command => command.title)).toEqual([pageRetryTitle]);
            }
        });
        if (!accountingFails) {
            const notice = () => screen.findAllByType(SurfaceFreshnessLine).find(line =>
                line.props.testID?.startsWith('usage-page.header.') && line.props.asOf != null);
            const details = notice()?.props.actions?.find((action: SurfaceFreshnessAction) => action.testID?.endsWith('.detail')) as SurfaceFreshnessAction | undefined;
            expect(details).toBeDefined();
            await act(async () => { details!.onPress(); });
            expect(openedHeaderReasons(screen).join('\n')).toContain(usageSourceTitle('quota'));
        }
        failed = false;
        await screen.pressByTestIdAsync(pageRetry);
        await waitForHomeGovernance(() => {
            expect(screen.findHostByTestId('usage-page.unread')).toBeNull();
            expect(screen.findByTestId('usage-page.cards')?.props.accessibilityElementsHidden).toBe(false);
            expect(screen.findHostByTestId(`${noticeId}-text`)?.props.accessibilityLabel).toBeUndefined();
            expect(retryIds()).toHaveLength(0);
        });
    });

    it.each(['unscoped', 'Team Session', 'Session switch'] as const)('shows Plans without a personally connected service for %s Usage', async scope => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        const sessionId = 'team-quota-session';
        const firstSessionId = 'without-team-quota';
        let secondReadStarted = false;
        const releaseSecondRead = createDeferred<void>();
        let layoutBoundary: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        const resourceId = 'team-quota-resource';
        const now = Date.now();
        const scopedReads: string[] = [];
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-plans-none.test', accountId: 'account-a',
            profile: { connectedAccountsV4: [] } }],
            route: async request => {
                if (layoutBoundary && request.path.startsWith('/v1/artifacts'))
                    return layoutBoundary.request(request.url, { method: request.method, body: JSON.stringify(request.body) });
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                    features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
                }));
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (request.path === PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) {
                    const { queries } = request.body as { queries: { teamQuotaForSession?: { sessionId: string } }[] };
                    if (scope === 'Session switch' && queries.some(query => query.teamQuotaForSession?.sessionId === sessionId)) {
                        secondReadStarted = true;
                        await releaseSecondRead.promise;
                    }
                    const frames = queries.map(({ teamQuotaForSession }, index) => {
                        if (!teamQuotaForSession) return { index, kind: 'read_failed' };
                        scopedReads.push(teamQuotaForSession.sessionId);
                        if (teamQuotaForSession.sessionId !== sessionId) return { index, kind: 'team_quota_for_session',
                            value: { ok: false, reasonCode: 'not_bound' } };
                        return { index, kind: 'team_quota_for_session',
                            selection: { resourceId, service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } },
                            freshness: formatBrokerQuotaFreshnessHeader({ capturedAtMs: now, staleAfterMs: 600_000 }),
                            value: { ok: true, routes: [], plainWindows: [
                                { meterId: 'weekly', label: 'Weekly', remainingPct: 98, windowDurationMs: 604_800_000, resetsAt: null, observations: 1 },
                                { meterId: 'rolling', label: 'Rolling 5h', remainingPct: 100, windowDurationMs: 18_000_000, resetsAt: null, observations: 1 },
                            ] } };
                    });
                    return new Response(frames.map(frame => JSON.stringify(frame) + '\n').join(''), {
                        headers: { 'Content-Type': 'application/x-ndjson' },
                    });
                }
                if (request.path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || request.path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1)
                    return Response.json({ status: 'deleted', revision: 1 });
                if (request.path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        if (scope === 'Session switch') {
            const surface: WidgetSurfaceRefV1 = { serverId: server.id, accountId: 'account-a',
                owner: { kind: 'corePage', pageId: 'usage', area: USAGE_SESSION_WIDGET_AREA, layoutId: USAGE_SESSION_WIDGET_PRESET_ID } };
            const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface,
                items: createUsageWidgetPresets().find(preset => preset.id === 'plans')!.items });
            layoutBoundary = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
                kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
                buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
            layoutBoundary.seed(layout);
            const view = (currentSession: string) => <InjectedAuthProvider credentials={credentials}>
                <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                    <UsageWidgetPage sessionId={currentSession} />
                </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
            </InjectedAuthProvider>;
            const screen = await renderMeasuredPage(view(firstSessionId), 1440);
            const fit = () => screen.findHostByTestId('usage-area.widget.plans:group:0:widget:2');
            try {
                await waitForHomeGovernance(() => {
                    expect(scopedReads).toContain(firstSessionId);
                    expect(screen.getTextContent()).toContain(t('usage.board.plans.capacitySignInTitle'));
                    expect(fit()).toBeNull();
                });
                await screen.update(view(sessionId));
                await waitForHomeGovernance(() => expect(secondReadStarted).toBe(true));
                await waitForHomeGovernance(() => expect(fit(), screen.getTextContent()).not.toBeNull());
                releaseSecondRead.resolve();
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('98%'));
            } finally { releaseSecondRead.resolve(); await screen.unmount(); }
            return;
        }
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><UsageWidgetPage initialFilters={resolveUsagePageInitialFilters({ layoutId: 'plans', period: '7days',
                    ...(scope === 'Team Session' ? { scope: JSON.stringify({ session: [sessionId] }) } : {}) })} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>, 1440);
        if (scope === 'Team Session') {
            await waitForHomeGovernance(() => {
                const visible = screen.getTextContent();
                expect(visible).toContain('98%');
                // Limits is one equal row per account (plan 07 row 6): the Session's Team plan reads as its row, named,
                // with what its tightest window has left. The row draws that window only, so the roomier one stays off it.
                const rows = screen.findAll(node => typeof node.type === 'string' && node.props.role === 'listitem'
                    && /\.account\.[^.]+$/.test(String(node.props.testID ?? '')));
                expect(rows).toHaveLength(1);
                expect(String(rows[0]!.props.accessibilityLabel)).toMatch(new RegExp(`^[^·]+ · ${t('usage.board.plans.cellLeft', { percent: '98%' })}`));
                expect(String(rows[0]!.props.accessibilityLabel)).not.toContain('Rolling 5h');
                expect(visible).not.toContain(t('usage.board.plans.capacitySignInTitle'));
            });
            expect(scopedReads).toEqual([sessionId]);
            return;
        }
        const widget = (index: number) => screen.findHostByTestId(`usage-area.widget.plans:group:0:widget:${index}`);
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain(t('usage.board.plans.capacitySignInTitle'));
            expect(widget(0)).not.toBeNull();
            // Projections, Plan fit and Resets would only stand as title-only cards under the one connect scene.
            expect([widget(1), widget(2), widget(3)]).toEqual([null, null, null]);
        });
        // Settled: the page stays this way rather than bringing the cards back while its reads finish.
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
        expect([widget(1), widget(2), widget(3)]).toEqual([null, null, null]);
        expect(scopedReads).toEqual([]);
    });

    it('keeps populated Usage values through an offline refresh and warm return, then refreshes on recovery', async () => {
        let offline = false;
        let response = accounting;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-offline-return.test', accountId: 'account-a' }],
            route: request => {
                if (offline) throw new TypeError('Failed to fetch');
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(response);
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        let show!: (visible: boolean) => void;
        function Journey() {
            const [visible, setVisible] = React.useState(true);
            show = setVisible;
            return visible ? <UsageWidgetPage initialFilters={{ layoutId: 'costs', period: '7days', metric: 'cost', costMode: 'auto', focus: null }} /> : null;
        }
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider><Journey />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const cost = () => screen.findAllByType(UsageCostFactsWidget)[0];
        await waitForHomeGovernance(() => expect(cost()?.props.slice.accounting?.totals).toEqual(totals));
        offline = true;
        await act(async () => { await cost()!.props.model.refresh(); });
        expect(cost()?.props.slice.accounting?.totals).toEqual(totals);
        await act(async () => { show(false); });
        await act(async () => { show(true); });
        await act(async () => screen.findByTestId('usage-page')!.props.onLayout?.({
            nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } },
        }));
        await flushHookEffects({ cycles: 20 });
        expect(screen.findByTestId('usage-area.unavailable')).toBeNull();
        expect(cost()?.props.slice.accounting?.totals).toEqual(totals);
        offline = false;
        response = { ...accounting, totals: { ...totals, eventCount: 2 } };
        await act(async () => { publishHomeAccountChange(server.id, undefined, { source: 'connected' }); });
        await vi.waitFor(() => expect(cost()?.props.slice.accounting?.totals.eventCount).toBe(2));
    });

    it.each(['denied', 'credential_scope_denied', 'present_user_required', 'credential_origin_denied'] as const)
    ('settles a cold target accounting refusal after one viewport read (%s)', async code => {
        vi.spyOn(Date, 'now').mockReturnValue(Date.now());
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-viewport-refusal.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query-batch') return Response.json({ error: code }, { status: 403 });
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const posts = () => home!.httpRequests.filter(request => request.path === '/v2/usage/query-batch');
        type MeasureDone = (x: number, y: number, width: number, height: number) => void;
        const positions = new Map<string, number>();
        const content = { measureInWindow: (done: MeasureDone) => done(0, 0, 1000, 6000) };
        const scroll = { getInnerViewRef: () => content };
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage initialFilters={{ layoutId: 'how-you-work', period: '7days', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>, {
            // Geometry and HTTP are external boundaries; mounted query demand and Resource remain real.
            createNodeMock: node => {
                const id = node.props.testID;
                if (id === 'usage-page') return scroll;
                if (typeof id !== 'string' || !/^usage-area\.widget\.[^.]+$/.test(id)) return null;
                return { measureInWindow: (done: MeasureDone) => {
                    if (!positions.has(id)) positions.set(id, 410 + positions.size * 400);
                    done(0, positions.get(id)!, 1000, 300);
                } };
            },
        });
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await waitForHomeGovernance(() => expect(screen.findByType(UsageFilterBar).props.metricPending).toBe(false));
        await flushHookEffects({ cycles: 10 });
        expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('how-you-work');
        expect(posts(), 'a cold target waits for viewport demand').toHaveLength(0);
        expect(screen.findAllByType(WidgetSurface)).toHaveLength(0);
        await act(async () => screen.findByTestId('usage-page')!.props.onLayout?.({
            nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } },
        }));
        // A batch-wide refusal has no accounting slice. The mounted body owns the quiet state.
        const detailsName = t('approvals.technicalDetails');
        const { disclosure, toggle } = await vi.waitFor(() => {
            const widgetDisclosures = screen.findAllByType(WidgetSurface)
                .flatMap(widget => widget.findAllByType(TechnicalDetailsDisclosure));
            const match = widgetDisclosures.flatMap(disclosure =>
                findAllHostTestInstances(disclosure, node =>
                    (node.props.role ?? node.props.accessibilityRole) === 'button'
                    && (node.props['aria-label'] ?? node.props.accessibilityLabel) === detailsName,
                ).map(toggle => ({ disclosure, toggle })),
            )[0];
            expect(match).toBeDefined();
            return match;
        });
        expect(screen.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel === t('common.retry'))).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain(code);
        await pressTestInstanceAsync(toggle, detailsName);
        expect(disclosure.findAllByType(Text).some(node => node.props.children === code)).toBe(true);
        await flushHookEffects({ cycles: 30 });
        expect(posts(), 'a settled refusal does not cause an automatic second accounting read').toHaveLength(1);
    });

    it('admits the captured Plans All Sources selections through the canonical widget queries', async () => {
        const [{ UsageCapacityWidget }, { UsageProjectionsWidget }, { UsageResetPlannerWidget }, { UsagePlanFitWidget }] = await Promise.all([
            import('./widgets/UsageCapacityWidget'), import('./widgets/UsageProjectionsWidget'),
            import('./widgets/UsageResetPlannerWidget'), import('./widgets/UsagePlanFitWidget'),
        ]);
        // B2-R198-SETTLED-SCOPE-MISMATCH: these exact source IDs, All, Plans,
        // cost/auto and otherwise empty scope. Synthetic scoped amounts deliberately
        // differ from the inventory rows: choices cannot supply the selected total.
        const sources = ['claude-sdk-result', 'pi-session-stats'];
        const [{ encodeBase64 }, { createAccountEncryptionCurrentnessFixtureForCredentials }] = await Promise.all([
            import('@/encryption/base64'), import('@/dev/testkit/fixtures/accountEncryptionCurrentness'),
        ]);
        const credentials = { token: createServedHomeAccountToken('account-a'),
            secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        const reads: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>[] = [];
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'e2ee' });
        const plan = connectedPlanFixture();
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-plans-sources.test', accountId: 'account-a',
            credentials, accountMode: 'e2ee', encryptionCurrentness: () => createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            profile: plan.profile }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                    features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
                }));
                const planResponse = plan.route(request.path);
                if (planResponse) return planResponse;
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
                    reads.push(query);
                    const selected = query.filters?.sources ?? [];
                    const amount = selected.length ? selected.includes(sources[0]!) ? 2 : 0.5 : 4;
                    return Response.json({ ...accounting,
                        totals: { ...totals, cost: { ...totals.cost, reportedUsd: amount } },
                        breakdowns: { source: sources.filter(key => !selected.length || selected.includes(key)).map(key => ({ key, ...totals,
                            cost: { ...totals.cost, reportedUsd: selected.length ? amount : key === sources[0] ? 3 : 1 } })) },
                    });
                }
                return artifacts.handle(request.path + request.url.search, { method: request.method, headers: request.headers,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        let routeSources: readonly string[] = [];
        function RoutedPlans() {
            const [filters, setFilters] = React.useState<NonNullable<React.ComponentProps<typeof UsageWidgetPage>['initialFilters']>>({
                layoutId: 'plans', period: 'all', metric: 'cost', costMode: 'auto', focus: null,
                allowance: { serviceId: 'happier.agent.codex/openai-codex', profileId: 'work' },
                queryOverrides: { includeAccounting: true, includeContributions: false, includeComparison: true, includeQuotaHistory: true, includeSessionEvidence: true, includeTranscriptEvidence: true, includeWorkEvidence: true, workProjection: "detail", modelIds: [], workspaceIds: [], backendModes: [], population: "all_personal_history", granularity: "month", timeZoneOffsetMinutes: 60, includeSeries: true, includeInsights: true, includeActivity: true, includeLeaders: true, includeModelTimeline: true, includeMessageStats: true, activityResolution: "both", topLimit: 20 },
            });
            return <UsageWidgetPage initialFilters={filters} onFiltersChange={next => {
                routeSources = next.scope?.sources ?? [];
                setFilters(current => ({ ...current, ...next }));
            }} />;
        }
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedPlans />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const bodies = () => [UsageCapacityWidget, UsageProjectionsWidget, UsageResetPlannerWidget, UsagePlanFitWidget]
            .flatMap(component => screen.findAllByType(component));
        const sourceFilter = () => screen.findAllByType(SelectionListFilterChip)
            .find(node => node.props.filter.id === 'sources')!.props.filter;
        // The connected plan has no paced window, so Projections folds into Limits once the quota read settles (82B B3).
        await waitForHomeGovernance(() => {
            expect(bodies()).toHaveLength(3);
            expect(screen.findAllByType(UsageProjectionsWidget)).toHaveLength(0);
            expect(bodies().every(node => node.props.slice.pending === false)).toBe(true);
            expect(screen.findByType(UsagePlanFitWidget).props.slice.accounting?.totals.cost.reportedUsd).toBe(4);
        });
        // The page hands the route's allowance to the mounted Limits card (GO 344 RI D12).
        expect(screen.findAll(node => typeof node.type === 'string' && String(node.props.testID ?? '').endsWith('.focus.work'))).toHaveLength(1);
        for (const [index, source] of sources.entries()) {
            if (index) await act(async () => { await sourceFilter().onChange(sourceFilter().options[0].id); });
            await waitForHomeGovernance(() => expect(sourceFilter().options.some((option: { id: string }) => option.id === source)).toBe(true));
            await act(async () => { await sourceFilter().onChange(source); });
            await waitForHomeGovernance(() => {
                expect(routeSources).toEqual([source]);
                expect(bodies().map(node => node.props.query.sources)).toEqual([[source], [source], [source]]);
                expect(bodies().every(node => node.props.slice.pending === false)).toBe(true);
                expect(screen.findByType(UsagePlanFitWidget).props.slice.accounting?.totals.cost.reportedUsd).toBe(index === 0 ? 2 : 0.5);
            });
            expect(reads.some(query => query.filters?.sources?.includes(source))).toBe(true);
        }
    });

    it('keeps the E2EE visit lens through a period change without materializing the preset', async () => {
        const [{ encodeBase64 }, { createAccountEncryptionCurrentnessFixtureForCredentials }] = await Promise.all([
            import('@/encryption/base64'), import('@/dev/testkit/fixtures/accountEncryptionCurrentness'),
        ]);
        const credentials = { token: createServedHomeAccountToken('account-a'),
            secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'e2ee' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-metric-retention.test', accountId: 'account-a',
            credentials, accountMode: 'e2ee', encryptionCurrentness: () => createAccountEncryptionCurrentnessFixtureForCredentials(credentials) }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                return artifacts.handle(request.path + request.url.search, { method: request.method, headers: request.headers,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const frames: unknown[] = [];
        let observe: (() => void) | undefined;
        const screen = await renderMeasuredPage(<React.Profiler id="metric-retention" onRender={() => observe?.()}>
            <InjectedAuthProvider credentials={credentials}>
                <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                    <CurrentContextPort /><UsageWidgetPage initialFilters={{ layoutId: 'costs', period: 'all', costMode: 'auto', focus: null }} />
                </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
            </InjectedAuthProvider>
        </React.Profiler>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const bar = () => screen.findByType(UsageFilterBar);
        await waitForHomeGovernance(() => {
            expect(screen.findAllByType(UsageCostFactsWidget)).toHaveLength(2);
            expect(bar().props.metricPending).toBe(false);
        });
        await flushHookEffects({ cycles: 20 });
        const before = home.httpRequests.length;
        observe = () => frames.push(bar().props.metric);
        const cost = reader!.readCurrentUiContext()!.commands.find(command => command.title === t('usage.cost'));
        expect(cost).toBeDefined();
        await act(async () => {
            const result = await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
                input: { commandId: cost!.id }, context: { surface: 'agent' } });
            expect(result.ok, JSON.stringify(result)).toBe(true);
        });
        await waitForHomeGovernance(() => {
            expect(bar().props.metricPending).toBe(false);
            expect(bar().props.metric).toBe('cost');
        });
        await flushHookEffects({ cycles: 20 });
        expect(home.httpRequests.slice(before).filter(request => request.path.startsWith('/v1/artifacts'))).toEqual([]);

        await act(async () => { await bar().props.onPeriodChange('30days'); });
        await waitForHomeGovernance(() => {
            expect(bar().props.period).toEqual({ relative: '30days' });
            expect(bar().props.metricPending).toBe(false);
        });
        expect(screen.findHostByTestId('usage-area.preset')).toBeNull();
        observe = undefined;
        expect(frames.length).toBeGreaterThan(0);
        expect(frames).toEqual(frames.map(() => 'cost'));
    });

    it.each(['native control', 'web with body chunk held', 'web with cached body'] as const)('defers never-near widgets and keeps admitted content mounted through partial visibility and scroll return (%s)', async platform => {
        // Change viewport demand without also advancing the accounting period's end.
        const observedAt = Date.UTC(2026, 10, 7, 12);
        vi.spyOn(Date, 'now').mockReturnValue(observedAt);
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        let layoutArtifactId: string | undefined;
        const layoutReads: Array<{ startedAt: number; endedAt: number }> = [];
        const holdAccounting = createDeferred<void>();
        onTestFinished(() => holdAccounting.resolve());
        const cachedBody = platform === 'web with cached body';
        const startupOrder: Array<'dispatch' | 'body'> = [];
        let firstBatchAt: number | undefined;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-viewport.test', accountId: 'account-a' }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated')
                    return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (request.path === '/v2/usage/query-batch') {
                    if (firstBatchAt === undefined) {
                        startupOrder.push('dispatch');
                    }
                    firstBatchAt ??= performance.now();
                    if (cachedBody) await holdAccounting.promise;
                    return undefined;
                }
                const selectedLayoutRead = layoutArtifactId !== undefined
                    && (request.method === 'GET' && request.path === `/v1/artifacts/${layoutArtifactId}`
                        || request.path === '/v1/artifacts/read'
                        && ArtifactReadBatchHttpInputV1Schema.parse(request.body).artifactIds.includes(layoutArtifactId));
                const startedAt = performance.now();
                const response = await artifacts.handle(request.url.toString(), { method: request.method,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
                if (selectedLayoutRead) {
                    layoutReads.push({ startedAt, endedAt: performance.now() });
                }
                return response ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        layoutArtifactId = buildWidgetSurfaceArtifactIdV1({ serverId: server.id, accountId: 'account-a',
            owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'how-you-work' } });
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const memberSets = new Set<string>();
        const getStore = usageResources.getUsageQueryResourceStore;
        vi.spyOn(usageResources, 'getUsageQueryResourceStore').mockImplementation((...args) => {
            const store = getStore(...args);
            return { ...store, getEntry(...entryArgs) {
                const reference = entryArgs[0];
                if (typeof reference !== 'string' && 'hostRead' in reference && reference.hostRead === 'usage.query') {
                    memberSets.add(JSON.stringify(normalizeUsageQueryBatchInput(reference.input)));
                }
                return store.getEntry(...entryArgs);
            } };
        });
        const positions = new Map<string, number>();
        let offset = 0;
        type MeasureDone = (x: number, y: number, width: number, height: number) => void;
        const content = { measureInWindow: (done: MeasureDone) => done(0, -offset, 1000, 6000) };
        const scroll = { getInnerViewRef: () => content };
        const nodes = new Map<string, Readonly<{ measureInWindow: (done: MeasureDone) => void }>>();
        const shownAccounting: Array<number | null> = [];
        let renderCount = 0;
        let observeContent: (() => void) | undefined;
        let pageCommittedAt: number | undefined;
        let firstFrameCommittedAt: number | undefined;
        const bodyChunk = createDeferred<void>();
        const coldBody = platform === 'web with body chunk held';
        let bodyChunkRequested = false;
        if (platform !== 'native control') {
            usageBodyPlatform.web = (await import('./widgets/UsageWidgetBodyHost.web')).UsageWidgetBody;
            onTestFinished(() => { usageBodyPlatform.web = null; });
        }
        if (coldBody) {
            vi.doMock('./widgets/UsageWidgetBody', async importOriginal => {
                bodyChunkRequested = true;
                await bodyChunk.promise;
                return importOriginal();
            });
            onTestFinished(() => {
                bodyChunk.resolve();
                vi.doUnmock('./widgets/UsageWidgetBody');
            });
        }
        const Body = cachedBody ? (await import('./widgets/UsageWidgetBody')).UsageWidgetBody : undefined;
        if (Body) {
            const WebBody = usageBodyPlatform.web!;
            const warm = await renderScreen(<InjectedAuthProvider credentials={null}>
                <WebBody id="usage_rhythm" input={{}} serverId={server.id} testID="warm-usage-code" />
            </InjectedAuthProvider>);
            await waitForHomeGovernance(() => expect(warm.findAllByType(Body)).toHaveLength(1));
            await act(async () => warm.unmount());
        }
        let preFrameRenderMs = 0;
        const screen = await renderScreen(<React.Profiler id="usage-scroll" onRender={(_, __, actualDuration) => {
            if (firstFrameCommittedAt === undefined) preFrameRenderMs += actualDuration;
            const committedAt = performance.now();
            pageCommittedAt ??= committedAt;
            if (positions.size > 0) firstFrameCommittedAt ??= committedAt;
            renderCount++;
            if (renderCount > 200) throw new Error(`usage WidgetArea render guard exceeded: ${renderCount}`);
            observeContent?.();
        }}><InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage initialFilters={{ layoutId: 'how-you-work', period: '7days', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider></React.Profiler>, {
            // DOM/native geometry is the external boundary; mount policy and widget bodies stay real.
            createNodeMock: node => {
                const id = node.props.testID;
                if (id === 'usage-page') return scroll;
                if (typeof id !== 'string' || !/^usage-area\.widget\.[^.]+$/.test(id)) return null;
                if (!positions.has(id)) positions.set(id, 410 + positions.size * 400);
                if (!nodes.has(id)) nodes.set(id, { measureInWindow: (done: MeasureDone) => done(0, positions.get(id)! - offset, 1000, 300) });
                return nodes.get(id)!;
            },
        });
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        if (Body) {
            observeContent = () => {
                if (!startupOrder.includes('body') && screen.findAllByType(Body).length) startupOrder.push('body');
            };
        }
        const scroller = () => screen.findByTestId('usage-page')!;
        expect(home!.httpRequests.filter(request => request.path === '/v2/usage/query-batch'),
            'cold admission waits for the physical viewport').toHaveLength(0);
        await act(async () => scroller().props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } } }));
        await waitForHomeGovernance(() => expect(positions.size).toBe(8));
        const bodies = () => screen.findAllByType(WidgetSurface).map(node => node.props.testID as string);
        const ids = [...positions.keys()];
        await vi.waitFor(() => expect(bodies()).toEqual(ids.slice(0, 4).map(id => `${id}.body`)));
        const batches = () => home!.httpRequests.filter(request => request.path === '/v2/usage/query-batch');
        if (coldBody) {
            try {
                await waitForHomeGovernance(() => expect(bodyChunkRequested).toBe(true));
                await waitForHomeGovernance(() =>
                    expect(batches(), 'the exact viewport batch issues with the visual chunk still held').toHaveLength(1));
                expect(screen.findAllByType(UsageRhythmWidget)).toHaveLength(0);
            } finally {
                await act(async () => { bodyChunk.resolve(); });
            }
        }
        if (cachedBody) {
            try {
                await waitForHomeGovernance(() => expect(startupOrder).toContain('body'));
                expect(startupOrder, 'issue the physical batch before committing the cached body while the response stays held')
                    .toEqual(['dispatch', 'body']);
            } finally {
                await act(async () => holdAccounting.resolve());
            }
        }
        const firstBody = screen.root.findAllByType(WidgetSurface)[0]!;
        let presentationFlipCount = 0;
        let lastPresented: boolean | undefined;
        const presentedFirst = () => {
            const owning = screen.root.findAllByType(PluginSurfaceFocusEligibilityProvider).filter(node => node.findAllByType(WidgetSurface).includes(firstBody));
            return owning.at(-1)?.props.presentationActive as boolean | undefined;
        };
        const recordPresentation = () => {
            const next = presentedFirst();
            if (next === undefined) return;
            if (lastPresented !== undefined && next !== lastPresented) presentationFlipCount++;
            lastPresented = next;
        };
        await flushHookEffects({ cycles: 20 });
        recordPresentation();
        expect(batches(), 'cold visible widgets and inventory share one mount batch').toHaveLength(1);
        expect(memberSets.size, 'cold admission publishes one exact Resource member set').toBe(1);
        // Sky, Steering, A day in agents and Run length fill the first view, and each asks something different; the filter
        // choices are the fifth. (Run length took Your planet's place when half cards came to share rows.)
        expect(normalizeUsageQueryBatchInput(JSON.parse([...memberSets][0]!)).queries, 'four far frames add no cold demand')
            .toHaveLength(5);
        // Three of them differ only in Session evidence, which has its own read, so the Home answers three.
        expect((batches()[0]!.body as { queries: readonly unknown[] }).queries, 'the Home answers each accounting question once')
            .toHaveLength(3);
        console.info('Usage cold batch bytes', JSON.stringify({ resource: [...memberSets][0], http: batches()[0]!.body }));
        expect(layoutReads, 'cold admission reads the selected layout once').toHaveLength(1);
        const layoutRead = layoutReads[0]!;
        if (pageCommittedAt === undefined || firstFrameCommittedAt === undefined || firstBatchAt === undefined) {
            throw new Error('Missing Usage page, frame or batch timing mark');
        }
        // Diagnostic timings only. The physical geometry gate and request counts are the assertions.
        console.info('Usage cold open timing (ms)', {
            pageToLayoutRequest: layoutRead.startedAt - pageCommittedAt,
            layoutHttp: layoutRead.endedAt - layoutRead.startedAt,
            layoutResponseToFrame: firstFrameCommittedAt - layoutRead.endedAt,
            pageToFrame: firstFrameCommittedAt - pageCommittedAt,
            preFrameRenderMs,
            frameToBatch: firstBatchAt - firstFrameCommittedAt,
            pageToBatch: firstBatchAt - pageCommittedAt,
        });
        const firstContent = () => screen.root.findAllByType(UsageRhythmWidget)[0]!;
        await vi.waitFor(() => expect(firstContent().props.slice.accounting?.totals.tokens.total).toBe(15));
        const loadedContent = firstContent();
        observeContent = () => shownAccounting.push(firstContent()?.props.slice.accounting?.totals.tokens.total ?? null);
        // The fifth card starts at 2010; one pixel enters the physical viewport,
        // while its quantized zero-margin window ends at 2000.
        // Scroll quantization must never leave even a partly visible card blank.
        await act(async () => {
            offset = 1111;
            scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } });
        });
        await vi.waitFor(() => expect(bodies()).toContain(`${ids[4]}.body`));
        expect(screen.root.findAllByType(WidgetSurface)[0]).toBe(firstBody);
        await act(async () => {
            offset = 2400;
            scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } });
        });
        await vi.waitFor(() => expect(bodies()).toEqual(ids.map(id => `${id}.body`)));
        recordPresentation();
        expect(screen.root.findAllByType(WidgetSurface)[0], 'scrolling away keeps the loaded body mounted').toBe(firstBody);
        // Retained content remains presented after admission; proximity only controls the one-time body admit.
        await vi.waitFor(() => expect(presentedFirst(), 'an offscreen retained body stays presented').toBe(true));
        await flushHookEffects({ cycles: 20 });
        expect(firstContent() === loadedContent, 'scrolling away preserves the loaded inner body').toBe(true);
        expect(firstContent().props.slice.accounting?.totals.tokens.total).toBe(15);
        const requestsBeforeReturn = home!.httpRequests.length;
        expect(batches().filter(request => request.signal?.aborted), 'scrolling never cancels admitted batches').toHaveLength(0);
        await act(async () => {
            offset = 0;
            scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } });
        });
        await vi.waitFor(() => expect(bodies()).toEqual(ids.map(id => `${id}.body`)));
        recordPresentation();
        expect(screen.root.findAllByType(WidgetSurface)[0], 'scrolling back retains the same body').toBe(firstBody);
        await vi.waitFor(() => expect(presentedFirst(), 'a returned body is presented again').toBe(true));
        await flushHookEffects({ cycles: 20 });
        expect(firstContent() === loadedContent, 'scroll return preserves the loaded inner body').toBe(true);
        expect(firstContent().props.slice.accounting?.totals.tokens.total).toBe(15);
        expect(home!.httpRequests.length, 'returning to admitted widgets adds no request').toBe(requestsBeforeReturn);
        // Once every body has been admitted, both directions are warm: no read
        // is needed for either leaving or returning to an already loaded body.
        for (const nextOffset of [2400, 0]) {
            await act(async () => {
                offset = nextOffset;
                scroller().props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } });
            });
            await flushHookEffects({ cycles: 20 });
            recordPresentation();
            expect(bodies()).toEqual(ids.map(id => `${id}.body`));
            expect(firstContent() === loadedContent, 'warm scrolling preserves the inner body').toBe(true);
            expect(firstContent().props.slice.accounting?.totals.tokens.total).toBe(15);
            expect(home!.httpRequests.length, 'a warm scroll round trip makes zero requests').toBe(requestsBeforeReturn);
        }
        expect(screen.findByType(WidgetAreaLayoutBar).props.readFailure,
            'scroll admission and return never retire the page view inventory').toBeUndefined();
        observeContent = undefined;
        expect(renderCount, 'multi-widget proximity/presentation settles instead of oscillating').toBeLessThan(200);
        expect(presentationFlipCount, 'one-time admission never feeds proximity back into presentation').toBe(0);
        expect(shownAccounting).toContain(15);
        expect(shownAccounting, 'every committed scroll frame retains the loaded facts').not.toContain(null);
    });

    // The cold-chunk journey above must mount the lazy web body before these route visits warm it.
    it.each([390, 1440])('keeps captions on Models and leaves Session value to name its scope in the body at %i px', async width => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 900, scale: 1, fontScale: 1 });
        const sessionId = 'session-usage-phone-band';
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { SessionUsageScreenRoute } = await import('@/app/(app)/session/[id]/usage');
        usageBodyPlatform.web = (await import('./widgets/UsageWidgetBodyHost.web')).UsageWidgetBody;
        onTestFinished(() => { usageBodyPlatform.web = null; });
        const read = createDeferred<void>();
        currentRoute.segments = ['(app)', 'session', '[id]', 'usage'];
        currentRoute.params = { id: sessionId };
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-session-phone-band.test', accountId: 'account-a' }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    await read.promise;
                    return Response.json(accounting);
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        await act(async () => getStorage().getState().applySessions([createSessionFixture({ id: sessionId, serverId: server.id })]));
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort />
                <SessionUsageScreenRoute />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>, width);
        const frame = (title: string) => screen.findAllByType(WidgetFrame).find(node => node.props.title === title);
        const frameSlot = (title: string, suffix: string) => {
            const id = frame(title)?.props.testID;
            return id ? screen.findHostByTestId(`${id}.${suffix}`) : null;
        };
        const models = t('usage.board.page.dimensionModel');
        const sessionValue = t('usage.widgets.usage_session_value');
        try {
            await waitForHomeGovernance(() => {
                expect(frame(models)?.props.sourceHeld).toBe(true);
                expect(frame(sessionValue)).toBeDefined();
            });
            expect.soft(frame(sessionValue)?.props.sourceHeld).toBe(false);
            expect.soft(frameSlot(sessionValue, 'source.held')).toBeNull();
            // No width reserves a caption line before the body names it: a phone caption arrives with its body (owner 2026-12-14).
            expect(frameSlot(models, 'source.held')).toBeNull();
        } finally {
            read.resolve();
        }
        await waitForHomeGovernance(() => {
            expect(frame(models)?.props.source).toBe(t('usage.board.page.thisSession'));
            const summary = frame(sessionValue)?.findAllByType(HappierDataMetric)
                .find(metric => metric.props.label?.endsWith(` · ${t('usage.board.page.thisSession')}`));
            expect(summary).toBeDefined();
        });
        await waitForHomeGovernance(() => {
            const context = reader?.readCurrentUiContext();
            expect(context?.commands.map(command => command.title), JSON.stringify(context?.detail)).toContain(t(getUsagePeriodDefinition('30days').translationKey));
            expect(reader?.readCurrentSessionRouteHydration?.()).toMatchObject({ kind: 'available', sessionId, serverId: server.id });
        });
        // The group also contains the Models source. Read each card's own slot by its full ID.
        expect(frameSlot(models, 'source')).not.toBeNull();
        expect(frameSlot(models, 'source.held')).toBeNull();
        expect(frameSlot(sessionValue, 'source')).toBeNull();
        expect(frameSlot(sessionValue, 'source.held')).toBeNull();
    });

    it('defers the default Overview Coach until near and shows its compact facts without reading transcripts', async () => {
        const nowMs = 1_710_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const { createPlainSessionWithDisplayRecordFixture } = await import('@/dev/testkit/fixtures/sessionDisplayFixtures');
        const id = 'overview-visible-summary';
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-overview-viewport.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const demand = UsageSessionEvidenceRequestSchema.parse(request.body).requests[0]!;
                    return Response.json({ requests: [{ query: demand.query, sessionIds: [id] }], results: [{ sessionId: id,
                        detail: { status: 200, body: { session: createPlainSessionWithDisplayRecordFixture({ id, seq: 1 }) } },
                        turns: { status: 200, body: { v: 1, sessionId: id, updatedAt: nowMs, turns: [{
                            turnId: 'turn', agentId: 'codex', status: 'completed', startedAt: nowMs - 900,
                            terminalAt: nowMs - 600, updatedAt: nowMs,
                        }] } }, ...(demand.query.includeTranscriptEvidence ? { messageEvidence: { acceptedInputs: [] }, messagesComplete: true } : {}),
                    }] });
                }
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const positions = new Map<string, number>();
        let offset = 0;
        type MeasureDone = (x: number, y: number, width: number, height: number) => void;
        const content = { measureInWindow: (done: MeasureDone) => done(0, -offset, 1000, 6000) };
        const nodes = new Map<string, Readonly<{ measureInWindow: (done: MeasureDone) => void }>>();
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage initialFilters={{ layoutId: 'overview', period: 'today', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>, { createNodeMock: node => {
            const testId = node.props.testID;
            if (testId === 'usage-page') return { getInnerViewRef: () => content };
            if (typeof testId !== 'string' || !/^usage-area\.widget\.[^.]+$/.test(testId)) return null;
            if (!positions.has(testId)) positions.set(testId, 410 + positions.size * 500);
            if (!nodes.has(testId)) nodes.set(testId, { measureInWindow: (done: MeasureDone) => done(0, positions.get(testId)! - offset, 1000, 300) });
            return nodes.get(testId)!;
        } });
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const evidence = () => home!.httpRequests.filter(request => request.path === USAGE_SESSION_EVIDENCE_PATH)
            .flatMap(request => UsageSessionEvidenceRequestSchema.parse(request.body).requests);
        const transcriptEvidence = () => evidence().filter(demand => demand.query.includeTranscriptEvidence);
        expect(evidence(), 'the cold page has not admitted a physical viewport').toHaveLength(0);
        await act(async () => screen.findByTestId('usage-page')!.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } } }));
        await waitForHomeGovernance(() => expect(screen.findAllByType(UsagePeriodSummaryWidget)[0]?.props.slice.howYouWork?.intervals?.agentTimeMs).toBe(300));
        const coachFrame = 'usage-area.widget.overview:group:0:widget:3';
        expect(positions.get(coachFrame), 'Coach is physically below the canonical viewport build window').toBe(1_910);
        expect(screen.findHostByTestId(`${coachFrame}.deferred`), 'Coach frame remains deferred before the scroll').not.toBeNull();
        expect(screen.findHostByTestId(`${coachFrame}.bodyHeight`), 'Coach has no mounted body before the scroll').toBeNull();
        expect(screen.findAllByType(UsageCoachWidget), 'never-near Coach has no body or transcript demand').toHaveLength(0);
        expect(evidence().length, 'visible Summary still consumes its real interval facts').toBeGreaterThan(0);
        expect(transcriptEvidence(), 'visible Summary uses the available compact facts').toHaveLength(0);
        await act(async () => {
            offset = 1111;
            screen.findByTestId('usage-page')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } });
        });
        await waitForHomeGovernance(() => expect(screen.findAllByType(UsageCoachWidget)[0]?.props.slice.coach?.sessionCoverage)
            .toMatchObject({ selected: 1 }));
        expect(transcriptEvidence(), 'near Coach uses the available compact facts').toHaveLength(0);
    });

    function createOverviewEvidenceFixture(id: string, nowMs: number) {
        const { seq, metadataVersion, agentStateVersion, metadataLayoutVersion, effectiveAccess } =
            createPlainSessionCurrentProjectionRecordFixture({ id, seq: 1 });
        if (agentStateVersion === undefined || metadataLayoutVersion === undefined) {
            throw new Error('Expected the current Session fixture to include both versions');
        }
        const session = { id, seq, createdAt: nowMs - 1_000, updatedAt: nowMs - 100, active: false, metadataVersion,
            agentStateVersion, metadataLayoutVersion, encryptionMode: 'plain' as const, dataEncryptionKey: null,
            viewerRole: 'owner' as const, access: effectiveAccess };
        const turns = { status: 200 as const, body: { v: 1 as const, sessionId: id, updatedAt: session.updatedAt, turns: [
            { turnId: 'turn', agentId: 'codex', status: 'completed' as const, startedAt: nowMs - 900,
                terminalAt: nowMs - 600, updatedAt: session.updatedAt },
        ] } };
        const opened = { ...session, metadata: null, agentState: null, sessionTurns: turns.body };
        const facts = createUsageSessionFactRecordsV1(opened, projectSessionUsageWorkEvidence(opened, [], { messagesComplete: true }));
        return { session, turns, facts };
    }

    it.each([
        { connected: false, savedFacts: true },
        { connected: true, savedFacts: true },
        { connected: false, savedFacts: false },
    ])('settles Work before Coach through the cold Today Overview entry (quota arrival: $connected, saved facts: $savedFacts)', async ({ connected, savedFacts }) => {
        const nowMs = 1_710_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const releaseCoach = createDeferred<void>();
        const { session, facts, turns } = createOverviewEvidenceFixture('cold-overview-session', nowMs);
        const releaseAccounting = createDeferred<void>();
        const releaseQuota = createDeferred<void>();
        let accountingStarted = false;
        let quotaStarted = false;
        const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
        const source = { bindingKind: 'account' as const, ref };
        const recordKey = { providerId: 'codex', accountSubjectId: ref.accountId, subjectKind: 'account', quotaScope: 'account' } as const;
        const record = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'codex', accountSubject: { kind: 'providerSubject', id: ref.accountId }, observedAtMs: nowMs, fetchedAtMs: nowMs,
            staleAfterMs: 600_000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_empty', meters: [] });
        const resolveQuota = () => ({ source, recordId: record.recordId, providerAccountId: ref.accountId, fetchedAt: nowMs, staleAfterMs: record.staleAfterMs });
        const readQuota = async () => {
            quotaStarted = true;
            await releaseQuota.promise;
            return { content: { t: 'plain' as const, v: record },
                metadata: { fetchedAt: nowMs, staleAfterMs: record.staleAfterMs, status: 'ok' as const }, sources: [source] };
        };
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-cold-overview-evidence.test', accountId: 'account-a',
            profile: { connectedAccountsV4: connected ? [{ ref, status: 'connected', authenticationModeId: 'manual', revisionSemantics: 'revisioned',
                credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false, configurationRevision: null, scopes: [] }] : [] } }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
                    features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
                }));
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    accountingStarted = true;
                    if (connected) await releaseAccounting.promise;
                    return Response.json(accounting);
                }
                if (request.path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || request.path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1)
                    return Response.json({ status: 'deleted', revision: 1 });
                const coverage = serveProviderUsageCoverage(request, { resolve: resolveQuota, readRecord: readQuota });
                if (coverage) return coverage;
                if (request.path === '/v4/connect/qualified/provider-account-usage/sources/resolve') return Response.json(resolveQuota());
                if (request.path === '/v4/connect/qualified/provider-account-usage/record') return Response.json(await readQuota());
                if (request.path === '/v4/connect/qualified/provider-account-usage/history') return Response.json({ entries: [], nextCursor: null });
                if (request.path === '/v1/account/encryption/currentness') return Response.json({ mode: 'plain', version: 1,
                    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const input = UsageSessionEvidenceRequestSchema.parse(request.body);
                    const demand = input.requests[0]!;
                    if (demand.sessionIds !== undefined) await releaseCoach.promise;
                    const records = facts.filter(fact => input.workFactKinds?.includes(fact.kind))
                        .map(fact => ({ kind: fact.kind, content: savedFacts ? { t: 'plain' as const, v: projectNativeJsonValueForTransport(fact) } : null }));
                    return Response.json({
                        requests: [{ query: demand.query, sessionIds: [session.id] }],
                        results: [{ sessionId: session.id, workFacts: { session, records },
                            ...(!savedFacts ? { workFactRevisions: { work: null, coach: null } } : {}),
                            ...(demand.sessionIds === undefined || !savedFacts && input.workFactKinds?.includes('work') ? { turns } : {}) }],
                    } satisfies UsageSessionEvidenceResponse);
                }
                return artifacts.handle(request.url.toString(), { method: request.method })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <UsageWidgetPage initialFilters={{ layoutId: 'overview', period: 'today', metric: 'tokens', costMode: 'auto', focus: null }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const evidenceReads = () => home!.httpRequests.filter(request => request.path === USAGE_SESSION_EVIDENCE_PATH)
            .map(request => UsageSessionEvidenceRequestSchema.parse(request.body));
        try {
            // Reserve Projections while a connected allowance is still arriving.
            await waitForHomeGovernance(() => expect(screen.findAllByType(WidgetSurface)).toHaveLength(connected ? 7 : 6));
            if (connected) {
                await waitForHomeGovernance(() => {
                    expect(accountingStarted, 'accounting was admitted').toBe(true);
                    expect(quotaStarted, 'the connected allowance was admitted').toBe(true);
                });
                releaseQuota.resolve();
                await flushHookEffects({ cycles: 40 });
                releaseAccounting.resolve();
            }
            await waitForHomeGovernance(() => {
                expect(screen.findAllByType(UsagePeriodSummaryWidget)).toHaveLength(1);
                expect(screen.findAllByType(UsageCoachWidget)).toHaveLength(1);
                expect(screen.findAllByType(WidgetSurface), 'settled empty meters fold Projections').toHaveLength(6);
            });
            await waitForHomeGovernance(() => {
                expect(evidenceReads()).toHaveLength(savedFacts ? 2 : 1);
                expect(screen.findByType(UsagePeriodSummaryWidget).props.slice.howYouWork?.intervals?.agentTimeMs).toBe(300);
            });
            if (savedFacts) {
                expect(screen.findByType(UsageCoachWidget).props.slice.sources)
                    .toContainEqual({ source: 'how_you_work', status: 'pending' });
            }
        } finally { releaseQuota.resolve(); releaseAccounting.resolve(); releaseCoach.resolve(); }
        await waitForHomeGovernance(() => expect(screen.findByType(UsageCoachWidget).props.slice.coach?.sessionCoverage)
            .toMatchObject({ selected: 1, admitted: 1 }));
        expect(evidenceReads().map(input => ({
            kinds: input.workFactKinds,
            demands: input.requests.map(demand => ({
                ids: demand.sessionIds, turns: demand.query.includeSessionEvidence, transcript: demand.query.includeTranscriptEvidence,
            })),
        }))).toEqual([
            { kinds: ['work'], demands: [{ ids: undefined, turns: true, transcript: false }] },
            ...(savedFacts ? [{ kinds: ['coach'], demands: [{ ids: [session.id], turns: false, transcript: false }] }] : []),
        ]);
    });

    it.each(['answered', 'failed'] as const)('says on each card that the earlier period is shown while a changed period is read (%s)', async outcome => {
        const nowMs = 1_710_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const releaseYear = createDeferred<void>();
        let yearRequested = false;
        let reread: ReturnType<typeof createDeferred<void>> | null = null;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-held-year.test', accountId: 'account-a' }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') {
                    const { dateRange } = UsageAnalyticsQueryRequestSchema.parse(request.body);
                    if (dateRange?.startMs !== undefined && dateRange.endMs !== undefined && dateRange.endMs - dateRange.startMs > 300 * 86_400_000) {
                        yearRequested = true;
                        await releaseYear.promise;
                        if (outcome === 'failed') return Response.json({ error: 'internal' }, { status: 500 });
                        await reread?.promise;
                    }
                    return Response.json(accounting);
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort />
                <RoutedUsagePage initialParams={{ layoutId: 'overview', period: '7days', metric: 'tokens' }} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const word = t('widgetDefinition.refreshing');
        const words = (node: { children: readonly unknown[] }): string => node.children.map(child =>
            typeof child === 'string' ? child : words(child as never)).filter(Boolean).join(' | ');
        const cards = () => screen.findAllByType(WidgetFrame);
        // The cards that still show the earlier period's figures while the chosen one is read.
        const held = () => cards().filter(frame => frame.findAll(node => node.props.accessibilityState?.busy === true).length > 0);
        try {
            await waitForHomeGovernance(() => expect(screen.findAllByType(UsagePeriodSummaryWidget)).toHaveLength(1));
            await flushHookEffects({ cycles: 20 });
            for (const card of cards()) expect.soft(words(card)).not.toContain(word);
            const earlier = screen.findByType(UsagePeriodSummaryWidget).props.query.period;
            await act(async () => { screen.findByType(UsageFilterBar).props.onPeriodChange('year'); });
            await waitForHomeGovernance(() => expect(yearRequested).toBe(true));
            await flushHookEffects({ cycles: 20 });
            expect(screen.findByType(UsagePeriodSummaryWidget).props.query.period).toEqual(earlier);
            expect(held().some(card => card.findAllByType(UsagePeriodSummaryWidget).length > 0)).toBe(true);
            for (const card of held()) {
                expect.soft(words(card), String(card.props.testID)).toContain(word);
            }
        } finally { releaseYear.resolve(); }
        await flushHookEffects({ cycles: 40 });
        // Answered or failed, nothing is being read any more, so no card says it is.
        await waitForHomeGovernance(() => { for (const card of cards()) expect(words(card)).not.toContain(word); });
        if (outcome === 'failed') return;
        // Reading the same period again keeps its figures quietly: the glyph, never the word.
        reread = createDeferred<void>();
        let refreshed: Promise<unknown> | undefined;
        await act(async () => { refreshed = Promise.resolve(screen.findByType(UsagePeriodSummaryWidget).props.model.refresh()); });
        const summary = () => cards().find(card => card.findAllByType(UsagePeriodSummaryWidget).length > 0
            && String(card.props.testID).includes('.widget.'))!;
        await waitForHomeGovernance(() => expect(summary().findAll(node =>
            node.props.testID === `${summary().props.testID}.refreshing`).length).toBeGreaterThan(0));
        expect(words(summary())).not.toContain(word);
        await act(async () => { reread!.resolve(); await refreshed; });
    });

    it.each(['summary', 'transcript'] as const)('projects each opaque Usage %s record before the remaining cohort arrives without publishing an incomplete cohort', async phase => {
        const [{ Encryption }, { encodeBase64 }, { sealEncryptedDataKeyEnvelopeV1 }, { createSessionFixture },
            { createPlainSessionWithDisplayRecordFixture }, { createAccountEncryptionCurrentnessFixtureForCredentials },
            { syncPerformanceTelemetry }] = await Promise.all([
            import('@/sync/encryption/encryption'), import('@/encryption/base64'), import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1'),
            import('@/dev/testkit/fixtures/sessionFixtures'), import('@/dev/testkit/fixtures/sessionDisplayFixtures'),
            import('@/dev/testkit/fixtures/accountEncryptionCurrentness'), import('@/sync/runtime/syncPerformanceTelemetry'),
        ]);
        const nowMs = 1_710_000_000_000;
        const { SessionSystemRecordStoredUpsertRequestSchema } = await import('@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes');
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const ids = ['overview-opaque-first', 'overview-opaque-last'];
        const secret = new Uint8Array(32).fill(7);
        const sessionKey = new Uint8Array(32).fill(9);
        const encryption = await Encryption.create(secret);
        await encryption.initializeSessions(new Map(ids.map(id => [id, sessionKey])));
        const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey,
            recipientPublicKey: encryption.contentDataKey, randomBytes: length => new Uint8Array(length).fill(3) }), 'base64');
        const records = await Promise.all(ids.map(async id => {
            const { ownerMetadata: _owner, displayProjectionV1: _display, ...base } = createPlainSessionWithDisplayRecordFixture({
                id, seq: 1, active: false, createdAt: nowMs - 1000, updatedAt: nowMs - 100,
            });
            return { ...base, metadataLayoutVersion: 0, encryptionMode: 'e2ee' as const, dataEncryptionKey,
                metadata: await encryption.getSessionEncryption(id)!.encryptMetadata(createSessionFixture({ id }).metadata!), agentState: null };
        }));
        const ciphertext = await Promise.all(ids.map(id => encryption.getSessionEncryption(id)!.encryptRawRecord({
            role: 'user', content: { type: 'text', text: `private ${id}` },
        })));
        const credentials = { token: createServedHomeAccountToken('account-a'), secret: encodeBase64(secret, 'base64url') };
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'e2ee' });
        const compactRows = await Promise.all(ids.map(async id => {
            const { session, facts, turns } = createOverviewEvidenceFixture(id, nowMs);
            const records = await Promise.all(facts.map(async fact => ({ kind: fact.kind,
                content: { t: 'encrypted' as const, c: await encryption.getSessionEncryption(id)!.encryptRaw(projectNativeJsonValueForTransport(fact)) },
            })));
            return { sessionId: id, turns,
                workFacts: { session: { ...session, encryptionMode: 'e2ee' as const, dataEncryptionKey }, records } };
        }));
        const firstRecord = createDeferred<void>();
        const releaseTail = createDeferred<void>();
        const releaseCoach = createDeferred<void>();
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-incremental-overview.test', accountId: 'account-a',
            credentials, accountMode: 'e2ee', encryptionCurrentness: () => createAccountEncryptionCurrentnessFixtureForCredentials(credentials) }],
            route: async request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (request.method === 'PUT' && /^\/v2\/sessions\/[^/]+\/system-records$/.test(request.path)) {
                    const write = SessionSystemRecordStoredUpsertRequestSchema.parse(request.body);
                    return Response.json({ record: { ...write, id: 'sysrec_1', revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
                        createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() } });
                }
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const input = UsageSessionEvidenceRequestSchema.parse(request.body);
                    const demand = input.requests[0]!;
                    const selectedIds = demand.sessionIds ?? ids;
                    const rows = selectedIds.map(id => {
                        const index = ids.indexOf(id);
                        const { sessionId, turns, workFacts } = compactRows[index]!;
                        if (phase === 'summary') return { sessionId,
                            workFacts: { session: workFacts.session,
                                records: workFacts.records.filter(record => input.workFactKinds?.includes(record.kind)) },
                            ...(demand.sessionIds === undefined ? { turns } : {}),
                        };
                        return { sessionId, turns, detail: { status: 200 as const, body: { session: records[index]! } },
                            ...(demand.query.includeTranscriptEvidence ? { messages: { status: 200 as const, body: { messages: [{
                                id: `message-${id}`, localId: null, seq: 1, createdAt: nowMs - 800, updatedAt: nowMs - 800,
                                content: { t: 'encrypted' as const, c: ciphertext[index]! },
                            }], hasMore: false } } } : {}) };
                    });
                    if (phase === 'summary' && demand.sessionIds !== undefined) await releaseCoach.promise;
                    if (demand.query.includeTranscriptEvidence !== (phase === 'transcript') || demand.sessionIds !== undefined && phase === 'summary')
                        return Response.json({ requests: [{ query: demand.query, sessionIds: selectedIds }], results: rows });
                    return new Response(new ReadableStream<Uint8Array>({ async start(controller) {
                        const encoder = new TextEncoder();
                        controller.enqueue(encoder.encode(`${JSON.stringify({ requests: [{ query: demand.query, sessionIds: selectedIds }] })}\n${JSON.stringify(rows[0])}\n`));
                        firstRecord.resolve();
                        await releaseTail.promise;
                        controller.enqueue(encoder.encode(`${JSON.stringify(rows[1])}\n`));
                        controller.close();
                    } }), { headers: { 'Content-Type': 'application/x-ndjson' } });
                }
                return artifacts.handle(request.url.toString(), { method: request.method, headers: request.headers,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        syncPerformanceTelemetry.configure({ enabled: true });
        syncPerformanceTelemetry.reset();
        const evidenceReads = () => home!.httpRequests.filter(request => request.path === USAGE_SESSION_EVIDENCE_PATH)
            .map(request => UsageSessionEvidenceRequestSchema.parse(request.body));
        try {
            const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
                <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider><CurrentContextPort />
                    <UsageWidgetPage initialFilters={resolveUsagePageInitialFilters({
                        layoutId: phase === 'summary' ? 'overview' : 'coach', period: 'today', metric: 'tokens', costMode: 'auto',
                        ...(phase === 'transcript' ? { scope: JSON.stringify({ session: ids }) } : {}),
                    })} />
                </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
            </InjectedAuthProvider>);
            const { sync } = await import('@/sync/sync');
            await sync.awaitBootstrapForegroundAcquisition();
            // No plan is connected here, so Projections leaves Overview beside the Limits connect scene (82 follow-up).
            await waitForHomeGovernance(() => expect(screen.findAllByType(WidgetSurface)).toHaveLength(phase === 'summary' ? 6 : 1));
            if (phase === 'transcript') {
                const historyAction = 'usage-page.header.historyAction';
                await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('usage.board.page.historyReadNow')));
                expect(evidenceReads().flatMap(input => input.requests).some(demand => demand.query.includeTranscriptEvidence)).toBe(false);
                await screen.pressByTestIdAsync(historyAction);
            }
            await vi.waitFor(() => expect(home!.httpRequests.some(request => request.path === USAGE_SESSION_EVIDENCE_PATH
                && UsageSessionEvidenceRequestSchema.parse(request.body).requests.some(demand => demand.query.includeTranscriptEvidence === (phase === 'transcript')))).toBe(true));
            await firstRecord.promise;
            await vi.waitFor(() => expect(syncPerformanceTelemetry.snapshot().events
                .filter(event => event.name === (phase === 'transcript' ? 'sync.encryption.decryptMessages.batchDecrypt' : 'sync.encryption.decryptRaw'))
                .reduce((count, event) => count + event.count, 0),
                'the real crypto owner consumes the first opaque row while the network still holds the rest').toBeGreaterThan(0));
            if (phase === 'summary') {
                expect(screen.findAllByType(UsageCoachWidget)[0]?.props.slice.sources).toContainEqual({ source: 'how_you_work', status: 'pending' });
                expect(evidenceReads()).toHaveLength(1);
                expect(screen.findAllByType(UsagePeriodSummaryWidget)[0]?.props.slice.howYouWork?.intervals?.agentTimeMs).toBeUndefined();
            } else {
                expect(screen.getTextContent()).toContain(t('common.cancel'));
            }
            releaseTail.resolve();
            await waitForHomeGovernance(() => {
                if (phase === 'summary') {
                    expect(evidenceReads()).toHaveLength(2);
                    expect(screen.findAllByType(UsagePeriodSummaryWidget)[0]?.props.slice.howYouWork?.intervals?.agentTimeMs).toBe(600);
                } else {
                    expect(screen.findHostByTestId('usage-page.header.historyAction')).toBeNull();
                }
            });
            expect(home.httpRequests.filter(request => request.path === '/v2/sessions/read-batch')).toHaveLength(0);
            if (phase === 'summary') {
                expect(screen.findByType(UsageCoachWidget).props.slice.sources)
                    .toContainEqual({ source: 'how_you_work', status: 'pending' });
                releaseCoach.resolve();
                await waitForHomeGovernance(() => expect(screen.findByType(UsageCoachWidget).props.slice.coach?.sessionCoverage)
                    .toMatchObject({ selected: ids.length, admitted: ids.length }));
                expect(evidenceReads().map(input => ({
                    kinds: input.workFactKinds,
                    demands: input.requests.map(demand => ({ ids: demand.sessionIds?.slice().sort(), transcript: demand.query.includeTranscriptEvidence })),
                }))).toEqual([
                    { kinds: ['work'], demands: [{ ids: undefined, transcript: false }] },
                    { kinds: ['coach'], demands: [{ ids: [...ids].sort(), transcript: false }] },
                ]);
            } else {
                const reads = evidenceReads();
                expect(reads.filter(input => input.readWorkFacts).map(input => input.workFactKinds)).toEqual([['work', 'coach']]);
                const demands = reads.flatMap(input => input.requests);
                expect(demands.filter(demand => !demand.query.includeTranscriptEvidence)).toHaveLength(1);
                expect(demands.filter(demand => demand.query.includeTranscriptEvidence)).toHaveLength(1);
            }
        } finally { releaseTail.resolve(); releaseCoach.resolve(); syncPerformanceTelemetry.configure({ enabled: false }); }
    });

    it.each([false, true])('draws How you work on the shown Tokens choice, and its Session cards from opened E2EE Session time (retained: %s)', async retained => {
        const [{ Encryption }, { encodeBase64 }, { sealEncryptedDataKeyEnvelopeV1 }, { createSessionFixture },
            { createPlainSessionWithDisplayRecordFixture }, { createAccountEncryptionCurrentnessFixtureForCredentials },
            { normalizeSessionAccessProjection }] = await Promise.all([
            import('@/sync/encryption/encryption'), import('@/encryption/base64'), import('@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1'),
            import('@/dev/testkit/fixtures/sessionFixtures'), import('@/dev/testkit/fixtures/sessionDisplayFixtures'),
            import('@/dev/testkit/fixtures/accountEncryptionCurrentness'),
            import('@/sync/engine/sessions/normalizeSessionAccessProjection'),
        ]);
        const nowMs = 1_710_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const id = 'how-today-opened';
        const secret = new Uint8Array(32).fill(7);
        const sessionKey = new Uint8Array(32).fill(9);
        const encryption = await Encryption.create(secret);
        await encryption.initializeSessions(new Map([[id, sessionKey]]));
        const { session: storedSession, turns } = createOverviewEvidenceFixture(id, nowMs);
        const { ownerMetadata: _owner, displayProjectionV1: _display, ...base } = createPlainSessionWithDisplayRecordFixture({
            id, seq: 6, createdAt: storedSession.createdAt, updatedAt: storedSession.updatedAt,
        });
        const session = { ...base, metadataLayoutVersion: 0, encryptionMode: 'e2ee' as const,
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey,
                recipientPublicKey: encryption.contentDataKey, randomBytes: length => new Uint8Array(length).fill(3) }), 'base64'),
            metadata: await encryption.getSessionEncryption(id)!.encryptMetadata(createSessionFixture({ id }).metadata!), agentState: null };
        const compactSession = { ...storedSession, seq: session.seq, encryptionMode: session.encryptionMode,
            dataEncryptionKey: session.dataEncryptionKey, metadataLayoutVersion: session.metadataLayoutVersion };
        const opened = { ...compactSession, metadata: null, agentState: null, sessionTurns: turns.body };
        const facts = retained ? createUsageSessionFactRecordsV1(opened, projectSessionUsageWorkEvidence(opened, [], { messagesComplete: true })) : [];
        const records = await Promise.all(facts.map(async fact => ({ kind: fact.kind,
            content: { t: 'encrypted' as const,
                c: await encryption.getSessionEncryption(id)!.encryptRaw(projectNativeJsonValueForTransport(fact)) },
        })));
        const credentials = { token: createServedHomeAccountToken('account-a'), secret: encodeBase64(secret, 'base64url') };
        const hourlyAccounting = { ...accounting, contributions: [{
            id: 'how-today-accounting', sessionId: id, turnId: 'turn', observedAtMs: nowMs - 600,
            agentId: 'codex', modelId: null, machineId: null, projectKey: null, workspaceId: null,
            source: 'native', tokens: totals.tokens, cost: totals.cost, eventCount: 1,
        }] } satisfies UsageAnalyticsQueryResponse;
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'e2ee' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-how-today-settled.test', accountId: 'account-a',
            credentials, accountMode: 'e2ee', encryptionCurrentness: () => createAccountEncryptionCurrentnessFixtureForCredentials(credentials) }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
                if (request.path === '/v2/usage/query') return Response.json(hourlyAccounting);
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const input = UsageSessionEvidenceRequestSchema.parse(request.body);
                    const demand = input.requests[0]!;
                    return Response.json({ requests: [{ query: demand.query, sessionIds: [id] }], results: [{ sessionId: id,
                        ...(input.readWorkFacts ? { workFacts: { session: compactSession,
                            records: (input.workFactKinds ?? ['work' as const]).map(kind => ({ kind,
                                content: records.find(record => record.kind === kind)?.content ?? null,
                            })) } }
                            : { detail: { status: 200, body: { session } } }),
                        turns, ...(demand.query.includeTranscriptEvidence ? { messages: { status: 200,
                            body: { messages: [], hasMore: false } } } : {}),
                    }] } satisfies UsageSessionEvidenceResponse);
                }
                return artifacts.handle(request.url.toString(), { method: request.method, headers: request.headers,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        type VisitMetric = 'tokens' | 'cost' | undefined;
        let changeMetric: (metric: VisitMetric) => void = () => {};
        function RoutePage() {
            const [metric, setMetric] = React.useState<VisitMetric>();
            changeMetric = setMetric;
            return <UsageWidgetPage initialFilters={{ layoutId: 'how-you-work', period: 'today', metric, costMode: 'auto', focus: null }} />;
        }
        type MeasureDone = (x: number, y: number, width: number, height: number) => void;
        let offset = 0;
        const content = { measureInWindow: (done: MeasureDone) => done(0, -offset, 1000, 3600) };
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider><RoutePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>, { createNodeMock: node => {
            const testId = node.props.testID;
            if (testId === 'usage-page') return { getInnerViewRef: () => content };
            if (typeof testId !== 'string' || !/^usage-area\.widget\.[^.]+$/.test(testId)) return null;
            const top = testId.endsWith('how-you-work:group:0:widget:0') ? 410 : 2_100;
            return { measureInWindow: (done: MeasureDone) => done(0, top - offset, 1000, 300) };
        } });
        await act(async () => screen.findByTestId('usage-page')!.props.onLayout?.({
            nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 900 } },
        }));
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const rhythm = () => screen.findAllByType(UsageRhythmWidget).map(node => node.props);
        const agentTimes = () => screen.findAllByType(UsageDayInAgents).map(node => (node.props as React.ComponentProps<typeof UsageDayInAgents>).model)
            .flatMap(model => 'lanes' in model ? model.lanes.map(lane => lane.agentTimeMs) : []);
        const reads = () => home!.httpRequests.filter(request => request.path === USAGE_SESSION_EVIDENCE_PATH);
        const phases = () => reads().map(request => UsageSessionEvidenceRequestSchema.parse(request.body).requests.map(demand => ({
            ids: demand.sessionIds, transcript: demand.query.includeTranscriptEvidence,
        })));
        const discovery = [{ ids: undefined, transcript: false }];
        await waitForHomeGovernance(() => {
            expect(rhythm()).toHaveLength(1);
            const sky: React.ComponentProps<typeof UsageSkyOfDays>['model'] = screen.findByType(UsageSkyOfDays).props.model;
            expect(sky.days.reduce((sum, day) => sum + (day.value ?? 0), 0)).toBe(15);
            expect(screen.findByType(UsageFilterBar).props.metric, 'the choice shown is the one drawn').toBe('tokens');
            expect(screen.findHostByTestId('usage-area.widget.how-you-work:group:0:widget:1.deferred')).not.toBeNull();
        });
        await flushHookEffects({ cycles: 40 });
        expect(phases(), 'Tokens need no Session evidence').toEqual([]);
        await act(async () => {
            offset = 1_300;
            screen.findByTestId('usage-page')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: offset } } });
        });
        const shownValues = () => {
            const sky: React.ComponentProps<typeof UsageSkyOfDays>['model'] = screen.findByType(UsageSkyOfDays).props.model;
            const tide: React.ComponentProps<typeof UsageWeekTide>['model'] = screen.findByType(UsageWeekTide).props.model;
            const daylight: React.ComponentProps<typeof UsageDaylight>['model'] = screen.findByType(UsageDaylight).props.model;
            return [
                sky.days.reduce((sum, day) => sum + (day.value ?? 0), 0),
                tide.grid.flat().reduce<number>((sum, value) => sum + (value ?? 0), 0),
                daylight.hours.reduce<number>((sum, value) => sum + (value ?? 0), 0),
            ];
        };
        const expectLens = (metric: 'tokens' | 'cost', amount: number) => {
            expect(rhythm().map(({ query }) => [query.metric, query.includeSessionEvidence, query.includeTranscriptEvidence]))
                .toEqual(Array.from({ length: 3 }, () => [metric, false, false]));
            expect(shownValues()).toEqual([amount, amount, amount]);
            expect(agentTimes(), 'A day in agents keeps the opened Session time').toEqual([300]);
        };
        await waitForHomeGovernance(() => expectLens('tokens', 15));
        await flushHookEffects({ cycles: 40 });
        const admittedReads = reads().length;
        expect(phases()).toEqual(retained ? [discovery] : [discovery, [{ ids: [id], transcript: true }]]);
        if (retained) return;
        // The ordinary Session hydration path can publish after Usage has
        // already opened the same server revision. Exercise its real store
        // action, without replacing any Resource or admission helper.
        await act(async () => getStorage().getState().applySessions([createSessionFixture({ id,
            serverId: server.id, seq: session.seq, createdAt: session.createdAt, updatedAt: session.updatedAt,
            metadataVersion: session.metadataVersion, agentStateVersion: session.agentStateVersion,
            metadataLayoutVersion: session.metadataLayoutVersion, encryptionMode: session.encryptionMode,
            access: normalizeSessionAccessProjection(session) ?? undefined,
            sessionTurns: { v: 1, sessionId: id, updatedAt: nowMs - 100, turns: [{
                turnId: 'turn', agentId: 'codex', status: 'completed', startedAt: nowMs - 900,
                terminalAt: nowMs - 600, updatedAt: nowMs - 100,
            }] },
        })]));
        await flushHookEffects({ cycles: 40 });
        expectLens('tokens', 15);
        expect(reads(), 'late local hydration of the already opened revision adds no evidence request').toHaveLength(admittedReads);
        for (const [metric, amount] of [['cost', 1], ['tokens', 15]] as const) {
            await act(async () => changeMetric(metric));
            await waitForHomeGovernance(() => {
                expectLens(metric, amount);
                expect(screen.findByType(UsageDaylight).props.model.night?.share ?? null).toBeNull();
            });
            await flushHookEffects({ cycles: 40 });
            expect(reads(), 'an accounting lens adds no Session evidence request').toHaveLength(admittedReads);
        }
    });

    it('executes each real How you work body only for registration and content on a warm return', async () => {
        vi.spyOn(Date, 'now').mockReturnValue(Math.floor(Date.now() / 60_000) * 60_000 + 1_000);
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-warm-body.test', accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (request.path === '/v1/kv/bulk') return Response.json({ values: [] });
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (request.path === USAGE_SESSION_EVIDENCE_PATH) {
                    const { requests } = UsageSessionEvidenceRequestSchema.parse(request.body);
                    return Response.json({ requests: requests.map(({ query, sessionIds }) => ({ query, sessionIds: sessionIds ?? [] })), results: [] });
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        let warmAcquisition: { reads: number; watches: number; confirmed: number } | undefined;
        const createStore = pluginResource.createPluginUiResourceStore;
        vi.spyOn(pluginResource, 'createPluginUiResourceStore').mockImplementation(input => {
            const { client } = input;
            const { readResource, watchResource } = client;
            const isUsage = (reference: Parameters<typeof readResource>[0]) =>
                typeof reference !== 'string' && 'hostRead' in reference && reference.hostRead === 'usage.query';
            return createStore({ ...input, client: { ...client,
                readResource(reference, options) {
                    if (warmAcquisition && isUsage(reference)) warmAcquisition.reads++;
                    return readResource(reference, options);
                },
                ...(watchResource ? { watchResource(reference: Parameters<typeof watchResource>[0],
                    listener: Parameters<typeof watchResource>[1], options?: Parameters<typeof watchResource>[2]) {
                    const observed = isUsage(reference) ? warmAcquisition : undefined;
                    if (observed) observed.watches++;
                    const result = watchResource(reference, listener, options);
                    if (observed) void result.then(admission => {
                        if (admission.admittedIdentity !== undefined) observed.confirmed++;
                    }, () => {});
                    return result;
                } } : {}),
            } });
        });
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutedUsagePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await waitForHomeGovernance(() => {
            expect(screen.findAllByType(UsagePeriodSummaryWidget)[0]?.props.slice.accounting).toBeDefined();
        });
        const bodyModel = vi.spyOn(usageWidgetResource, 'useUsageWidgetQueryModel');
        const select = async (id: 'coach' | 'how-you-work') => {
            await act(async () => screen.findByType(WidgetAreaLayoutBar).props.onSelect(id));
            await waitForHomeGovernance(() => {
                expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe(id);
                const instances = screen.findAllByType(WidgetSurface).map(node => node.props.instance.id as string);
                expect(instances).toHaveLength(id === 'coach' ? 1 : 8);
                const models = new Map(bodyModel.mock.calls.map(([, instanceId], index) =>
                    [instanceId, bodyModel.mock.results[index]?.value] as const));
                for (const instanceId of instances)
                    expect(models.get(instanceId)).toMatchObject({ slice: expect.any(Object), pending: false, refreshing: false });
            });
            await flushHookEffects({ cycles: 4 });
        };
        await select('coach');
        await select('how-you-work');
        await select('coach');
        bodyModel.mockClear();
        const before = home.requests.length;
        warmAcquisition = { reads: 0, watches: 0, confirmed: 0 };
        await select('how-you-work');
        const reads = home.requests.slice(before).map(request => request.path).filter(path => path === '/v2/usage/query'
            || path === '/v2/usage/query-batch' || path === USAGE_SESSION_EVIDENCE_PATH);
        const phases = new Map<string, string[]>();
        bodyModel.mock.calls.forEach(([, id], index) => {
            const { requestedQuery, slice, pending, refreshing } = bodyModel.mock.results[index]!.value;
            const runs = phases.get(id) ?? [];
            runs.push(!requestedQuery ? 'registration' : pending || refreshing ? 'reading' : slice ? 'content' : 'unavailable');
            phases.set(id, runs);
        });
        expect(reads, 'returning to admitted facts makes no usage read').toEqual([]);
        expect(phases.size).toBe(8);
        expect(warmAcquisition, 'unchanged admitted content is reused by one live watch without a read')
            .toEqual({ reads: 0, watches: 1, confirmed: 1 });
        expect(Object.fromEntries([...phases].filter(([, runs]) => runs.length > 2 || runs.at(-1) !== 'content')),
            'each occurrence runs at most twice and settles on its admitted content').toEqual({});
    });

    it('follows the route-selected view and converges on the last selection', async () => {
        const observedAt = Math.floor(Date.now() / 60_000) * 60_000 + 1_000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(observedAt);
        let shownAccounting = accounting;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-view-paint.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
                : request.path === '/v2/usage/query' ? Response.json(
                    UsageAnalyticsQueryRequestSchema.parse(request.body).filters?.machineIds?.length ? shownAccounting : accounting)
                    : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        let navigate: (id: string) => void = () => {};
        function RoutePage() {
            const [layoutId, setLayoutId] = React.useState('overview');
            navigate = setLayoutId;
            return <UsageWidgetPage initialFilters={{ layoutId, period: '7days', metric: 'cost', costMode: 'auto', focus: null,
                scope: { period: { relative: '7days' }, agents: [], machines: ['machine-a'], projects: [], sources: [], session: null, costBasis: 'auto' } }}
                onLayoutChange={setLayoutId} />;
        }
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><RoutePage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const widgetIds = () => screen.findAllByType(WidgetSurface).map(node => node.props.instance.id as string);
        await waitForHomeGovernance(() => expect(widgetIds().length).toBeGreaterThan(0));
        await flushHookEffects({ cycles: 40 });
        expect(home!.httpRequests.filter(request => request.path === '/v2/usage/query-batch'),
            'Overview admits its visible widgets and inventory in one cold batch').toHaveLength(1);
        const overview = widgetIds();
        await act(async () => { screen.findByType(WidgetAreaLayoutBar).props.onSelect('costs'); });
        await vi.waitFor(() => expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('costs'));
        await vi.waitFor(() => expect(widgetIds()).not.toEqual(overview));
        const costs = widgetIds();
        await vi.waitFor(() => expect(screen.findAllByType(UsageCostFactsWidget)[0]?.props.slice.accounting).toBeDefined());
        await flushHookEffects({ cycles: 40 });
        const admittedAccounting = screen.findAllByType(UsageCostFactsWidget)[0]!.props.slice.accounting;
        const models = vi.spyOn(usageAnalytics, 'buildUsageAnalyticsViewModel');
        const posts = () => home!.requests.filter(request => request.path === '/v2/usage/query'
            || request.path === '/v2/usage/query-batch').length;
        // Route changes (history/deep links) and tab intents consume the same owner.
        await act(async () => { navigate('plans'); });
        await vi.waitFor(() => expect(widgetIds()).not.toEqual(costs));
        await flushHookEffects({ cycles: 40 });
        models.mockClear();
        const postsBeforeRevisit = posts();
        await act(async () => {
            const changes = [
                { kind: 'share', entityId: 'session-one', cursor: 12, changedAt: 1 },
                { kind: 'machineRecipientAccess', entityId: 'machine-one', cursor: 13, changedAt: 1 },
                { kind: 'account', entityId: 'self', cursor: 14, changedAt: 1, hint: { settingsVersion: 8758 } },
                { kind: 'session', entityId: 'session-one', cursor: 15, changedAt: 1, hint: { lastMessageSeq: 14 } },
            ] satisfies Parameters<typeof planSyncActionsFromChanges>[0];
            const planned = planSyncActionsFromChanges(changes, { afterCursor: 10, isSessionListMember: () => true });
            publishHomeAccountChange(server.id, changes.map(change => change.entityId), {
                changeKinds: changes.map(change => change.kind), usageQueryAffects: plannedChangesAffectUsageQuery(planned),
                usageAccountingAffects: plannedChangesAffectUsageAccounting(planned),
            });
        });
        await flushHookEffects({ cycles: 40 });
        await act(async () => { navigate('costs'); });
        await vi.waitFor(() => expect(widgetIds()).toEqual(costs));
        await vi.waitFor(() => expect(screen.findAllByType(UsageCostFactsWidget)[0]?.props.slice.accounting).toBeDefined());
        await flushHookEffects({ cycles: 40 });
        expect(posts() - postsBeforeRevisit, 'an unchanged route revisit creates no accounting request').toBe(0);
        expect(models, 'an unchanged route revisit builds no analytics models').toHaveBeenCalledTimes(0);
        expect(screen.findAllByType(UsageCostFactsWidget)[0]!.props.slice.accounting).toBe(admittedAccounting);
        models.mockRestore();
        // A displayed amount can change without changing the page's header,
        // cost choices, coverage or unfiltered scope inventory.
        // The header says its facts as one line, or as the one notice that replaces them.
        const headerFacts = () => screen.findByType(PageHeader).props.meta ?? screen.findByType(PageHeader).props.details;
        const beforeFacts = headerFacts();
        const beforeToolbar = screen.findByType(UsageFilterBar).props;
        shownAccounting = { ...accounting, totals: { ...totals, eventCount: 2 } };
        await act(async () => { await screen.findAllByType(UsageCostFactsWidget)[0]!.props.model.refresh(); });
        await vi.waitFor(() => expect(screen.findAllByType(UsageCostFactsWidget)[0]!.props.slice.accounting.totals.eventCount).toBe(2));
        expect(headerFacts(), 'unchanged page facts retain the header projection').toBe(beforeFacts);
        expect(screen.findByType(UsageFilterBar).props, 'body-only changes do not republish the page toolbar').toBe(beforeToolbar);
        clock.mockReturnValue(observedAt + 1_000);
        await act(async () => { await screen.findAllByType(UsageCostFactsWidget)[0]!.props.model.refresh(); });
        expect(headerFacts(), 'a raw as-of change within the displayed minute keeps the header projection').toBe(beforeFacts);
        expect(screen.findByType(UsageFilterBar).props).toBe(beforeToolbar);
        const beforeInventoryRefresh = posts();
        await act(async () => { publishHomeAccountChange(server.id, [], { usageAccountingChange: { sessionId: null } }); });
        await vi.waitFor(() => expect(posts()).toBeGreaterThan(beforeInventoryRefresh));
        await flushHookEffects({ cycles: 40 });
        expect(screen.findByType(UsageFilterBar).props, 'equal inventory and sub-minute as-of changes do not rerender page chrome').toBe(beforeToolbar);
        // A real header fact still reaches the mounted page.
        clock.mockReturnValue(observedAt + 60_000);
        await act(async () => { await screen.findAllByType(UsageCostFactsWidget)[0]!.props.model.refresh(); });
        await vi.waitFor(() => expect(headerFacts()).not.toEqual(beforeFacts));
        clock.mockRestore();
        await act(async () => {
            const select = screen.findByType(WidgetAreaLayoutBar).props.onSelect;
            select('costs'); select('coach');
        });
        await vi.waitFor(() => expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('coach'));
        await vi.waitFor(() => expect(widgetIds().length > 0 && widgetIds().every(id => id.startsWith('coach:'))).toBe(true));
        const coach = widgetIds();
        await act(async () => { navigate('overview'); });
        await vi.waitFor(() => expect(widgetIds()).toEqual(overview));
        await act(async () => { navigate('coach'); });
        await vi.waitFor(() => expect(widgetIds()).toEqual(coach));
        expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe('coach');
    });

    it('applies mounted view Action admission to the Capacity Plans link and preserves the layout refusal', async () => {
        onTestFinished(currentRoute.reset);
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-capacity-plans.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
                : request.path === '/v2/usage/query' ? Response.json(accounting)
                : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const { UsageSettingsScreen } = await import('../../../app/(app)/settings/usage');
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><UsageSettingsScreen />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const selectedView = () => screen.findByType(WidgetAreaLayoutBar).props.selectedId;
        const plansLinkId = await waitForHomeGovernance(() => {
            const link = screen.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
                && node.props.testID.endsWith('.plansLink'))[0];
            expect(link).toBeDefined();
            return link!.props.testID as string;
        });
        const state = getStorage().getState();
        const scope = { serverId: server.id, accountId: 'account-a' };
        const settings = state.settings;
        const settingsVersion = state.settingsVersion ?? 0;
        await act(async () => {
            state.applySettingsForScope(scope, { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'ui.current_context.command.invoke': { disabledSurfaces: ['ui'] } },
            }) }, settingsVersion + 1);
        });
        expect(selectedView()).toBe('overview');
        await screen.pressByTestIdAsync(plansLinkId);
        await flushHookEffects({ cycles: 10 });
        expect(selectedView()).toBe('overview');

        await act(async () => {
            state.applySettingsForScope(scope, { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'widgets.area.layout.select': { disabledSurfaces: ['agent'] } },
            }) }, settingsVersion + 2);
        });
        const plansView = screen.findByType(WidgetAreaLayoutBar).props.layouts.find((layout: { id: string }) => layout.id === 'plans');
        const plansCommand = reader?.readCurrentUiContext()?.commands.find(command => command.title === plansView?.name);
        expect(plansCommand).toBeDefined();
        await act(async () => {
            expect(await createDefaultActionExecutor().execute('ui.current_context.command.invoke',
                { commandId: plansCommand!.id }, { surface: 'agent', authority: 'account_automation' })).toMatchObject({
                ok: false, errorCode: 'action_disabled', requestId: expect.any(String),
                details: { actionId: 'widgets.area.layout.select', reason: 'disabled_by_settings', surface: 'agent' },
            });
        });
        expect(selectedView()).toBe('overview');

        await act(async () => {
            state.applySettingsForScope(scope, settings, settingsVersion + 3);
        });
        await screen.pressByTestIdAsync(plansLinkId);
        await waitForHomeGovernance(() => expect(selectedView()).toBe('plans'));
    });
    it.each(['selected', 'select-refused', 'create-refused'] as const)('reports a %s destination after saving a named Usage view', async disposition => {
        const database = await createLightSqliteHarness({ tempDirPrefix: 'usage-named-view-home-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_SOCKET_ADAPTER: 'memory',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
        onTestFinished(() => database.close());
        const homeId = await getOrCreateServerIdentityId();
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const otherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } =
            await import('@happier-dev/protocol/machines/machineStoredContent');
        const happyHomeDir = await createTempDir('usage-named-view-');
        onTestFinished(() => removeTempDir(happyHomeDir));
        const installation = await readOrCreateInstallationIdentity();
        const { id: machineId } = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: installation.installationId, active: true,
            installationMlDsa65PublicKey: new Uint8Array(deriveMachineInstallationMlDsa65PublicKey(decodeBase64(installation.privateKey, 'base64url'))),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            metadata: encodePlainMachineStoredContent({ host: 'fixture', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' }),
            operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
            actorAccountId: account.id, machineId, principal: { kind: 'account', accountId: otherAccount.id }, level: 'admin',
        }))).toMatchObject({ kind: 'saved' });
        const createSession = async (accountId: string) => {
            const session = await db.session.create({ data: { accountId, tag: 'usage-view-publisher', active: false,
                encryptionMode: 'plain', metadata: JSON.stringify({ machineId }) } });
            await db.accessKey.create({ data: { accountId, machineId, sessionId: session.id, data: 'usage-view-binding' } });
            return session.id;
        };
        const sessionId = await createSession(account.id);
        const foreignSessionId = await createSession(otherAccount.id);
        const sessionDetail = (id: string) => {
            const session = createSessionFixture({ id, active: true });
            return createPlainSessionByIdResponseFixture({ ...session,
                metadata: session.metadata ? { ...session.metadata, machineId } : null });
        };
        const issueToken = (accountId: string) => auth.createToken(accountId, undefined,
            { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
        const ownerToken = await issueToken(account.id);
        const foreignToken = await issueToken(otherAccount.id);
        const daemonToken = await auth.createToken(account.id, undefined,
            { kind: 'terminal', authority: 'account_automation', signIn: { none: 'readiness' } });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => account.id, encryptionMode: 'plain' });
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-named-view.test',
            serverIdentityId: homeId, accountId: account.id, credentials: { token: ownerToken } }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === `/v2/sessions/${sessionId}` ? Response.json(sessionDetail(sessionId))
                : request.path === '/v2/usage/query' ? Response.json(accounting)
                : artifacts.handle(request.path + request.url.search, { method: request.method, headers: request.headers,
                    body: request.body === undefined ? undefined : JSON.stringify(request.body) })
                    ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined });
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        const admissionResponses: Array<{ route: string; status: number }> = [];
        app.addHook('onResponse', async (request, reply) => {
            if (request.routeOptions.url) admissionResponses.push({ route: request.routeOptions.url, status: reply.statusCode });
        });
        const ownsSession = (accountId: string, id: string) =>
            id === sessionId && accountId === account.id || id === foreignSessionId && accountId === otherAccount.id;
        const requesterUpdates = await createRequesterCurrentnessSocketHarness();
        const loopback = allowRealServerSocketBoundary(requesterUpdates.serverUrl);
        onTestFinished(async () => { loopback.dispose(); await requesterUpdates.close(); });
        const stopPublishers = startSocket(app);
        registerMachineAdmissionRoutes(app);
        registerExternalActionRoutes(app, { dispatch: async () => { throw new Error('Expected the mounted App to execute'); } });
        app.get('/v1/account/profile', { preHandler: app.authenticate }, async request => ({ id: request.userId }));
        const machinePublication = createMachineFixture({ id: machineId, installationId: installation.installationId });
        app.get(`/v1/machines/${machineId}`, { preHandler: app.authenticate }, async request => ({
            machine: request.userId === account.id
                ? createPlainMachineRowFixture({ id: machineId, accountId: account.id, machine: machinePublication })
                : createPlainSharedMachineRowFixture({ id: machineId, custodianAccountId: account.id,
                    role: 'manage', machine: machinePublication }),
        }));
        app.get('/v1/account/encryption/currentness', { preHandler: app.authenticate }, async () => createAccountEncryptionCurrentnessFixture());
        app.get('/v2/account/settings', { preHandler: app.authenticate }, async () => ({ version: 1, content: { t: 'plain', v: {} } }));
        app.get<{ Params: { sessionId: string } }>('/v2/sessions/:sessionId', { preHandler: app.authenticate }, async (request, reply) => {
            const id = request.params.sessionId;
            if (!ownsSession(request.userId, id)) {
                return reply.code(404).send({ error: 'session-not-found' });
            }
            return sessionDetail(id);
        });
        const restoreHttp = installAxiosFastifyAdapter({ app, origin: home.homes.a!.serverUrl });
        const publishers: Socket[] = [];
        onTestFinished(async () => {
            restoreHttp();
            publishers.forEach(publisher => publisher.disconnect());
            try { await stopPublishers(); } finally { await app.close(); }
        });
        const server = home.homes.a!;
        const publisherOrigin = await app.listen({ host: '127.0.0.1', port: 0 });
        const { io } = await vi.importActual<typeof import('socket.io-client')>('socket.io-client');
        for (const endpoint of [
            { accountId: account.id, token: ownerToken, sessionId },
            { accountId: otherAccount.id, token: foreignToken, sessionId: foreignSessionId },
        ]) {
            const publisher = io(publisherOrigin, { path: '/v1/updates', transports: ['websocket'], autoConnect: false,
                reconnection: false, auth: { token: endpoint.token, sessionId: endpoint.sessionId, clientType: 'session-scoped', machineId,
                    ...buildCurrentCliClientCompatibilitySocketAuth('session-runner') } });
            publishers.push(publisher);
            await new Promise<void>((resolve, reject) => {
                publisher.once('connect', resolve);
                publisher.once('connect_error', reject);
                publisher.connect();
            });
            expect(await publisher.timeout(2_000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
                sessionId: endpoint.sessionId, mutationId: 'usage-view-publisher', snapshot: { state: 'active', activeCount: 1 },
            })).toMatchObject({ status: 'applied' });
            expect(await app.resolveCurrentSessionMachine?.({ accountId: endpoint.accountId, sessionId: endpoint.sessionId }),
                'Home resolves the registered Session publisher').toBe(machineId);
        }
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { ModalProvider } = await import('@/modal/ModalProvider');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><ModalProvider><CurrentUiContextProvider>
                <PluginSurfaceFocusEligibilityProvider active currentUiContextActive>
                    <CurrentContextPort /><RoutedUsagePage />
                </PluginSurfaceFocusEligibilityProvider>
            </CurrentUiContextProvider></ModalProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        const scope = { serverId: server.id, accountId: account.id };
        const { settings, settingsVersion, applySettingsForScope } = getStorage().getState();
        await act(async () => {
            applySettingsForScope(scope, { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, approvalWaivedSurfaces: { 'widgets.area.layout.create': ['ui', 'agent'] },
                ...(disposition === 'select-refused' ? { actions: { 'widgets.area.layout.select': { disabledSurfaces: ['agent'] } } } : {}),
                ...(disposition === 'create-refused' ? { actions: { 'widgets.area.layout.create': { disabledSurfaces: ['agent'] } } } : {}),
            }) }, (settingsVersion ?? 0) + 1);
        });
        const bar = () => screen.findByType(WidgetAreaLayoutBar).props;
        await waitForHomeGovernance(() => {
            expect(bar().selectedId).toBe('overview');
            expect(bar().onCreate).toBeTypeOf('function');
        });
        await act(async () => { bar().onCreate!(); });
        const confirmation = () => reader?.readCurrentUiContext()?.commands.find(row => row.title === t('usage.board.page.newViewCreate'));
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('web-prompt-input')).toBeTruthy();
            expect(confirmation()).toBeDefined();
        });
        const name = 'Disposable view from Overview';
        await act(async () => { screen.findByTestId('web-prompt-input')!.props.onChangeText(name); });
        const command = confirmation()!;
        const { createUiClientActionReverseHandler } = await import('@/sync/ops/actions/clientActionReverseDispatch');
        const receive = createUiClientActionReverseHandler({ ...scope, isCurrent: () => true });
        const { CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID: actionId } = await import('@happier-dev/protocol/actions/actionIds');
        const requestId = 'named-view-confirmation';
        const actionLifetime = new AbortController();
        onTestFinished(() => actionLifetime.abort());
        const signal = actionLifetime.signal;
        const machine = new ApiMachineClient(ownerToken, { id: machineId, encryptionMode: 'plain',
            metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
        const delivered: Array<Pick<ReturnType<typeof UiActionDispatchRequestV1Schema.parse>['context'],
            'actionRequestId' | 'defaultSessionId' | 'actionCaller'>> = [];
        const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, payload) => {
            expect(event).toBe(SOCKET_RPC_EVENTS.CALL);
            expect(payload).toMatchObject({ method: `${machineId}:${ANSWERING_CLIENT_RPC_PREFIX_V1}${currentUiContextReadClientRpcMethod()}` });
            const raw = JSON.parse(JSON.stringify(payload)).params;
            const { context: accepted } = UiActionDispatchRequestV1Schema.parse(raw);
            delivered.push({ actionRequestId: accepted.actionRequestId, defaultSessionId: accepted.defaultSessionId, actionCaller: accepted.actionCaller });
            return { ok: true, result: await receive(raw, { signal }) };
        } });
        // Only Socket.IO delivery is replaced. ApiMachineClient still owns the
        // installed Account check, and the App owns the mounted command result.
        Reflect.set(machine, 'socket', socket);
        const reverseCall = vi.spyOn(machine, 'callConnectedClientRpc');
        const invoke = async (requester: typeof account, token: string, requesterSessionId: string) => {
            const firstResponse = admissionResponses.length;
            const isCurrent = async () => !signal.aborted;
            await createRequesterSessionCredentialCustody({
                happyHomeDir, sessionId: requesterSessionId,
                credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
                attribution: { accountId: requester.id, serverId: server.id, machineId, installationId: installation.installationId },
                homeServerIdentityId: homeId,
            });
            const bootstrap = await resolveRequesterSessionBootstrapFromCustody({
                happyHomeDir, serverId: server.id, sessionId: requesterSessionId,
                serverHttpBaseUrl: server.serverUrl, signal,
                machineAdmissionBoundary: { machineId, daemonToken,
                    isHomeCurrent: () => !signal.aborted, getObservedServerIdentityId: () => homeId,
                    readInstallation: () => installation },
            });
            if (!bootstrap) throw new Error(`Expected Home to admit the recovered requester Session: ${JSON.stringify(admissionResponses.slice(firstResponse))}`);
            const requesterRuntime = { bootstrap, isCurrent: bootstrap.isCurrent,
                readAccountSettingsSnapshot: () => bootstrap.savedSecretOperationContext.readSnapshot()! };
            try {
                const execute = createDaemonSessionAccountActionExecutor({
                    serverId: server.id, serverHttpBaseUrl: server.serverUrl, token: bootstrap.credentials.token,
                    credentials: bootstrap.credentials, requesterRuntime, machineId,
                    anotherAccountSession: requester.id !== account.id,
                    readAccountEncryptionMode: async () => bootstrap.accountEncryptionMode,
                    createExecutor: () => createActionExecutor({ ...createUnavailableActionTransportDeps(),
                        actionAutomations: createEmptyActionAutomationPort(requester.id),
                        clientActionExecute: createClientActionReverseDispatcher(() => machine) }),
                    prepareExternalActionAuthorization: createDaemonSessionAccountActionAuthorizationPreparer({
                        credentials: bootstrap.credentials, requesterRuntime, serverId: server.id, serverHttpBaseUrl: server.serverUrl,
                        machineId, externalActionAccountId: account.id,
                        resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: homeId }),
                        isSessionCallerCurrent: isCurrent, isRuntimeCurrent: () => !signal.aborted,
                        readTrackedSessionAttribution: () => bootstrap.attribution,
                    }),
                });
                const inputId = 'input';
                const actionRequestAttributionV1 = deriveSessionInputActionRequestAttributionV1({
                    requestRef: inputId, persona: { serverId: homeId, sessionId: requesterSessionId },
                    messageRole: 'user', origin: null,
                    inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: requester.id,
                        sessionRelationship: 'owner' },
                });
                return await execute({
                    kind: 'action.execute', actionId, input: { commandId: command.id },
                    requestId: requester === account ? requestId : 'foreign-named-view-confirmation',
                    witness: projectAgentRuntimeDaemonServiceTurnWitnessV1({ turnId: 'turn', inputId,
                        userMessageSeq: 1, userMessageSeqs: [1], callerPermissionMode: 'default', actionRequestAttributionV1,
                        agentStartCaller: {
                            kind: 'session', sessionId: requesterSessionId, starterDepth: 0, turnDepth: 0,
                        } }),
                }, { sessionId: requesterSessionId, isCurrent: bootstrap.isCurrent, signal });
            } finally { await bootstrap.dispose(); }
        };
        const savedViews = () => artifacts.list().filter(row => row.kindHint === WIDGET_SURFACE_ARTIFACT_KIND_V1);
        if (disposition === 'selected') {
            await act(async () => {
                const refusal = await invoke(otherAccount, foreignToken, foreignSessionId);
                expect(refusal, JSON.stringify(refusal)).toMatchObject({ ok: false, errorCode: 'unavailable', error: 'noClient' });
            });
            expect(reverseCall).toHaveBeenLastCalledWith(currentUiContextReadClientRpcMethod(), expect.anything(),
                expect.objectContaining({ principalAccountId: otherAccount.id }));
            expect(delivered).toEqual([]);
            expect(savedViews()).toHaveLength(0);
            expect(confirmation()?.id).toBe(command.id);
        }
        let outcome: Awaited<ReturnType<typeof invoke>> | undefined;
        await act(async () => { outcome = await invoke(account, ownerToken, sessionId); });
        expect(delivered, JSON.stringify(outcome)).toEqual([{ actionRequestId: requestId, defaultSessionId: sessionId,
            actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }]);
        const disabled = (blockedActionId: 'widgets.area.layout.create' | 'widgets.area.layout.select') => ({
            ok: false, errorCode: 'action_disabled', error: 'action_disabled', requestId,
            details: { actionId: blockedActionId, reason: 'disabled_by_settings', surface: 'agent', available: false },
            failureCause: { phase: 'action.policy', errorCode: 'action_disabled', nativeErrorReason: 'disabled_by_settings' },
        });
        if (disposition === 'create-refused') {
            expect(savedViews()).toHaveLength(0);
            expect(bar().selectedId).toBe('overview');
            expect(outcome).toMatchObject(disabled('widgets.area.layout.create'));
            return;
        }
        const [created] = savedViews();
        expect(created).toBeDefined();
        const saved = WidgetAreaLayoutV1Schema.parse(JSON.parse(artifacts.readPlainBody(created!.id)!));
        expect(saved.name).toBe(name);
        if (saved.surface.owner.kind !== 'corePage' || !saved.surface.owner.layoutId) throw new Error('Named view was not persisted');
        const layoutId = saved.surface.owner.layoutId;
        await waitForHomeGovernance(() => expect(bar().layouts).toContainEqual(expect.objectContaining({ id: layoutId, name })));
        if (disposition === 'select-refused') {
            expect(outcome).toMatchObject(disabled('widgets.area.layout.select'));
            expect(bar().selectedId).toBe('overview');
        } else {
            expect(outcome).toMatchObject({ ok: true, result: { value: { status: 'changed' } } });
            expect(bar().selectedId).toBe(layoutId);
        }
    }, 120_000);

    it.each(['overview', 'work'])('admits the personalized %s once and selects from a closing menu across a page republish', async layoutId => {
        socketBoundary = installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary, {
            serverUrl: 'https://usage-page-layout-link.test', token: createServedHomeAccountToken('account-a'),
        });
        const selectedRoutes: string[] = [];
        let inventoryFails = layoutId === 'overview';
        const inventoryRead = createDeferred<void>();
        const inventoryStarted = createDeferred<void>();
        let artifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-page-layout-link.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
                : request.path === '/v2/usage/query' ? Response.json(accounting)
                : request.path === '/v2/usage/query-batch' ? undefined
                // Refuse only the named-layout read; Account bootstrap must still establish a reachable Home.
                : request.path === '/v1/artifacts' && request.method === 'GET' && request.url.searchParams.get('kind') === 'widget_area_layout'
                    ? (inventoryStarted.resolve(), inventoryRead.promise.then(() => inventoryFails
                        ? Response.json({ error: 'database_transaction_timeout' }, { status: 503 })
                        : artifact?.request(request.url, { method: request.method })))
                    : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method })
                        ?? artifact?.request(request.url, { method: request.method }) });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        const surface: WidgetSurfaceRefV1 = { serverId: server.id, accountId: 'account-a',
            owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId } };
        const query = normalizeUsageQuery({});
        const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [{ kind: 'widget', instance: {
            v: 1, id: 'work-only', definition: { kind: 'builtin', id: 'usage_period_summary' },
            bindings: Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined).map(([path, value]) => [path, { kind: 'value', value }])),
        } }] });
        artifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
            kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
        artifact.seed(layout);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const screen = await renderMeasuredPage(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><UsageWidgetPage initialFilters={{ layoutId, period: '7days', metric: 'cost', costMode: 'auto', focus: null }}
                    onLayoutChange={layoutId => selectedRoutes.push(layoutId)} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        await inventoryStarted.promise;
        await flushHookEffects({ cycles: 10 });
        // The selected document is authoritative independently of the slow inventory.
        expect.soft(screen.findAllByType(WidgetSurface).map(node => node.props.instance.id)).toEqual(['work-only']);
        expect.soft(Boolean(screen.findHostByTestId('usage-area.unavailable'))).toBe(false);
        expect.soft(Boolean(screen.findHostByTestId('usage-area.loading'))).toBe(false);
        // The owner request at 18:59Z requires navigable presets even before inventory settles.
        expect.soft(screen.findAllByType(WidgetAreaLayoutBar)).toHaveLength(1);
        expect.soft(screen.findByTestId('usage-views.loading')).toBeNull();
        inventoryRead.resolve();
        if (inventoryFails) {
            // The views' failure is said once, by the page header, not as a second failure line under it.
            await vi.waitFor(() => expect(screen.findHostByTestId('usage-page.header.viewsFailed')).not.toBeNull());
            await vi.waitFor(() => expect(screen.findByType(WidgetAreaLayoutBar).props.layouts.map((view: { id: string }) => view.id).sort())
                .toEqual([...USAGE_WIDGET_PRESET_IDS].sort()));
            expect(screen.findAllHostsByTestId('usage-views.readFailed')).toHaveLength(0);
            expect(screen.findByType(WidgetAreaLayoutBar).props.readFailure).toBeUndefined();
            expect(screen.findAllByType(WidgetSurface).map(node => node.props.instance.id)).toEqual(['work-only']);
            // The header's one Retry rereads the views: their own command, or the page Retry when a page read failed too.
            const retryCommand = reader!.readCurrentUiContext()!.commands.find(command =>
                command.title === `${t('usage.board.page.viewsLabel')}: ${t('common.retry')}`)
                ?? reader!.readCurrentUiContext()!.commands.find(command => command.title === t('usage.board.page.retryRead'));
            expect(retryCommand, `the visible view inventory Retry has a mounted command; published: ${reader!.readCurrentUiContext()!.commands
                .map(command => command.title).filter(title => title.includes(t('common.retry')) || title === t('usage.board.page.retryRead')).join(' | ')}; all: ${reader!.readCurrentUiContext()!.commands.length}; header: ${
                screen.findHostByTestId('usage-page.header.viewsFailed') ? 'views' : screen.findHostByTestId('usage-page.header.failed') ? 'failed' : 'none'}`).toBeDefined();
            inventoryFails = false;
            await act(async () => {
                expect(await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
                    input: { commandId: retryCommand!.id }, context: { surface: 'agent' } })).toMatchObject({ ok: true });
            });
            await vi.waitFor(() => expect(screen.findHostByTestId('usage-page.header.viewsFailed')).toBeNull());
        }
        await vi.waitFor(() => expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe(layoutId));
        // A rendered preset is immediately available; its personal edited marker arrives with inventory.
        await vi.waitFor(() => expect(screen.findByType(WidgetAreaLayoutBar).props.layouts.find((view: { id: string }) => view.id === layoutId))
            .toMatchObject({ isPreset: true, edited: true }));
        const views = screen.findByType(WidgetAreaLayoutBar).props.layouts;
        expect(screen.findByType(WidgetAreaLayoutBar).props.actions).toBeNull();
        expect(views.find((view: { id: string }) => view.id === 'costs')).toMatchObject({ icon: 'currency-dollar' });
        expect(views.map((view: { id: string }) => view.id).sort()).toEqual([...USAGE_WIDGET_PRESET_IDS].sort());
        expect(views.every((view: { name: string }) => typeof view.name === 'string' && view.name.length > 0)).toBe(true);
        expect(views.filter((view: { id: string }) => view.id === layoutId)).toEqual([
            expect.objectContaining({ isPreset: true, edited: true }),
        ]);
        expect(screen.findAllByType(WidgetSurface).map(node => node.props.instance.id)).toEqual(['work-only']);
        await act(async () => {
            screen.findHostByTestId('usage-views')!.props.onLayout({ nativeEvent: { layout: { width: 300, height: 40 } } });
            screen.findByTestId('usage-views.tabs:viewport')!.props.onLayout({ nativeEvent: { layout: { width: 200, height: 40 } } });
            screen.findByTestId('usage-views.tabs:strip')!.props.onLayout({ nativeEvent: { layout: { width: 520, height: 40 } } });
        });
        await screen.pressByTestIdAsync('usage-views.current');
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.items.some((item: { id: string }) => item.id === 'overview'))!;
        const queuedSelection = menu.props.onSelect;
        // DropdownMenu closes before its deferred selection callback. The page can
        // republish in between (for example, after the mounted route binding updates).
        await act(async () => { menu.props.onOpenChange(false); });
        await screen.update(<InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><UsageWidgetPage initialFilters={{ layoutId, period: '7days', metric: 'cost', costMode: 'auto', focus: null }}
                    onLayoutChange={layoutId => selectedRoutes.push(layoutId)} />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>);
        const nextLayoutId = layoutId === 'overview' ? 'costs' : 'overview';
        await act(async () => { queuedSelection(nextLayoutId); });
        await vi.waitFor(() => expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe(nextLayoutId));
        expect(selectedRoutes).toEqual([nextLayoutId]);
        // The page's filter bar names the scope its widgets follow; no frame repeats "This page".
        await vi.waitFor(() => expect(screen.findAllByType(WidgetSurface).length).toBeGreaterThan(1));
        if (nextLayoutId === 'costs') {
            await vi.waitFor(() => expect(screen.findByType(UsageFilterBar).props.metric).toBe('cost'));
        }
        expect(screen.getTextContent()).not.toContain(t('widgetAdd.thisPage'));
        await screen.unmount();
    });
    it('retains a large toolbar inventory, toggles dimensions through UI and agent commands and refuses retired descriptors', async () => {
        let cost = totals.cost;
        let holdUsageReads = false;
        const heldUsageRead = createDeferred<void>();
        let holdLayoutReads = false;
        const heldLayoutRead = createDeferred<void>();
        const layoutReadStarted = createDeferred<void>();
        const accountingReads: ReturnType<typeof UsageAnalyticsQueryRequestSchema.parse>[] = [];
        let artifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        home = await serveActionHomes({ homes: [{ key: 'a', serverUrl: 'https://usage-page-filters.test', accountId: 'account-a' }],
            route: request => request.path === '/v1/features' || request.path === '/v1/features/authenticated'
                ? Response.json(createRootLayoutFeaturesResponse())
                : request.path === '/v2/usage/query-batch' ? undefined
                : request.path === '/v1/kv/bulk' ? Response.json({ values: [] })
                : request.path === '/v2/usage/query' ? (async () => {
                    if (holdUsageReads) await heldUsageRead.promise;
                    const query = UsageAnalyticsQueryRequestSchema.parse(request.body);
                    accountingReads.push(query);
                    const select = <T extends { key: string }>(rows: readonly T[], selected: readonly string[], engine = false) =>
                        selected.length ? rows.filter(row => selected.includes(engine ? row.key.split(':')[0]! : row.key)) : rows;
                    return Response.json({ ...accounting, totals: { ...totals, cost }, breakdowns: {
                        machine: select(accounting.breakdowns!.machine!, query.filters?.machineIds ?? []),
                        source: select(accounting.breakdowns!.source!, query.filters?.sources ?? []),
                        project: select(accounting.breakdowns!.project!, query.filters?.projectKeys ?? []),
                    }, engineTimeline: accounting.engineTimeline!.map(bucket => ({ ...bucket, leaders: select(bucket.leaders, query.filters?.agentIds ?? [], true) })) });
                })()
                : holdLayoutReads && request.path.startsWith('/v1/artifacts') ? (async () => {
                    layoutReadStarted.resolve();
                    await heldLayoutRead.promise;
                    return artifact!.request(request.url, { method: request.method });
                })()
                : createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method })
                    ?? artifact?.request(request.url, { method: request.method }) });
        const server = home.homes.a!;
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        getStorage().setState({ profileScope: { serverId: server.id, accountId: 'account-a' },
            settingsScope: { serverId: server.id, accountId: 'account-a' }, profile: AccountProfileSchema.parse({ id: 'account-a' }) });
        const surface: WidgetSurfaceRefV1 = { serverId: server.id, accountId: 'account-a',
            owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'overview' } };
        const followed = Object.fromEntries(['period', 'agents', 'machines', 'projects', 'sources', 'session', 'costBasis']
            .map(slot => [slot, { kind: 'context' as const, slot }]));
        const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: [
            { kind: 'group', id: 'pinned', context: { period: { kind: 'value', value: { startMs: 1000, endMs: 2000 } } }, children: [{ kind: 'widget', instance: { v: 1, id: 'pinned-body',
                definition: { kind: 'builtin', id: 'usage_period_summary' }, bindings: { ...followed,
                    metric: { kind: 'value', value: 'cost' }, breakdown: { kind: 'value', value: ['model'] } } } }] },
            { kind: 'group', id: 'following', children: [{ kind: 'widget', instance: { v: 1, id: 'following-body',
                definition: { kind: 'builtin', id: 'usage_period_summary' }, bindings: { ...followed,
                    metric: { kind: 'value', value: 'tokens' }, breakdown: { kind: 'value', value: ['agent'] } } } }] },
        ] });
        artifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
            kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
        artifact.seed(layout);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        let observePinnedBody: (() => void) | undefined;
        const screen = await renderMeasuredPage(<React.Profiler id="usage-pinned-body" onRender={() => observePinnedBody?.()}><InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                <CurrentContextPort /><UsageWidgetPage />
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider></React.Profiler>);
        const { sync } = await import('@/sync/sync');
        await sync.awaitBootstrapForegroundAcquisition();
        await flushHookEffects({ cycles: 40 });
        const published = await executeCurrentUiContextAction({ actionId: 'ui.current_context.read', input: {}, context: { surface: 'ui' } });
        expect(published).toMatchObject({ ok: true, result: { entity: { kind: 'usage_summary' } } });
        const invoke = async (title: string, occurrence = 0) => {
            const descriptor = reader?.readCurrentUiContext()?.commands.filter(command => command.title === title)[occurrence];
            expect(descriptor, `mounted command: ${title}`).toBeDefined();
            await act(async () => {
                const result = await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
                    input: { commandId: descriptor!.id }, context: { surface: 'ui' } });
                expect(result.ok).toBe(true);
            });
            await flushHookEffects({ cycles: 30 });
            return descriptor!.id;
        };
        const chip = (field: string) => screen.findAllByType(SelectionListFilterChip)
            .find(node => node.props.filter.id === field)!.props.filter;
        const choice = (field: string, value: string) => chip(field).options.find((option: { id: string }) => option.id === value)!.label;
        const invokeFilter = (field: string, value: string) => {
            const options: readonly { id: string; label: string }[] = chip(field).options;
            const index = options.findIndex(option => option.id === value);
            expect(index, `offered filter option: ${field}/${value}`).toBeGreaterThanOrEqual(0);
            const label = options[index]!.label;
            // Opaque Projects share a human fallback label; each option still owns its own command.
            const occurrence = options.slice(0, index).filter(option => option.label === label).length;
            return invoke(`${chip(field).label}: ${label}`, occurrence);
        };
        const snapshot = reader!.readCurrentUiContext()!;
        const toolbarTitles = ['agents', 'machines', 'projects', 'sources'].flatMap(field =>
            chip(field).options.map((option: { label: string }) => `${chip(field).label}: ${option.label}`));
        expect(snapshot.commands.map(command => command.title)).toEqual(expect.arrayContaining(toolbarTitles));
        expect(snapshot.commands.length).toBeGreaterThan(32);
        expect(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength).toBeGreaterThan(8_192);
        // Observe the query the real body consumes after platform binding and page clauses settle.
        const bodies = () => screen.findAllByType(UsagePeriodSummaryWidget).map(node => normalizeUsageQuery(node.props.query));
        await invokeFilter('machines', 'machine-23');
        await waitForHomeGovernance(() => expect(bodies().map(input => input.machines)).toEqual([['machine-23'], ['machine-23']]));
        await act(async () => { await chip('machines').onChange('machine-23'); });
        await flushHookEffects({ cycles: 30 });
        await act(async () => { await chip('projects').onChange('project-23'); });
        await flushHookEffects({ cycles: 30 });
        await waitForHomeGovernance(() => expect(bodies().map(input => input.projects)).toEqual([['project-23'], ['project-23']]));
        await invokeFilter('projects', 'project-23');
        await waitForHomeGovernance(() => expect(bodies().map(input => input.projects)).toEqual([[], []]));
        // UI scope intents must obey the same Action admission as agent commands.
        const settings = getStorage().getState().settings;
        const scope = { serverId: server.id, accountId: 'account-a' };
        const previousInputs = bodies();
        const viewBar = screen.findByType(WidgetAreaLayoutBar);
        const previousLayout = viewBar.props.selectedId;
        await act(async () => {
            getStorage().getState().applySettingsForScope(scope, { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'ui.current_context.command.invoke': { disabledSurfaces: ['ui'] } },
            }) }, 2);
            await chip('agents').onChange('claude');
            chip('costBasis').onChange('reported');
            screen.findAllByType(SegmentedTabBar).find(node => node.props.testIDPrefix === 'usage-filters.period')!
                .props.onSelectTab('30days');
            viewBar.props.onSelect(viewBar.props.layouts.find((layout: { id: string }) => layout.id !== previousLayout)!.id);
        });
        await flushHookEffects({ cycles: 20 });
        expect(bodies().map(input => input.agents)).toEqual([[], []]);
        expect(bodies()).toEqual(previousInputs);
        expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe(previousLayout);
        await act(async () => { getStorage().getState().applySettingsForScope(scope, settings, 3); });
        await flushHookEffects({ cycles: 10 });
        // Losing the mounted dispatcher must not fall back to a raw page setter.
        unregister?.();
        await act(async () => { await chip('agents').onChange('claude'); });
        await flushHookEffects({ cycles: 10 });
        expect(bodies().map(input => input.agents)).toEqual([[], []]);
        const currentReader = reader!;
        unregister = registerCurrentUiContextActionPort(surface => createCurrentUiContextVoiceToolPort({
            reader: currentReader, invocationSurface: surface, readProjection: () => null, readNavigationBinding: () => null,
        }));
        const oldId = await invokeFilter('agents', 'codex');
        expect(chip('agents').options.map((option: { id: string }) => option.id)).toEqual(expect.arrayContaining(['claude', 'codex', 'pi']));
        await act(async () => { await chip('agents').onChange('claude'); });
        await flushHookEffects({ cycles: 30 });
        await invokeFilter('machines', 'machine-a');
        await invokeFilter('sources', 'native');
        await invokeFilter('projects', 'project-a');
        // Published Actions use the page's semantic cost-basis label, not a raw
        // translation-key interpolation (API-equivalent has no usage.<id> key).
        await invoke(choice('costBasis', 'reported'));
        expect(bodies().every(input => input.costBasis === 'reported')).toBe(true);
        expect(bodies()).toHaveLength(2);
        for (const input of bodies()) expect(input).toMatchObject({ agents: ['claude', 'codex'], machines: ['machine-a'],
            sources: ['native'], projects: ['project-a'] });
        expect(bodies()).toEqual(expect.arrayContaining([
            expect.objectContaining({ period: { startMs: 1000, endMs: 2000 }, metric: 'cost', breakdown: [] }),
            expect.objectContaining({ metric: 'tokens', breakdown: [] }),
        ]));
        const shownQueries = () => screen.findAllByType(UsagePeriodSummaryWidget).map(node => normalizeUsageQuery(node.props.query));
        expect(shownQueries()).toHaveLength(2);
        for (const query of shownQueries()) expect(query).toMatchObject({ agents: ['claude', 'codex'], machines: ['machine-a'],
            sources: ['native'], projects: ['project-a'] });
        const previousFollowingPeriod = shownQueries().find(query => query.metric === 'tokens')!.period;
        await flushHookEffects({ cycles: 40 });
        const beforePeriodReads = accountingReads.length;
        holdLayoutReads = true;
        try {
            await invoke(t(getUsagePeriodDefinition('all').translationKey));
            await layoutReadStarted.promise;
            await flushHookEffects({ cycles: 30 });
            expect(shownQueries().find(query => query.metric === 'tokens')!.period).toEqual(previousFollowingPeriod);
            expect(accountingReads, 'pending layout admission must not acquire a mixed old-widget/new-page cohort').toHaveLength(beforePeriodReads);
        } finally {
            holdLayoutReads = false;
            await act(async () => { heldLayoutRead.resolve(); });
        }
        await flushHookEffects({ cycles: 30 });
        await waitForHomeGovernance(() => expect(shownQueries().find(query => query.metric === 'tokens')!.period).toEqual({ relative: 'all' }));
        await waitForHomeGovernance(() => expect(accountingReads.slice(beforePeriodReads).some(query => query.dateRange?.startMs === 0)).toBe(true));
        expect(accountingReads.slice(beforePeriodReads).every(query => (query.dateRange?.startMs ?? 0) <= 1000),
            'admitted All and pinned ranges must not acquire the obsolete page range').toBe(true);
        expect(shownQueries().find(query => query.metric === 'tokens')!.period).not.toEqual(previousFollowingPeriod);
        expect(shownQueries().find(query => query.metric === 'cost')).toMatchObject({
            period: { startMs: 1000, endMs: 2000 }, metric: 'cost', breakdown: [],
        });
        // Resume the existing day-granularity continuity journey after the All admission control.
        await invoke(t(getUsagePeriodDefinition('30days').translationKey));
        const allAgents = chip('agents').options[0].label;
        await invoke(`${chip('agents').label}: ${allAgents}`);
        await waitForHomeGovernance(() => expect(bodies().map(input => input.agents)).toEqual([[], []]));
        expect(bodies().every(input => input.machines[0] === 'machine-a')).toBe(true);
        await invokeFilter('agents', 'pi');
        await invokeFilter('agents', 'pi');
        await waitForHomeGovernance(() => expect(bodies().map(input => input.agents)).toEqual([[], []]));
        const retainedCommand = await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
            input: { commandId: oldId }, context: { surface: 'ui' } });
        expect(retainedCommand).toMatchObject({ ok: true });
        await waitForHomeGovernance(() => expect(bodies().map(input => input.agents)).toEqual([['codex'], ['codex']]));
        await invokeFilter('agents', 'codex');
        await waitForHomeGovernance(() => expect(bodies().map(input => input.agents)).toEqual([[], []]));
        // The first mounted body is pinned: changing only the page period must not
        // traverse its chart, ranked, or contribution rows just to name cost bases.
        await flushHookEffects({ cycles: 40 });
        const pinnedBody = () => screen.findAllByType(UsagePeriodSummaryWidget)
            .find(node => normalizeUsageQuery(node.props.query).metric === 'cost')!;
        const retainedAccounting: UsageAnalyticsQueryResponse = pinnedBody().props.slice.accounting;
        expect(screen.findByType(UsageFilterBar).props.costBasisOptions).toEqual(['auto', 'reported']);
        let rowReads = 0;
        const restoreRows: (() => void)[] = [];
        const observeRead = (target: object, field: string) => {
            const descriptor = Object.getOwnPropertyDescriptor(target, field);
            const value: unknown = Reflect.get(target, field);
            Object.defineProperty(target, field, { configurable: true, enumerable: descriptor?.enumerable ?? false,
                get: () => { rowReads += 1; return value; } });
            restoreRows.push(() => { if (descriptor) Object.defineProperty(target, field, descriptor); else Reflect.deleteProperty(target, field); });
        };
        // Header length reads and Resource reference reconciliation are legitimate.
        // Observe actual row content consumed by analytics/chart derivation instead.
        observeRead(retainedAccounting, 'series');
        for (const rows of Object.values(retainedAccounting.breakdowns ?? {})) {
            for (const row of rows ?? []) observeRead(row, 'tokens');
        }
        for (const bucket of retainedAccounting.engineTimeline ?? []) {
            for (const row of bucket.leaders) observeRead(row, 'tokens');
        }
        holdUsageReads = true;
        const committedAccounting: unknown[] = [];
        observePinnedBody = () => committedAccounting.push(pinnedBody()?.props.slice.accounting ?? null);
        try {
            await invoke(t(getUsagePeriodDefinition('7days').translationKey));
            expect(pinnedBody().props.slice.accounting).toBe(retainedAccounting);
            expect(committedAccounting.length).toBeGreaterThan(0);
            expect(committedAccounting.every(value => value === retainedAccounting),
                'a range change keeps the pinned body populated at every committed frame').toBe(true);
            expect(screen.findByType(UsageFilterBar).props.costBasisOptions).toEqual(['auto', 'reported']);
            expect(rowReads, 'page cost-basis choices do not traverse pinned accounting rows').toBe(0);
        } finally {
            observePinnedBody = undefined;
            restoreRows.forEach(restore => restore());
            holdUsageReads = false;
            heldUsageRead.resolve();
        }
        cost = { ...totals.cost, reportedUsd: 0, estimatedUsd: 2, apiEquivalentUsd: 3 };
        await act(async () => { await pinnedBody().props.model.refresh(); });
        await vi.waitFor(() => expect(screen.findByType(UsageFilterBar).props.costBasisOptions)
            .toEqual(['auto', 'estimated', 'api_equivalent']));
        const currentId = reader!.readCurrentUiContext()!.commands[0]!.id;
        await act(async () => retireActiveServerAccountScopeLifetime());
        const retired = await executeCurrentUiContextAction({ actionId: 'ui.current_context.command.invoke',
            input: { commandId: currentId }, context: { surface: 'ui' } });
        expect(retired.ok).toBe(false);
    });
});

describe('Usage tab read budgets', () => {
    let budgetHome: Awaited<ReturnType<typeof serveActionHomes>> | undefined;

    afterEach(async () => {
        vi.restoreAllMocks();
        standardCleanup();
        retireActiveServerAccountScopeLifetime();
        invalidateUsageQueryResources();
        const servedHome = budgetHome;
        budgetHome = undefined;
        await servedHome?.dispose();
    });

    it.each([1, 4])('opens and returns to the Usage tab with %i visible cards sharing one accounting batch', async visibleCards => {
        const nowMs = 1_710_000_000_000;
        vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        const layoutId = 'costs';
        const accountingPath = '/v2/usage/query-batch';
        let layoutArtifact: ReturnType<typeof createLayoutArtifactHttpBoundary<WidgetAreaLayoutV1>> | undefined;
        // The Home harness installs the real Sync singleton bridge before restoring credentials.
        budgetHome = await serveActionHomes({ homes: [{ key: 'a', serverUrl: `https://usage-tab-budget-${visibleCards}.test`, accountId: 'account-a' }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                // The served Home projects this accounting fixture onto the physical batch transport.
                if (request.path === '/v2/usage/query') return Response.json(accounting);
                if (layoutArtifact && request.path.startsWith('/v1/artifacts')) {
                    return layoutArtifact.request(request.url, { method: request.method, body: JSON.stringify(request.body) });
                }
                return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
            } });
        const censusHome = budgetHome;
        const server = censusHome.homes.a!;
        const scope = { serverId: server.id, accountId: 'account-a' };
        publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
        publishAppliedActiveServerRuntimeAvailability(true);
        const surface: WidgetSurfaceRefV1 = { ...scope, owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId } };
        const { flattenWidgetLayoutWidgetsV1, WidgetLayoutItemsV1Schema } = await import('@happier-dev/protocol/widgets');
        const costs = createUsageWidgetPresets().find(preset => preset.id === layoutId)!;
        const costCard = flattenWidgetLayoutWidgetsV1(WidgetLayoutItemsV1Schema.parse(costs.items)).find(({ instance }) =>
            instance.definition.kind === 'builtin' && instance.definition.id === 'usage_cost_facts')!;
        const layout = WidgetAreaLayoutV1Schema.parse({ v: 1, surface, items: Array.from({ length: visibleCards }, (_, index) => ({
            ...costCard, instance: { ...costCard.instance, id: `cost-card-${index}` },
        })) });
        layoutArtifact = createLayoutArtifactHttpBoundary('account-a', { artifactId: buildWidgetSurfaceArtifactIdV1(surface),
            kind: WIDGET_SURFACE_ARTIFACT_KIND_V1, defaultLayout: layout, parseLayout: value => WidgetAreaLayoutV1Schema.parse(value),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1 });
        layoutArtifact.seed(layout);

        const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = (await TokenStorage.getCredentialsForServerUrl(server.serverUrl))!;
        const storage = getStorage();
        await waitForHomeGovernance(() => {
            const state = storage.getState();
            expect(state.settingsScope).toMatchObject(scope);
            expect(state.isDataReady).toBe(true);
        });
        expect(await getSyncSingleton().awaitBootstrapForegroundAcquisition()).toBe(true);

        const [{ createSessionFixture }, { createHydratedPlainMachineFixture }, { publishMachineInventoryForTest }] = await Promise.all([
            import('@/dev/testkit/fixtures/sessionFixtures'),
            import('@/dev/testkit/fixtures/machineFixtures'),
            import('@/dev/testkit/harness/machinePresence'),
        ]);
        await publishMachineInventoryForTest(scope, Array.from({ length: 600 }, (_, index) => createHydratedPlainMachineFixture({
            id: `budget-machine-${index}`, accountId: scope.accountId, machine: { activeAt: nowMs, presenceProtocolVersion: 1 },
        })));
        storage.getState().applySessions(Array.from({ length: 1_000 }, (_, index) => createSessionFixture({
            id: `budget-session-${index}`, serverId: scope.serverId, createdAt: nowMs - 1_000, updatedAt: nowMs,
        })));

        const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
        const { WorkspaceRouteBody } = await import('@/app/(app)/settings/usage');
        // The harness drives tab transitions. The hosted route still binds its own router.
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const visit = (open: boolean) => <InjectedAuthProvider credentials={credentials}>
            <MainAppTabStateProvider><AppPaneProvider><CurrentUiContextProvider>
                {open ? <DestinationInstanceHost tabId="usage" pathname="/settings/usage"
                    ref={{ kind: 'settings', params: { pageId: 'usage', layoutId, period: '7days', metric: 'cost' } }}
                    focused visible navigation={navigation}>
                    <WorkspaceRouteBody />
                </DestinationInstanceHost> : null}
            </CurrentUiContextProvider></AppPaneProvider></MainAppTabStateProvider>
        </InjectedAuthProvider>;
        const { createLayoutChangeEvent } = await import('@/dev/testkit/fixtures/nativeEventFixtures');
        const viewport = { x: 0, y: 0, width: 1000, height: 900 };
        const noDetailReads = {
            '/v2/usage/query': 0, [USAGE_SESSION_EVIDENCE_PATH]: 0, '/v1/machines': 0, '/v1/machines/read-batch': 0,
            '/v2/sessions': 0, '/v2/sessions/active': 0, '/v2/sessions/query': 0, '/v2/sessions/read-batch': 0,
            'individual Session detail': 0, 'individual Machine detail': 0,
        };
        await expectHomePageReadCosts({
            home: { get requests() {
                return censusHome.httpRequests.map(({ path }) => {
                    if (/^\/v[12]\/sessions\/budget-session-/.test(path)) return { path: 'individual Session detail' };
                    if (path.startsWith('/v1/machines/budget-machine-')) return { path: 'individual Machine detail' };
                    return { path };
                });
            } },
            mount: () => renderMeasuredPage(visit(true), viewport.width),
            leave: visit(false),
            returnTo: async screen => {
                await screen.update(visit(true));
                await act(async () => screen.findByTestId('usage-page')!.props.onLayout?.(createLayoutChangeEvent(viewport)));
            },
            settled: screen => {
                expect(screen.findByType(WidgetAreaLayoutBar).props.selectedId).toBe(layoutId);
                const cards = screen.findAllByType(UsageCostFactsWidget);
                expect(cards).toHaveLength(visibleCards);
                for (const card of cards) expect(card.props.slice.accounting?.totals).toEqual(totals);
            },
            cold: { [accountingPath]: 1, ...noDetailReads },
            returning: { [accountingPath]: 0, ...noDetailReads },
            // Presence timers belong to cached Machine rows. The harness still counts all idle HTTP.
            checkIdleTimers: false,
        });
    });
});
