import { afterEach, expect, it, vi } from 'vitest';
import type { ContextType } from 'react';
import { databaseActionLocalIdV1, TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1, TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1,
  TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, TELEMETRY_METRICS_READ_ACTION_ID_V1,
  type TelemetryKeyFlowConfigV1, type TelemetryMetricsReadResultV1 } from '@happier-dev/database-protocol';
import type { HealthCheckResultV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, ActionAutomationIndexV1Schema } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { PluginUiJsonValueV1Schema, type PluginUiSurfaceContextV1 } from '@happier-dev/protocol/plugins/ui';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/events';
import { TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { PluginUiHostPresentationScope } from '@happier-dev/plugin-ui/advanced';
import { projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { renderSurface as renderNativeException } from '@happier-dev/plugins-telemetry/happier-plugin-ui/telemetry-exception-detail-native';
import { exceptionLocalRefV1, getTelemetryException, TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1, TELEMETRY_EXCEPTION_SOURCE_V1 }
  from '../../../../../../packages/plugins/telemetry/src/exceptions/source';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import {
  createProviderSettingsAccountHarness,
  createProviderSettingsHarness,
  installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createTelemetryCollectorActionBoundary } from '@/dev/testkit/harness/telemetryCollectorActionBoundary';
import { t } from '@/text';
import { parseToken } from '@/utils/auth/parseToken';

vi.mock('react-native', async original => {
  const native = await original<typeof import('react-native')>();
  const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
  // The test renderer has no native viewport to mount the occurrence row.
  return { ...native, ...createCapturingFlatListMock({ renderItems: true }).module };
});

// The real sync owner under the canonical Account/RPC boundary; the collector read is the network edge, supplied
// through the reader context the way the Action front door would answer it.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { ServiceCheckDetail } = await import('./ServiceCheckDetail');
const { ServiceCheckWidgetBody } = await import('./ServiceCheckWidget');
const { WidgetFrameBodyCaptionContext } = await import('@/components/widgets/frame/widgetFrameBodyCaption');
const { ServiceCheckList } = await import('./ServiceCheckList');
const { ServiceCheckResponseTrend } = await import('./ServiceCheckResponseTrend');
const { StackedSeriesChart } = await import('@happier-dev/plugin-ui/presentation');
const { serviceCheckListFacts } = await import('./serviceCheckPresentation');
const { ServiceCheckCollectorTrendReaderContext } = await import('./useServiceCheckCollectorTrend');
const { readTelemetryCheckHistory } = await import('./telemetryMetricSeries');
const { createFrontDoorUiActionExecutor } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
const { bindMountedPluginUiActivity } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
const { createPluginSurfaceActionHostApi } = await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch');
const { createPluginSurfaceActionControls } = await import('@/components/plugins/surfaces/pluginSurfaceActionControls');
const { createMountedPluginUiPresentationHost } = await import('@/components/plugins/surfaces/mountedPluginUiPresentationHost');
const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { configuredCheckDefinitionKey, useConfiguredCheckDefinitions } = await import('@/components/store/inventory/useConfiguredCheckDefinitions');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
});

const NOW = Date.UTC(2026, 10, 17, 19, 52);
const HOUR = 3_600_000;
const keyFlow = {
  environmentId: 'env-prod', serviceName: 'billing-api',
  measure: { kind: 'route' as const, routes: [{ method: 'POST', route: '/checkout' }, { method: 'GET', route: '/api/cart' }], statistic: 'p95' as const },
  windowMs: 600_000, threshold: { operator: 'above' as const, value: 800 },
};
const evidence: TelemetryMetricsReadResultV1['result']['evidence'] = { v: 1, items: [
  { source: { kind: 'entry', label: 'Collector metrics' }, author: { kind: 'process' }, text: 'Request history' },
] };
const result = (minutesAgo: number, status: 'up' | 'down', latencyMs: number) =>
  ({ status, observedAt: NOW - minutesAgo * 60_000, latencyMs, evidence });

function row(kind: 'keyFlow' | 'http', config: TelemetryKeyFlowConfigV1 = keyFlow,
  latest: HealthCheckResultV1 = {
    status: 'down', observedAt: NOW, latencyMs: 1420, evidence,
  }, presentation?: { scope: { serverId: string; accountId: string }; environmentNames: ReadonlyMap<string, string> },
  automationId = `automation-${kind}`) {
  return {
    kind: 'configuredCheck', key: `check-${automationId}`, scope: presentation?.scope ?? { serverId: 'server-1', accountId: 'account-1' },
    automationId, triggerId: 'trigger-1',
    native: { name: 'Checkout', templateVersion: 1, enabled: true, triggers: [] },
    definitionFacts: { kind: 'available', observerMachineId: 'observer-a', environmentNames: presentation?.environmentNames,
      checks: [{ checkId: 'c1', name: kind === 'keyFlow' ? 'Key flow' : 'HTTP',
      targetLabel: kind === 'keyFlow' ? 'POST /checkout, GET /api/cart' : 'shop.example', periodMs: 60_000, domainId: null,
      keyFlow: kind === 'keyFlow' ? config : null, ...(kind === 'keyFlow' ? { collectorMachineId: 'collector-b' } : {}) }] },
    lastResults: { kind: 'available', checks: [{ checkId: 'c1', result: latest,
      recentResults: [result(2, 'up', 380), result(1, 'down', 1380), latest], recentResultsCoverage: 'complete' }] },
  } as never;
}

const read: TelemetryMetricsReadResultV1 = {
  result: { status: 'down', observedAt: NOW, evidence },
  routes: [
    { method: 'POST', route: '/checkout', result: { status: 'down', observedAt: NOW, evidence,
      measurements: { measure: 'p95', value: 1420, unit: 'ms', basis: 'metric_points', producers: [], window: { since: NOW - 24 * HOUR, until: NOW },
        completeness: 'complete', reasons: [], p95Ms: 1420, errorRate: 0.024, requestCount: 961 } } },
    { method: 'GET', route: '/api/cart', result: { status: 'up', observedAt: NOW, evidence,
      measurements: { measure: 'p95', value: 96, unit: 'ms', basis: 'metric_points', producers: [], window: { since: NOW - 24 * HOUR, until: NOW },
        completeness: 'complete', reasons: [], p95Ms: 96, errorRate: 0.003, requestCount: 2410 } } },
  ],
  trend: [
    { since: NOW - 3 * HOUR, until: NOW - 2 * HOUR, unit: 'ms', value: 310, p95: 310, errorRate: 0.003, count: 400 },
    { since: NOW - 2 * HOUR, until: NOW - HOUR, unit: 'ms', value: 330, p95: 330, errorRate: 0.002, count: 420 },
    { since: NOW - HOUR, until: NOW, unit: 'ms', value: 1420, p95: 1420, errorRate: 0.024, count: 380 },
  ],
};

function recordingReader() {
  const calls: unknown[] = [];
  const reader = async (input: unknown) => { calls.push(input); return read; };
  return { calls, reader };
}

it('reads the newest Key flow window only when the retained check is presented', async () => {
  const { calls, reader } = recordingReader();
  const view = (active: boolean, observedAt: number) => (
    <PluginSurfaceFocusEligibilityProvider active={active}>
      <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
        <ItemList><ServiceCheckDetail row={row('keyFlow', keyFlow, { status: 'down', observedAt, evidence })} nowMs={NOW} /></ItemList>
      </ServiceCheckCollectorTrendReaderContext.Provider>
    </PluginSurfaceFocusEligibilityProvider>
  );
  const screen = await renderScreen(view(false, NOW - 2));
  await act(async () => screen.update(view(false, NOW - 1)));
  expect(calls).toEqual([]);
  await act(async () => screen.update(view(true, NOW)));
  expect(calls).toEqual([expect.objectContaining({ until: NOW })]);
  expect(screen.findHostByTestId('services.check.keyFlow.latency')).toBeTruthy();
});

it.each([true, false])('reads the Environment only when the Check inventory lacks its name (known: %s)', async (known) => {
  const { reader } = recordingReader();
  const path = '/v1/deployments/environments/env-prod?serverId=srv_check_inventory&includeArtifacts=true';
  const scope = await account.restore({ currentAccount: true, serverIdentityId: 'srv_check_inventory', features: FeaturesResponseSchema.parse({
    features: { deployments: { enabled: true } }, capabilities: {},
  }), httpAnswers: { [path]: { status: 404 },
    [AUTOMATION_ACTION_INDEX_HTTP_PATH_V1]: { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) },
  } });
  const check = row('keyFlow', keyFlow, undefined, { scope,
    environmentNames: new Map(known ? [['env-prod', 'Checkout production']] : []),
  });
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckDetail row={check} nowMs={NOW} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  try {
    await vi.waitFor(() => {
      expect(account.home.requestsFor(path)).toHaveLength(known ? 0 : 1);
      if (known) expect(screen.getTextContent()).toContain('Checkout production');
    });
  } finally { await screen.unmount(); }
});

// J5 / D33: the check page's Key flow section reads the collector that runs it, once, over the 24 hours before its
// newest persisted result, and draws its trend and routes from that one read.
it('opens a Key flow check and reads its trend and routes from its collector once', async () => {
  const { calls, reader } = recordingReader();
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckDetail row={row('keyFlow')} nowMs={NOW} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  expect(calls).toEqual([{ scope: { serverId: 'server-1', accountId: 'account-1' }, collectorMachineId: 'collector-b', config: keyFlow,
    since: NOW - 24 * HOUR, until: NOW }]);
  expect(screen.findHostByTestId('services.check.keyFlow.latency')).toBeTruthy();
  expect(screen.findHostByTestId('services.check.keyFlow.route.POST /checkout')).toBeTruthy();
  // The retained check timings no longer draw a second response chart for a Key flow.
  expect(screen.findHostByTestId('services.check.response')).toBeFalsy();
});

it.each(['detail', 'widget'] as const)('opens a Team Environment Key flow (%s)', async (surface) => {
  const serverIdentityId = 'srv_check_team_collector';
  const accountId = 'team-reader';
  const collectorId = 'foreign-collector';
  const observerId = 'check-observer';
  const automationId = 'team-check';
  const triggerId = AutomationTriggerIdSchema.parse('33333333-3333-4333-8333-333333333341');
  const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('22222222-2222-4222-8222-222222222241');
  const eventRef = HEALTH_CHECK_EVENT_REFS_V1.status;
  const detail = AutomationDefinitionDetailSchema.parse({
    id: automationId, name: 'Checkout', description: null, enabled: true, targetType: null, existingSessionId: null,
    templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [],
    observationOnly: { kind: 'observationOnly', templateVersion: 1 },
    triggers: [{ id: triggerId, kind: 'pluginEvent', revision: 1, enabled: true, createdAt: 1, updatedAt: 1, sourceSelectorId,
      sourceStatus: null, sourceCatalogStatus: null, eventRef, sourceContractVersion: 1,
      observation: { kind: 'checkpointedPull', watcher: { machineId: observerId, machineInstallationId: 'observer-installation',
        pluginId: eventRef.pluginId, materializationId: 'observer-materialization' } },
      triggerDefinitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, automationId, triggerId, triggerRevision: 1, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
        definition: { v: 1, sourceInstanceId: 'checkout-source', displayLabel: 'Checkout', filter: null, maximumObservationAgeMs: null,
          sourceConfig: { v: 1, subject: { kind: 'environment', environmentId: keyFlow.environmentId },
            checks: [{ checkId: 'c1', kind: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, binding: { kind: 'healthCheck' },
              config: keyFlow, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1 }] } },
      })) }],
  });
  const scope = await account.restore({ accountId, currentAccount: true, serverIdentityId,
    features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId } } }),
    httpAnswers: { [`GET /v3/automations/${automationId}`]: { body: detail },
      [AUTOMATION_ACTION_INDEX_HTTP_PATH_V1]: { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) },
    } });
  const environment = createDeploymentEnvironmentHeaderV1({ id: keyFlow.environmentId, serverId: serverIdentityId,
    telemetryMachineId: collectorId, owner: { kind: 'team', teamId: 'services-team' },
    capabilities: { role: 'reader', read: true, deploy: false, editData: false, manage: false,
      manageBindings: false, manageTargets: false, delete: false } });
  const collectionPath = '/v1/deployments/environments';
  const detailPath = `${collectionPath}/${keyFlow.environmentId}`;
  const content = { ...createDeploymentEnvironmentDetailV1().content, name: 'Checkout production' };
  const captured = await captureLazyActionAccountContext(scope.serverId);
  try {
    await captured.createArtifactDocument({ artifactId: environment.contentArtifactId,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
  } finally { captured.dispose(); }
  account.home.answer(scope.serverId, `GET ${collectionPath}`, {
    body: { ok: true, items: [environment], nextCursor: null, coverage: 'complete' },
  });
  if (surface === 'widget') {
    account.home.answer(scope.serverId, `GET ${detailPath}`, { body: { ok: true, environment, targetLinks: [] } });
    const readCount = (path: string) => account.home.requests.filter(request => request.path.split('?')[0] === path).length;
    let caption: string | null = null;
    const screen = await renderScreen(<AccountNoticeInvestigationBoundary>
      <PluginSurfaceFocusEligibilityProvider active>
        <WidgetFrameBodyCaptionContext.Provider value={value => { caption = value; }}>
          <ServiceCheckWidgetBody input={{ check: { serverId: scope.serverId, automationId, triggerId } }}
            serverId={scope.serverId} testID="check-widget" />
        </WidgetFrameBodyCaptionContext.Provider>
      </PluginSurfaceFocusEligibilityProvider>
    </AccountNoticeInvestigationBoundary>);
    try {
      expect(readCount(collectionPath)).toBe(1);
      expect(readCount(detailPath), 'Selected Key flow does not reopen its Environment').toBe(0);
      expect(caption).toContain(content.name);
    } finally { await screen.unmount(); }
    return;
  }
  const collector = createTelemetryCollectorActionBoundary({ accountId, custodianAccountId: 'collector-owner', serverIdentityId,
    machineId: collectorId, readMetrics: () => read });
  const mint = '/v1/actions/action.invoke/execution-authorization';
  const invoke = '/v1/actions/action.invoke';
  let allowed = false;
  account.home.answer(scope.serverId, `POST ${mint}`, { select: async input => {
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
    expect(request.envelope).toMatchObject({ target: { kind: 'machine', machineId: collectorId },
      deploymentReadAdmission: { telemetryCollector: { environmentIds: [keyFlow.environmentId] } } });
    if (!allowed) return { status: 403, body: { error: 'credential_scope_denied', requestId: request.envelope.requestId } };
    const response = collector.handle({ path: mint, body: input })!;
    return { status: response.status, body: await response.json() };
  } });
  account.home.answer(scope.serverId, `POST ${invoke}`, { select: async input => {
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
    expect(request.executionAuthorization?.binding).toMatchObject({ accountId, custodianAccountId: 'collector-owner', machineId: collectorId });
    const response = collector.handle({ path: invoke, body: input })!;
    return { status: response.status, body: await response.json() };
  } });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  expect(lifetime.scope).toEqual({ serverId: serverIdentityId, accountId });
  function Check() {
    const current = useConfiguredCheckDefinitions(lifetime, true, { automationId, triggerId });
    const definitionFacts = current.byTrigger.get(configuredCheckDefinitionKey(automationId, triggerId));
    if (!definitionFacts) return null;
    return <ItemList><ServiceCheckDetail row={{ ...(row('keyFlow') as object), scope: lifetime.scope, automationId, triggerId, definitionFacts } as never}
      nowMs={NOW} /></ItemList>;
  }
  const screen = await renderScreen(<AccountNoticeInvestigationBoundary><Check /></AccountNoticeInvestigationBoundary>);
  try {
    await vi.waitFor(() => expect(account.home.requestsFor(mint), screen.getTextContent()).toHaveLength(1));
    await vi.waitFor(() => expect(screen.findHostByTestId('services.check.keyFlow.retry')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('errors.permissionDenied'));
    expect(account.home.requestsFor(invoke)).toHaveLength(0);
    allowed = true;
    await screen.pressByTestIdAsync('services.check.keyFlow.retry');
    await vi.waitFor(() => expect(screen.findHostByTestId('services.check.keyFlow.latency')).toBeTruthy());
    expect(account.home.requestsFor(invoke)).toHaveLength(1);
    expect(rpc.state.requests.every(request => request.machineId !== collectorId)).toBe(true);
  } finally { await screen.unmount(); }
});

it.each(['member', 'revoked'] as const)('loads exact foreign Issue occurrences on opening the mounted panel (%s)', async access => {
  const serverIdentityId = 'srv_issue_occurrences';
  const accountId = access === 'member' ? 'team-reader' : `outside-team-${access}`;
  const machineId = 'issue-collector';
  const scope = await account.restore({ accountId, currentAccount: true, serverIdentityId,
    features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: { serverIdentity: { serverIdentityId } } }),
    httpAnswers: { [AUTOMATION_ACTION_INDEX_HTTP_PATH_V1]: { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) } } });
  const action = parseQualifiedPluginActionId(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1)!;
  const environmentId = 'production';
  const issueId = 'issue-17';
  const custodianAccountId = 'issue-owner';
  const environment = createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId,
    telemetryMachineId: machineId, owner: { kind: 'team', teamId: 'services-team' } });
  const instance = { v: 1 as const,
    instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1, sourceInstanceId: '0b0e57a0-3c7e-4c7a-9f39-6a4f1f0a1b2c' },
    binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding, localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
    configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration };
  const signal = new AbortController().signal;
  const issueRecord = {
    id: issueId, environmentId, title: 'Checkout write failed', serviceName: 'billing-api', type: 'TypeError',
    status: 'open', count: 1, firstSeenAtMs: NOW, lastSeenAtMs: NOW, asOfMs: NOW, createdAtMs: NOW, updatedAtMs: NOW,
  };
  const fingerprint = 'checkout-fingerprint';
  const getSharedIssue = async () => ({ rowId: issueId, ownerAccountId: custodianAccountId, value: {
    ...issueRecord, fingerprint,
  } });
  // Resolve the Issue address while the requester can see the Environment. The mounted read must
  // respect the requester's current access even when the open Issue still names the collector.
  const readIssueAction = { pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
    localId: databaseActionLocalIdV1(TELEMETRY_ENVIRONMENT_ISSUES_READ_ACTION_ID_V1) };
  const issue = await getTelemetryException({ v: 1, instance, localRef: exceptionLocalRefV1(issueId, custodianAccountId) },
    { signal, accountScope: { serverId: serverIdentityId, accountId }, invokedAtMs: NOW, services: {
      storage: { account: { collection: () => ({ sharing: { get: getSharedIssue } }) } },
      actions: { async execute(ref: unknown, input: unknown, options: unknown) {
        const address = { serverId: serverIdentityId, environmentId };
        if (ref === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
          expect(input).toEqual(address);
          return { ok: true, environment };
        }
        expect(ref).toEqual(readIssueAction);
        expect(input).toEqual({ ...address, selection: 'exact', issueId });
        expect(options).toMatchObject({ machineId, signal });
        return { kind: 'present', item: issueRecord };
      } },
    } } as never);
  if (issue.kind !== 'present') throw new Error('Expected the Team-shared Issue fixture');
  const launchInput = PluginUiJsonValueV1Schema.parse(TriageDetailSurfaceInputV1Schema.parse({
    v: 1, instance, detailData: issue.detailData, panel: 'occurrences', linkedSessions: [],
    observation: { entryRef: { source: TELEMETRY_EXCEPTION_SOURCE_V1, ...issue.localRef },
      observedAtMs: NOW, locator: issue.locator, snapshot: issue.snapshot, viewer: issue.viewer },
  }));
  expect(JSON.stringify(launchInput)).not.toContain(fingerprint);
  const result = { status: 'ok', items: [{ id: 'occurrence-17', at: NOW, origin: 'span', serviceName: 'api-2', serviceVersion: 'v1.43' }] };
  const collector = createTelemetryCollectorActionBoundary({ accountId, custodianAccountId, serverIdentityId, machineId,
    readOccurrences: opened => {
      expect(opened).toMatchObject({ environmentId, issueId, page: { limit: 25 },
        window: { since: expect.any(Number), until: expect.any(Number), bucketMs: expect.any(Number) } });
      expect(opened).not.toHaveProperty('fingerprint');
      return result;
    } });
  const headers = '/v1/deployments/environments';
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: 403 } as const;
  const mint = '/v1/actions/action.invoke/execution-authorization';
  const invoke = '/v1/actions/action.invoke';
  account.home.answer(scope.serverId, `POST ${mint}`, { select: async input => {
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
    expect(request.envelope).toMatchObject({ target: { kind: 'machine', machineId },
      deploymentReadAdmission: { action, telemetryCollector: { environmentIds: [environmentId] } } });
    expect(request.envelope.v === 2 ? request.envelope.pluginInvocation : undefined).toBeUndefined();
    if (access !== 'member') return { status: 403, body: {
      error: 'credential_scope_denied', requestId: request.envelope.requestId, failureCause,
    } };
    const response = collector.handle({ path: mint, body: input })!;
    return { status: response.status, body: await response.json() };
  } });
  account.home.answer(scope.serverId, `POST ${invoke}`, { select: async input => {
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(input);
    expect(request.executionAuthorization?.binding).toMatchObject({ accountId, custodianAccountId, machineId });
    const response = collector.handle({ path: invoke, body: input })!;
    return { status: response.status, body: await response.json() };
  } });
  const lifetime = captureActiveServerAccountScopeLifetime()!;
  expect(lifetime.scope).toEqual({ serverId: serverIdentityId, accountId });
  const requestSurface: PluginUiSurfaceContextV1 = { pluginId: action.pluginId, contributionId: 'exception-detail', surfaceId: 'triage-exception',
    placement: 'appSurface', platform: 'ios', channel: 'internal', resourceScope: [], diagnostics: [] };
  const hostAction = { execute: scopedHomeActionExecutor(lifetime.scope), context: { serverId: lifetime.scope.serverId, runtimeAccountId: accountId } };
  const controls = createPluginSurfaceActionControls({ pluginId: action.pluginId, surfaceId: requestSurface.surfaceId, hostAction,
    projectionScope: lifetime.scope, accountLifetime: lifetime, signal, isPageFromOwnComputer: () => true, isCurrent: lifetime.isCurrent, captureCurrentBinding: () => lifetime.isCurrent });
  const pageMachineId = 'issue-page-machine';
  const host = createPluginSurfaceActionHostApi({
    surfaceContext: requestSurface, accountLifetime: lifetime, actionAccountLifetime: lifetime, hostAction,
    callerBinding: { pluginId: action.pluginId, contributionLocalId: requestSurface.contributionId, occurrenceId: 'issue-page-occurrence',
      materializationRef: { pluginId: action.pluginId, machineId: pageMachineId, materializationId: 'issue-page-installation' } },
    callerPageOrigin: { kind: 'account' },
    contributedAction: { machineId: pageMachineId, serverId: serverIdentityId, accountLifetime: lifetime },
    resourceLifetimeSignal: signal, isCurrent: lifetime.isCurrent, mountedHostApiHandlers: { actionControl: controls.handleRequest },
  });
  const surface = createPluginSurfaceContextFixture({ accountScope: lifetime.scope, target: { kind: 'app' } });
  const handleRequest = vi.fn(bindMountedPluginUiActivity(host.handleRequest, lifetime.isCurrent));
  const adapter = createCanonicalPluginReactNativeHostApiAdapter({
    surface, requestSurface, installedMethods: host.admissionMethods, handleRequest, isCurrent: lifetime.isCurrent,
  });
  const screen = await renderScreen(<PluginUiHostPresentationScope environment={projectHappierUiEnvironment(surface)}
    presentationHost={createMountedPluginUiPresentationHost(undefined, { actionControls: controls })}>
    {renderNativeException({ plugin: { id: action.pluginId, version: '0.0.0' }, surface, hostApi: adapter.api, signal, launchInput })}
  </PluginUiHostPresentationScope>);
  try {
    await vi.waitFor(() => {
      const content = screen.getTextContent();
      if (access === 'member') {
        expect(content).toContain('v1.43 · api-2');
      } else {
        expect(content).toContain('Retry');
        expect(content).toContain('This isn’t allowed here.');
        expect(content).not.toContain('The collector isn’t answering');
        expect(content).not.toContain('credential_scope_denied');
        expect(content).not.toContain('v1.43 · api-2');
      }
    });
    const executions = handleRequest.mock.calls.flatMap(([request], index) =>
      request.method === 'executeAction' ? [handleRequest.mock.results[index]!.value] : []);
    expect(executions).toHaveLength(1);
    if (access === 'member') {
      expect(await executions[0]).toEqual(result);
    } else {
      expect(await executions[0]).toMatchObject({
        code: 'credential_scope_denied',
        failureCause,
        requestId: expect.any(String),
      });
    }
    const headerReads = account.home.requests.filter(request => new URL(request.path, request.serverUrl).pathname === headers);
    expect(headerReads).toHaveLength(0);
    const authorizations = account.home.requestsFor(mint);
    const invocations = account.home.requestsFor(invoke);
    expect(authorizations.map(({ token }) => token && parseToken(token))).toEqual([accountId]);
    expect(invocations.map(({ token }) => token && parseToken(token))).toEqual(access === 'member' ? [accountId] : []);
    expect(JSON.stringify([handleRequest.mock.calls, authorizations, invocations])).not.toContain(fingerprint);
    expect(rpc.state.requests).toHaveLength(0);
  } finally {
    await screen.unmount();
    adapter.retire();
    controls.dispose();
    host.dispose?.();
  }
});

it('keeps the settled Key flow history after a collector refusal and retries the current window', async () => {
  const scope = { serverId: 'server-1', accountId: 'account-1' };
  const windows: unknown[] = [];
  const newer = NOW + 60_000;
  const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
    async invokeContributedAction(request) {
      const { until } = request.input as { until: number };
      windows.push(until);
      if (windows.length === 2 || windows.length === 4) {
        return { ok: false, errorCode: 'database_connection_unavailable', error: 'collector database unavailable' };
      }
      return { ok: true, result: until === NOW ? read : { ...read,
        trend: [{ ...read.trend[0]!, since: NOW, until: newer, value: 180, p95: 180 }] } };
    },
  }), scope.accountId);
  const execute = createFrontDoorUiActionExecutor(executor, { serverId: scope.serverId, expectedAccountId: scope.accountId });
  const reader: ContextType<typeof ServiceCheckCollectorTrendReaderContext> = (input, signal) => readTelemetryCheckHistory(input, execute, { signal });
  const view = (observedAt: number, automationId?: string) => (
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckDetail row={row('keyFlow', keyFlow, { status: 'down', observedAt, evidence }, undefined, automationId)}
        nowMs={observedAt} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>
  );
  const screen = await renderScreen(view(NOW));
  const latency = () => screen.findHostByTestId('services.check.keyFlow.latency')?.findByType(StackedSeriesChart)
    .props.series[0].points.flatMap(({ y }: { y: number | null }) => y === null ? [] : [y]);
  expect(latency()).toEqual([310, 330, 1420]);

  await act(async () => screen.update(view(newer)));
  expect(latency()).toEqual([310, 330, 1420]);
  expect(screen.getTextContent()).toContain(t('approvals.transientFailureTitle'));
  expect(windows).toEqual([NOW, newer]);

  await screen.pressByTestIdAsync('services.check.keyFlow.retry');
  expect(latency()).toEqual([180]);
  expect(screen.findHostByTestId('services.check.keyFlow.retry')).toBeFalsy();
  expect(windows).toEqual([NOW, newer, newer]);

  await act(async () => screen.update(view(newer, 'another-saved-check')));
  expect(latency()).toBeUndefined();
  expect(screen.getTextContent()).toContain(t('approvals.transientFailureTitle'));
  expect(windows).toEqual([NOW, newer, newer, newer]);
});

it('shows Unknown and no response line when the collector recorded no requests', async () => {
  const check = row('keyFlow', keyFlow, { status: 'unknown', observedAt: NOW, evidence });
  const scope = { serverId: 'server-1', accountId: 'account-1' };
  const reader = async () => ({
    ...read,
    result: { status: 'unknown' as const, observedAt: NOW, evidence },
    trend: read.trend.map(interval => ({ ...interval, value: 0, p95: 0, count: 0 })),
  });
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckList rows={[check]} scope={scope} grouping="attention"
        selection={{ selectedKey: null, onSelect() {}, onSelectedRow() {} }}
        accessibilityLabel="Checks" testID="monitoring.checks" /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  expect(screen.getTextContent()).toMatch(/health unknown/i);
  expect(screen.tree.root.findAllByType(StackedSeriesChart)).toHaveLength(0);
});

it.each([
  { reason: 'no_traffic', detail: null },
  { reason: 'collector_unavailable', detail: 'collectorUnavailable' },
  { reason: 'capture_coverage_lost', detail: 'missingCoverage' },
] as const)('presents the saved Unknown cause $reason in the check facts', async ({ reason, detail }) => {
  const check = row('keyFlow', keyFlow, {
    status: 'unknown', observedAt: NOW, evidence,
    cause: {
      kind: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, vantage: 'sameMachine', observerMachineId: 'collector-b', reason,
    },
    measurements: {
      measure: 'p95', unit: 'ms', basis: 'metric_points', producers: [],
      window: { since: NOW - keyFlow.windowMs, until: NOW }, completeness: 'unknown', reasons: [reason],
    },
  });
  // The trend and route can have different coverage from the saved evaluation.
  const reader = async () => ({ ...read, routes: [
    { ...read.routes[0]!, result: {
      ...read.routes[0]!.result, status: 'unknown' as const,
      cause: { kind: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1, vantage: 'sameMachine' as const,
        observerMachineId: 'collector-b', reason: 'capture_coverage_lost' },
      measurements: { measure: 'p95', unit: 'ms', basis: 'metric_points' as const, producers: [],
        window: { since: NOW - 24 * HOUR, until: NOW }, completeness: 'unknown' as const, reasons: ['capture_coverage_lost', 'no_traffic'] },
    } },
    read.routes[1]!,
  ] });
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckDetail row={check} nowMs={NOW} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  const text = screen.getTextContent();
  expect(text).toMatch(/unknown/i);
  expect(text).toContain(t('deploymentTelemetry.comparison.missingCoverage'));
  if (detail) {
    expect(text).toContain(t(`deploymentTelemetry.comparison.${detail}`));
    expect(text).not.toMatch(/no requests/i);
  } else {
    expect(text).toMatch(/no requests in/i);
  }
});

it('keeps historical errors in the graph and Routes when the saved check window has no traffic', async () => {
  const config: TelemetryKeyFlowConfigV1 = { ...keyFlow,
    measure: { ...keyFlow.measure, statistic: 'errorRate' } };
  const check = row('keyFlow', config, { status: 'unknown', observedAt: NOW, evidence,
    measurements: { measure: 'errorRate', unit: '1', basis: 'metric_points', producers: [],
      window: { since: NOW - config.windowMs, until: NOW }, completeness: 'unknown', reasons: ['no_traffic'] } });
  const history = { ...read, trend: [{ since: NOW - 5 * HOUR, until: NOW - 4 * HOUR,
    unit: 'ms', p95: 310, errorRate: 1 / 3, count: 3 }] };
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={async () => history}>
      <ItemList><ServiceCheckDetail row={check} nowMs={NOW} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  const errors = screen.findHostByTestId('services.check.keyFlow.errors');
  expect(errors).toBeTruthy();
  const { TelemetryChartHead } = await import('./TelemetryChartHead');
  expect(errors?.findByType(TelemetryChartHead).props.latest).toBeNull();
  expect(errors?.findByType(StackedSeriesChart).props.series[0].points[0].y).toBe(1 / 3);
  expect(screen.getTextContent()).toContain('2.4% errors');
});

it.each([[2.5, '$2.50'], [undefined, null]])('heads Spend with the newest hour only, priced (%s) or not', async (value, latest) => {
  const config: TelemetryKeyFlowConfigV1 = { ...keyFlow, measure: { kind: 'spend', costMode: 'api_equivalent' },
    threshold: { operator: 'above', value: 5 } };
  const history: TelemetryMetricsReadResultV1 = { ...read, routes: [], trend: [
    { since: NOW - 2 * HOUR, until: NOW - HOUR, unit: 'USD', count: 4, value: 1.25 },
    { since: NOW - HOUR, until: NOW, unit: 'USD', count: 3, ...(value === undefined ? {} : { value }) },
  ] };
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={async () => history}>
      <ItemList><ServiceCheckDetail row={row('keyFlow', config)} nowMs={NOW} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  const { TelemetryChartHead } = await import('./TelemetryChartHead');
  expect(screen.findHostByTestId('services.check.keyFlow.latency')?.findByType(TelemetryChartHead).props.latest).toBe(latest);
});

it('draws separate error traces across a six-hour gap and leaves space through now', async () => {
  const interval = read.trend[0]!;
  // Keep each contiguous stroke resolvable at this chart width.
  const bucket = HOUR / 4;
  const untils = [NOW - 8 * HOUR, NOW - 8 * HOUR + bucket, NOW - 2 * HOUR + 2 * bucket, NOW - 2 * HOUR + 3 * bucket];
  const history = { ...read, trend: untils.map(until => ({ ...interval, since: until - bucket, until })) };
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={async () => history}>
      <ItemList><ServiceCheckDetail row={row('keyFlow')} nowMs={NOW} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  const errors = screen.findHostByTestId('services.check.keyFlow.errors');
  expect(errors).toBeTruthy();
  await act(async () => {
    for (const node of errors!.findAll(candidate => typeof candidate.props.onLayout === 'function')) {
      node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 100 } } });
    }
  });
  const paths = errors!.findAll(candidate => typeof candidate.type === 'string' && typeof candidate.props.d === 'string');
  expect(paths).toHaveLength(2);
  const axis = errors!.findByType(StackedSeriesChart).props;
  expect(axis.series[0].points.at(-1)).toMatchObject({ x: NOW, y: null });
});

it('Monitoring plots collector p95 intervals when the saved check reports only error rate', async () => {
  const config: TelemetryKeyFlowConfigV1 = { ...keyFlow,
    measure: { ...keyFlow.measure, statistic: 'errorRate' }, threshold: { operator: 'above', value: 0.01 } };
  const check = row('keyFlow', config, {
    status: 'degraded', observedAt: NOW, evidence,
    measurements: { measure: 'errorRate', value: 0.4, unit: '1', basis: 'metric_points', producers: [],
      window: { since: NOW - config.windowMs, until: NOW }, completeness: 'complete', reasons: [] },
  });
  const scope = { serverId: 'server-1', accountId: 'account-1' };
  const calls: unknown[] = [];
  // Retained R4 intervals include fractional ends and different intervals sharing an end.
  const ends = [1795772245844, 1795772247409.9998, 1795772247409.9998, 1795772248737];
  const starts = [1795772245827, 1795772245844, 1795772247397, 1795772247409.9998];
  const at = (timestamp: number) => NOW - 60_000 + (timestamp - ends[3]!);
  const intervals = ends.map((end, index) => ({ since: at(starts[index]!), until: at(end), count: index === 3 ? 2 : 1 }));
  const latencyHistory = intervals.map(interval => ({ ...interval, unit: 'ms', value: 4750, p95: 4750 }));
  const errorHistory = intervals.map(interval => ({ ...interval, unit: '1', value: 0.4, errorRate: 0.4 }));
  const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
    async invokeContributedAction(request) {
      calls.push({ action: request.action, target: request.context.externalActionTarget,
        serverId: request.context.serverId, input: request.input });
      const input = request.input as { measure: { statistic: string } };
      return { ok: true, result: { ...read, trend: input.measure.statistic === 'p95' ? latencyHistory : errorHistory } };
    },
  }), scope.accountId);
  const execute = createFrontDoorUiActionExecutor(executor, { serverId: scope.serverId, expectedAccountId: scope.accountId });
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={(input, signal) => readTelemetryCheckHistory(input, execute, { signal })}>
      <ItemList><ServiceCheckList rows={[check]} scope={scope} grouping="attention"
        selection={{ selectedKey: null, onSelect() {}, onSelectedRow() {} }}
        testID="monitoring-history" accessibilityLabel="Monitoring" /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  const id = 'services.checks.row.automation-keyFlow.trigger-1';
  expect(screen.findByTestId(`${id}:column:recent`)).not.toBeNull();
  expect(screen.findByTestId(`${id}:column:uptime`)).not.toBeNull();
  expect(screen.getTextContent()).toContain('Error rate 40%');
  expect(screen.getTextContent()).not.toContain('Response · 24 h');
  await vi.waitFor(() => expect(screen.tree.root.findByType(StackedSeriesChart).props.series).toEqual([
    expect.objectContaining({ points: latencyHistory.map(interval => ({
      id: JSON.stringify([interval.since, interval.until]), x: interval.until, y: interval.p95,
    })) }),
  ]));
  expect(calls).toEqual([{
    action: parseQualifiedPluginActionId(TELEMETRY_METRICS_READ_ACTION_ID_V1),
    target: { kind: 'machine', machineId: 'collector-b' },
    serverId: scope.serverId,
    input: { serverId: scope.serverId, environmentId: config.environmentId, serviceName: config.serviceName,
      measure: { ...config.measure, statistic: 'p95' }, since: NOW - 24 * HOUR, until: NOW },
  }]);
});

it('every other check keeps its retained response chart and reads no collector', async () => {
  const { calls, reader } = recordingReader();
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckDetail row={row('http')} nowMs={NOW} /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  expect(calls).toEqual([]);
  expect(screen.findHostByTestId('services.check.response')).toBeTruthy();
  expect(screen.findHostByTestId('services.check.keyFlow.trend')).toBeFalsy();
});

it('explains a refused Monitoring response window beside retained history and retries the selected window', async () => {
  const scope = { serverId: 'server-1', accountId: 'account-1' };
  const newer = NOW + 60_000;
  const windows: { since: number; until: number }[] = [];
  const windowEnding = (until: number) => ({ since: until - 24 * HOUR, until });
  const executor = createUiActionExecutorBoundary(createActionExecutorBoundaryFixture({
    async invokeContributedAction(request) {
      const { since, until } = request.input as { since: number; until: number };
      windows.push({ since, until });
      if (windows.length === 2) {
        return { ok: false, errorCode: 'collector_unavailable', error: 'collector_unavailable' };
      }
      return { ok: true, result: read };
    },
  }), scope.accountId);
  const execute = createFrontDoorUiActionExecutor(executor, { serverId: scope.serverId, expectedAccountId: scope.accountId });
  const reader: ContextType<typeof ServiceCheckCollectorTrendReaderContext> = (input, signal) => readTelemetryCheckHistory(input, execute, { signal });
  const view = (observedAt: number) => (
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckList rows={[row('keyFlow', keyFlow, { status: 'down', observedAt, latencyMs: 1420, evidence })]}
        scope={scope} grouping="attention" selection={{ selectedKey: null, onSelect() {}, onSelectedRow() {} }}
        testID="monitoring-retry" accessibilityLabel="Monitoring" /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>
  );
  const screen = await renderScreen(view(NOW));
  await vi.waitFor(() => expect(screen.tree.root.findByType(StackedSeriesChart).props.series[0].points).toHaveLength(3));
  await act(async () => screen.update(view(newer)));
  expect(windows).toEqual([windowEnding(NOW), windowEnding(newer)]);
  expect(screen.getTextContent()).toContain(t('common.retry'));
  expect(screen.tree.root.findByType(StackedSeriesChart).props.series[0].points).toHaveLength(3);

  await screen.pressByTestIdAsync('services.check.response.freshness-action');
  expect(windows).toEqual([windowEnding(NOW), windowEnding(newer), windowEnding(newer)]);
  expect(screen.findHostByTestId('services.check.response.freshness')).toBeFalsy();
});

// R2-B: Monitoring's Response · 24 h for a Key flow is the collector's history, not the retained check timings.
it('draws a Key flow row’s 24-hour response from the collector, not from its retained results', async () => {
  const { calls, reader } = recordingReader();
  const facts = serviceCheckListFacts(row('keyFlow'));
  await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ServiceCheckResponseTrend facts={facts} scope={{ serverId: 'server-1', accountId: 'account-1' }} form="line" label="Response · 24 h" />
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  expect(calls).toHaveLength(1);
  expect(facts.response24h).toEqual([]);
});

// P8 U2: Monitoring's Response leads with the saved check's own result (its value, window and limit), and names the
// collector history beside it as separately windowed, so the failing value is said once.
it('leads a Key flow row’s Response with the saved result and names the collector history’s scope', async () => {
  const { reader } = recordingReader();
  const latest: HealthCheckResultV1 = { status: 'down', observedAt: NOW, latencyMs: 1420, evidence,
    measurements: { measure: 'p95', value: 1420, unit: 'ms', basis: 'metric_points', producers: [],
      window: { since: NOW - 600_000, until: NOW }, completeness: 'complete', reasons: [] } };
  const check = row('keyFlow', keyFlow, latest);
  const facts = serviceCheckListFacts(check);
  const screen = await renderScreen(
    <ServiceCheckCollectorTrendReaderContext.Provider value={reader}>
      <ItemList><ServiceCheckList rows={[check]} scope={{ serverId: 'server-1', accountId: 'account-1' }} grouping="attention"
        selection={{ selectedKey: null, onSelect() {}, onSelectedRow() {} }}
        testID="monitoring-response" accessibilityLabel="Monitoring" /></ItemList>
    </ServiceCheckCollectorTrendReaderContext.Provider>,
  );
  const cell = screen.findByTestId('services.checks.row.automation-keyFlow.trigger-1:column:response');
  expect(facts.valueText).not.toBeNull();
  expect(facts.ruleText).not.toBeNull();
  const checkRow = screen.findByTestId('services.checks.row.automation-keyFlow.trigger-1');
  const name = [facts.title, facts.valueText, facts.ruleText].filter((part): part is string => typeof part === 'string');
  expect(checkRow?.findAll(node => typeof node.props.accessibilityLabel === 'string'
    && name.every(part => node.props.accessibilityLabel.includes(part))).length).toBeGreaterThan(0);
  const readout = cell?.findAll(node => typeof node.props.accessibilityLabel === 'string')[0]?.props.accessibilityLabel;
  expect(readout).toBe([facts.valueText, facts.ruleText, 'Collector history · 24 h'].join(' · '));
  // The failing value is said once on the row.
  expect(screen.getTextContent().split(facts.valueText!).length - 1).toBe(1);
});
