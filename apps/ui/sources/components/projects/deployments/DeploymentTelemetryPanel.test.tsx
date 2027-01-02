import { Profiler, type ContextType } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, DATABASE_CAPTURE_STATUS_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, DatabaseCaptureEndpointsListInputV1Schema, type DatabaseCaptureSourceV1 } from '@happier-dev/database-protocol';
import { DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1, DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1, TELEMETRY_EVENTS_LIVE_ACTION_ID_V1,
  TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1, TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1, TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
  TELEMETRY_ANALYTICS_SCHEMAS_V1, TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReadControllerV1, createDeploymentReceiptArtifactHeaderV1 } from '@happier-dev/deployments';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HOSTED_ANALYTICS_QUERY_PATH_V1, HostedAnalyticsQueryInputV1Schema, type HostedAnalyticsQueryOperationV1 } from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { CaptureEndpoints } from '@happier-dev/plugins-telemetry/capture-views';
import { analyticsDatabaseDefinition, createSqliteAnalyticsStore } from '../../../../../../packages/plugins/telemetry/src/analytics/sqliteStore';
import { createCaptureSqliteFixture } from '../../../../../../packages/plugins/telemetry/src/testing/sqlite';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm';
import {
  createDeploymentEnvironmentHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
  act,
  createDeferred,
  createMachineFixture,
  createMachineMetadataFixture,
  invokeTestInstanceHandler,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture, createPlainSharedMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { readNewSessionDraftFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { parseSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { storage } from '@/sync/domains/state/storage';
import { getPreferredLanguage, preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } from '@/text';
import { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { discardSessionDraftPersistenceWrites, prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { clearBrowserRecords } from '@/sync/domains/state/browserRecordStorage';
import { readWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { settingsDefaults } from '@/sync/domains/settings/settings';

const viewport = vi.hoisted(() => ({ width: 1440, height: 950, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  const { createCapturingFlatListMock, createCapturingSectionListMock } = await import('@/dev/testkit/mocks/virtualizedList');
  return createReactNativeWebMock({
    useWindowDimensions: () => viewport,
    Dimensions: { get: () => viewport },
    // The measured split uses a bounded platform list. Render its cells in the test viewport.
    ...createCapturingFlatListMock().module,
    ...createCapturingSectionListMock().module,
  });
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
// Portal measurement and native menu SDKs are browser boundaries; the menus stay real.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover'))
  .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
const modal = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    renderCustomModals: true,
  }),
);
vi.mock('@/modal', () => modal.module);
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
  (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock(),
);
beforeEach(() => {
  // React DOM reads the browser event while the web fixture starts a transition.
  vi.stubGlobal('window', new EventTarget());
});
afterEach(() => {
  standardCleanup();
  vi.unstubAllGlobals();
});

const { DeploymentTelemetryPanel, TelemetryRequestDetail } = await import('./DeploymentTelemetryPanel');
const { DeploymentEnvironmentTelemetry } = await import('./DeploymentEnvironmentTelemetry');
const { PluginEventAutomationEditor } = await import('@/components/automations/editor/PluginEventAutomationEditor');
const { createTelemetryCaptureReads, TelemetryCaptureTransportContext } = await import('./telemetryCaptureReads');
const { LocalServiceCaptureView } = await import('@/components/sessions/localServices/LocalServiceCaptureView');
const { TelemetryCaptureFixtureProvider, createTelemetryCaptureFixtureTransport } =
  await import('@/dev/testkit/fixtures/telemetryCaptureFixtures');
const { ModalProvider } = await import('@/modal');
const { CoreCollectionScope } = await import('@/components/ui/lists/collection/CoreCollectionScope');
// The app root's shared presentation theme, which the capture views draw with.
const { AppPresentationPlatformProvider } = await import('@/components/ui/presentation/AppPresentationPlatformProvider');

const lifetime = {
  scope: { serverId: 'home', accountId: 'owner' },
  isCurrent: () => true,
  onRetire: () => ({ dispose() {} }),
};

const observeHostedChanges: NonNullable<ContextType<typeof TelemetryCaptureTransportContext>['observeHostedChanges']> =
  (_scope, onChanged) => {
    onChanged();
    return () => {};
  };

function setUpDetail(role: 'manager' | 'reader' = 'manager', collectorId = 'collector') {
  const base = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ id: 'production' }),
  });
  return {
    ...base,
    environment: {
      ...base.environment,
      telemetryMachineId: collectorId,
      capabilities: { ...base.environment.capabilities, role, manage: role === 'manager', manageBindings: role === 'manager' },
    },
    content: {
      ...base.content,
      telemetry: { metrics: false, appLlmCost: true, exceptions: true },
    },
  };
}

const checkout = {
  serviceName: 'billing-api',
  method: 'POST',
  route: '/checkout',
  requestCount: 4812,
  errorCount: 116,
  errorRate: 116 / 4812,
  totalDurationMs: 4812 * 412,
  databaseTimeMs: 4812 * 156,
};
const request = {
  id: 'req-1',
  worktree: 'environment:production',
  kind: 'span',
  source: 'otlp',
  at: Date.UTC(2026, 10, 17, 19, 48),
  traceId: 'trace-1',
  spanId: 'root',
  spanKind: 2,
  durationMs: 412,
  endpointMethod: 'POST',
  endpointRoute: '/checkout',
  httpStatusCode: 500,
  serviceName: 'billing-api',
} as const;
const source = {
  kind: 'environment',
  serverId: 'home',
  environmentId: 'production',
} as const;

type Call = Readonly<{
  collectorMachineId: string;
  actionId: string;
  input: unknown;
}>;

/** The collector's answers at the Action front door: the one network edge of the tab's reads. */
function collector(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  const invoke = vi.fn(async (call: Call & { signal?: AbortSignal }) => {
    const { signal: _signal, ...recorded } = call as Call & {
      signal?: AbortSignal;
      scope?: unknown;
    };
    calls.push(recorded);
    return answer(recorded);
  });
  return { invoke, calls };
}

/** Reads resolve and the Collection lays its rows out over a few turns. */
async function settle() {
  for (let tick = 0; tick < 5; tick += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

function panel(
  invoke: ReturnType<typeof collector>['invoke'],
  detail: React.ComponentProps<typeof DeploymentTelemetryPanel>['detail'],
  demand?: Partial<Pick<React.ComponentProps<typeof DeploymentTelemetryPanel>,
    'telemetryApplied' | 'servingDeploymentId' | 'active' | 'lifetime' | 'initialTelemetryTab'>> & { announcedOfflineMachineId?: string },
  transport?: ReturnType<typeof createTelemetryCaptureFixtureTransport>,
) {
  return (
    <AppPresentationPlatformProvider><ModalProvider>
      <TelemetryCaptureFixtureProvider invoke={invoke} transport={transport}>
        <DeploymentTelemetryPanel
          detail={detail}
          lifetime={lifetime}
          environmentName="Production"
          onChanged={() => {}}
          {...demand}
        />
      </TelemetryCaptureFixtureProvider>
    </ModalProvider></AppPresentationPlatformProvider>
  );
}

async function mount(
  invoke: ReturnType<typeof collector>['invoke'],
  role: 'manager' | 'reader' = 'manager',
) {
  const screen = await renderScreen(panel(invoke, setUpDetail(role)));
  await settle();
  return screen;
}

const answers = (call: Call, admittedSource: DatabaseCaptureSourceV1 = source) => {
  const source = admittedSource;
  if (call.actionId === DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1) return { ok: true, dismissed: false };
  if (call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1)
    return { ok: true, source, enabled: true, coverage: { lostObservations: 0, reason: null } };
  if (call.actionId.endsWith('/capture/endpoints/list'))
    return { ok: true, source, items: [checkout] };
  if (call.actionId.endsWith('/capture/traces/list'))
    return { ok: true, source, items: [request] };
  if (call.actionId.endsWith('/capture/trace/get'))
    return {
      ok: true,
      source,
      traceId: 'trace-1',
      findings: [{
        v: 1,
        sourceRef: { pluginId: 'happier.telemetry', localId: 'capture-findings' },
        sourceScope: { serverId: source.serverId, machineId: source.kind === 'worktree' ? source.machineId : 'collector' },
        evidenceIdentity: 'retained-request-failure',
        kind: 'failing_endpoint',
        ...(source.kind === 'environment' ? { environmentObservation: { shapeKey: 'checkout-shape',
          reportedService: { kind: 'workload_reported', name: request.serviceName } } } : {}),
        title: 'Endpoint request failed',
        observedWindow: { fromMs: request.at, toMs: request.at + request.durationMs },
        coverage: { status: 'complete' },
        summary: { records: 1, totalTimeMs: request.durationMs },
        verification: {
          observationKey: request.id,
          httpStatusCode: request.httpStatusCode,
          readBefore: { action: 'happier.telemetry/actions/capture/trace/get', input: { source, traceId: 'trace-1', page: { limit: 10 } } },
          findAfter: { action: 'happier.telemetry/actions/capture/traces/list', input: { source, since: request.at + request.durationMs, page: { limit: 10 } } },
        },
      }],
      repeatedQueries: [],
      slowChildSpans: [],
      logCorrelations: [],
      summaries: [
        request,
        {
          ...request,
          id: 'stripe',
          spanId: 'stripe',
          parentSpanId: 'root',
          spanKind: 3,
          at: request.at + 20,
          durationMs: 318,
          endpointMethod: null,
          endpointRoute: null,
          httpStatusCode: null,
          shape: 'stripe.paymentIntents.create',
        },
        {
          id: 'log-1',
          worktree: request.worktree,
          kind: 'log',
          source: 'otlp',
          at: request.at + 30,
          traceId: 'trace-1',
          severityNumber: 17,
          bodyPrefix: 'TypeError: Cannot read properties of undefined',
          bodyPrefixTruncated: false,
        },
      ],
    };
  if (call.actionId.endsWith('/capture/logs/list'))
    return { ok: true, source, items: [] };
  if (call.actionId.endsWith('/capture/queries/list'))
    return { ok: true, source, items: [] };
  throw new Error(`unexpected ${call.actionId}`);
};

type Answer = ReturnType<typeof answers>;
const isTraceAnswer = (answer: Answer): answer is Extract<Answer, { findings: readonly unknown[] }> => 'findings' in answer;

describe('Environment Telemetry tabs', () => {
  it('presents a denied Environment Telemetry read as an access refusal', async () => {
    const { invoke } = collector(call => {
      if (call.actionId === DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1) {
        throw createActionExecuteFailureError({ ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' });
      }
      return answers(call);
    });
    const screen = await mount(invoke, 'reader');
    try {
      expect(screen.getTextContent()).toContain(t('ui.pluginUi.actionDenied'));
    } finally { await screen.unmount(); }
  });

  it('explains how to recover from a signed release comparison refusal', async () => {
    const { invoke, calls } = collector(call => call.actionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1
      ? { ok: false, errorCode: 'invalid_envelope', error: 'invalid_envelope' }
      : answers(call));
    const detail = setUpDetail('reader');
    const screen = await renderScreen(panel(invoke, { ...detail, content: { ...detail.content,
      telemetry: { ...detail.content.telemetry, metrics: true } } }));
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.endpoint.POST /checkout');
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.compare');
      await settle();
      expect(calls.filter(call => call.actionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1)).toHaveLength(1);
      expect(screen.getTextContent()).toMatch(/update.*home.*daemon.*try again/i);
    } finally { await screen.unmount(); }
  });

  it('compares a selected route on demand and reruns the same operands after an inconclusive result', async () => {
    let comparisonCount = 0;
    function evidence(value: number, version: string | undefined, since: number) {
      return {
        status: 'up', observedAt: since + 60_000,
        measurements: { measure: 'p95', value, unit: 'ms', basis: 'metric_points',
          producers: [{ serviceName: checkout.serviceName, ...(version ? { serviceVersion: version } : {}) }],
          window: { since, until: since + 60_000 }, completeness: 'complete', reasons: [], requestCount: 312 },
        evidence: { v: 1, items: [{ source: { kind: 'entry', label: 'Telemetry' }, author: { kind: 'process' }, text: 'Request timing' }] },
      };
    }
    const { invoke, calls } = collector(call => {
      if (call.actionId !== TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1) return answers(call);
      if (comparisonCount++ === 0) return { status: 'inconclusive', reasons: ['mixed_versions', 'no_traffic'] };
      const zeroBaseline = comparisonCount === 3;
      if (comparisonCount === 4) return { status: 'comparable', change: 0.25, changePercent: null, worsePercent: null,
        changePercentUnavailableReason: 'zero_baseline', fromZero: 'regression',
        previousDeploymentId: 'previous-release', liveDeploymentId: 'live-release',
        before: evidence(0, undefined, Date.UTC(2026, 10, 17, 18)), after: evidence(0.25, undefined, Date.UTC(2026, 10, 17, 19)) };
      return { status: 'comparable',
        ...(zeroBaseline ? { change: 320, changePercent: null, worsePercent: null, changePercentUnavailableReason: 'zero_baseline' }
          : { change: 120, changePercent: 60, worsePercent: 60 }),
        previousDeploymentId: 'previous-release', liveDeploymentId: 'live-release',
        before: evidence(zeroBaseline ? 0 : 200, 'v1.41', Date.UTC(2026, 10, 17, 18)),
        after: evidence(320, 'v1.42', Date.UTC(2026, 10, 17, 19)) };
    });
    const detail = setUpDetail('reader');
    const screen = await renderScreen(panel(invoke, { ...detail, content: { ...detail.content,
      telemetry: { ...detail.content.telemetry, metrics: true } } }));
    const compareCalls = () => calls.filter(call => call.actionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1);
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.endpoint.POST /checkout');
      await settle();
      expect(compareCalls()).toHaveLength(0);
      await screen.pressByTestIdAsync('project-deployments.telemetry.compare');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.comparison.inconclusive')).not.toBeNull();
      expect(screen.getTextContent()).toContain('Multiple service versions were observed in one window.');
      expect(screen.getTextContent()).toContain('One window has too little recorded traffic.');
      expect(compareCalls()).toHaveLength(1);
      expect(compareCalls()[0]?.collectorMachineId).toBe('collector');
      expect(compareCalls()[0]?.input).toEqual({
        serverId: detail.environment.serverId, environmentId: 'production', serviceName: 'billing-api', windowMs: 86_400_000,
        measure: { kind: 'route', routes: [{ method: 'POST', route: '/checkout' }], statistic: 'p95' },
      });

      await screen.pressByTestIdAsync('project-deployments.telemetry.compare');
      await settle();
      expect(compareCalls()).toHaveLength(2);
      expect(compareCalls()[1]?.input).toEqual(compareCalls()[0]?.input);
      expect(screen.findByTestId('project-deployments.telemetry.comparison.inconclusive')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.comparison.comparable')).not.toBeNull();
      expect(screen.getTextContent()).toEqual(expect.stringContaining('200 ms'));
      expect(screen.getTextContent()).toEqual(expect.stringContaining('320 ms'));
      expect(screen.getTextContent()).toEqual(expect.stringContaining('v1.41'));
      expect(screen.getTextContent()).toEqual(expect.stringContaining('v1.42'));

      await screen.pressByTestIdAsync('project-deployments.telemetry.compare');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.comparison.comparable')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.comparison.changePercentUnavailable')).not.toBeNull();
      expect(screen.findAll(node => node.props.children === '0 ms').length).toBeGreaterThan(0);
      expect(screen.getTextContent()).toContain('320 ms');

      // The first errors after a clean release read as worse; a release without a version is known by its time.
      await screen.pressByTestIdAsync('project-deployments.telemetry.compare');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.comparison.fromZero')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.comparison.changePercentUnavailable')).toBeNull();
      expect(screen.getTextContent()).not.toMatch(/previous-release|live-release/);
    } finally { await screen.unmount(); }
  });

  it('opens an Environment endpoint’s requests in the existing Trace drill-in', async () => {
    const { invoke, calls } = collector(answers);
    const screen = await mount(invoke);
    try {
      await screen.pressByTestIdAsync('telemetry.capture.endpoint.POST /checkout');
      await settle();
      expect(screen.findByTestId('telemetry.capture.trace.req-1')).not.toBeNull();
      expect(calls.find(call => call.actionId.endsWith('/capture/traces/list'))).toMatchObject({
        collectorMachineId: 'collector', input: { source, endpoint: { serviceName: checkout.serviceName, method: checkout.method, route: checkout.route } },
      });
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
      await screen.pressByTestIdAsync('telemetry.capture.endpoint.back');
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('filters Environment Logs by service and severity at the selected collector', async () => {
    const logs = [
      { id: 'api-error', worktree: 'environment:production', kind: 'log', source: 'otlp', at: Date.now(), serviceName: 'api', severityNumber: 17, bodyPrefix: 'api failed', bodyPrefixTruncated: false },
      { id: 'api-info', worktree: 'environment:production', kind: 'log', source: 'otlp', at: Date.now(), serviceName: 'api', severityNumber: 9, bodyPrefix: 'api ready', bodyPrefixTruncated: false },
      { id: 'web-error', worktree: 'environment:production', kind: 'log', source: 'otlp', at: Date.now(), serviceName: 'web', severityNumber: 17, bodyPrefix: 'web failed', bodyPrefixTruncated: false },
    ];
    const { invoke, calls } = collector(call => {
      if (!call.actionId.endsWith('/capture/logs/list')) return answers(call);
      const input = call.input as { serviceName?: string; severityNumber?: number };
      return { ok: true, source, items: logs.filter(log => (!input.serviceName || log.serviceName === input.serviceName)
        && (input.severityNumber === undefined || log.severityNumber === input.severityNumber)) };
    });
    const screen = await renderScreen(panel(invoke, setUpDetail(), { initialTelemetryTab: 'logs' }));
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.logs.service');
      await screen.pressByTestIdAsync('telemetry.capture.logs.service:api');
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.logs.severity');
      await screen.pressByTestIdAsync('telemetry.capture.logs.severity:17');
      await settle();
      expect(screen.getTextContent()).toContain('api failed');
      expect(screen.getTextContent()).not.toContain('api ready');
      expect(screen.getTextContent()).not.toContain('web failed');
      expect(calls.filter(call => call.actionId.endsWith('/capture/logs/list')).at(-1)).toMatchObject({
        collectorMachineId: 'collector', input: { source, serviceName: 'api', severityNumber: 17 },
      });
    } finally { await screen.unmount(); }
  });

  it.each(['correlated', 'ambiguous', 'uncorrelated single route'] as const)('opens an Environment log trace with %s request evidence', async (evidence) => {
    const request = { id: 'req-checkout', worktree: 'environment:production', kind: 'span', source: 'otlp', at: Date.now(),
      traceId: 'trace-checkout', spanId: 'root', spanKind: 2, serviceName: 'api', endpointMethod: 'POST', endpointRoute: '/checkout' };
    const downstream = { ...request, id: 'req-stock', spanId: 'stock', parentSpanId: 'root', at: request.at + 2,
      serviceName: 'stock', endpointRoute: '/reserve' };
    const child = { ...request, id: 'checkout-child', spanId: 'child', parentSpanId: 'root', spanKind: 1, at: request.at + 1,
      endpointMethod: null, endpointRoute: null };
    const log = { id: 'api-error', worktree: 'environment:production', kind: 'log', source: 'otlp', at: request.at + 1, serviceName: 'api',
      severityNumber: 17, traceId: request.traceId, spanId: evidence === 'correlated' ? child.spanId : null,
      bodyPrefix: 'checkout failed', bodyPrefixTruncated: false };
    const { invoke, calls } = collector(call => {
      if (call.actionId.endsWith('/capture/logs/list')) return { ok: true, source, items: [log] };
      if (call.actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1) return { ok: true, source, traceId: request.traceId,
        summaries: evidence === 'uncorrelated single route' ? [log, request] : [downstream, child, log, request],
        repeatedQueries: [], slowChildSpans: [], logCorrelations: [{ logId: log.id, traceId: log.traceId, spanId: log.spanId,
          spanObservationId: evidence === 'correlated' ? child.id : null }] };
      return answers(call);
    });
    const screen = await renderScreen(panel(invoke, setUpDetail(), { initialTelemetryTab: 'logs' }));
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.log.api-error.trace');
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1).map(call => call.input))
        .toEqual([expect.objectContaining({ source, traceId: request.traceId })]);
      const title = screen.findByTestId('project-deployments.telemetry.request')!
        .findAll(node => node.props.variant === 'title')
        .flatMap(node => [node.props.children]).filter(child => typeof child === 'string');
      const check = screen.findByTestId('project-deployments.telemetry.request.add-check');
      if (evidence === 'correlated') {
        expect(title).toContain('POST /checkout');
        expect(check).not.toBeNull();
      } else {
        expect(title).toContain('api');
        expect(check).toBeNull();
      }
      await screen.pressByTestIdAsync('project-deployments.telemetry.request.back');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.request')).toBeNull();
      expect(screen.getTextContent()).toContain('checkout failed');
    } finally { await screen.unmount(); }
  });

  it('retries Worktree capture status on the same Machine and Account', async () => {
    const transport = await import('@/sync/ops/machineContributionRegistryProjection');
    const read = vi.spyOn(transport, 'machinePluginUiResourceRead').mockResolvedValue({ supported: false, reason: 'error' });
    const screen = await renderScreen(<AppPresentationPlatformProvider><ModalProvider>
      <LocalServiceCaptureView lifetime={lifetime}
        worktree={{ machineId: 'running-machine', projectId: 'billing-api', workspaceId: 'checkout', rootPath: '/srv/billing-api' }}
        view="traces" active machineName="Running machine" onShowServers={() => {}} testID="worktree-capture" />
    </ModalProvider></AppPresentationPlatformProvider>);
    try {
      await settle();
      await screen.pressByTestIdAsync('worktree-capture-retry');
      await settle();
      const status = read.mock.calls.filter(([, request]) => 'hostRead' in request.resource
        && request.resource.hostRead === 'telemetry.capture'
        && formatQualifiedPluginActionId(request.resource.input.action) === DATABASE_CAPTURE_STATUS_ACTION_ID_V1);
      expect(status).toHaveLength(2);
      for (const [machineId, request] of status) {
        expect(machineId).toBe('running-machine');
        expect(request).toMatchObject({ serverId: 'home', accountId: 'owner' });
      }
    } finally {
      await screen.unmount();
      read.mockRestore();
    }
  });

  it('keeps a trace refusal in the request disclosure', async () => {
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const refusal = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden',
      requestId: 'trace-read-refusal', effectAttempted: false,
      failureCause: { phase: 'capture.trace', errorClass: 'HttpStatusError', errorCode: 'capture_denied', httpStatus: 403 } });
    const { invoke } = collector(() => refusal);
    const reads = createTelemetryCaptureReads(invoke, { scope: lifetime.scope, collectorMachineId: 'collector',
      environmentId: source.environmentId, serverIdentityId: source.serverId });
    const screen = await renderScreen(<AppPresentationPlatformProvider><TelemetryRequestDetail reads={reads}
      lifetime={lifetime} active request={request} locale="en" /></AppPresentationPlatformProvider>);
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.request.unavailable-details-toggle');
      const text = screen.getTextContent();
      expect(text).toContain(refusal.requestId);
      expect(text).toContain(refusal.failureCause!.phase);
      expect(text).toContain(refusal.failureCause!.errorCode);
      expect(text).toContain('Effect attempted: false');
    } finally { await screen.unmount(); }
  });
  it('retains an older-page refusal beside the last admitted capture page', async () => {
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    const refusal = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden',
      requestId: 'older-page-refusal', effectAttempted: false,
      failureCause: { phase: 'capture.page', errorClass: 'HttpStatusError', errorCode: 'capture_denied', httpStatus: 403 } });
    const finite = collector(() => refusal);
    const capture = collector(() => ({ ok: true, source, items: [checkout],
      nextCursor: { serviceName: checkout.serviceName, method: checkout.method, route: checkout.route } }));
    const transport = createTelemetryCaptureFixtureTransport(capture.invoke);
    const screen = await renderScreen(panel(finite.invoke, setUpDetail(), {}, transport));
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.endpoints.older');
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.failure-details');
      const details = alert.mock.calls.at(-1)?.[1];
      expect(details).toContain(refusal.requestId);
      expect(details).toContain(refusal.failureCause!.phase);
      expect(details).toContain(refusal.failureCause!.errorCode);
      expect(details).toContain('Effect attempted: false');
    } finally { await screen.unmount(); alert.mockRestore(); }
  });
  it('localizes the mounted Capture table headers and summaries with the App language', async () => {
    const previousLanguage = getPreferredLanguage();
    await preloadTranslationsForSettings('de');
    setPreferredLanguageFromSettings('en');
    const { invoke } = collector(answers);
    const screen = await mount(invoke);
    try {
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      expect(screen.getTextContent()).toContain('Error rate');
      await act(async () => setPreferredLanguageFromSettings('de'));
      await settle();
      const text = screen.getTextContent();
      expect(text).toContain('Fehlerrate');
      expect(text).toContain('Anfragen');
      expect(text).not.toContain('Error rate');
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
    } finally {
      await screen.unmount();
      setPreferredLanguageFromSettings(previousLanguage);
    }
  });

  it('keeps capture rows and recoveries without repeating the Environment outage or claiming live delivery', async () => {
    const collectorMachine = createMachineFixture({
      id: 'collector', active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
      metadata: createMachineMetadataFixture({ displayName: 'Capture Studio' }),
    });
    await publishMachineInventoryForTest(lifetime.scope, [collectorMachine]);
    let unreachable = false;
    const { invoke } = collector(call => {
      if (call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1) {
        return { ok: true, source, coverage: { lostObservations: 0, reason: null }, lastReceivedAt: request.at };
      }
      if (call.actionId === DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1 && unreachable) {
        return { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' };
      }
      return answers(call);
    });
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const detail = setUpDetail();
    const props = { telemetryApplied: true, announcedOfflineMachineId: collectorMachine.id };
    const screen = await renderScreen(panel(invoke, detail, props, transport));
    const status = () => screen.findByTestId('project-deployments.telemetry.collector')?.props.children ?? '';
    const notice = () => screen.findByTestId('project-deployments.telemetry.offline-text')?.props.accessibilityLabel;
    try {
      await settle();
      expect(status()).toContain('Receiving');
      unreachable = true;
      await publishMachineInventoryForTest(lifetime.scope, [{ ...collectorMachine, active: false }]);
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      expect(notice()).toContain('As of');
      expect(notice()).not.toContain('Capture Studio');
      expect(status()).not.toContain('Receiving');
      expect(screen.findByTestId('project-deployments.telemetry.retry')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.failure-details')).not.toBeNull();

      await screen.update(panel(invoke, detail, { ...props, announcedOfflineMachineId: 'other-machine' }, transport));
      expect(notice()).toContain('Capture Studio');
      await screen.update(panel(invoke, detail, props, transport));
      unreachable = false;
      await publishMachineInventoryForTest(lifetime.scope, [{ ...collectorMachine, activeAt: Date.now() }]);
      await screen.pressByTestIdAsync('project-deployments.telemetry.retry');
      await settle();
      expect(notice()).toBeUndefined();
      expect(status()).toContain('Receiving');
    } finally { await screen.unmount(); }
  });
  it('keeps a clear refusal in the Environment technical details', async () => {
    const { ActionExecuteFailureSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    const refusal = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden',
      requestId: 'environment-clear-refusal', effectAttempted: false,
      failureCause: { phase: 'capture.clear', errorClass: 'HttpStatusError', errorCode: 'capture_denied', httpStatus: 403 } });
    const { invoke } = collector(call => call.actionId.endsWith('/capture/clear') ? refusal : answers(call));
    const screen = await renderScreen(panel(invoke, setUpDetail()));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu.clear');
      const buttons = await waitForHomeGovernance(() => {
        expect(alert).toHaveBeenCalled();
        return alert.mock.calls.at(-1)?.[2];
      });
      buttons?.find(button => button.text === 'Technical details')?.onPress?.();
      const details = alert.mock.calls.at(-1)?.[1];
      expect(details).toContain(refusal.requestId);
      expect(details).toContain(refusal.failureCause!.phase);
      expect(details).toContain(refusal.failureCause!.errorCode);
      expect(details).toContain('Effect attempted: false');
    } finally { await screen.unmount(); alert.mockRestore(); }
  });
  it('keeps an in-flight older page when an overlapping live head arrives', async () => {
    const older = createDeferred<unknown>();
    const finite = collector(() => older.promise);
    let pushed = false;
    const before = { serviceName: checkout.serviceName, method: checkout.method, route: checkout.route };
    const capture = collector(() => ({ ok: true, source,
      items: pushed ? [{ ...checkout, route: '/new' }, checkout] : [checkout], nextCursor: before }));
    const transport = createTelemetryCaptureFixtureTransport(capture.invoke);
    const screen = await renderScreen(panel(finite.invoke, setUpDetail(), { active: true }, transport));
    try {
      await settle();
      await screen.pressByTestIdAsync('telemetry.capture.endpoints.older');
      await settle();
      pushed = true;
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /new')).not.toBeNull();
      await act(async () => older.resolve({ ok: true, source, items: [{ ...checkout, route: '/older' }] }));
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /older')).not.toBeNull();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /new')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('keeps one endpoint action model through rolling windows and investigates the latest window', async () => {
    const finite = collector(call => answers(call));
    const capture = collector(call => answers(call));
    const transport = createTelemetryCaptureFixtureTransport(capture.invoke);
    const clock = vi.spyOn(Date, 'now');
    clock.mockReturnValue(request.at + 60_000);
    const screen = await renderScreen(panel(finite.invoke, setUpDetail(), { active: true }, transport));
    const actions = () => screen.findAll(node => node.type === CaptureEndpoints)[0]?.props.actions;
    try {
      await settle();
      const initial = actions();
      expect(initial).toContainEqual(expect.objectContaining({ id: 'send-to-agent' }));

      const windows = [2, 3].map(minutes => request.at + minutes * 60_000);
      const models = new Set([initial]);
      for (const until of windows) {
        clock.mockReturnValue(until);
        await act(async () => transport.invalidate());
        await settle();
        models.add(actions());
      }
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      const menu = screen.findAll(node => node.props.triggerAccessibilityLabel === 'Actions for POST /checkout'
        && Array.isArray(node.props.items) && typeof node.props.onSelect === 'function')[0];
      if (!menu) throw new Error('Expected actions for the selected route');
      await act(async () => { menu.props.onSelect('send-to-agent'); });
      expect(finite.calls).toContainEqual(expect.objectContaining({ actionId: DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
        input: expect.objectContaining({ until: windows.at(-1), endpoint: { serviceName: checkout.serviceName,
          method: checkout.method, route: checkout.route } }) }));
      expect(models.size).toBe(1);
    } finally { clock.mockRestore(); await screen.unmount(); }
  });

  it('does not use finite first-page reads while following collector capture', async () => {
    let route = '/checkout';
    const before = { serviceName: checkout.serviceName, method: checkout.method, route };
    const finite = collector(() => ({ ok: true, source, items: [{ ...checkout, route: '/older' }] }));
    const capture = collector(() => ({ ok: true, source, items: [{ ...checkout, route }],
      ...(route === '/checkout' ? { nextCursor: before } : {}) }));
    const transport = createTelemetryCaptureFixtureTransport(capture.invoke);
    const detail = setUpDetail();
    const commits = vi.fn();
    const screen = await renderScreen(
      <Profiler id="Environment Telemetry" onRender={commits}>
        {panel(finite.invoke, detail, { active: true }, transport)}
      </Profiler>,
    );
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      expect(capture.calls).toEqual([expect.objectContaining({ collectorMachineId: 'collector', input: expect.objectContaining({ source }) })]);
      expect(transport.watchers).toBe(1);
      expect(finite.calls).toHaveLength(0);
      commits.mockClear();
      vi.useFakeTimers();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      vi.useRealTimers();
      expect(finite.calls).toHaveLength(0);
      expect(capture.calls).toHaveLength(1);
      expect(commits).toHaveBeenCalledTimes(0);

      const initial = DatabaseCaptureEndpointsListInputV1Schema.parse(capture.calls[0]?.input);
      await screen.pressByTestIdAsync('telemetry.capture.endpoints.older');
      await settle();
      expect(finite.calls).toEqual([expect.objectContaining({ actionId: DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
        input: expect.objectContaining({ source, since: initial.since, until: initial.until,
          page: expect.objectContaining({ before }) }) })]);
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /older')).not.toBeNull();

      commits.mockClear();
      route = '/payment';
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /payment')).not.toBeNull();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /older')).toBeNull();
      expect(capture.calls).toHaveLength(2);

      await settle();
      expect(capture.calls).toHaveLength(2);
      expect(commits).toHaveBeenCalledTimes(1);
      await screen.update(panel(finite.invoke, detail, { active: false }, transport));
      expect(transport.watchers).toBe(0);
      await act(async () => transport.invalidate());
      await settle();
      expect(capture.calls).toHaveLength(2);
      expect(finite.calls).toHaveLength(1);
    } finally { vi.useRealTimers(); await screen.unmount(); }
  });

  it('distinguishes deployment settlement from accepted data and reads only while presented', async () => {
    let lastReceivedAt: number | null = null;
    const { invoke, calls } = collector(call => call.actionId.endsWith('/capture/status')
      ? { ok: true, source, coverage: { lostObservations: 0, reason: null }, lastReceivedAt }
      : answers(call));
    const detail = setUpDetail();
    const screen = await renderScreen(panel(invoke, detail, { active: false, telemetryApplied: false }));
    const status = () => screen.findByTestId('project-deployments.telemetry.collector')?.props.children;
    try {
      await settle();
      expect(calls).toHaveLength(0);
      await screen.update(panel(invoke, detail, { active: true, telemetryApplied: false }));
      await settle();
      expect(status()).toContain('Changes apply at the next deploy.');
      expect(calls.map(call => call.actionId)).toEqual(['happier.telemetry/actions/capture/endpoints/list']);

      await screen.update(panel(invoke, detail, { active: true, telemetryApplied: true }));
      await settle();
      expect(status()).toContain('Waiting for first data');
      expect(calls.filter(call => call.actionId.endsWith('/capture/status'))).toEqual([
        expect.objectContaining({ collectorMachineId: 'collector', input: { source } }),
      ]);

      await screen.update(panel(invoke, detail, { active: false, telemetryApplied: true }));
      const whileHidden = calls.length;
      lastReceivedAt = request.at;
      await settle();
      expect(calls).toHaveLength(whileHidden);
      await screen.update(panel(invoke, detail, { active: true, telemetryApplied: true }));
      await settle();
      expect(status()).toContain('Receiving');
      expect(calls.slice(whileHidden).map(call => call.actionId).sort()).toEqual([
        'happier.telemetry/actions/capture/status',
      ]);
    } finally {
      await screen.unmount();
    }
  });

  it('shows the Product snippet when the collector public listener is ready despite a private warning', async () => {
    const app = { environmentId: 'production', targetLinkId: 'collector-link', deploymentId: 'collector-deploy',
      controller: { machineId: 'collector-host', installationId: 'collector-installation' } };
    const domainId = 'collector-domain';
    const content = { contentArtifactId: 'collector-domain-artifact', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const account = await createSecretSettingsTestHarness({ async handleRequest(path, init) {
      if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
        return createMachineReadBatchResponseFixture(init.body, id => id === 'collector'
          ? { ...createPlainMachineRowFixture({ id, accountId: account.scope.accountId }), deploymentApp: app } : null);
      }
      if (!path.startsWith(`/v1/deployments/environments/${app.environmentId}/domains`)) return null;
      const placement = { ...account.scope, environmentId: app.environmentId, targetLinkId: app.targetLinkId, domainId,
        ...app.controller, actionOperationId: 'domain-operation', requestId: 'domain-request', nativeServer: 'private' };
      return Response.json({ ok: true, environmentId: app.environmentId, revision: 1, nextCursor: null, domains: [{
        v: 1, id: domainId, environmentId: app.environmentId, targetLinkId: app.targetLinkId, revision: 1, state: 'warning',
        ...content, createdByAccountId: account.scope.accountId, createdAtMs: 1, updatedAtMs: 1,
        placements: [
          { placement, content, desired: true, listener: 'privateOrigin', telemetryCollector: { machineId: 'collector', deploymentId: app.deploymentId } },
          { placement: { ...placement, nativeServer: 'https' }, content, desired: true, listener: 'public' },
        ],
        dnsHealth: { status: 'up', evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'dns' }, author: { kind: 'process' }, text: 'DNS ready' }] } },
        networkExposure: [
          { ...app.controller, nativeServer: 'private', listener: 'privateOrigin',
            observation: { kind: 'unavailable', reason: 'private_scope_unenforceable', requiredFact: 'reachabilityPosture' } },
          { ...app.controller, nativeServer: 'https', listener: 'public',
            observation: { kind: 'ready', listener: 'public', localOrigin: true, fallback: false,
              listeners: [{ tls: true, automaticHttpsDisabled: false, endpoints: [
                { audience: 'wildcard', hostPort: 443, containerPort: 443, protocol: 'tcp' },
              ] }] } },
        ],
      }] });
    } });
    account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({
      id: content.contentArtifactId, title: 'Collector', isDecrypted: true,
      header: { kind: 'deployment-domain.v1', title: 'Collector' },
      body: JSON.stringify({ hostname: 'collector.example.test', target: { kind: 'telemetry' } }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    }, account.scope.accountId));
    const context = await captureLazyActionAccountContext(account.scope.serverId);
    const emptyTrend = { totalEvents: 0, uniqueActors: null, buckets: [] };
    const emptyBreakdown = { rows: [], hasMore: false };
    const { invoke } = collector(call => {
      switch (call.actionId) {
        case TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1: return { trend: emptyTrend, previous: emptyTrend, pageviews: emptyTrend, breakdowns: {
          device: emptyBreakdown, service: emptyBreakdown, path: emptyBreakdown, referrer: emptyBreakdown,
          event: emptyBreakdown, browser: emptyBreakdown,
        } };
        case TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1: return emptyBreakdown;
        case TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1: return { events: [], hasMore: false };
        case TELEMETRY_FUNNEL_READ_ACTION_ID_V1: return { definition: null, steps: [] };
        default: return answers(call, { ...source, serverId: account.scope.serverId });
      }
    });
    const base = setUpDetail();
    const runtimeTargetLink = createDeploymentTargetLinkHeaderV1({
      id: app.targetLinkId, environmentId: app.environmentId, activeDeploymentId: app.deploymentId,
      machines: [app.controller.machineId], members: [{ ...app.controller, state: 'active' }],
    });
    const detail = { ...base, environment: { ...base.environment, serverId: account.scope.serverId,
      controllerMachineId: app.controller.machineId, runtimeTargetLinkId: runtimeTargetLink.id },
      targetLinks: [{ ...base.targetLinks[0]!, targetLink: runtimeTargetLink }], runtimeTargetLink,
      builtInUrls: null, secretRevisions: [], memberVersions: {},
      content: { ...base.content, eventsPublicKey: 'pub_collector_123', telemetry: { ...base.content.telemetry, events: true } } };
    const screen = await renderScreen(<AppPresentationPlatformProvider><ModalProvider>
      <TelemetryCaptureFixtureProvider invoke={invoke}>
        <DeploymentEnvironmentTelemetry detail={detail} environmentName="Production" lifetime={context.accountLifetime}
          active servingReceipt={null} demand={{ mounted: true, visible: true, focused: true }}
          initialTelemetryTab="product" onChanged={() => {}} />
      </TelemetryCaptureFixtureProvider>
    </ModalProvider></AppPresentationPlatformProvider>);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('project-deployments.telemetry.product.onboarding')).not.toBeNull());
      await vi.waitFor(() => expect(screen.findAllByType(CodeBlockView).map(block => block.props.code).join('\n'))
        .toContain('https://collector.example.test/v1/analytics/script.js'));
    } finally {
      await screen.unmount();
      context.dispose();
      await account.dispose();
    }
  });

  it.each([
    { pluginId: VERCEL_DEPLOYMENT_PLUGIN_ID_V1, targetKind: 'vercel', showsTracingIntegration: true },
    { pluginId: 'happier.deploy.cloudflare', targetKind: 'cloudflare-workers', showsTracingIntegration: false },
  ])('renders $targetKind capture readiness from the collector as the serving deploy changes', async ({ pluginId, targetKind, showsTracingIntegration }) => {
    let environmentReadiness = 'redeploy_required';
    const { invoke, calls } = collector(call => call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1
      ? { ok: true, source, coverage: { lostObservations: 0, reason: null }, environmentReadiness,
          lastReceivedAt: environmentReadiness === 'receiving' ? request.at : null }
      : answers(call));
    const detail = setUpDetail();
    const environmentTelemetry = (active: boolean, activeDeploymentId?: string) => (
      <AppPresentationPlatformProvider><ModalProvider>
        <TelemetryCaptureFixtureProvider invoke={invoke}>
          <DeploymentEnvironmentTelemetry
            detail={{
              ...detail,
              runtimeTargetLink: {
                ...detail.targetLinks[0]!.targetLink,
                source: { kind: 'plugin', contribution: { pluginId, localId: targetKind } },
                targetKind,
                activeDeploymentId,
              },
              builtInUrls: null,
              memberVersions: {},
              secretRevisions: [],
            }}
            lifetime={lifetime}
            environmentName="Production"
            active={active}
            servingReceipt={null}
            demand={{ mounted: true, visible: active, focused: active }}
            onChanged={() => {}}
          />
        </TelemetryCaptureFixtureProvider>
      </ModalProvider></AppPresentationPlatformProvider>
    );
    const screen = await renderScreen(environmentTelemetry(false));
    const status = () => screen.findByTestId('project-deployments.telemetry.collector')?.props.children;
    try {
      await settle();
      expect(calls).toHaveLength(0);
      await screen.update(environmentTelemetry(true));
      await settle();
      expect(status()).toContain('Changes apply at the next deploy.');
      expect(status()).not.toContain('tracing integration');
      environmentReadiness = 'waiting_for_first_data';
      await screen.update(environmentTelemetry(true, 'serving'));
      await settle();
      expect(status()).toContain('Waiting for first data');
      expect(status()).toContain(showsTracingIntegration ? 'tracing integration' : 'Changes apply at the next deploy.');
      if (!showsTracingIntegration) expect(status()).not.toContain('tracing integration');
      await screen.update(environmentTelemetry(false, 'serving'));
      environmentReadiness = 'receiving';
      await screen.update(environmentTelemetry(true, 'serving'));
      await settle();
      expect(status()).toContain('Receiving');
      expect(status()).not.toContain('tracing integration');
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1)).toHaveLength(3);
    } finally {
      await screen.unmount();
    }
  });

  it('loads the Environment capture through a profile whose local ID differs from the signed Home ID', async () => {
    const homeSource = { ...source, serverId: 'srv_hosted_capture' };
    const detail = setUpDetail();
    const { invoke } = collector(call => {
      const input = DatabaseCaptureEndpointsListInputV1Schema.parse(call.input);
      return input.source.serverId === homeSource.serverId
        ? answers(call, homeSource)
        : { ok: false, code: 'admission_unavailable' };
    });
    const screen = await renderScreen(panel(invoke, {
      ...detail, environment: { ...detail.environment, serverId: homeSource.serverId },
    }));
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('shows collector storage is full while keeping previously captured data readable', async () => {
    let storageFull = true;
    const { invoke, calls } = collector(call => call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1
      ? {
          ok: true,
          source,
          ...(storageFull && { storageFull: true }),
          coverage: { lostObservations: 1, reason: 'daemon_database_quota_exceeded' },
          lastReceivedAt: request.at,
        }
      : answers(call));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, setUpDetail(), { telemetryApplied: true }, transport));
    try {
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.collector')?.props.children).toBe('Collector storage full');
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1)).toHaveLength(1);
      storageFull = false;
      transport.invalidate();
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.collector')?.props.children).toContain('Receiving');
    } finally {
      await screen.unmount();
    }
  });

  it('reads the open list once on the collector with the Environment as its source, and each tab reads its own list', async () => {
    const { invoke, calls } = collector(answers);
    const screen = await mount(invoke);
    try {
      expect(calls).toEqual([
        expect.objectContaining({
          collectorMachineId: 'collector',
          actionId: 'happier.telemetry/actions/capture/endpoints/list',
          input: expect.objectContaining({
            source,
            since: expect.any(Number),
            until: expect.any(Number),
          }),
        }),
      ]);
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      expect(
        screen.findByTestId('telemetry.capture.endpoint.POST /checkout'),
      ).not.toBeNull();
      await screen.pressByTestIdAsync(
        'project-deployments.telemetry.tab:traces',
      );
      await settle();
      expect(calls.map((call) => call.actionId)).toEqual([
        'happier.telemetry/actions/capture/endpoints/list',
        'happier.telemetry/actions/capture/traces/list',
      ]);
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      expect(
        screen.findByTestId('telemetry.capture.trace.req-1'),
      ).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it.each([{ openRequest: false }, { openRequest: true }])('drops retained capture when the collector changes (openRequest=$openRequest)', async ({ openRequest }) => {
    const refused = createDeferred<{ ok: false; code: string }>();
    const { invoke, calls } = collector(call => call.collectorMachineId === 'other-collector' ? refused.promise : answers(call));
    const screen = await mount(invoke);
    const traceRow = 'telemetry.capture.trace.req-1';
    try {
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      expect(screen.findByTestId(traceRow)).not.toBeNull();
      if (openRequest) {
        await screen.pressByTestIdAsync(traceRow);
        await settle();
        expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
      }

      const beforeSwitch = calls.length;
      await screen.update(panel(invoke, setUpDetail('manager', 'other-collector')));
      expect(calls.slice(beforeSwitch)).toEqual([expect.objectContaining({
        collectorMachineId: 'other-collector',
        actionId: 'happier.telemetry/actions/capture/traces/list',
      })]);
      expect(screen.findByTestId(traceRow)).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.request')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.reading')).not.toBeNull();

      refused.resolve({ ok: false, code: 'capture_source_unavailable' });
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.unavailable')).not.toBeNull();
      // The failure says what happened beside Retry; its code stays in the technical details.
      expect(screen.getTextContent().toLowerCase()).toContain(t('deploymentTelemetry.unavailable.reason').toLowerCase());
      expect(screen.getTextContent()).not.toContain('capture_source_unavailable');
      expect(screen.findByTestId(traceRow)).toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:endpoints');
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).toBeNull();
      expect(calls.slice(beforeSwitch).map(call => [call.collectorMachineId, call.actionId])).toEqual([
        ['other-collector', 'happier.telemetry/actions/capture/traces/list'],
        ['other-collector', 'happier.telemetry/actions/capture/endpoints/list'],
      ]);
    } finally {
      refused.resolve({ ok: false, code: 'capture_source_unavailable' });
      await screen.unmount();
    }
  });

  it('opens the selected individual App LLM call in the existing Trace detail', async () => {
    const genAi = { provider: 'example', modelId: 'fixture-model', requestedModel: null, operation: 'chat',
      tokens: { input: 12, output: 3, total: null, reasoning: null, cacheRead: null, cacheWrite: null },
      tokenCategories: null, reportedCost: { amount: 0.002, currency: 'USD' } };
    const selection = { serviceName: 'api', serviceVersion: 'v2' };
    const call = { id: 'call-b', worktree: 'environment:production', kind: 'span', source: 'otlp',
      at: 1001, serviceName: 'api', serviceVersion: 'v2', traceId: 'trace-1', genAi } as const;
    const { invoke, calls } = collector((request) => {
      if (request.actionId.endsWith('/capture/traces/list')) {
        return { ok: true, source, items: [{ ...call, id: 'call-a', traceId: 'other-trace' }, call] };
      }
      return answers(request);
    });
    const reads = createTelemetryCaptureReads(invoke, { scope: lifetime.scope, collectorMachineId: 'collector',
      environmentId: source.environmentId, serverIdentityId: source.serverId });
    const retained = await reads.summaries('traces', 1_000, 2_000, null, undefined, { appLlmCalls: selection });
    const selected = retained.items.find(item => item.id === 'call-b');
    expect(selected).toHaveProperty('genAi', genAi);
    if (!selected) throw new Error('Expected a retained App LLM call');
    const screen = await renderScreen(
      <AppPresentationPlatformProvider>
        <CoreCollectionScope>
          <TelemetryRequestDetail reads={reads} lifetime={lifetime} active request={selected} locale="en" onBack={() => {}} />
        </CoreCollectionScope>
      </AppPresentationPlatformProvider>,
    );
    try {
      await settle();
      expect(calls.map(request => request.input)).toEqual([
        expect.objectContaining({ source, since: 1_000, until: 2_000, appLlmCalls: selection }),
        expect.objectContaining({ source, traceId: 'trace-1' }),
      ]);
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('counts the executions in a trace once when Capture has both wire and SDK evidence', async () => {
    const query = { worktree: request.worktree, kind: 'query', at: request.at, traceId: request.traceId,
      shape: 'SELECT ?', durationMs: 2 } as const;
    const { invoke } = collector(() => ({ ok: true, source, traceId: request.traceId,
      repeatedQueries: [], slowChildSpans: [], logCorrelations: [], summaries: [
        request,
        { ...query, id: 'wire-a', source: 'wire', spanId: 'paired', executionIdentity: 'paired-execution' },
        { ...query, id: 'sdk-a', source: 'otlp', spanId: 'paired', executionIdentity: 'paired-execution',
          parentSpanId: request.spanId, spanKind: 3 },
        { ...query, id: 'wire-b', source: 'wire' },
        { ...query, id: 'sdk-c', source: 'otlp', spanId: 'unpaired', parentSpanId: request.spanId, spanKind: 3 },
      ] }));
    const capture = createTelemetryCaptureReads(invoke, { scope: lifetime.scope, collectorMachineId: 'collector',
      environmentId: source.environmentId, serverIdentityId: source.serverId });
    let repeatedQueryReads = 0;
    const reads = { ...capture, async trace(...args: Parameters<typeof capture.trace>) {
      const trace = await capture.trace(...args);
      return new Proxy(trace, {
        get(target, property, receiver) {
          if (property === 'repeatedQueries') repeatedQueryReads++;
          return Reflect.get(target, property, receiver);
        },
      });
    } };
    const screen = await renderScreen(<AppPresentationPlatformProvider><CoreCollectionScope>
      <TelemetryRequestDetail reads={reads} lifetime={lifetime} active request={request} locale="en" />
    </CoreCollectionScope></AppPresentationPlatformProvider>);
    try {
      await settle();
      expect(screen.getTextContent()).toContain('3 queries');
      expect(screen.findByTestId('telemetry.request.slowest')).not.toBeNull();
      expect(repeatedQueryReads).toBe(1);
    } finally { await screen.unmount(); }
  });

  it('opens a trace row as its request: one trace read by its id, then where its time went and its logs', async () => {
    const { invoke, calls } = collector(answers);
    const screen = await mount(invoke);
    try {
      await screen.pressByTestIdAsync(
        'project-deployments.telemetry.tab:traces',
      );
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      expect(calls.find(call => call.actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)).toEqual(
        expect.objectContaining({
          actionId: 'happier.telemetry/actions/capture/trace/get',
          input: expect.objectContaining({ source, traceId: 'trace-1' }),
        }),
      );
      expect(
        screen.findByTestId('project-deployments.telemetry.request'),
      ).not.toBeNull();
      expect(screen.findByTestId('telemetry.request.slowest')).not.toBeNull();
      expect(screen.findByTestId('telemetry.request.log.log-1')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.request.investigate:retained-request-failure')).not.toBeNull();
      // The request opens beside the list (CaptureTraces detail): the list stays, and the detail has no way back of its own.
      expect(screen.findByTestId('project-deployments.telemetry.request.back')).toBeNull();
      expect(
        screen.findByTestId('telemetry.capture.trace.req-1'),
      ).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('opens Environment Queries with zero detail reads on list open and reads one selected query detail on row selection', async () => {
    const firstQuery = {
      id: 'query-1',
      worktree: 'environment:production',
      kind: 'query',
      source: 'otlp',
      at: Date.UTC(2026, 10, 17, 19, 48),
      durationMs: 18,
      serviceName: 'billing-api',
      shape: 'select id from invoices where account_id = ?',
    } as const;
    const secondQuery = {
      id: 'query-2',
      worktree: 'environment:production',
      kind: 'query',
      source: 'wire',
      at: Date.UTC(2026, 10, 17, 19, 47),
      durationMs: 42,
      serviceName: 'billing-api',
      shape: 'update invoices set status = ? where id = ?',
    } as const;
    const { invoke, calls } = collector(call => {
      if (call.actionId.endsWith('/capture/queries/list')) {
        return { ok: true, source, items: [firstQuery, secondQuery] };
      }
      if (call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1) {
        const id = (call.input as { id?: string }).id;
        if (id === 'query-1') {
          return {
            ok: true,
            source,
            detail: {
              span: {
                database: {
                  statementKind: 'select',
                  maskedSql: 'select id , total from invoices where account_id = ? : : integer',
                  maskedParameters: { 'db.query.parameter.1': '[redacted]' },
                },
              },
            },
          };
        }
        if (id === 'query-2') {
          return {
            ok: true,
            source,
            detail: {
              sql: 'update invoices set status = ? where id = ?',
              parameters: { 1: '[redacted]' },
              error: { code: '23505' },
              transactionOutcome: 'rollback',
            },
          };
        }
      }
      return answers(call);
    });
    const screen = await mount(invoke);
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:queries');
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toHaveLength(0);
      await reportCollectionLayout(screen, 'telemetry.capture.queries', { width: 390, height: 800 });
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toHaveLength(0);
      expect(screen.findByTestId('telemetry.capture.query.query-1')).not.toBeNull();

      await screen.pressByTestIdAsync('telemetry.capture.query.query-1');
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toEqual([
        expect.objectContaining({
          collectorMachineId: 'collector',
          actionId: DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
          input: { source, id: 'query-1' },
        }),
      ]);
      expect(screen.findByTestId('project-deployments.telemetry.query')).not.toBeNull();
      expect(screen.getTextContent()).toContain('SELECT id, total FROM invoices WHERE account_id = ?::integer');
      expect(screen.getTextContent()).toContain('{"db.query.parameter.1":"[redacted]"}');

      // Wide split keeps the list visible beside the selected query and reads the next selected row once.
      await reportCollectionLayout(screen, 'telemetry.capture.queries', { width: 900, height: 800 });
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toHaveLength(1);
      await screen.pressByTestIdAsync('telemetry.capture.query.query-2');
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toEqual([
        expect.objectContaining({ actionId: DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, input: { source, id: 'query-1' } }),
        expect.objectContaining({ actionId: DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, input: { source, id: 'query-2' } }),
      ]);
      expect(screen.getTextContent()).toContain('UPDATE invoices SET status = ? WHERE id = ?');
      expect(screen.getTextContent()).toContain('{"1":"[redacted]"}');
      expect(screen.getTextContent()).toContain('{"code":"23505"}');
      expect(screen.getTextContent()).toContain('rollback');
    } finally {
      await screen.unmount();
    }
  });

  it('surfaces an unavailable query detail read and retries on demand', async () => {
    const query = {
      id: 'query-expired',
      worktree: 'environment:production',
      kind: 'query',
      source: 'otlp',
      at: Date.UTC(2026, 10, 17, 19, 48),
      durationMs: 18,
      serviceName: 'billing-api',
      shape: 'select 1',
    } as const;
    let attempts = 0;
    const { invoke, calls } = collector(call => {
      if (call.actionId.endsWith('/capture/queries/list')) {
        return { ok: true, source, items: [query] };
      }
      if (call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1) {
        attempts += 1;
        if (attempts === 1) return { ok: false, status: 'unavailable', code: 'capture_read_expired' };
        return { ok: true, source, detail: { sql: 'select 42' } };
      }
      return answers(call);
    });
    const screen = await mount(invoke);
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:queries');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.queries', { width: 390, height: 800 });
      await screen.pressByTestIdAsync('telemetry.capture.query.query-expired');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.query.unavailable')).not.toBeNull();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toHaveLength(1);

      await screen.pressByTestIdAsync('project-deployments.telemetry.query.retry');
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toHaveLength(2);
      expect(screen.findByTestId('project-deployments.telemetry.query.unavailable')).toBeNull();
      expect(screen.getTextContent()).toContain('SELECT 42');
    } finally {
      await screen.unmount();
    }
  });

  it('keeps the second finding actionable after dismissing the first and reopening the trace', async () => {
    const dismissed = new Set<string>();
    const repeated = 'retained-repeated-query';
    const failure = 'retained-request-failure';
    const { invoke, calls } = collector(call => {
      if (call.actionId === DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1
        || call.actionId === DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1) {
        const { evidenceKey } = call.input as { evidenceKey: string };
        if (call.actionId === DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1) return { ok: true, dismissed: dismissed.has(evidenceKey) };
        dismissed.add(evidenceKey);
        return { ok: true };
      }
      const result = answers(call);
      if (call.actionId !== DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1 || !isTraceAnswer(result)) return result;
      return { ...result, findings: [{
        ...result.findings[0], evidenceIdentity: repeated, kind: 'suspected_n_plus_one', title: 'Suspected N+1 queries',
        normalizedShape: 'SELECT * FROM orders WHERE id = ?', summary: { records: 1, calls: '3', totalTimeMs: 120 },
      }, ...result.findings] };
    });
    let screen = await mount(invoke);
    const openTrace = async () => {
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
    };
    const action = (name: string, evidence: string) => `project-deployments.telemetry.request.${name}:${evidence}`;
    try {
      await openTrace();
      expect(screen.getTextContent()).toContain('Suspected N+1 queries');
      expect(screen.getTextContent()).toContain('Endpoint request failed');
      for (const evidence of [repeated, failure]) {
        for (const name of ['investigate', 'dismiss', 'automate']) {
          expect(screen.findByTestId(action(name, evidence))).not.toBeNull();
        }
      }
      await screen.pressByTestIdAsync(action('dismiss', repeated));
      await settle();
      expect(calls.filter(call => call.actionId === DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1))
        .toEqual([expect.objectContaining({ collectorMachineId: 'collector', input: { source, evidenceKey: expect.any(String) } })]);
      expect(screen.findByTestId(action('dismiss', repeated))).toBeNull();
      expect(screen.findByTestId(action('investigate', failure))).not.toBeNull();
      await screen.unmount();
      screen = await mount(invoke);
      await openTrace();
      expect(screen.findByTestId(action('investigate', repeated))).toBeNull();
      expect(screen.findByTestId(action('automate', failure))).not.toBeNull();
      expect(screen.findByTestId('telemetry.request.slowest')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('keeps the selected trace detail when the Environment folds into the phone page and back', async () => {
    const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
    const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
    const { invoke } = collector(answers);
    const base = setUpDetail();
    const detail = {
      ...base,
      targetLinks: base.targetLinks.map(link => ({
        ...link, targetLink: { ...link.targetLink, environmentId: base.environment.id },
      })),
    };
    const scope = { ...lifetime.scope, projectSourceId: detail.environment.projectSourceId };
    const controller = createDeploymentReadControllerV1({ scope, transport: {
      listEnvironments: async () => ({ ok: true, value: {
        items: [{ environment: detail.environment, title: detail.content.name }], nextCursor: null,
      } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listDomains: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: createDeploymentReceiptDetailV1() }),
    } });
    router.module.router.setParams({ deploymentEnvironment: detail.environment.id, deploymentTab: 'telemetry' });
    const page = () => (
      <AppPresentationPlatformProvider><ModalProvider><AccountNoticeInvestigationBoundary>
        <TelemetryCaptureFixtureProvider invoke={invoke}>
          <ProjectDeploymentsView controller={controller} lifetime={lifetime} sourceId={scope.projectSourceId}
            serverId={scope.serverId} accountId={scope.accountId} demand={{ mounted: true, visible: true, focused: true }} />
        </TelemetryCaptureFixtureProvider>
      </AccountNoticeInvestigationBoundary></ModalProvider></AppPresentationPlatformProvider>
    );
    const screen = await renderScreen(page());
    const row = 'telemetry.capture.trace.req-1';
    const traceDetail = 'project-deployments.telemetry.request';
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync(row);
      await settle();
      expect(screen.findByTestId(traceDetail)).not.toBeNull();

      // The browser keeps focus outside the trace list while its geometry changes.
      vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: null }));
      await act(async () => {
        viewport.width = 390;
        await screen.update(page());
      });
      expect(screen.findByTestId(traceDetail)).not.toBeNull();
      await reportCollectionLayout(screen, 'telemetry.capture.traces', { width: 390, height: 800 });
      expect(screen.findByTestId(traceDetail)).not.toBeNull();

      await act(async () => {
        viewport.width = 1440;
        await screen.update(page());
      });
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      expect(screen.findByTestId(traceDetail)).not.toBeNull();
      expect(screen.findByTestId(row)).not.toBeNull();
    } finally {
      await screen.unmount();
      controller.retire();
      viewport.width = 1440;
      router.resetParams();
      vi.unstubAllGlobals();
    }
  });

  it('opens a Workflow draft scoped to the selected production finding without saving it', async () => {
    const { invoke, calls } = collector(call => answers(call));
    router.spies.push.mockClear();
    const screen = await renderScreen(panel(invoke, setUpDetail('reader')));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      const readsBefore = calls.length;
      await screen.pressByTestIdAsync('project-deployments.telemetry.request.automate:retained-request-failure');
      expect(router.spies.push).toHaveBeenCalledWith({
        pathname: '/workflows/[id]', params: { id: 'new', definitionDraftSeedId: expect.any(String), serverId: source.serverId },
      });
      const route = router.spies.push.mock.lastCall?.[0];
      if (!route || typeof route !== 'object' || !('params' in route) || !route.params
        || typeof route.params !== 'object' || !('definitionDraftSeedId' in route.params)
        || typeof route.params.definitionDraftSeedId !== 'string') throw new Error('Workflow draft route missing');
      expect(readWorkflowDefinitionDraftSeed(route.params.definitionDraftSeedId, lifetime.scope)).toMatchObject({
        initialView: 'sentence',
        eventSeed: {
          eventRef: { pluginId: 'happier.telemetry', localId: 'production-finding-observed' },
          monitoringMachineId: 'collector',
          setupInput: { v: 1, source: source },
          initialFilter: { v: 1, all: [
            { op: 'eq', field: '/groupKey', value: expect.stringMatching(/^[a-zA-Z0-9_-]{43}$/) },
          ] },
        },
      });
      expect(calls).toHaveLength(readsBefore);
    } finally {
      await screen.unmount();
    }
  });

  it('resolves the selected N+1 binding only on Automate and opens the Database Finding Workflow draft', async () => {
    const { projectAutomationDatabaseFindingSubjectV1 } = await import('@happier-dev/plugin-sdk/events');
    const subject = projectAutomationDatabaseFindingSubjectV1(source.serverId, {
      kind: 'environment_binding', environmentId: source.environmentId, address: { service: 'orders-db' },
    });
    const evidenceIdentity = 'retained-exact-n-plus-one';
    const createReads: Call[] = [];
    const { invoke } = collector(call => {
      const result = answers(call);
      if (call.actionId !== DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1 || !isTraceAnswer(result)) return result;
      const finding = { ...result.findings[0], kind: 'suspected_n_plus_one', title: 'Suspected N+1 queries', evidenceIdentity,
        normalizedShape: 'SELECT * FROM orders WHERE id = ?', summary: { records: 1, calls: '3', totalTimeMs: 120 } };
      const requested = typeof call.input === 'object' && call.input !== null && 'workflowFindingId' in call.input;
      if (requested) createReads.push(call);
      return { ...result, findings: [finding], ...(requested && { workflowSubject: subject }) };
    });
    router.spies.push.mockClear();
    const screen = await renderScreen(panel(invoke, setUpDetail('reader')));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      expect(createReads).toHaveLength(0);
      await screen.pressByTestIdAsync('project-deployments.telemetry.request.automate:retained-exact-n-plus-one');
      await settle();
      expect(createReads).toEqual([expect.objectContaining({ collectorMachineId: 'collector', input: expect.objectContaining({
        source, traceId: 'trace-1', workflowFindingId: evidenceIdentity,
      }) })]);
      const route = router.spies.push.mock.lastCall?.[0];
      if (!route || typeof route !== 'object' || !('params' in route) || !route.params
        || typeof route.params !== 'object' || !('definitionDraftSeedId' in route.params)
        || typeof route.params.definitionDraftSeedId !== 'string') throw new Error('Database Finding Workflow draft route missing');
      expect(readWorkflowDefinitionDraftSeed(route.params.definitionDraftSeedId, lifetime.scope)).toMatchObject({
        eventSeed: { eventRef: { pluginId: 'happier.database', localId: 'finding-observed' },
          monitoringMachineId: 'collector', setupInput: { v: 1, subject, sourceScope: { serverId: 'home', machineId: 'collector' } },
          initialFilter: { v: 1, all: [{ op: 'eq', field: '/observation/kind', value: 'suspected_n_plus_one' }] } },
      });
    } finally { await screen.unmount(); }
  });

  it('says that the queries belong to no linked database and opens the Environment to link it', async () => {
    const evidenceIdentity = 'retained-unlinked-n-plus-one';
    const { invoke } = collector(call => {
      const result = answers(call);
      if (call.actionId !== DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1 || !isTraceAnswer(result)) return result;
      if (call.input && typeof call.input === 'object' && 'workflowFindingId' in call.input) {
        return { ok: false, status: 'unavailable', code: 'capture_source_unavailable', reason: 'database_binding_unavailable' };
      }
      return { ...result, findings: [{ ...result.findings[0], kind: 'suspected_n_plus_one', title: 'Suspected N+1 queries', evidenceIdentity,
        normalizedShape: 'SELECT * FROM orders WHERE id = ?', summary: { records: 1, calls: '3', totalTimeMs: 120 } }] };
    });
    router.spies.push.mockClear();
    const { Modal } = await import('@/modal');
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => undefined);
    const screen = await renderScreen(panel(invoke, setUpDetail('reader')));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      await screen.pressByTestIdAsync(`project-deployments.telemetry.request.automate:${evidenceIdentity}`);
      await settle();
      expect(alert).toHaveBeenCalledOnce();
      const [, reason, buttons] = alert.mock.calls[0]!;
      expect(reason).toBe(t('deploymentTelemetry.request.databaseNotLinked'));
      buttons?.find(button => button.text === t('projects.deployments.openEnvironment'))?.onPress?.();
      expect(router.spies.push).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        pathname: '/deployments/[projectSourceId]',
        params: expect.objectContaining({ deploymentEnvironment: source.environmentId, deploymentTab: 'overview' }),
      }));
    } finally { await screen.unmount(); alert.mockRestore(); }
  });

  it.each(['trace', 'log'] as const)('shows the collector refusal in the App request %s', async kind => {
    const refusal = { ok: false, status: 'failed', code: 'telemetry_collector_read_failed',
      reason: 'The collector refused the read.', cause: { source: 'platform', code: '503', message: 'The collector is restarting.' } };
    const { invoke } = collector(call => {
      if (call.actionId.endsWith('/capture/query/get')) return refusal;
      const result = answers(call);
      if (!call.actionId.endsWith('/capture/trace/get') || !('summaries' in result) || !result.summaries) return result;
      if (kind === 'trace') return refusal;
      return { ...result, summaries: result.summaries.map(item => item.kind === 'log' ? { ...item, bodyPrefixTruncated: true } : item) };
    });
    const reads = createTelemetryCaptureReads(invoke, { scope: lifetime.scope, collectorMachineId: 'collector',
      environmentId: source.environmentId, serverIdentityId: source.serverId });
    const screen = await renderScreen(
      <AppPresentationPlatformProvider>
        <CoreCollectionScope>
          <TelemetryRequestDetail reads={reads} lifetime={lifetime} active request={request} locale="en" />
        </CoreCollectionScope>
      </AppPresentationPlatformProvider>,
    );
    try {
      await settle();
      if (kind === 'log') {
        await screen.pressByTestIdAsync('telemetry.request.log.log-1.open');
        await settle();
        expect(screen.getTextContent()).toContain('TypeError: Cannot read properties of undefined');
      }
      expect(screen.getTextContent()).toContain('The collector is restarting.');
    } finally { await screen.unmount(); }
  });

  it.each(['request', 'endpoint', 'setup', 'Worktree request'] as const)('opens an editable Session draft with the selected %s and verification reads', async (feature) => {
    await prepareSessionDraftPersistenceStorage();
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const serverUrl = 'https://telemetry.test';
    const accountId = lifetime.scope.accountId;
    const serverId = await homes.addHome({ name: 'Telemetry', serverUrl, accountId, currentAccount: true });
    const scope = { serverId, accountId };
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 1 });
    storage.getState().activateProfileScope(scope);
    router.spies.push.mockClear();
    modal.spies.alert.mockClear();
    modal.spies.confirm.mockResolvedValue(true);
    const actualModal = await vi.importActual<typeof import('@/modal')>('@/modal');
    const confirm = vi.spyOn(actualModal.Modal, 'confirm').mockImplementation(modal.spies.confirm);
    const worktree = { machineId: 'running-machine', projectId: 'billing-api', workspaceId: 'checkout' };
    const rootPath = '/srv/billing-api';
    const admittedSource: DatabaseCaptureSourceV1 = feature === 'Worktree request'
      ? { kind: 'worktree', serverId, ...worktree } : source;
    const { invoke, calls } = collector(call => {
      if (call.actionId !== DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1) return answers(call, admittedSource);
      const input = DatabaseCaptureEndpointsListInputV1Schema.parse(call.input);
      if (!input.endpoint) return answers(call, admittedSource);
      return { ok: true, source: admittedSource, items: [checkout], finding: {
        v: 1, sourceRef: { pluginId: 'happier.telemetry', localId: 'capture-findings' }, sourceScope: { serverId, machineId: 'collector' },
        evidenceIdentity: 'retained-endpoint-latency', kind: 'endpoint_latency', title: 'Endpoint latency',
        observedWindow: { fromMs: input.since, toMs: input.until }, coverage: { status: 'complete' },
        summary: { records: checkout.requestCount, totalTimeMs: checkout.totalDurationMs }, verification: {
          observationKey: 'checkout', readBefore: { action: DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, input },
          findAfter: { action: DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
            input: { source: admittedSource, endpoint: input.endpoint, page: input.page, since: input.until } },
        },
      } };
    });
    const detail = setUpDetail(feature === 'setup' ? 'manager' : 'reader');
    const selectedLifetime = { ...lifetime, scope };
    const screen = await renderScreen(feature === 'Worktree request'
      ? <AppPresentationPlatformProvider><ModalProvider>
          <TelemetryCaptureFixtureProvider invoke={invoke} transport={createTelemetryCaptureFixtureTransport(invoke)}>
            <LocalServiceCaptureView lifetime={selectedLifetime} worktree={{ ...worktree, rootPath }} view="traces" active
              machineName="Running machine" onShowServers={() => {}} testID="worktree-capture" />
          </TelemetryCaptureFixtureProvider>
        </ModalProvider></AppPresentationPlatformProvider>
      : panel(invoke, detail, { lifetime: selectedLifetime }));
    try {
      await settle();
      if (feature === 'request' || feature === 'Worktree request') {
        if (feature === 'request') {
          await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
          await settle();
        }
        await reportCollectionLayout(screen, 'telemetry.capture.traces');
        await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
        await settle();
        await screen.pressByTestIdAsync('project-deployments.telemetry.request.investigate:retained-request-failure');
      } else if (feature === 'setup') {
        await screen.pressByTestIdAsync('project-deployments.telemetry.menu');
        await waitForHomeGovernance(() => {
          expect(screen.findByTestId('project-deployments.telemetry.menu.add-telemetry')).not.toBeNull();
        });
        await screen.pressByTestIdAsync('project-deployments.telemetry.menu.add-telemetry');
      } else {
        await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
        const menu = screen.findAll(node => node.props.triggerAccessibilityLabel === 'Actions for POST /checkout'
          && Array.isArray(node.props.items) && typeof node.props.onSelect === 'function')[0];
        if (!menu) throw new Error('Expected actions for the selected route');
        expect(menu.props.items).toContainEqual(expect.objectContaining({ id: 'send-to-agent' }));
        await act(async () => { menu.props.onSelect('send-to-agent'); });
        expect(calls.map(call => call.input)).toEqual([
          { source: admittedSource, page: expect.any(Object), since: expect.any(Number), until: expect.any(Number) },
          { source: admittedSource, page: { limit: 1 }, since: expect.any(Number), until: expect.any(Number),
            endpoint: { serviceName: checkout.serviceName, method: checkout.method, route: checkout.route } },
        ]);
      }
      const draftId = await waitForHomeGovernance(() => {
        const failure = modal.spies.alert.mock.calls[0];
        if (failure) {
          failure[2]?.[0]?.onPress?.();
          throw new Error(`Opening finding failed: ${String(modal.spies.alert.mock.calls.at(-1)?.[1])}`);
        }
        const route = router.spies.push.mock.calls.at(-1)?.[0];
        if (typeof route !== 'object' || route === null || !('params' in route)) throw new Error('The Session draft did not open');
        const params = route.params;
        if (typeof params !== 'object' || params === null || !('draftId' in params) || typeof params.draftId !== 'string') {
          throw new Error('The Session route did not include a draft ID');
        }
        expect(route).toMatchObject({ pathname: '/new' });
        return params.draftId;
      });
      const draft = readNewSessionDraftFromRepository({ scope, draftId });
      const evidence = JSON.stringify(draft?.composerAttachmentSeeds);
      if (feature === 'setup') {
        expect(draft?.input).toContain('same-origin');
        expect(draft?.input).toContain('Environment');
        expect(evidence).toContain(JSON.stringify({
          serverId, projectSourceId: detail.environment.projectSourceId, environmentId: 'production',
        }).replaceAll('"', '\\"'));
        expect(evidence).toContain('browserSetup');
      } else {
        const requestBrief = feature === 'request' || feature === 'Worktree request';
        expect(draft?.input).toContain(requestBrief ? 'Endpoint request failed' : 'Endpoint latency');
        expect(evidence).toContain(requestBrief ? 'retained-request-failure' : 'retained-endpoint-latency');
        expect(evidence).toContain(requestBrief ? DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1 : DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1);
        if (feature === 'Worktree request') {
          // The agent starts where the captured app's code is.
          expect(draft).toMatchObject({ selectedMachineId: worktree.machineId, selectedPath: rootPath });
          expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)).toEqual([
            expect.objectContaining({ collectorMachineId: worktree.machineId,
              input: expect.objectContaining({ source: admittedSource, traceId: request.traceId }) }),
          ]);
          expect(evidence).toContain(JSON.stringify(JSON.stringify(admittedSource)).slice(1, -1));
        }
      }
    } finally {
      await screen.unmount();
      confirm.mockRestore();
      await discardSessionDraftPersistenceWrites();
      resetSessionDraftRepositoryForTests();
      await clearBrowserRecords();
      publishAppliedActiveServerRuntimeAvailability(false);
      await homes.reset();
    }
  });

  it('opens an editable owner recovery draft for a role-off collector the person can use', async () => {
    const { showDeploymentTelemetrySheet } = await import('./DeploymentTelemetrySheet');
    const { DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1 } = await import('@happier-dev/protocol/machines/roles/machineRolesV1');
    const { createHydratedPlainMachineFixture, createPlainSharedMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    await prepareSessionDraftPersistenceStorage();
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const serverUrl = 'https://collector-role.test';
    const accountId = lifetime.scope.accountId;
    const serverId = await homes.addHome({ name: 'Telemetry', serverUrl, accountId, currentAccount: true });
    const scope = { serverId, accountId };
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 1 });
    storage.getState().activateProfileScope(scope);
    const [pluginId, roleId] = DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1.split('/');
    const machine = createHydratedPlainMachineFixture({ id: 'collector', accountId, machine: {
      activeAt: Date.now(), daemonState: { machineRoles: { plugins: [{ pluginId: pluginId!, declaration: {
        id: roleId!, title: 'Telemetry', description: 'Collect telemetry',
      } }] } },
    } });
    const share = createPlainSharedMachineRowFixture({ id: machine.id, custodianAccountId: 'machine-owner', machine });
    await publishMachineInventoryForTest(scope, [{ ...machine, access: share.access }]);
    router.spies.push.mockClear();
    const screen = await renderScreen(<ModalProvider />);
    const setTelemetry = vi.fn();
    try {
      await act(async () => {
        showDeploymentTelemetrySheet({ detail: setUpDetail(), lifetime: { ...lifetime, scope }, environmentName: 'Production',
          setTelemetry, setBindings: vi.fn(), onSaved: vi.fn() });
      });
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.enable-role')).toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.ask-role-owner');
      const draftId = await waitForHomeGovernance(() => {
        const route = router.spies.push.mock.calls.at(-1)?.[0];
        if (typeof route !== 'object' || route === null || !('params' in route)) throw new Error('No recovery draft');
        const params = route.params;
        if (typeof params !== 'object' || params === null || !('draftId' in params) || typeof params.draftId !== 'string') throw new Error('No recovery draft ID');
        return params.draftId;
      });
      const draft = readNewSessionDraftFromRepository({ scope, draftId });
      expect(draft?.input).toContain('collector');
      const evidence = JSON.stringify(draft?.composerAttachmentSeeds);
      for (const value of ['collector_role_recovery', 'production', machine.id, DATABASE_TELEMETRY_MACHINE_ROLE_ID_V1]) {
        expect(evidence).toContain(value);
      }
      expect(setTelemetry).not.toHaveBeenCalled();
    } finally {
      await act(async () => { modal.module.Modal.hideAll(); });
      await screen.unmount();
      await discardSessionDraftPersistenceWrites();
      resetSessionDraftRepositoryForTests();
      await clearBrowserRecords();
      publishAppliedActiveServerRuntimeAvailability(false);
      await homes.reset();
    }
  });

  it('offers investigation only when the collector returned a finding for the selected request', async () => {
    const { invoke } = collector(call => {
      const reply = answers(call);
      return call.actionId.endsWith('/capture/trace/get') ? { ...reply, findings: [] } : reply;
    });
    const screen = await mount(invoke);
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      expect(screen.findByTestId('telemetry.request.slowest')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.request.investigate:retained-request-failure')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it.each(['manager', 'reader'] as const)('only offers an Environment manager Add a check on the selected request route (%s)', async role => {
    const screen = await mount(collector(answers).invoke, role);
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      const action = 'project-deployments.telemetry.request.add-check';
      if (role === 'manager') {
        await screen.pressByTestIdAsync(action);
        expect(screen.findByTestId('project-deployments.telemetry.add-check')).not.toBeNull();
        const { AddCheckSetup } = await import('./AddCheckSetup');
        const setup = screen.findByType(AddCheckSetup);
        expect(setup.props.seed?.setupInput).toMatchObject({
          environmentName: 'Production',
          newContributedCheck: {
            config: { environmentId: 'production' },
          },
        });
      } else {
        expect(screen.findByTestId(action)).toBeNull();
      }
    } finally {
      await screen.unmount();
    }
  });

  it('shows the Action front door refusal in Details for the list and the selected trace', async () => {
    const code = 'deployment_target_role_unavailable';
    let first = true;
    const { invoke } = collector((call) => {
      if (first || call.actionId.endsWith('/capture/trace/get')) {
        first = false;
        requireActionSuccess({ ok: false, errorCode: code, error: 'Collector access is unavailable' });
      }
      return answers(call);
    });
    const screen = await mount(invoke);
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.unavailable-details-toggle');
      expect(screen.findByTestId('project-deployments.telemetry.unavailable-details-code')?.props.children).toContain(code);
      await screen.pressByTestIdAsync('project-deployments.telemetry.retry');
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:traces');
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.traces');
      await screen.pressByTestIdAsync('telemetry.capture.trace.req-1');
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.request.unavailable-details-toggle');
      expect(screen.findByTestId('project-deployments.telemetry.request.unavailable-details-code')?.props.children).toContain(code);
      expect(screen.findByTestId('project-deployments.telemetry.request.investigate:retained-request-failure')).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('says the collector Machine is not answering, with Retry, when its read fails while it is offline', async () => {
    const collectorMachine = createMachineFixture({
      id: 'collector', active: false, activeAt: Date.now(), presenceProtocolVersion: 1,
    });
    await publishMachineInventoryForTest(lifetime.scope, [collectorMachine]);
    let reachable = false;
    const { invoke, calls } = collector((call) => {
      if (!reachable)
        throw Object.assign(new Error('machine_offline'), {
          code: 'machine_offline',
        });
      return answers(call);
    });
    const screen = await mount(invoke);
    try {
      expect(
        screen.findByTestId('project-deployments.telemetry.offline'),
      ).not.toBeNull();
      reachable = true;
      await publishMachineInventoryForTest(lifetime.scope, [
        { ...collectorMachine, active: true, activeAt: Date.now() },
      ]);
      await screen.pressByTestIdAsync('project-deployments.telemetry.retry');
      await settle();
      expect(calls).toHaveLength(2);
      expect(
        screen.findByTestId('project-deployments.telemetry.offline'),
      ).toBeNull();
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      expect(
        screen.findByTestId('telemetry.capture.endpoint.POST /checkout'),
      ).not.toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('clears the selected Environment for a manager and refreshes its list and collector status', async () => {
    let cleared = false;
    const refreshed = createDeferred<void>();
    const clearId = 'happier.telemetry/actions/capture/clear';
    const { invoke, calls } = collector(call => {
      if (call.actionId === clearId) {
        cleared = true;
        transport.invalidate();
        return { ok: true };
      }
      if (cleared && call.actionId.endsWith('/capture/endpoints/list')) {
        refreshed.resolve();
        return { ok: true, source, items: [] };
      }
      if (call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1) {
        return cleared
          ? { ok: true, source, lastReceivedAt: null, coverage: { lostObservations: 0, reason: null } }
          : { ok: true, source, lastReceivedAt: request.at, storageFull: true, coverage: { lostObservations: 1, reason: 'daemon_database_quota_exceeded' } };
      }
      return answers(call);
    });
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, setUpDetail(), { telemetryApplied: true }, transport));
    await settle();
    try {
      const collectorStatus = () => screen.findByTestId('project-deployments.telemetry.collector')?.props.children;
      expect(collectorStatus()).toBe('Collector storage full');
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu');
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      expect(screen.findByTestId('project-deployments.telemetry.menu.settings')).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu.clear');
      await refreshed.promise;
      await settle();
      expect(collectorStatus()).toMatch(/^Waiting for first data\b/);
      expect(calls.filter(call => call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1)).toHaveLength(2);
      expect(calls.filter(call => call.actionId === clearId)).toEqual([expect.objectContaining({
        collectorMachineId: 'collector',
        input: { source },
      })]);
      expect(calls.filter(call => call.actionId.endsWith('/capture/endpoints/list'))).toHaveLength(2);
    } finally {
      await screen.unmount();
    }
    const viewer = await mount(collector(answers).invoke, 'reader');
    try {
      expect(viewer.findByTestId('project-deployments.telemetry.menu')).toBeNull();
    } finally {
      await viewer.unmount();
    }
  });

  it.each([
    { name: 'the Account’s own Machine when it comes online', shared: true, waitsForOwnedMachine: true, machineId: 'observer' },
    { name: 'the Account’s own online Machine for a shared collector', shared: true, waitsForOwnedMachine: false, machineId: 'observer' },
    { name: 'the owned collector', shared: false, waitsForOwnedMachine: false, machineId: 'collector' },
  ])('offers Add a check… to managers and opens on $name', async ({ shared, waitsForOwnedMachine, machineId }) => {
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const { selectWorkflowAutomationDetailsFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const serverUrl = 'https://telemetry-check-placement.test';
    const accountId = lifetime.scope.accountId;
    const serverId = await homes.addHome({ name: 'Telemetry', serverUrl, accountId, currentAccount: true });
    const scope = { serverId, accountId };
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 1 });
    storage.getState().activateProfileScope(scope);
    const checkLifetime = captureActiveServerAccountScopeLifetime();
    if (!checkLifetime) throw new Error('Expected the active Telemetry Account');
    homes.answer(serverId, 'GET /v1/features', { body: createRootLayoutFeaturesResponse() });
    homes.answer(serverId, 'GET /v1/features/authenticated', { body: createRootLayoutFeaturesResponse() });
    homes.answer(serverId, 'POST /v3/automations/query', { select: input => ({
      body: selectWorkflowAutomationDetailsFixture([], input),
    }) });
    const currentMachines = [
      createMachineFixture({ id: 'collector', isShared: shared, active: true, activeAt: Date.now() }),
      ...(shared ? [createMachineFixture({ id: 'observer', isShared: false,
        active: !waitsForOwnedMachine, activeAt: waitsForOwnedMachine ? 1 : Date.now() })] : []),
    ];
    await publishMachineInventoryForTest(scope, currentMachines);
    const detail = setUpDetail();
    const { invoke } = collector(call => answers(call, { ...source, serverId }));
    const screen = await renderScreen(panel(invoke, {
      ...detail, environment: { ...detail.environment, serverId },
    }, { lifetime: checkLifetime }));
    try {
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.endpoints');
      const pressNamedControl = async (label: string) => {
        const control = screen.find(node => typeof node.type === 'string'
          && (node.props.accessibilityLabel ?? node.props['aria-label']) === label
          && typeof node.props.onPress === 'function');
        await act(async () => control.props.onPress({}));
      };
      await pressNamedControl('Actions for POST /checkout');
      await pressNamedControl('Add a check…');
      if (waitsForOwnedMachine) {
        const refusal = 'project-deployments.telemetry.add-check.collector-refused';
        await waitForHomeGovernance(() => {
          expect(screen.findByTestId(refusal)).not.toBeNull();
        });
        expect(screen.getTextContent()).toContain('Connect one of your Machines, then try adding the check again.');
        await screen.pressByTestIdAsync(`${refusal}-details-toggle`);
        expect(screen.getTextContent()).toContain('event_watcher_not_current');
        expect(screen.findAllByType(PluginEventAutomationEditor)).toEqual([]);

        await publishMachineInventoryForTest(scope, currentMachines.map(machine => machine.id === machineId
          ? { ...machine, active: true, activeAt: Date.now() }
          : machine));
      }
      await waitForHomeGovernance(() => {
        expect(screen.findAllByType(PluginEventAutomationEditor).map(editor => editor.props.authoringMachineId))
          .toEqual([machineId]);
      });
      expect(screen.findByTestId('project-deployments.telemetry.add-check.collector-refused')).toBeNull();
    } finally {
      await screen.unmount();
      publishAppliedActiveServerRuntimeAvailability(false);
      await homes.reset();
    }
  });

  it('keeps Add a check… off the read-only route menu', async () => {
    const viewer = await mount(collector(answers).invoke, 'reader');
    try {
      expect(
        viewer.findAll((node) => Array.isArray(node.props?.secondaryActions)
          && node.props.secondaryActions.some((action: { id: string }) => action.id === 'add-check')),
      ).toHaveLength(0);
    } finally {
      await viewer.unmount();
    }
  });
});

describe('Environment Telemetry capability views', () => {
  const now = Date.now();
  const evidence = { v: 1, items: [{ source: { kind: 'alert', label: 'Collector' }, author: { kind: 'process' }, text: 'Retained metrics' }] };
  const httpRead = (p95: number) => ({ result: { status: 'up', observedAt: now, evidence,
    measurements: { measure: 'p95', value: p95, unit: 'ms', basis: 'metric_points', p95Ms: p95, p50Ms: 88, requestCount: 3600,
      errorRate: 0.024, producers: [{ serviceName: 'billing-api' }], window: { since: now - 3_600_000, until: now },
      completeness: 'complete', reasons: [] } },
    routes: [], trend: [
      { since: now - 7_200_000, until: now - 3_600_000, value: 380, p95: 380, count: 3600, errorRate: 0.01, unit: 'ms' },
      { since: now - 3_600_000, until: now, value: p95, p95, count: 3600, errorRate: 0.024, unit: 'ms' },
    ] });
  const call = { ...request, id: 'call-1', traceId: 'trace-1', endpointMethod: null, endpointRoute: null, httpStatusCode: null,
    serviceVersion: 'v1.43', genAi: { provider: 'openai', modelId: 'gpt-5-mini', requestedModel: 'gpt-5-mini', operation: 'chat',
      tokens: { input: 900, output: 340, total: null, reasoning: null, cacheRead: null, cacheWrite: null },
      tokenCategories: null, reportedCost: { amount: 0.0021, currency: 'USD' } } };
  const capabilityAnswers = (sampled: Readonly<{ metrics: number | null; appLlmCost: number | null; exceptions: number | null }>, heapBytes?: number) =>
    (call_: Call) => {
      if (call_.actionId.endsWith('/capture/status'))
        return { ok: true, source, coverage: { lostObservations: 0, reason: null }, lastReceivedAt: now, capabilityLastSampleAt: sampled };
      if (call_.actionId.endsWith('/capture/costs/read'))
        return { ok: true, source, since: now - 86_400_000, until: now, items: [{ bucketStartMs: now - 3_600_000,
          route: { method: 'POST', path: '/checkout' }, provider: 'openai',
          modelId: 'gpt-5-mini', requestedModel: 'gpt-5-mini', operation: 'chat', callCount: 2,
          tokens: { input: 1800, output: 680, total: 2480, reasoning: null, cacheRead: null, cacheWrite: null },
          tokenCategories: { input: 1800, output: 680, total: 2480, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
          reportedCost: { amount: 0.0042, currency: 'USD' }, firstSeenMs: now - 3_000_000, lastSeenMs: now - 180_000 },
          // More tokens, less money: embeddings at a fraction of a cent.
          { bucketStartMs: now - 3_600_000, route: { method: 'POST', path: '/search' }, provider: 'openai',
            modelId: 'text-embedding-3-small', requestedModel: 'text-embedding-3-small', operation: 'embeddings', callCount: 1,
            tokens: { input: 50_000, output: 0, total: 50_000, reasoning: null, cacheRead: null, cacheWrite: null },
            tokenCategories: { input: 50_000, output: 0, total: 50_000, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
            reportedCost: null, firstSeenMs: now - 3_000_000, lastSeenMs: now - 180_000 }],
          coverage: { lostObservations: 0, reason: null, callCount: 3, tokenCategoryCallCount: 3, reportedCostCallCount: 2 } };
      if (call_.actionId.endsWith('/capture/traces/list') && (call_.input as { appLlmCalls?: unknown }).appLlmCalls)
        return { ok: true, source, items: [call, { ...call, id: 'call-unpriced',
          genAi: { ...call.genAi, modelId: 'custom-unpriced-model', tokens: { ...call.genAi.tokens, input: null, output: 0 }, reportedCost: null } },
          { ...call, id: 'call-without-tokens', genAi: { ...call.genAi, tokens: { ...call.genAi.tokens, input: null, output: null } } }] };
      if (call_.actionId.endsWith('/capture/metrics/read')) {
        const input = call_.input as { view?: string; serviceName?: string; serviceVersion?: string };
        const http = httpRead(412);
        const unknownMetric = { result: { status: 'unknown', observedAt: now, evidence }, trend: [] };
        const heap = heapBytes === undefined ? unknownMetric : { result: { status: 'up', observedAt: now, evidence, measurements: {
          measure: 'v8js.memory.heap.used', value: heapBytes, unit: 'By', basis: 'metric_points', producers: [{ serviceName: 'billing-api' }],
          window: { since: now - 86_400_000, until: now }, completeness: 'complete', reasons: [] } }, trend: [] };
        return { view: 'overview', services: [{ serviceName: 'billing-api', versions: ['v1.43'] }],
          selected: { serviceName: input.serviceName ?? 'billing-api', serviceVersion: input.serviceVersion ?? null },
          metrics: { http: { result: http.result, trend: http.trend }, heap, gc: unknownMetric,
            activeRequests: unknownMetric } };
      }
      return answers(call_);
    };
  const detailWith = (telemetry: Readonly<{ metrics: boolean; appLlmCost: boolean; exceptions: boolean; events?: boolean }>) => {
    const detail = setUpDetail();
    return { ...detail, content: { ...detail.content, telemetry } };
  };

  it('retries Metrics after a refresh fails with a retained empty read', async () => {
    let result: 'empty' | 'failure' | 'populated' = 'empty';
    const good = capabilityAnswers({ metrics: now, appLlmCost: null, exceptions: null });
    const { invoke } = collector(call => {
      if (call.actionId.endsWith('/capture/metrics/read')) {
        if (result === 'failure') {
          return { ok: false, errorCode: 'action_forbidden', error: 'Collector access is unavailable' };
        }
        if (result === 'empty') return { view: 'overview', services: [], selected: null, metrics: null };
      }
      return good(call);
    });
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: true, appLlmCost: false, exceptions: false }),
      { initialTelemetryTab: 'metrics' }, transport));
    const empty = 'project-deployments.telemetry.metrics.empty';
    const retry = 'project-deployments.telemetry.metrics.retry';
    try {
      await settle();
      expect(screen.findByTestId(empty)).not.toBeNull();
      expect(screen.findByTestId(retry)).toBeNull();
      result = 'failure';
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId(empty)).not.toBeNull();
      expect(screen.findByTestId(retry)).not.toBeNull();
      result = 'populated';
      await screen.pressByTestIdAsync(retry);
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.metrics.card')).not.toBeNull();
      expect(screen.findByTestId(retry)).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('explains a withdrawn saved collector and opens its replacement picker', async () => {
    const home = { ...lifetime, scope: { ...lifetime.scope, serverId: 'collector-withdrawal-home' } };
    const shared = createMachineFixture({
      id: 'guest-collector', active: false, presenceProtocolVersion: 1,
      metadata: createMachineMetadataFixture({ host: 'Garden Studio' }),
    });
    const share = createPlainSharedMachineRowFixture({ id: shared.id, custodianAccountId: 'friend', machine: shared });
    const detail = setUpDetail('manager', shared.id);
    let pending = createDeferred<unknown>();
    const { invoke } = collector(call => call.actionId === DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1 ? pending.promise : answers(call));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, detail, { telemetryApplied: false, lifetime: home }, transport));
    const recovery = 'project-deployments.telemetry.choose-collector';
    try {
      expect(screen.findByTestId(recovery)).toBeNull();

      // The Home still lists the shared computer even when it is offline.
      await act(async () => { await publishMachineInventoryForTest(home.scope, [{ ...shared, access: share.access }]); });
      expect(screen.getTextContent()).toContain(t('deploymentTelemetry.recording.keptOn', { machine: 'Garden Studio' }));
      expect(screen.findByTestId(recovery)).toBeNull();

      await act(async () => { await publishMachineInventoryForTest(home.scope, [{ ...shared, access: share.access, metadata: null, availability: undefined }]); });
      expect(screen.findByTestId(recovery)).toBeNull();

      // The Home's next complete list omits the withdrawn computer.
      await act(async () => { await publishMachineInventoryForTest(home.scope, []); });
      expect(screen.getTextContent()).not.toContain(t('deploymentTelemetry.recording.nextDeploy'));
      expect(screen.getTextContent()).toContain(t('deploymentTelemetry.recording.collectorMissing'));
      await screen.pressByTestIdAsync(recovery);
      expect(screen.findByTestId('project-deployments.telemetry.collector.field')).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('newSession.machineUnavailableStatus'));
      await screen.pressByTestIdAsync('project-deployments.telemetry.cancel');
      // Nothing was ever recorded there: an empty answer doesn't bring the computer back.
      await act(async () => pending.resolve({ ok: true, source, items: [] }));
      await settle();
      expect(screen.findByTestId(recovery)).not.toBeNull();
      pending = createDeferred<unknown>();
      pending.resolve({ ok: true, source, items: [checkout] });
      await act(async () => transport.invalidate());
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      expect(screen.findByTestId(recovery)).toBeNull();
    } finally {
      try {
        if (screen.findByTestId('project-deployments.telemetry.cancel')) {
          await screen.pressByTestIdAsync('project-deployments.telemetry.cancel');
        }
      } finally { await screen.unmount(); }
    }
  });

  it('keeps view-only Environment capture readable with an unlisted collector, and shows known offline presence', async () => {
    const home = { ...lifetime, scope: { serverId: 'collector-reader-home', accountId: 'environment-reader' } };
    const base = setUpDetail('reader');
    const detail = { ...base, content: { ...base.content, eventsPublicKey: 'pub_collector_reader', telemetry: { events: true } } };
    const collectorMachine = createMachineFixture({ id: 'collector', active: false, presenceProtocolVersion: 1 });
    const share = createPlainSharedMachineRowFixture({ id: collectorMachine.id, custodianAccountId: 'collector-owner', machine: collectorMachine });
    await publishMachineInventoryForTest(home.scope, []);
    const { invoke } = collector(answers);
    const screen = await renderScreen(panel(invoke, detail, { telemetryApplied: true, lifetime: home }));
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.collector-missing')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.choose-collector')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.menu')).toBeNull();

      // A separate computer share gives the member a trustworthy offline observation.
      await act(async () => { await publishMachineInventoryForTest(home.scope, [{ ...collectorMachine, access: share.access }]); });
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:product');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.collector-offline')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('lets somebody who may only look open the settings where a PostHog project stands', async () => {
    const base = setUpDetail('reader');
    const detail = { ...base, content: { ...base.content, posthogProject: { origin: 'https://us.posthog.com' as const, projectId: '7', name: 'Shop', chooserAccountId: 'somebody-else',
      account: { service: { pluginId: 'posthog', localId: 'posthog' }, accountId: 'nora' } } } };
    const { invoke } = collector(answers);
    const screen = await renderScreen(panel(invoke, detail, { telemetryApplied: true }));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu');
      await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('project-deployments.telemetry.menu.settings')).not.toBeNull(); });
      expect(screen.findByTestId('project-deployments.telemetry.choose-collector')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('only warns an Environment manager with an unlisted collector while the capture read fails', async () => {
    const home = { ...lifetime, scope: { ...lifetime.scope, serverId: 'collector-manager-capture-home' } };
    await publishMachineInventoryForTest(home.scope, []);
    let unreachable = false;
    const { invoke } = collector(call => unreachable && call.actionId === DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1
      ? { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' }
      : answers(call));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, setUpDetail(), { telemetryApplied: true, lifetime: home }, transport));
    const missing = () => screen.findByTestId('project-deployments.telemetry.collector-missing');
    try {
      await settle();
      expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      expect(missing()).toBeNull();
      unreachable = true;
      await act(async () => transport.invalidate());
      await settle();
      expect(missing()).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.retry')).not.toBeNull();
      unreachable = false;
      await screen.pressByTestIdAsync('project-deployments.telemetry.retry');
      await settle();
      expect(missing()).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('renders the unlisted collector as unavailable and non-editable in a view-only Environment sheet', async () => {
    const { showDeploymentTelemetrySheet } = await import('./DeploymentTelemetrySheet');
    const home = { ...lifetime, scope: { serverId: 'collector-reader-sheet-home', accountId: 'environment-reader' } };
    await publishMachineInventoryForTest(home.scope, []);
    const screen = await renderScreen(<ModalProvider />);
    try {
      await act(async () => { showDeploymentTelemetrySheet({ detail: setUpDetail('reader'), lifetime: home,
        environmentName: 'Production', setTelemetry: vi.fn(), setBindings: vi.fn(), onSaved: vi.fn() }); });
      expect(screen.findByTestId('project-deployments.telemetry.no-access')).not.toBeNull();
      expect(screen.getTextContent()).toContain(t('newSession.machineUnavailableStatus'));
      const field = screen.findByTestId('project-deployments.telemetry.collector.field');
      expect(field).not.toBeNull();
      const rows = screen.findAllByTestId('project-deployments.telemetry.collector');
      expect(rows.some(row => row.props.disabled === true || row.props['aria-disabled'] === true)).toBe(true);
      expect(rows.some(row => typeof row.props.onPress === 'function' || typeof row.props.onClick === 'function')).toBe(false);
    } finally {
      try { await screen.pressByTestIdAsync('project-deployments.telemetry.cancel'); }
      finally { await screen.unmount(); }
    }
  });

  it.each([true, false])('opens Settings with one total status read (panel demand: %s)', async telemetryApplied => {
    const { invoke, calls } = collector(capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null }));
    const screen = await renderScreen(panel(invoke, setUpDetail(), { telemetryApplied }));
    const statusReads = () => calls.filter(call => call.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1).length;
    try {
      await settle();
      expect(statusReads()).toBe(telemetryApplied ? 1 : 0);
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu');
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu.settings');
      await vi.waitFor(async () => {
        await settle();
        expect(screen.findByTestId('project-deployments.telemetry.llm')?.findAll(node =>
          typeof node.props.children === 'string' && node.props.children.toLowerCase().includes('last sample')).length ?? 0).toBeGreaterThan(0);
      });
      await screen.pressByTestIdAsync('project-deployments.telemetry.cancel');
      expect(statusReads()).toBe(1);
    } finally { await screen.unmount(); }
  });

  it('shows the binding recipients on Telemetry after Settings closes', async () => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const homeId = `srv_${'7'.repeat(32)}`;
    const serverId = await homes.addHome({ name: 'Telemetry save', serverUrl: 'https://telemetry-save.test',
      serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const base = setUpDetail();
    const environment = { ...base.environment, serverId: account.accountLifetime.scope.serverId };
    const detail = { ...base, environment };
    const save = vi.fn(() => ({ ok: true, environmentId: environment.id, revision: environment.revision + 1,
      secretRecipients: [{ machineId: 'ada-machine', owner: { accountId: 'ada-account', displayName: 'Ada' } }] }));
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { body: {
      ok: true, environment, targetLinks: detail.targetLinks.map(row => row.targetLink),
    } });
    await answerExternalActionAccountForHome(homes, serverId, { machineId: environment.controllerMachineId,
      actionId: 'deployments.bindings.set', tokenEpoch: 0, deploymentSource: { id: environment.projectSourceId, revision: 1 },
      execute: save });
    const { invoke } = collector(capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null }));
    vi.mocked(modal.module.Modal.prompt).mockResolvedValueOnce('25');
    const screen = await renderScreen(panel(invoke, detail, { lifetime: account.accountLifetime }));
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.telemetry.menu.settings')).not.toBeNull());
      await screen.pressByTestIdAsync('project-deployments.telemetry.menu.settings');
      await waitForHomeGovernance(() => expect(screen.findByTestId('project-deployments.telemetry.sampling')).not.toBeNull());
      await screen.pressByTestIdAsync('project-deployments.telemetry.sampling');
      await waitForHomeGovernance(() => {
        expect(save).toHaveBeenCalled();
        expect(screen.findByTestId('project-deployments.telemetry.sampling')).toBeNull();
      });
      expect(screen.getTextContent()).toContain('Secrets were sent to a computer of Ada.');
    } finally { await screen.unmount(); account.dispose(); await homes.reset(); }
  });

  it.each([
    { entry: 'combined lens with LLM only', combined: true, metrics: false, appLlmCost: true,
      visible: 'project-deployments.telemetry.llm.calls.frame' },
    { entry: 'combined lens without either capability', combined: true, metrics: false, appLlmCost: false,
      visible: 'project-deployments.telemetry.metrics.unavailable' },
    { entry: 'combined lens with both capabilities', combined: true, metrics: true, appLlmCost: true,
      visible: 'project-deployments.telemetry.metrics.card' },
    { entry: 'ordinary navigation', combined: false, metrics: false, appLlmCost: false,
      visible: 'telemetry.capture.endpoint.POST /checkout' },
  ])('opens the expected view for $entry', async ({ combined, metrics, appLlmCost, visible }) => {
    const { telemetryTabForInsights } = await import('./deploymentInsightsNavigation');
    const capabilities = { metrics, appLlmCost, exceptions: false };
    const { invoke, calls } = collector(capabilityAnswers({ metrics: now, appLlmCost: now, exceptions: null }));
    const screen = await renderScreen(panel(invoke, detailWith(capabilities),
      { initialTelemetryTab: combined ? telemetryTabForInsights('metrics') : undefined }));
    try {
      await settle();
      expect(screen.findByTestId(visible)).not.toBeNull();
      if (combined) {
        expect(calls.some(call => call.actionId === DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1)).toBe(false);
        await screen.pressByTestIdAsync('project-deployments.telemetry.tab:endpoints');
        await settle();
        expect(screen.findByTestId('telemetry.capture.endpoint.POST /checkout')).not.toBeNull();
      }
    } finally { await screen.unmount(); }
  });

  it('refreshes Product on an events status push and follows the live stream only while open', async () => {
    const collectorMachine = createMachineFixture({ id: 'collector', presenceProtocolVersion: 1, activeAt: Date.now() });
    await publishMachineInventoryForTest(lifetime.scope, [collectorMachine]);
    let metricAt = now;
    let eventAt: number | null = null;
    let analyticsRevision = 0;
    let events = 0;
    const { invoke, calls } = collector(read => {
      switch (read.actionId) {
        case DATABASE_CAPTURE_STATUS_ACTION_ID_V1:
          return { ok: true, source, coverage: { lostObservations: 0, reason: null },
            lastReceivedAt: eventAt ?? metricAt, analyticsRevision,
            capabilityLastSampleAt: { metrics: metricAt, appLlmCost: null, exceptions: null, events: eventAt } };
        case TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1: {
          const trend = { totalEvents: events, uniqueActors: events, buckets: [{ at: now - 60_000, events, uniqueActors: events }] };
          const previous = { totalEvents: 4, uniqueActors: 4, buckets: [{ at: now - 86_460_000, events: 4, uniqueActors: 4 }] };
          const empty = { rows: [], hasMore: false };
          return { trend, previous, pageviews: trend, breakdowns: {
            device: empty, service: empty, path: empty, referrer: empty, event: empty, browser: empty,
          } };
        }
        case TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1:
          return { rows: [], hasMore: false };
        case TELEMETRY_FUNNEL_READ_ACTION_ID_V1: {
          const steps = [{ event: 'visit' }, { event: 'purchase' }];
          return { definition: { revision: 1, steps }, previousConversionFromStart: 0.75,
            steps: steps.map(({ event }, index) => ({ index, event, actors: index === 0 ? events : 0,
              conversionFromStart: index === 0 ? 1 : 0, dropoffFromPrevious: index === 0 ? 0 : 1,
              medianSecondsFromPrevious: null })) };
        }
        case TELEMETRY_EVENTS_LIVE_ACTION_ID_V1:
          return { since: now - 30 * 60_000, until: now, buckets: [{ at: now - 60_000, events, uniqueActors: events }],
            activePages: [], recentEvents: [] };
        default: return answers(read);
      }
    });
    const transport = Object.assign(createTelemetryCaptureFixtureTransport(invoke), {
      readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
    });
    const detail = detailWith({ metrics: true, appLlmCost: false, exceptions: false, events: true });
    const screen = await renderScreen(panel(invoke, detail, { telemetryApplied: true }, transport));
    const reads = (id: string) => calls.filter(call => call.actionId === id).length;
    const expectPreviousBreakdownReads = () => {
      const overview = calls.filter(call => call.actionId === TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1).at(-1);
      const { since } = TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.input.parse(overview?.input);
      // The overview carries the current lists. Each displayed card reads only the preceding window for its deltas.
      const listEnds = calls
        .filter(call => call.actionId === TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1)
        .map(call => TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(call.input).until);
      expect(listEnds).toEqual([since, since, since, since]);
    };
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:product');
      await settle();
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(1);
      expect(reads(TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toBe(0);
      expect(screen.findByTestId('project-deployments.telemetry.product.trend')).toBeNull();
      expect(transport.watchers).toBe(1);
      metricAt += 1;
      await act(async () => transport.invalidate());
      await settle();
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(1);
      eventAt = metricAt + 1;
      analyticsRevision++;
      events = 1;
      await act(async () => transport.invalidate());
      await settle();
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(2);
      expectPreviousBreakdownReads();
      expect(screen.findByTestId('project-deployments.telemetry.product.trend')).toBeTruthy();
      expect(reads(TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toBe(0);
      const offlineNotice = 'project-deployments.telemetry.product.offline';
      const visitors = () => screen.findByTestId('project-deployments.telemetry.product.kpi.visitors');
      const conversion = () => screen.findByTestId('project-deployments.telemetry.product.kpi.conversionRate');
      expect(visitors()?.props.accessibilityLabel).toContain('↓');
      expect(conversion()?.props.accessibilityLabel).toContain('↓');
      await publishMachineInventoryForTest(lifetime.scope, [{ ...collectorMachine, active: false }]);
      await settle();
      expect(screen.findByTestId(offlineNotice)).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.collector-offline')).not.toBeNull();
      expect(visitors()?.props.accessibilityLabel).not.toContain('↓');
      expect(visitors()?.props.accessibilityLabel).toContain('1');
      expect(conversion()?.props.accessibilityLabel).not.toContain('↓');
      await screen.pressByTestIdAsync('project-deployments.telemetry.open-collector');
      expect(router.spies.push).toHaveBeenLastCalledWith(`/machines/collector?serverId=${encodeURIComponent(lifetime.scope.serverId)}`);
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(2);
      await publishMachineInventoryForTest(lifetime.scope, [{ ...collectorMachine, activeAt: Date.now() }]);
      await settle();
      expect(screen.findByTestId(offlineNotice)).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.collector-offline')).toBeNull();
      expect(visitors()?.props.accessibilityLabel).not.toContain('↓');
      expect(conversion()?.props.accessibilityLabel).not.toContain('↓');
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(2);
      await screen.pressByTestIdAsync('project-deployments.telemetry.product.live');
      await settle();
      expect(reads(TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toBe(1);
      expect(transport.watchers).toBe(2);
      // A late insert changes Analytics without moving the latest retained sample.
      analyticsRevision++;
      events = 2;
      await act(async () => transport.invalidate());
      await settle();
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(3);
      expect(reads(TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toBe(2);
      expect(screen.getTextContent()).toContain('2 live now');
      expect(visitors()?.props.accessibilityLabel).toContain('↓');
      expect(visitors()?.props.accessibilityLabel).toContain('2');
      expect(conversion()?.props.accessibilityLabel).toContain('↓');
      // A second client erases the older visitor, leaving the newest timestamp unchanged.
      analyticsRevision++;
      events = 1;
      await act(async () => transport.invalidate());
      await settle();
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(4);
      expect(visitors()?.props.accessibilityLabel).toContain('1');

      await screen.pressByTestIdAsync('project-deployments.telemetry.product.live');
      await settle();
      expect(transport.watchers).toBe(1);
      const beforeDuplicate = calls.filter(call => call.actionId !== DATABASE_CAPTURE_STATUS_ACTION_ID_V1).length;
      await act(async () => transport.invalidate());
      await settle();
      expect(calls.filter(call => call.actionId !== DATABASE_CAPTURE_STATUS_ACTION_ID_V1)).toHaveLength(beforeDuplicate);
      await settle();
      expect(reads(TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toBe(3);
    } finally { await screen.unmount(); }

    calls.length = 0;
    const direct = await renderScreen(panel(invoke, detail, { initialTelemetryTab: 'product' }, transport));
    try {
      await settle();
      expect(direct.findByTestId('project-deployments.telemetry.product.trend')).toBeTruthy();
      expect(reads(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1)).toBe(1);
      expectPreviousBreakdownReads();
      expect(reads(TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)).toBe(0);
    } finally { await direct.unmount(); }
  });

  it('loads older LLM calls, drops them on a filter change, and opens an older call’s trace', async () => {
    const first = { ...call, at: now - 60_000 };
    const older = { ...first, id: 'call-older', traceId: 'trace-older', at: now - 120_000 };
    const nextCursor = { at: first.at, id: first.id };
    const { invoke, calls } = collector(read => {
      if (read.actionId.endsWith('/capture/traces/list')) {
        const input = read.input as { appLlmCalls?: { serviceName?: string }; page?: { before?: unknown } };
        if (input.page?.before) return { ok: true, source, items: [older] };
        return { ok: true, source, items: [first], ...(!input.appLlmCalls?.serviceName ? { nextCursor } : {}) };
      }
      if (read.actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1) return {
        ok: true, source, traceId: older.traceId, summaries: [], repeatedQueries: [], slowChildSpans: [], logCorrelations: [],
      };
      return capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null })(read);
    });
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { initialTelemetryTab: 'llmCalls', telemetryApplied: true }));
    const pager = 'telemetry.capture.llmCalls.older';
    const olderRow = 'telemetry.capture.llmCall.call-older';
    const serviceFilter = 'project-deployments.telemetry.llm.service';
    try {
      await settle();
      await reportCollectionLayout(screen, 'telemetry.capture.llmCalls');
      await screen.pressByTestIdAsync(pager);
      await settle();
      expect(screen.findByTestId(olderRow)).not.toBeNull();
      expect(screen.findByTestId('telemetry.capture.llmCall.call-1')).not.toBeNull();
      expect(calls.filter(read => read.actionId.endsWith('/capture/traces/list'))).toContainEqual(
        expect.objectContaining({ input: expect.objectContaining({ page: expect.objectContaining({ before: nextCursor }) }) }),
      );
      await screen.pressByTestIdAsync(serviceFilter);
      await vi.waitFor(() => expect(screen.findByTestId(`${serviceFilter}:billing-api`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${serviceFilter}:billing-api`);
      await settle();
      expect(screen.findByTestId(olderRow)).toBeNull();
      expect(screen.findByTestId(pager)).toBeNull();
      expect(screen.findByTestId('telemetry.capture.llmCall.call-1')).not.toBeNull();
      await screen.pressByTestIdAsync(serviceFilter);
      await vi.waitFor(() => expect(screen.findByTestId(`${serviceFilter}:`)).not.toBeNull());
      await screen.pressByTestIdAsync(`${serviceFilter}:`);
      await settle();
      await screen.pressByTestIdAsync(pager);
      await settle();
      await screen.pressByTestIdAsync(olderRow);
      await settle();
      expect(calls.filter(read => read.actionId === DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1))
        .toEqual([expect.objectContaining({ input: expect.objectContaining({ traceId: older.traceId }) })]);
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();
    } finally { await screen.unmount(); }
  });

  it('refreshes the open LLM tab on collector change and stops the reads when it closes', async () => {
    const { invoke, calls } = collector(capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null }));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true }, transport));
    const llmCostReads = () => calls.filter(read => read.actionId.endsWith('/capture/costs/read')).length;
    try {
      await settle();
      expect(llmCostReads()).toBe(0);
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:llmCalls');
      await settle();
      expect(llmCostReads()).toBe(1);
      // Readiness follows status alongside the LLM costs and call list.
      expect(transport.watchers).toBe(3);
      await act(async () => transport.invalidate());
      await settle();
      expect(llmCostReads()).toBe(2);
      await reportCollectionLayout(screen, 'telemetry.capture.llmCalls');
      await screen.pressByTestIdAsync('telemetry.capture.llmCall.call-1');
      await settle();
      // Opening the trace releases both rolling LLM reads and keeps readiness.
      expect(transport.watchers).toBe(1);
      await act(async () => transport.invalidate());
      await settle();
      expect(llmCostReads()).toBe(2);
    } finally { await screen.unmount(); }
  });

  it('says once on the Cost card that tokens have no price, instead of calling the history partial', async () => {
    const standard = capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null });
    const { invoke } = collector(read => {
      const result = standard(read);
      if (!read.actionId.endsWith('/capture/costs/read') || !('items' in result) || !result.items
        || !('coverage' in result) || !result.coverage || !('reportedCostCallCount' in result.coverage)) return result;
      const item = result.items[0];
      if (!item || !('reportedCost' in item)) return result;
      const modelId = 'custom-unpriced-model';
      return { ...result, items: [{ ...item, modelId, requestedModel: modelId, reportedCost: null }],
        coverage: { ...result.coverage, callCount: item.callCount, tokenCategoryCallCount: item.callCount, reportedCostCallCount: 0 } };
    });
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true, initialTelemetryTab: 'llmCalls' }, createTelemetryCaptureFixtureTransport(invoke)));
    try {
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('project-deployments.telemetry.llm.costFacts.fact.unpriced')).not.toBeNull();
      });
      const prefix = 'project-deployments.telemetry.llm.costFacts';
      expect(screen.findByTestId(`${prefix}.prices.open`)).not.toBeNull();
      const card = screen.findByTestId(`${prefix}.frame`)!;
      const text = card.findAll(node => typeof node.type === 'string').flatMap(node => [node.props.children].flat())
        .filter((child): child is string => typeof child === 'string').join(' ').toLocaleLowerCase();
      expect(text.split(t('usage.board.page.coverageReason_unpriced_tokens').toLocaleLowerCase())).toHaveLength(2);
      expect(text).not.toContain(t('usage.board.page.factIncomplete').toLocaleLowerCase());
    } finally { await screen.unmount(); }
  });

  it('reprices the open LLM tab when the viewer saves their model prices without rereading collector data', async () => {
    const viewer = { ...lifetime, scope: { ...lifetime.scope, accountId: 'pricing-preference-viewer' } };
    const { invoke, calls } = collector(capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null }));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const readPrices = vi.spyOn(transport, 'readPrices');
    const catalog = await transport.readPrices();
    readPrices.mockClear();
    saveAccountSettings(viewer.scope, settingsDefaults, 1);
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true, lifetime: viewer }, transport));
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:llmCalls');
      await settle();
      expect(screen.getTextContent()).toContain('$0.0028');
      const unrelated = { ...settingsDefaults, wrapLinesInDiffs: !settingsDefaults.wrapLinesInDiffs };
      const changed = { ...unrelated,
        usageModelPriceOverridesV1: { 'gpt-5-mini': { kind: 'rates' as const, inputUsdPerMillion: 10, outputUsdPerMillion: 20 } },
      };
      await act(async () => {
        saveAccountSettings({ ...viewer.scope, accountId: 'other-pricing-viewer' }, changed, 1);
        saveAccountSettings(viewer.scope, unrelated, 2);
      });
      await settle();
      expect(screen.getTextContent()).toContain('$0.0028');
      expect(readPrices).toHaveBeenCalledTimes(1);
      const newPrices = createDeferred<typeof catalog>();
      readPrices.mockImplementationOnce(() => newPrices.promise);
      await act(async () => { saveAccountSettings(viewer.scope, changed, 3); });
      await settle();
      expect(screen.getTextContent()).not.toContain('$0.0028');
      await act(async () => { newPrices.resolve(catalog); });
      await settle();
      expect(screen.getTextContent()).toContain('$0.0326');
      expect(readPrices).toHaveBeenCalledTimes(2);
      expect(calls.filter(read => read.actionId.endsWith('/capture/costs/read'))).toHaveLength(1);
    } finally { await screen.unmount(); }

    const reopened = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true, lifetime: viewer, initialTelemetryTab: 'llmCalls' }, transport));
    try {
      await waitForHomeGovernance(() => expect(reopened.getTextContent()).toContain('$0.0326'));
      const prices = 'project-deployments.telemetry.llm.costFacts.prices';
      expect(reopened.findByTestId(`${prices}.open`)).not.toBeNull();
    } finally { await reopened.unmount(); }
  });

  it('shows the active pricing refusal and retries only pricing when the collector reports a different model set', async () => {
    const answer = capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null });
    let narrowed = false;
    const { invoke, calls } = collector(read => {
      const result = answer(read);
      if (!narrowed || !read.actionId.endsWith('/capture/costs/read') || !('items' in result) || !result.items) return result;
      return { ...result, items: result.items.slice(1) };
    });
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const catalog = await transport.readPrices();
    const readPrices = vi.spyOn(transport, 'readPrices');
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true }, transport));
    try {
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:llmCalls');
      await settle();
      expect(screen.getTextContent()).toContain('$0.0028');
      const refresh = createDeferred<typeof catalog>();
      readPrices.mockImplementationOnce(() => refresh.promise);
      narrowed = true;
      await act(async () => transport.invalidate());
      await settle();
      expect(readPrices).toHaveBeenCalledTimes(2);
      await act(async () => {
        try {
          requireActionSuccess({ ok: false, errorCode: 'action_disabled', error: 'action_disabled',
            details: { reasonCode: 'pricing_preference_unavailable' } });
        } catch (error) { refresh.reject(error); }
      });
      await settle();
      const unavailable = 'project-deployments.telemetry.llm.pricingUnavailable';
      await screen.pressByTestIdAsync(`${unavailable}-details-toggle`);
      expect(screen.getTextContent()).toContain('action_disabled');
      expect(screen.getTextContent()).toContain('pricing_preference_unavailable');
      expect(screen.findByTestId('project-deployments.telemetry.llm.costFacts')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.llm.calls.frame')).not.toBeNull();

      const collectorReads = calls.length;
      const retry = createDeferred<typeof catalog>();
      readPrices.mockImplementationOnce(() => retry.promise);
      await screen.pressByTestIdAsync(`${unavailable}.retry`);
      await settle();
      expect(screen.findByTestId(unavailable)).not.toBeNull();
      await act(async () => { retry.resolve(catalog); });
      await settle();
      expect(screen.findByTestId(unavailable)).toBeNull();
      expect(screen.getTextContent()).toContain('$0.001');
      expect(readPrices).toHaveBeenCalledTimes(3);
      expect(calls).toHaveLength(collectorReads);
    } finally { await screen.unmount(); }
  });

  it('does not offer a generic PRs and Issues link when only a retained timestamp is known', async () => {
    const { invoke } = collector(capabilityAnswers({ metrics: null, appLlmCost: null, exceptions: now }));
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: false, exceptions: true }),
      { active: true, telemetryApplied: true }));
    try {
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.exceptions.summary')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.exceptions.open-triage')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('says once that no model call was recorded and offers to add capture with an agent (lab p7Cost-empty)', async () => {
    const base = capabilityAnswers({ metrics: null, appLlmCost: now - 86_400_000, exceptions: null });
    const { invoke } = collector(request => {
      if (request.actionId.endsWith('/capture/costs/read'))
        return { ok: true, source, since: now - 86_400_000, until: now, items: [],
          coverage: { lostObservations: 0, reason: null, callCount: 0, tokenCategoryCallCount: 0, reportedCostCallCount: 0 } };
      if (request.actionId.endsWith('/capture/traces/list'))
        return { ok: true, source, items: [] };
      return base(request);
    });
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true }));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:llmCalls');
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.llm.empty')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.llm.addWithAgent')).not.toBeNull();
      // One state for the tab, not a "nothing" in each card.
      expect(screen.findByTestId('project-deployments.telemetry.llm.costFacts.frame')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.llm.daily.frame')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.llm.calls.frame')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it.each([
    { offset: 60, scenario: 'keeps the viewer’s calendar across local midnight' },
    { offset: 0, scenario: 'shows unpriced days as gaps and mixed days as partial' },
  ])('$scenario in the Environment LLM cost chart', async ({ offset }) => {
    const [{ createCaptureRuntime }, { captureMigrations }, { createCaptureSelectedSourceReaders },
      { createPostgresqlObservationNormalizer }, { DatabaseCaptureCostsReadInputV1Schema, TELEMETRY_COSTS_READ_ACTION_ID_V1 },
      { StackedSeriesChart }, { readUsageAppCallsAccounting }, { UsageAnalyticsQueryRequestSchema }] = await Promise.all([
      import('../../../../../../packages/plugins/telemetry/src/runtime'),
      import('../../../../../../packages/plugins/telemetry/src/store/capture'),
      import('../../../../../../packages/plugins/telemetry/src/actions'),
      import('@happier-dev/databases/postgresql'),
      import('@happier-dev/database-protocol'),
      import('@happier-dev/plugin-ui/presentation'),
      import('@happier-dev/plugin-sdk/usage'),
      import('@happier-dev/protocol/usage/usageAnalyticsContracts'),
    ]);
    const midnight = Date.parse('2026-12-28T00:00:00Z') - offset * 60_000;
    const viewedAt = midnight + 5 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(viewedAt);
    const viewerOffset = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-offset);
    onTestFinished(() => { clock.mockRestore(); viewerOffset.mockRestore(); });
    const sqlite = createCaptureSqliteFixture();
    onTestFinished(() => sqlite.close());
    for (const migration of captureMigrations) await migration.up(sqlite.db);
    const runtime = await createCaptureRuntime({
      database: sqlite.db, publish() {}, normalizeStatement: createPostgresqlObservationNormalizer(),
    });
    const partition = `environment:${source.environmentId}`;
    const readers = createCaptureSelectedSourceReaders({ source, partition, runtime });
    const tokens = { input: 1_000_000, output: 100_000, total: null, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
    const incomplete = { ...tokens, reasoning: null, cacheRead: null, cacheWrite: null };
    await runtime.store.write([
      { id: 'priced', at: midnight - 36 * 3_600_000, tokens, tokenCategories: tokens },
      { id: 'unpriced', at: midnight - 60_000, tokens: incomplete, tokenCategories: null },
      { id: 'mixed-unpriced', at: midnight + 60_000, tokens: incomplete, tokenCategories: null },
      { id: 'mixed-priced', at: midnight + 120_000,
        tokens: { ...tokens, input: 2_000_000, output: 200_000 },
        tokenCategories: { ...tokens, input: 2_000_000, output: 200_000 } },
    ].map(({ id, at, tokens: measured, tokenCategories }) => ({
      id, at, worktree: partition, kind: 'span', source: 'otlp',
      genAi: { ...call.genAi, tokens: measured, tokenCategories, reportedCost: null },
    })));
    const base = capabilityAnswers({ metrics: null, appLlmCost: viewedAt, exceptions: null });
    const readCosts = (input: unknown) => readers.readCapturedCosts(DatabaseCaptureCostsReadInputV1Schema.parse(input));
    const { invoke } = collector(request => request.actionId === TELEMETRY_COSTS_READ_ACTION_ID_V1 ? readCosts(request.input) : base(request));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true }, transport));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.window:week');
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:llmCalls');
      await settle();
      const chart = screen.tree.root.findByType(StackedSeriesChart);
      const points = chart.props.series[0]!.points.slice(-3);
      expect(points.map(point => [Number(point.id) * 1000, point.x, point.y])).toEqual([
        [midnight - 2 * 86_400_000, 'Dec 26', 0.45],
        [midnight - 86_400_000, 'Dec 27', null],
        [midnight, 'Dec 28', 0.90],
      ]);
      expect(chart.props.gapBucketIds).toContain(points[1]!.id);
      expect(points[2]!.annotation).toBe(t('usage.board.charts.coveragePartialShort'));
      expect(screen.getTextContent()).toContain('at least $1.35');

      const usage = await readUsageAppCallsAccounting({
        execute: async (action, input) => {
          if (action === 'deployments.environments.list') return { ok: true, nextCursor: null, items: [
            createDeploymentEnvironmentHeaderV1({ id: source.environmentId, serverId: source.serverId, telemetryMachineId: 'collector' }),
          ] };
          if (!input || typeof input !== 'object' || !('input' in input)) throw new Error('Expected collector Action input');
          return readCosts(input.input);
        },
        serverId: source.serverId, environmentIds: [source.environmentId],
        request: UsageAnalyticsQueryRequestSchema.parse({ granularity: 'day', timeZoneOffsetMinutes: offset,
          dateRange: { startMs: viewedAt - 7 * 86_400_000, endMs: viewedAt } }),
        readCatalog: transport.readPrices, readOverrides: () => ({}),
      });
      expect(usage.series?.map(bucket => [bucket.bucketStartMs, bucket.eventCount])).toEqual(
        points.map((point, index) => [Number(point.id) * 1000, index === 2 ? 2 : 1]),
      );
    } finally { await screen.unmount(); }
  });

  it('plots the reported money when there is no catalog price and presents coverage once', async () => {
    // The collector's hours start on the clock's hour.
    const hourStart = Math.floor(now / 3_600_000) * 3_600_000 - 3_600_000;
    const base = capabilityAnswers({ metrics: null, appLlmCost: now, exceptions: null });
    const { invoke } = collector(request => {
      if (!request.actionId.endsWith('/capture/costs/read')) return base(request);
      return { ok: true, source, since: now - 86_400_000, until: now,
        items: [{ bucketStartMs: hourStart, route: null, provider: 'openai',
          modelId: 'unlisted-for-axis-fixture', requestedModel: null, operation: 'chat', callCount: 1,
          tokens: { input: 900, output: 340, total: null, reasoning: null, cacheRead: null, cacheWrite: null },
          tokenCategories: null, reportedCost: { amount: 0.06, currency: 'USD' }, firstSeenMs: hourStart, lastSeenMs: hourStart + 180_000 }],
        coverage: { lostObservations: 1, reason: 'daemon_database_quota_exceeded', callCount: 1,
          tokenCategoryCallCount: 0, reportedCostCallCount: 1 } };
    });
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: true, exceptions: false }),
      { active: true, telemetryApplied: true }));
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:llmCalls');
      await settle();
      const { StackedSeriesChart } = await import('@happier-dev/plugin-ui/presentation');
      const chart = screen.tree.root.findByType(StackedSeriesChart);
      expect(chart.props.series.flatMap(series => series.points.map(point => point.y))).toContain(0.06);
      const text = screen.getTextContent();
      expect(text.match(/Partial history/g)).toHaveLength(1);
      const routeCard = screen.findByTestId('project-deployments.telemetry.llm.routes.frame')!;
      const routeText = routeCard.findAll(node => typeof node.type === 'string')
        .flatMap(node => [node.props.children].flat().filter((child): child is string => typeof child === 'string')).join(' ');
      expect(routeText).toContain('not reported');
    } finally { await screen.unmount(); }
  });

  it('follows newly retained exception times while the Environment summary is open', async () => {
    let exceptions: number | null = null;
    const { invoke, calls } = collector(call_ => capabilityAnswers({ metrics: null, appLlmCost: null, exceptions })(call_));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const detail = detailWith({ metrics: false, appLlmCost: false, exceptions: true });
    const screen = await renderScreen(panel(invoke, detail, { active: true, telemetryApplied: true }, transport));
    const statusReads = () => calls.filter(read => read.actionId === DATABASE_CAPTURE_STATUS_ACTION_ID_V1).length;
    const summary = () => (screen.findByTestId('project-deployments.telemetry.exceptions.summary')?.findAll(node => typeof node.type === 'string') ?? [])
      .flatMap(node => [node.props.children].flat().filter((child): child is string => typeof child === 'string')).join(' ');
    try {
      await settle();
      expect(statusReads()).toBe(1);
      expect(summary()).not.toContain('Last seen');
      exceptions = now;
      await act(async () => transport.invalidate());
      await settle();
      expect(statusReads()).toBe(2);
      expect(summary()).toContain('Last seen');
      await screen.update(panel(invoke, detail, { active: false, telemetryApplied: true }, transport));
      const whileHidden = statusReads();
      await act(async () => transport.invalidate());
      await settle();
      expect(statusReads()).toBe(whileHidden);
    } finally { await screen.unmount(); }
  });

  it('refreshes the open Metrics tab from one selected collector watch', async () => {
    const { invoke, calls } = collector(capabilityAnswers({ metrics: now, appLlmCost: null, exceptions: null }));
    const transport = createTelemetryCaptureFixtureTransport(invoke);
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: true, appLlmCost: false, exceptions: false }),
      { active: true, telemetryApplied: true }, transport));
    const metricReads = () => calls.filter(read => read.actionId.endsWith('/capture/metrics/read')).map(read => read.input);
    try {
      await settle();
      expect(metricReads()).toEqual([]);
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:metrics');
      await settle();
      expect(metricReads()).toEqual([expect.objectContaining({ view: 'overview', serverId: 'home', environmentId: 'production' })]);
      // The selected Metrics overview and collector readiness each have one watch.
      expect(transport.watchers).toBe(2);
      await act(async () => transport.invalidate());
      await settle();
      expect(metricReads()).toHaveLength(2);
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:endpoints');
      await settle();
      await act(async () => transport.invalidate());
      await settle();
      expect(metricReads()).toHaveLength(2);
    } finally { await screen.unmount(); }
  });

  it('compares the selected service heap only when asked from Metrics', async () => {
    const regular = capabilityAnswers({ metrics: now, appLlmCost: null, exceptions: null }, 48_000_000);
    const { invoke, calls } = collector(call => call.actionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1
      ? { status: 'inconclusive', reasons: ['previous_deployment_required'] }
      : regular(call));
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: true, appLlmCost: false, exceptions: false }),
      { telemetryApplied: true }, createTelemetryCaptureFixtureTransport(invoke)));
    const comparisons = () => calls.filter(read => read.actionId === TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1);
    try {
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:metrics');
      await settle();
      expect(comparisons()).toHaveLength(0);
      await screen.pressByTestIdAsync('project-deployments.telemetry.compare');
      await settle();
      expect(comparisons().map(call => call.input)).toEqual([{
        serverId: 'home', environmentId: 'production', serviceName: 'billing-api', windowMs: 86_400_000,
        measure: { kind: 'runtime', metricName: 'v8js.memory.heap.used', statistic: 'latest' },
      }]);
      expect(screen.findByTestId('project-deployments.telemetry.comparison.inconclusive')).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.window:hour');
      await settle();
      expect(comparisons()).toHaveLength(1);
      expect(screen.findByTestId('project-deployments.telemetry.comparison.inconclusive')).toBeNull();
    } finally { await screen.unmount(); }
  });

  it('says each enabled capability’s delivery, and opens a selected LLM call in the existing trace detail', async () => {
    const { invoke, calls } = collector(capabilityAnswers({ metrics: null, appLlmCost: now - 180_000, exceptions: null }));
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: true, appLlmCost: true, exceptions: true }),
      { active: true, telemetryApplied: true }));
    const barStatus = () => String(screen.findByTestId('project-deployments.telemetry.collector')?.props.children);
    // The rendered words under one node, as a reader meets them.
    const textIn = (testID: string) => (screen.findByTestId(testID)?.findAll(node => typeof node.type === 'string') ?? [])
      .flatMap(node => [node.props.children].flat().filter((child): child is string => typeof child === 'string')).join(' ');
    try {
      await settle();
      // Getting ready: each recorded choice says its own delivery; Exceptions offers the browser addition.
      expect(textIn('project-deployments.telemetry.readiness.exceptions')).toContain('Not receiving yet');
      expect(screen.findByTestId('project-deployments.telemetry.readiness.llm')).toBeNull();
      // Exceptions are said once: Getting ready speaks until one arrives, then the summary does.
      expect(screen.findByTestId('project-deployments.telemetry.exceptions.summary')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.exceptions.add-telemetry')).not.toBeNull();

      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:llmCalls');
      await settle();
      expect(barStatus()).toContain('Receiving · last sample');
      const llmReads = calls.filter(read => read.actionId.endsWith('/capture/costs/read') || read.actionId.endsWith('/capture/traces/list'));
      expect(llmReads).toEqual([
        expect.objectContaining({ collectorMachineId: 'collector', input: expect.objectContaining({ source, since: expect.any(Number), until: expect.any(Number) }) }),
        expect.objectContaining({ collectorMachineId: 'collector', input: expect.objectContaining({ source, appLlmCalls: {} }) }),
      ]);
      // Priced with the viewer's Usage prices and drawn by Usage's own bodies: one lead figure at rest, with the
      // provider-reported fact disclosed under its basis chip (82E, 7dfd67b9b8f).
      const { ChartDatum } = await import('@happier-dev/plugin-ui/presentation');
      const basisDisclosure = String(screen.tree.root.findAllByType(ChartDatum)
        .find(node => node.props.testID === 'project-deployments.telemetry.llm.costFacts.total.basis.detail')
        ?.props.datum.subtitle ?? '');
      // Worth at API prices: $0.0018 of gpt-5-mini and $0.001 of embeddings, said once as the card's lead (D2).
      const prefix = 'project-deployments.telemetry.llm.costFacts';
      const costText = screen.findHostByTestId(`${prefix}.frame`)!.findAll(node => String(node.type) === 'Text')
        .flatMap(node => [node.props.children].flat().filter((child): child is string => typeof child === 'string'));
      expect(costText.join(' ').match(/\$0\.0028/g)).toHaveLength(1);
      expect(costText.join(' ')).not.toContain('Value at current API prices');
      // An app's calls have no agents: the provider reported that cost, kept as its own disclosed fact.
      expect(basisDisclosure).toContain('Provider-reported cost');
      expect(basisDisclosure).toContain('USD 0.0042');
      expect(screen.findByTestId('project-deployments.telemetry.llm.daily.drawn')).not.toBeNull();
      // A day's window draws hours, so the chart is named by its bucket (N1).
      expect(textIn('project-deployments.telemetry.llm.daily.frame')).toContain('Hourly usage');
      // Routes rank by the cost they draw, not by tokens.
      const routes = textIn('project-deployments.telemetry.llm.routes');
      expect(routes.indexOf('POST /checkout')).toBeGreaterThanOrEqual(0);
      expect(routes.indexOf('POST /checkout')).toBeLessThan(routes.indexOf('POST /search'));
      // Service and version are the window's own facts, chosen from chips; a choice applies at once.
      await screen.pressByTestIdAsync('project-deployments.telemetry.llm.service');
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('project-deployments.telemetry.llm.service:billing-api')).not.toBeNull();
      });
      await screen.pressByTestIdAsync('project-deployments.telemetry.llm.service:billing-api');
      await settle();
      await screen.pressByTestIdAsync('project-deployments.telemetry.llm.version');
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('project-deployments.telemetry.llm.version:v1.43')).not.toBeNull();
      });
      await screen.pressByTestIdAsync('project-deployments.telemetry.llm.version:v1.43');
      await settle();
      const selectedReads = calls.filter(read => read.actionId.endsWith('/capture/costs/read') || read.actionId.endsWith('/capture/traces/list')).slice(-2);
      expect(selectedReads).toEqual([
        expect.objectContaining({ input: expect.objectContaining({ source, serviceName: 'billing-api', serviceVersion: 'v1.43',
          granularity: 'hour', groupByRoute: true }) }),
        expect.objectContaining({ input: expect.objectContaining({ source, appLlmCalls: { serviceName: 'billing-api', serviceVersion: 'v1.43' } }) }),
      ]);
      await reportCollectionLayout(screen, 'telemetry.capture.llmCalls');
      // The retained calls are a titled card of their own.
      expect(textIn('project-deployments.telemetry.llm.calls.frame')).toContain('Model calls');
      expect(textIn('telemetry.capture.llmCall.call-1')).toContain('OpenAI');
      expect(textIn('telemetry.capture.llmCall.call-1')).toContain('$0.0021');
      expect(textIn('telemetry.capture.llmCall.call-unpriced')).toContain('Cost not reported');
      expect(textIn('telemetry.capture.llmCall.call-1')).toContain('900 input tokens · 340 output tokens');
      expect(textIn('telemetry.capture.llmCall.call-1')).not.toContain('1,240');
      expect(textIn('telemetry.capture.llmCall.call-unpriced')).toContain('0 output tokens');
      expect(textIn('telemetry.capture.llmCall.call-unpriced')).not.toContain('input tokens');
      const unreported = textIn('telemetry.capture.llmCall.call-without-tokens');
      expect(unreported).toContain('OpenAI');
      expect(unreported).not.toMatch(/\btokens\b/);
      await screen.pressByTestIdAsync('telemetry.capture.llmCall.call-1');
      await settle();
      expect(calls.at(-1)).toEqual(expect.objectContaining({ input: expect.objectContaining({ source, traceId: 'trace-1' }) }));
      expect(screen.findByTestId('project-deployments.telemetry.request')).not.toBeNull();

      await screen.pressByTestIdAsync('project-deployments.telemetry.request.back');
      await settle();
      expect(textIn('project-deployments.telemetry.llm.service')).toContain('billing-api');
      expect(textIn('project-deployments.telemetry.llm.version')).toContain('v1.43');

      await screen.pressByTestIdAsync('project-deployments.telemetry.tab:metrics');
      await settle();
      expect(barStatus()).toContain('Not receiving yet');
      const metricReads = calls.filter(read => read.actionId.endsWith('/capture/metrics/read')).map(read => read.input);
      expect(metricReads).toEqual([
        expect.objectContaining({ view: 'overview', serverId: 'home', environmentId: 'production' }),
      ]);
      expect(textIn('project-deployments.telemetry.metrics.p95')).toContain('412');
      expect(textIn('project-deployments.telemetry.metrics.heap')).toContain('doesn’t report heap use');
      expect(screen.findByTestId('project-deployments.telemetry.compare')).toBeNull();
      await screen.pressByTestIdAsync('project-deployments.telemetry.metrics.version');
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('project-deployments.telemetry.metrics.version:v1.43')).not.toBeNull();
      });
      await screen.pressByTestIdAsync('project-deployments.telemetry.metrics.version:v1.43');
      await waitForHomeGovernance(() => {
        expect(calls.at(-1)?.input).toMatchObject({ view: 'overview', serverId: 'home', environmentId: 'production',
          serviceName: 'billing-api', serviceVersion: 'v1.43' });
      });
    } finally {
      await screen.unmount();
    }
  });

  it('offers the Product tab only while the Environment records product events, with no analytics read while off', async () => {
    const { invoke, calls } = collector(capabilityAnswers({ metrics: null, appLlmCost: null, exceptions: null }));
    const off = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: false }),
      { active: true, telemetryApplied: true }));
    try {
      await settle();
      expect(off.findByTestId('project-deployments.telemetry.tab:product')).toBeNull();
      expect(calls.some(read => read.actionId.includes('/actions/events/') || read.actionId.includes('/actions/funnel/'))).toBe(false);
    } finally {
      await off.unmount();
    }
    const on = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: true }),
      { active: true, telemetryApplied: true }));
    try {
      await settle();
      expect(on.findByTestId('project-deployments.telemetry.tab:product')).not.toBeNull();
    } finally {
      await on.unmount();
    }
  });

  it('offers only the capability views the Environment records', async () => {
    const { invoke, calls } = collector(capabilityAnswers({ metrics: null, appLlmCost: null, exceptions: null }));
    const screen = await renderScreen(panel(invoke, detailWith({ metrics: false, appLlmCost: false, exceptions: false }),
      { active: true, telemetryApplied: true }));
    try {
      await settle();
      expect(screen.findByTestId('project-deployments.telemetry.tab:llmCalls')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.tab:metrics')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.readiness.exceptions')).toBeNull();
      expect(calls.some(read => read.actionId.endsWith('/capture/costs/read') || read.actionId.endsWith('/capture/metrics/read'))).toBe(false);
    } finally {
      await screen.unmount();
    }
  });

  it('hides the previous Product results when the newly selected filter fails and can be retried', async () => {
    const filter = (value: string) => JSON.stringify([{ dimension: 'page', operator: 'is', value }]);
    const productId = 'project-deployments.telemetry.product';
    const firstPath = '/pricing';
    const secondPath = '/checkout';
    let rejectCheckout = true;
    router.module.router.setParams({ productFilters: filter(firstPath) });
    const { invoke, calls } = collector(read => {
      switch (read.actionId) {
        case TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1: {
          const input = read.input as { filters?: ReadonlyArray<{ kind: string; value: string }> };
          const path = input.filters?.find(condition => condition.kind === 'path')?.value;
          if (!path) throw new Error('Expected the mounted Product filter at the collector');
          if (path === secondPath && rejectCheckout) throw new Error('Collector read failed');
          const count = path === firstPath ? 5 : 12;
          const trend = { totalEvents: count, uniqueActors: count, buckets: [{ at: now - 60_000, events: count, uniqueActors: count }] };
          const empty = { rows: [], hasMore: false };
          return { trend, pageviews: trend, previous: { totalEvents: 0, uniqueActors: 0, buckets: [] }, breakdowns: {
            path: { rows: [{ key: path, events: count, uniqueActors: count }], hasMore: false },
            event: empty, device: empty, service: empty, referrer: empty, browser: empty,
          } };
        }
        case TELEMETRY_FUNNEL_READ_ACTION_ID_V1: return { definition: null, steps: [] };
        default: return answers(read);
      }
    });
    const transport = Object.assign(createTelemetryCaptureFixtureTransport(invoke), {
      readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
    });
    const detail = detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: true });
    const screen = await renderScreen(panel(invoke, detail, { initialTelemetryTab: 'product', telemetryApplied: true }, transport));
    try {
      await settle();
      expect(screen.findByTestId(`${productId}.pages.row.${firstPath}`)).not.toBeNull();
      await act(async () => {
        router.module.router.setParams({ productFilters: filter(secondPath) });
      });
      await settle();
      expect(calls.filter(call => call.actionId === TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1).at(-1)?.input).toMatchObject({
        filters: [{ kind: 'path', operator: 'is', value: secondPath }],
      });
      expect(screen.findByTestId(`${productId}.pages.row.${firstPath}`)).toBeNull();
      expect(screen.findByTestId(`${productId}.unavailable`)).not.toBeNull();
      rejectCheckout = false;
      await screen.pressByTestIdAsync(`${productId}.unavailable-action`);
      await settle();
      expect(screen.findByTestId(`${productId}.pages.row.${secondPath}`)).not.toBeNull();
      expect(screen.findByTestId(`${productId}.pages.row.${firstPath}`)).toBeNull();
    } finally {
      await screen.unmount();
      router.resetParams();
    }
  });

  it('does not present the previous funnel steps when the selected named funnel fails to load', async () => {
    const productId = 'project-deployments.telemetry.product';
    const signup = { id: 'signup', name: 'Signup', steps: [{ event: 'visit' }, { event: 'registered' }] };
    const upgrade = { id: 'upgrade', name: 'Upgrade', steps: [{ event: 'plan-opened' }, { event: 'upgraded' }] };
    const funnels = [signup, upgrade];
    let rejectUpgrade = true;
    const { invoke, calls } = collector(read => {
      switch (read.actionId) {
        case TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1: {
          const trend = { totalEvents: 5, uniqueActors: 5, buckets: [{ at: now - 60_000, events: 5, uniqueActors: 5 }] };
          const empty = { rows: [], hasMore: false };
          return { trend, pageviews: trend, previous: trend, breakdowns: {
            path: empty, event: empty, device: empty, service: empty, referrer: empty, browser: empty,
          } };
        }
        case TELEMETRY_FUNNEL_READ_ACTION_ID_V1: {
          const { funnelId } = read.input as { funnelId?: string };
          const active = funnelId === upgrade.id ? upgrade : signup;
          if (active === upgrade && rejectUpgrade) throw new Error('Named funnel read failed');
          return {
            definition: { revision: 1, steps: signup.steps, funnels }, funnels, activeFunnelId: active.id,
            steps: active.steps.map(({ event }, index) => ({ index, event, actors: index === 0 ? 5 : 2,
              conversionFromStart: index === 0 ? 1 : 0.4, dropoffFromPrevious: index === 0 ? 0 : 0.6,
              medianSecondsFromPrevious: null })),
          };
        }
        default: return answers(read);
      }
    });
    const transport = Object.assign(createTelemetryCaptureFixtureTransport(invoke), {
      readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
    });
    const detail = detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: true });
    const screen = await renderScreen(panel(invoke, detail, { initialTelemetryTab: 'product', telemetryApplied: true }, transport));
    const funnelStep = () => screen.findByTestId(`${productId}.funnel.step.1.title`);
    try {
      await settle();
      expect(funnelStep()?.props.children).toBe('registered');
      await screen.pressByTestIdAsync(`${productId}.funnel.funnels:${upgrade.id}`);
      await settle();
      expect(calls.filter(call => call.actionId === TELEMETRY_FUNNEL_READ_ACTION_ID_V1).at(-1)?.input).toMatchObject({ funnelId: upgrade.id });
      expect(funnelStep()).toBeNull();
      expect(screen.findByTestId(`${productId}.funnel.unavailable`)).not.toBeNull();
      expect(screen.findByTestId(`${productId}.kpi.pageviews`)).not.toBeNull();
      rejectUpgrade = false;
      await screen.pressByTestIdAsync(`${productId}.funnel.unavailable-action`);
      await settle();
      expect(funnelStep()?.props.children).toBe('upgraded');
    } finally { await screen.unmount(); }
  });

  it('reads Hosted Product Analytics through the selected Home without a collector Machine', async () => {
    const now = Date.UTC(2026, 11, 28, 12, 30);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    onTestFinished(() => { vi.useRealTimers(); });
    router.module.router.setParams({
      productFilters: JSON.stringify([{ dimension: 'page', operator: 'is', value: '/pricing?from=campaign' }]),
    });
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const serverUrl = 'https://hosted-analytics.test';
    const accountId = lifetime.scope.accountId;
    const homeIdentity = 'srv_hosted-analytics-home';
    const serverId = await homes.addHome({ name: 'Hosted Analytics', serverUrl, serverIdentityId: homeIdentity, accountId, currentAccount: true });
    expect(serverId).not.toBe(homeIdentity);
    const scope = { serverId, accountId };
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 1 });
    storage.getState().activateProfileScope(scope);
    const detail = detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: true });
    const steps = [{ event: 'signup' }, { event: 'subscribe' }];
    const hostedDetail = {
      ...detail,
      environment: { ...detail.environment, serverId: homeIdentity, telemetryMachineId: null, telemetryPlacement: 'hosted' as const },
      content: { ...detail.content, eventsPublicKey: 'pub_hosted_123', telemetryFunnel: { revision: 1, steps } },
    };
    const hostedCalls: ReturnType<typeof HostedAnalyticsQueryInputV1Schema.parse>[] = [];
    let eventName = 'signup';
    let receiveBatch: () => void = () => { throw new Error('The active Product view did not subscribe'); };
    let watchResult: Parameters<typeof observeHostedChanges>[2];
    const subscribe: typeof observeHostedChanges = (address, onChanged, onWatchResult) => {
      watchResult = onWatchResult;
      expect(address.lifetime.scope).toEqual(scope);
      expect(address).toMatchObject({ serverId: homeIdentity, environmentId: hostedDetail.environment.id });
      receiveBatch = onChanged;
      return observeHostedChanges(address, onChanged);
    };
    const fixture = createCaptureSqliteFixture();
    onTestFinished(() => fixture.close());
    for (const migration of analyticsDatabaseDefinition.migrations) await migration.up(fixture.db);
    const partition = hostedDetail.environment.id;
    let publishCommitted = false;
    const analytics = createSqliteAnalyticsStore(fixture.db, (changedPartition) => {
      if (publishCommitted && changedPartition === partition) receiveBatch();
    });
    const eventAt = now - 60_000;
    const event = (id: string, actorId: string) => ({
      id, actorId, at: eventAt, name: '$pageview', path: '/pricing?from=campaign',
    });
    expect(await analytics.ingest(partition, [event('first-view', 'first-visitor')])).toEqual({ accepted: 1 });
    const releaseStart = now - 120_000;
    // The earlier window ends when the rollout starts, before the release settles.
    const rolloutStart = releaseStart - 1_000;
    homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: async rawInput => {
      const request = HostedAnalyticsQueryInputV1Schema.parse(rawInput);
      hostedCalls.push(request);
      if (request.operation === 'retention') {
        const input = TELEMETRY_ANALYTICS_SCHEMAS_V1.retention.input.parse(request.input);
        return { body: { ok: true, result: await analytics.queryRetention({ ...input, partition }) } };
      }
      const trend = { totalEvents: 12, uniqueActors: 5, buckets: [
        { at: now - 660_000, events: 3, uniqueActors: 2 },
        { at: now - 60_000, events: 9, uniqueActors: 3 },
      ] };
      const breakdown = (key: string) => ({ rows: [{ key, events: 12, uniqueActors: 5 }], hasMore: false });
      const before = request.operation === 'overview' && request.input.until === rolloutStart;
      const compared = request.operation === 'overview' && (before || request.input.since === releaseStart);
      const initial = {
        device: breakdown('desktop'), service: breakdown('website'), path: breakdown('/pricing'),
        referrer: breakdown('example.com'), event: breakdown(compared ? 'signup' : eventName), browser: breakdown('Firefox'),
      };
      const comparisonBreakdowns = compared && !before ? {
        ...initial,
        path: breakdown('/checkout'),
        event: { rows: [{ key: 'subscribe', events: 21, uniqueActors: 9 },
          { key: 'signup', events: 3, uniqueActors: 2 }], hasMore: false },
        browser: { ...initial.browser, hasMore: true },
      } : compared ? { ...initial, browser: breakdown('Chrome') } : initial;
      const answers: Partial<Record<HostedAnalyticsQueryOperationV1, unknown>> = {
        trend,
        breakdown: request.operation === 'breakdown'
          ? initial[TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse(request.input).dimension.kind as keyof typeof initial] ?? breakdown('other')
          : undefined,
        overview: { trend: compared && !before ? { ...trend, totalEvents: 24 } : trend,
          previous: trend, pageviews: trend, breakdowns: comparisonBreakdowns },
        funnel: request.operation === 'funnel' ? {
          definition: null,
          steps: steps.map(({ event }, index) => {
            const actors = index === 0 ? 8 : request.input.until === rolloutStart ? 2 : request.input.since === releaseStart ? 6 : 4;
            return { index, event, actors, conversionFromStart: actors / 8,
              dropoffFromPrevious: 1 - actors / 8, medianSecondsFromPrevious: null };
          }),
        } : undefined,
        names: { events: [], hasMore: false },
        properties: { propertyKeys: [], hasMore: false },
        live: {
          since: now - 30 * 60_000,
          until: now,
          buckets: [{ at: now - 60_000, events: 3, uniqueActors: 2 }],
          activePages: [{ key: '/pricing', events: 3, uniqueActors: 2 }],
          recentEvents: [{ id: eventName, name: eventName, path: '/pricing', at: now - 60_000 }],
        },
      };
      return { body: { ok: true, result: answers[request.operation] } };
    } });
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(serverId);
    onTestFinished(() => account.dispose());
    const [{ PLUGIN_MANIFEST: manifest }, { activate: activateAccount }, { installPortableAccountPluginReleaseForTest }] = await Promise.all([
      import('../../../../../../packages/plugins/telemetry/src/manifest'),
      import('../../../../../../packages/plugins/telemetry/src/exceptions/accountRuntime'),
      import('@/dev/testkit/harness/portableAccountPlugin'),
    ]);
    const installed = await installPortableAccountPluginReleaseForTest({
      manifest, activate: activateAccount, accountLifetime: account.accountLifetime, publishProjection: true,
    });
    onTestFinished(() => installed.dispose());
    const environmentArtifact = await account.createArtifactDocument({
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
      body: JSON.stringify(hostedDetail.content),
    });
    const receiptFixture = createDeploymentReceiptDetailV1();
    const source = receiptFixture.content.sourceIntent;
    if (source.kind !== 'repository') throw new Error('Expected repository receipt fixture');
    const projectSourceId = hostedDetail.environment.projectSourceId;
    async function addReceipt(id: string, settledAtMs: number, sha: string) {
      const content = { ...receiptFixture.content, sourceIntent: { ...source, kind: 'repository' as const, projectSourceId, sha } };
      const created = await account.createArtifactDocument({
        header: createDeploymentReceiptArtifactHeaderV1(id, content), body: JSON.stringify(content),
      });
      const deployment = {
        ...receiptFixture.deployment,
        id,
        environmentId: hostedDetail.environment.id,
        state: 'succeeded',
        requestedAtMs: settledAtMs - 1_000,
        startedAtMs: settledAtMs - 1_000,
        settledAtMs,
        contentArtifactId: created.artifactId,
        contentHeaderVersion: created.revision.headerVersion,
        contentBodyVersion: created.revision.bodyVersion,
      };
      homes.answer(serverId, `GET /v1/deployments/receipts/${id}`, { body: { ok: true, deployment } });
      return deployment;
    }
    const range = { kind: 'revisionRange', baseOid: 'b'.repeat(40), headOid: 'a'.repeat(40) } as const;
    const receipt = await addReceipt('deploy-repeat', now - 45_000, range.headOid);
    const original = await addReceipt('deploy-first', releaseStart, range.headOid);
    const previous = await addReceipt('deploy-previous', now - 600_000, range.baseOid);
    const nonServing = await addReceipt('deploy-non-serving', now - 20_000, 'c'.repeat(40));
    const targetLink = createDeploymentTargetLinkHeaderV1({
      id: receipt.targetLinkId, environmentId: hostedDetail.environment.id, activeDeploymentId: receipt.id,
    });
    let comparisonEnvironmentReads = 0;
    homes.answer(serverId, `GET /v1/deployments/environments/${hostedDetail.environment.id}`, {
      select: () => {
        comparisonEnvironmentReads += 1;
        const environment = {
          ...hostedDetail.environment,
          runtimeTargetLinkId: targetLink.id,
          contentArtifactId: environmentArtifact.artifactId,
          contentHeaderVersion: environmentArtifact.revision.headerVersion,
          contentBodyVersion: environmentArtifact.revision.bodyVersion,
        };
        return { body: { ok: true, environment, targetLinks: [targetLink] } };
      },
    });
    let exposePrevious = true;
    homes.answer(serverId, `/v1/deployments/environments/${hostedDetail.environment.id}/deployments`, {
      select: () => ({ body: { ok: true, items: exposePrevious ? [nonServing, receipt, original, previous] : [receipt, original], nextCursor: null } }),
    });
    const checkout = {
      id: 'release-checkout', serverId, machineId: 'release-machine', rootPath: '/release-checkout',
      label: 'Release checkout', createdAtMs: 1, lastOpenedAtMs: null,
      source: { sourceId: projectSourceId, revision: source.sourceRevision },
    };
    const managedCheckout = {
      id: 'managed-release-checkout', serverId, rootPath: '/guest-release',
      label: 'Managed release checkout', createdAtMs: 1, lastOpenedAtMs: 2,
      source: checkout.source, v: 2 as const, kind: 'managed' as const, managedId: 'managed-release',
      controller: { machineId: 'controller-machine', installationId: 'controller-installation' },
    };
    let checkoutAvailable = false;
    homes.answer(serverId, `GET ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}`, {
      select: () => ({ body: createPlainProjectAccountRowListFixture({ workspaceRefs: checkoutAvailable ? [managedCheckout, checkout] : [managedCheckout] }) }),
    });
    homes.answer(serverId, `GET /v1/machines/${checkout.machineId}`, {
      body: { machine: createPlainMachineRowFixture({ id: checkout.machineId, accountId }) },
    });
    const scopeNetwork = await installSessionOpsNetworkBoundary();
    scopeNetwork.setHttpResponder(async (input, init) => (await homes.request(input, init)) ?? null);
    const captureMethod = RPC_METHODS.SCM_DIFF_SUMMARY_CAPTURE;
    const comparisonId = 'c'.repeat(64);
    const historyResult = {
      success: true, entries: [], revisionRange: { ...range, historyComplete: true, graphRelation: 'forward', totalCount: 3 },
    };
    const historyResponse = createDeferred<typeof historyResult>();
    const captureResponse = ScmComparisonCaptureOutputSchema.parse({
      success: true, comparison: { id: comparisonId, source: range, repository: { rootPath: checkout.rootPath },
        endpoints: { before: range.baseOid, after: range.headOid },
        inventory: { state: 'complete', reasons: [], files: [{
          path: 'src/auth.ts', changeKind: 'modified', binary: false, generated: false, lockfile: false,
          evidence: { state: 'deferred', reason: 'index' }, occurrences: [],
        }] } },
      page: { totalFiles: 2, nextCursor: 1 }, metadata: { source: range, sourceKey: comparisonId },
    });
    scopeNetwork.setRpcAckResponder(async ({ method }) => {
      if (method === RPC_METHODS.SCM_LOG_LIST) return { ok: true, result: await historyResponse.promise };
      if (method === captureMethod) return { ok: true, result: captureResponse };
      return { ok: false, error: 'RPC method not found', errorCode: 'METHOD_NOT_FOUND' };
    });
    const scmReads = () => scopeNetwork.requests.filter(request =>
      request.method === RPC_METHODS.SCM_LOG_LIST || request.method === captureMethod);
    const screen = await renderScreen(
      <AppPresentationPlatformProvider>
        <ModalProvider>
          <TelemetryCaptureFixtureProvider invoke={collector(answers).invoke}>
            <TelemetryCaptureTransportContext.Provider value={{ observeHostedChanges: subscribe }}>
              <DeploymentTelemetryPanel
                detail={hostedDetail}
                lifetime={{ ...lifetime, scope }}
                environmentName="Production"
                active
                servingDeploymentId={receipt.id}
                eventsEndpoint={{ origin: 'https://api.happier.dev', publicKey: 'pub_hosted_123', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN', hosted: true }}
                onChanged={() => {}}
              />
            </TelemetryCaptureTransportContext.Provider>
          </TelemetryCaptureFixtureProvider>
        </ModalProvider>
      </AppPresentationPlatformProvider>,
    );
    try {
      await waitForHomeGovernance(() => {
        expect(screen.findAll(node => node.props.children === t('deploymentTelemetry.product.deploy')).length).toBeGreaterThan(0);
        for (const row of ['pages.row./pricing', 'sources.row.example.com', 'events.row.signup', 'devices.row.Firefox']) {
          expect(screen.findByTestId(`project-deployments.telemetry.product.${row}`)).not.toBeNull();
        }
      });
      expect(hostedCalls.filter(call => call.operation !== 'retention' && call.operation !== 'breakdown')
        .map(call => call.operation).sort()).toEqual(['funnel', 'overview']);
      const overview = hostedCalls.find(call => call.operation === 'overview')?.input;
      const listEnds = hostedCalls.filter(call => call.operation === 'breakdown').map(call => call.input.until);
      expect(listEnds).toEqual([overview?.since, overview?.since, overview?.since, overview?.since]);
      expect(overview?.serverId).toBe(homeIdentity);
      expect(overview?.filters).toEqual([
        { kind: 'path', operator: 'is', value: '/pricing?from=campaign' },
      ]);
      expect(screen.findByTestId('project-deployments.telemetry.off')).toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.hosted-analytics')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.telemetry.product.trend')).not.toBeNull();
      expect(hostedCalls.map(c => c.input.environmentId)).toEqual(hostedCalls.map(() => hostedDetail.environment.id));
      const testId = 'project-deployments.telemetry.product';
      const activeActorCounts = (value: string) => ['dau', 'wau', 'mau'].map(period =>
        screen.findByTestId(`${testId}.retention.${period}`)
          ?.findAll(node => typeof node.type === 'string' && node.props.children === value).length ?? 0);
      await waitForHomeGovernance(() => expect(activeActorCounts('1').every(count => count > 0)).toBe(true));
      const retentionReads = () => hostedCalls.filter(call => call.operation === 'retention').length;
      expect(retentionReads()).toBe(1);
      eventName = 'first-purchase';
      publishCommitted = true;
      await act(async () => {
        expect(await analytics.ingest(partition, [event('second-view', 'second-visitor'),
          event('repeat-view', 'second-visitor')])).toEqual({ accepted: 2 });
      });
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId(`${testId}.events.row.first-purchase`)).not.toBeNull();
      });
      expect(hostedCalls.filter(call => call.operation === 'overview')).toHaveLength(2);
      await waitForHomeGovernance(() => expect(activeActorCounts('2').every(count => count > 0)).toBe(true));
      expect(retentionReads()).toBe(2);
      const retryWatch = vi.fn(() => watchResult?.(null, retryWatch));
      await act(async () => watchResult?.('hosted_analytics_watch_unavailable', retryWatch));
      expect(screen.findByTestId(`${testId}.unavailable`)).not.toBeNull();
      expect(screen.findByTestId(`${testId}.events.row.first-purchase`)).not.toBeNull();
      await screen.pressByTestIdAsync(`${testId}.unavailable-action`);
      expect(retryWatch).toHaveBeenCalledOnce();
      expect(screen.findByTestId(`${testId}.unavailable`)).toBeNull();
      const beforeComparison = hostedCalls.length;
      const beforeComparisonEnvironmentReads = comparisonEnvironmentReads;
      const chart = screen.findAll(node => node.props.testID === `${testId}.trend.chart` && typeof node.props.onLayout === 'function')[0];
      await act(async () => {
        invokeTestInstanceHandler(chart, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 280 } } }, 'trend chart');
      });
      // These close releases share the newest release's tag on the full-day chart.
      const chooseRelease = async (id: string) => {
        await screen.pressByTestIdAsync(`${testId}.trend.tag.${nonServing.id}`);
        await screen.pressByTestIdAsync(`${testId}.trend.release.${id}`);
      };
      await chooseRelease(previous.id);
      // The dropdown dismisses before committing the chosen receipt.
      await waitForHomeGovernance(() => {
        expect(router.spies.push).toHaveBeenLastCalledWith({ pathname: '/deployments/[projectSourceId]', params: {
          serverId, projectSourceId: hostedDetail.environment.projectSourceId,
          deploymentEnvironment: hostedDetail.environment.id, deployment: previous.id,
        } });
      });
      exposePrevious = false;
      await chooseRelease(receipt.id);
      await waitForHomeGovernance(() => {
        const refusalCodes = screen.findAll(node => node.props.testID === `${testId}.impact-failed`
          && typeof node.props.diagnosticCode === 'string').map(node => node.props.diagnosticCode);
        expect(refusalCodes, 'mounted Account comparison refused').toEqual([]);
        expect(screen.findAll(node => node.props.testID === `${testId}.inconclusive`
          && node.props.diagnosticCode === 'previous_deployment_required').length).toBeGreaterThan(0);
      });
      expect(hostedCalls.slice(beforeComparison).filter(call => call.operation !== 'retention')).toEqual([]);
      expect(comparisonEnvironmentReads).toBeGreaterThan(beforeComparisonEnvironmentReads);
      await screen.pressByTestIdAsync(`${testId}.inconclusive-action`);
      exposePrevious = true;
      await chooseRelease(receipt.id);
      await waitForHomeGovernance(() => {
        const failures = screen.findAll(node => node.props.testID === `${testId}.impact-failed`
          && typeof node.props.diagnosticCode === 'string').map(node => node.props.diagnosticCode);
        expect(failures, 'selecting the serving repeat uses the persisted receipt sources').toEqual([]);
        expect(screen.findByTestId(`${testId}.impact-line`)).not.toBeNull();
        // Releases are told apart by when they went out.
        const wentOut = (at: number) => new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);
        expect(screen.getTextContent()).toContain(`${wentOut(now - 600_000)} → ${wentOut(now - 45_000)}`);
        expect(screen.findByTestId(`${testId}.events.row.subscribe`)).not.toBeNull();
        expect(screen.findByTestId(`${testId}.pages.row./checkout`)).not.toBeNull();
        const chrome = screen.findByTestId(`${testId}.devices.row.Chrome`);
        expect(chrome).not.toBeNull();
        const chromeValues = chrome?.findAll(node => node.children.some(child => typeof child === 'string'))
          .flatMap(node => node.children.filter(child => typeof child === 'string'));
        expect(chromeValues).toEqual(expect.arrayContaining(['5 → ', '—']));
        expect(chromeValues?.some(value => value.includes('%'))).toBe(false);
        expect(screen.getTextContent()).toMatch(/0\s*→\s*21/);
        expect(screen.getTextContent()).toContain('−75%');
      });
      const comparisonCalls = hostedCalls.slice(beforeComparison).filter(call => call.operation !== 'retention');
      expect(comparisonCalls.map(call => call.operation).sort()).toEqual(['funnel', 'funnel', 'overview', 'overview']);
      const windows = comparisonCalls.flatMap(({ operation, input }) => operation === 'overview' && typeof input.since === 'number' && typeof input.until === 'number'
        ? [{ since: input.since, until: input.until }] : []);
      expect(windows).toHaveLength(2);
      const before = windows.find(window => window.until === rolloutStart)!;
      const after = windows.find(window => window.since === releaseStart)!;
      expect(before.until - before.since).toBe(after.until - after.since);
      const measuredChart = screen.findAll(node => node.props.testID === `${testId}.trend.chart` && Array.isArray(node.props.series))[0];
      const impactPoints = measuredChart?.props.series[0]?.points as Array<{ x: number; y: number | null }> | undefined;
      expect(impactPoints?.map(point => point.x)).toEqual(expect.arrayContaining([before.since, before.until, after.since, after.until]));
      expect(impactPoints?.every(point => point.y === null)).toBe(true);
      const impactChart = screen.findAll(node => node.props.testID === `${testId}.trend.chart` && typeof node.props.onLayout === 'function')[0];
      await act(async () => {
        invokeTestInstanceHandler(impactChart, 'onLayout', { nativeEvent: { layout: { x: 0, y: 0, width: 1200, height: 280 } } }, 'impact chart');
      });
      expect(screen.findByTestId(`${testId}.trend.impact.average.before`)).not.toBeNull();
      expect(screen.findByTestId(`${testId}.trend.impact.average.after`)).not.toBeNull();
      expect(scmReads()).toHaveLength(0);
      await act(async () => applyProjectAccountRowsFixture(storage, { workspaceRefs: [managedCheckout] }));
      await screen.pressByTestIdAsync(`${testId}.kpi.impact.diff`);
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('product-deployment-diff.checkout')).not.toBeNull();
      });
      expect(scmReads()).toHaveLength(0);
      checkoutAvailable = true;
      await act(async () => applyProjectAccountRowsFixture(storage, { workspaceRefs: [checkout, managedCheckout] }));
      await waitForHomeGovernance(() => {
        expect(scmReads().map(request => request.method).sort()).toEqual([captureMethod, RPC_METHODS.SCM_LOG_LIST].sort());
      });
      expect(screen.findByTestId('product-deployment-diff.files')).toBeNull();
      await act(async () => historyResponse.resolve(historyResult));
      await waitForHomeGovernance(() => {
        expect(screen.getTextContent()).toContain(t('deploymentTelemetry.product.impact.commits', { count: 3, files: 2 }));
      });
      expect(scmReads()).toEqual(expect.arrayContaining([
        expect.objectContaining({ serverUrl, targetId: checkout.machineId, method: RPC_METHODS.SCM_LOG_LIST,
          payload: expect.objectContaining({ cwd: checkout.rootPath, revisionRange: range }) }),
        expect.objectContaining({ serverUrl, targetId: checkout.machineId, method: captureMethod,
          payload: expect.objectContaining({ cwd: checkout.rootPath, source: range }) }),
      ]));
      expect(scmReads()).toHaveLength(2);
      await screen.pressByTestIdAsync('product-deployment-diff.files');
      const diffHref = router.spies.push.mock.calls.at(-1)?.[0];
      if (typeof diffHref !== 'string') throw new Error('Expected the pinned Changes route');
      const diffUrl = new URL(diffHref, serverUrl);
      expect(diffUrl.pathname).toContain(checkout.id);
      expect(parseSessionPaneUrlState(Object.fromEntries(diffUrl.searchParams))?.details).toMatchObject({
        kind: 'scmReview', comparison: { ...range, comparisonId }, view: 'files',
      });
      await screen.pressByTestIdAsync(`${testId}.back-to-trend`);
      await screen.pressByTestIdAsync(`${testId}.clear-all`);
      await waitForHomeGovernance(() => {
        expect(router.spies.setParams).toHaveBeenLastCalledWith({ productFilters: undefined });
        expect(hostedCalls.filter(c => c.operation === 'overview')).toHaveLength(5);
      });
      await screen.pressByTestIdAsync('project-deployments.telemetry.hosted.window:month');
      await waitForHomeGovernance(() => {
        const monthly = hostedCalls.flatMap(call => call.operation === 'overview' ? [call.input] : []).at(-1);
        expect(Number(monthly?.until) - Number(monthly?.since)).toBe(30 * 86_400_000);
      });
      const liveReads = () => hostedCalls.filter(call => call.operation === 'live').length;
      expect(liveReads()).toBe(0);
      await screen.pressByTestIdAsync(`${testId}.live`);
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId(`${testId}.live.panel`)).not.toBeNull();
        expect(screen.getTextContent()).toContain('2 live now');
        expect(liveReads()).toBe(1);
      });
      eventName = 'live-checkout';
      await act(async () => receiveBatch());
      await waitForHomeGovernance(() => {
        expect(liveReads()).toBe(2);
        expect(screen.findByTestId(`${testId}.live.panel`)).not.toBeNull();
        expect(screen.getTextContent()).toContain('live-checkout');
      });
      await screen.pressByTestIdAsync(`${testId}.live`);
      eventName = 'closed-checkout';
      await act(async () => receiveBatch());
      await waitForHomeGovernance(() => {
        expect(screen.findByTestId(`${testId}.events.row.closed-checkout`)).not.toBeNull();
        expect(liveReads()).toBe(2);
      });
    } finally {
      historyResponse.resolve(historyResult);
      try { await screen.unmount(); }
      finally { await scopeNetwork.dispose(); }
      router.resetParams();
    }
  });

  it.each(['hosted_analytics_not_configured', 'hosted_analytics_not_included'])(
    'shows the typed Hosted Analytics read refusal %s in the Product panel',
    async (code) => {
      const detail = detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: true });
      const hostedDetail = { ...detail, environment: { ...detail.environment, telemetryMachineId: null, telemetryPlacement: 'hosted' as const } };
      const { HappyError } = await import('@/utils/errors/errors');
      const screen = await renderScreen(
        <AppPresentationPlatformProvider>
          <ModalProvider>
            <TelemetryCaptureFixtureProvider invoke={collector(answers).invoke}>
              <TelemetryCaptureTransportContext.Provider value={{
                observeHostedChanges,
                queryHostedAnalytics: async () => { throw new HappyError(code, false, { code }); },
                readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
              }}>
                <DeploymentTelemetryPanel detail={hostedDetail} lifetime={lifetime} environmentName="Production" active onChanged={() => {}} />
              </TelemetryCaptureTransportContext.Provider>
            </TelemetryCaptureFixtureProvider>
          </ModalProvider>
        </AppPresentationPlatformProvider>,
      );
      try {
        await settle();
        expect(screen.findByTestId('project-deployments.telemetry.hosted-analytics')).not.toBeNull();
        expect(screen.findAll(node => node.props.diagnosticCode === code).length).toBeGreaterThan(0);
      } finally {
        await screen.unmount();
      }
    },
  );

  it.each([
    { state: 'receiving', capabilities: { manage: true, editData: false }, erase: true },
    { state: 'receiving', capabilities: { manage: false, editData: true }, erase: false },
    { state: 'after the plan lapsed', capabilities: { manage: true, editData: false }, erase: true },
    { state: 'after the plan lapsed', capabilities: { manage: false, editData: true }, erase: false },
  ])('offers export, and erasure only to a manager, $state ($capabilities)', async ({ state, capabilities, erase }) => {
    const detail = detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: true });
    const hostedDetail = { ...detail, environment: { ...detail.environment, telemetryMachineId: null, telemetryPlacement: 'hosted' as const,
      capabilities: { ...detail.environment.capabilities, ...capabilities } } };
    const { HappyError } = await import('@/utils/errors/errors');
    const code = 'hosted_analytics_not_included';
    const trend = { totalEvents: 1, uniqueActors: 1, buckets: [{ at: 0, events: 1, uniqueActors: 1 }] };
    const breakdown = { rows: [], hasMore: false };
    const screen = await renderScreen(
      <AppPresentationPlatformProvider>
        <ModalProvider>
          <TelemetryCaptureFixtureProvider invoke={collector(answers).invoke}>
            <TelemetryCaptureTransportContext.Provider value={{
              observeHostedChanges,
              queryHostedAnalytics: async ({ operation }) => {
                if (state !== 'receiving' || operation !== 'overview') throw new HappyError(code, false, { code });
                return { trend, previous: trend, pageviews: trend, breakdowns: { device: breakdown, service: breakdown,
                  path: breakdown, referrer: breakdown, event: breakdown, browser: breakdown } };
              },
              readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
            }}>
              <DeploymentTelemetryPanel detail={hostedDetail} lifetime={lifetime} environmentName="Production" active onChanged={() => {}} />
            </TelemetryCaptureTransportContext.Provider>
          </TelemetryCaptureFixtureProvider>
        </ModalProvider>
      </AppPresentationPlatformProvider>,
    );
    const root = 'project-deployments.telemetry.product';
    try {
      await settle();
      expect(screen.findByTestId(state === 'receiving' ? `${root}.trend` : `${root}.unavailable`)).not.toBeNull();
      await screen.pressByTestIdAsync(`${root}.more`);
      await vi.waitFor(() => expect(screen.findByTestId(`${root}.more.export`)).not.toBeNull());
      expect(Boolean(screen.findByTestId(`${root}.more.deleteActor`))).toBe(erase);
    } finally {
      await screen.unmount();
    }
  });

  it('forwards only active funnel steps on an opened E2EE Hosted Analytics Environment without leaking funnel names or other definitions', async () => {
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    const serverUrl = 'https://hosted-e2ee-funnel.test';
    const accountId = lifetime.scope.accountId;
    const serverId = await homes.addHome({ name: 'Hosted E2EE', serverUrl, accountId, currentAccount: true });
    const scope = { serverId, accountId };
    publishAppliedActiveServerSnapshot({ serverId, serverUrl, generation: 1 });
    storage.getState().activateProfileScope(scope);

    const telemetryFunnel = {
      revision: 3,
      steps: [
        { event: '$pageview', propertyFilter: { key: 'path', value: '/pricing' } },
        { event: 'signup' },
      ],
      funnels: [
        {
          id: 'onboarding',
          name: 'Confidential Onboarding Funnel',
          steps: [
            { event: '$pageview', propertyFilter: { key: 'path', value: '/pricing' } },
            { event: 'signup' },
          ],
        },
        {
          id: 'upgrade',
          name: 'Confidential Enterprise Upgrade',
          steps: [
            { event: 'trial_started' },
            { event: 'enterprise_paid' },
          ],
        },
      ],
    };
    const detail = detailWith({ metrics: false, appLlmCost: false, exceptions: false, events: true });
    const hostedDetail = {
      ...detail,
      environment: { ...detail.environment, serverId, telemetryMachineId: null, telemetryPlacement: 'hosted' as const },
      content: { ...detail.content, eventsPublicKey: 'pub_hosted_e2ee', telemetryFunnel },
    };

    const rawFunnelPayloads: unknown[] = [];
    homes.answer(serverId, `POST ${HOSTED_ANALYTICS_QUERY_PATH_V1}`, { select: rawInput => {
      const request = HostedAnalyticsQueryInputV1Schema.parse(rawInput);
      if (request.operation === 'funnel') {
        rawFunnelPayloads.push(rawInput);
        return {
          body: {
            ok: true,
            result: {
              definition: null,
              steps: [
                { index: 0, event: '$pageview', actors: 42, conversionFromStart: 1, dropoffFromPrevious: 0, medianSecondsFromPrevious: null },
                { index: 1, event: 'signup', actors: 14, conversionFromStart: 14 / 42, dropoffFromPrevious: 28 / 42, medianSecondsFromPrevious: 90 },
              ],
            },
          },
        };
      }
      const trend = { totalEvents: 42, uniqueActors: 42, buckets: [{ at: now - 60_000, events: 42, uniqueActors: 42 }] };
      const breakdown = { rows: [{ key: '/pricing', events: 42, uniqueActors: 42 }], hasMore: false };
      const fallback: Partial<Record<HostedAnalyticsQueryOperationV1, unknown>> = {
        trend,
        breakdown,
        overview: { trend, previous: trend, pageviews: trend, breakdowns: {
          device: breakdown, service: breakdown, path: breakdown, referrer: breakdown, event: breakdown, browser: breakdown,
        } },
        retention: { cohorts: [], stickiness: { dau: 0, wau: 0, mau: 0, dauOverWau: null, dauOverMau: null, wauOverMau: null } },
        names: { events: [], hasMore: false },
        properties: { propertyKeys: [], hasMore: false },
        live: { since: 0, until: 0, buckets: [], activePages: [], recentEvents: [] },
      };
      return { body: { ok: true, result: fallback[request.operation] } };
    } });

    const { createHostedAnalyticsReads } = await import('./telemetryCaptureReads');
    const screen = await renderScreen(
      <AppPresentationPlatformProvider>
        <ModalProvider>
          <TelemetryCaptureFixtureProvider invoke={collector(answers).invoke}>
            <TelemetryCaptureTransportContext.Provider value={{
              observeHostedChanges,
              readReceipts: async () => ({ ok: true, items: [], nextCursor: null }),
            }}>
              <DeploymentTelemetryPanel
                detail={hostedDetail}
                lifetime={{ ...lifetime, scope }}
                environmentName="Production"
                active
                eventsEndpoint={{ origin: 'https://api.happier.dev', publicKey: 'pub_hosted_e2ee', serverTokenVariable: 'HAPPIER_TELEMETRY_TOKEN', hosted: true }}
                onChanged={() => {}}
              />
            </TelemetryCaptureTransportContext.Provider>
          </TelemetryCaptureFixtureProvider>
        </ModalProvider>
      </AppPresentationPlatformProvider>,
    );
    try {
      await waitForHomeGovernance(() => {
        expect(rawFunnelPayloads.length).toBeGreaterThan(0);
        expect(screen.findByTestId('project-deployments.telemetry.product.trend')).not.toBeNull();
      });
      const serialized = JSON.stringify(rawFunnelPayloads[0]);
      expect(serialized).not.toContain('Confidential Onboarding Funnel');
      expect(serialized).not.toContain('Confidential Enterprise Upgrade');
      expect(serialized).not.toContain('enterprise_paid');
      expect(rawFunnelPayloads[0]).toMatchObject({
        operation: 'funnel',
        input: {
          serverId,
          environmentId: hostedDetail.environment.id,
          steps: telemetryFunnel.funnels[0].steps,
        },
      });
      expect((rawFunnelPayloads[0] as { input: Record<string, unknown> }).input).not.toHaveProperty('funnelId');
    } finally {
      await screen.unmount();
    }

    const writeFunnel = vi.fn(async () => {});
    const editableReads = createHostedAnalyticsReads(
      { scope, serverIdentityId: serverId, environmentId: 'env-e2ee', telemetryFunnel },
      { writeFunnel },
    );
    await expect(editableReads.analytics('funnelSet', {
      expectedRevision: 3, funnelId: 'onboarding', name: 'Updated onboarding',
    })).resolves.toEqual({ ok: true });
    expect(writeFunnel).toHaveBeenCalledWith({
      expectedRevision: 3, steps: telemetryFunnel.steps,
      funnels: [{ ...telemetryFunnel.funnels[0], name: 'Updated onboarding' }, telemetryFunnel.funnels[1]],
    }, undefined);

    // Direct reads contract: named funnel selection, funnel_not_found, and zero-request empty funnel.
    const queryHostedAnalytics = vi.fn(async (req: { operation: string; input: unknown }) => ({
      definition: null,
      steps: [
        { index: 0, event: 'trial_started', actors: 10, conversionFromStart: 1, dropoffFromPrevious: 0, medianSecondsFromPrevious: null },
        { index: 1, event: 'enterprise_paid', actors: 3, conversionFromStart: 0.3, dropoffFromPrevious: 0.7, medianSecondsFromPrevious: 120 },
      ],
    }));
    const reads = createHostedAnalyticsReads(
      { scope, serverIdentityId: serverId, environmentId: 'env-e2ee', telemetryFunnel },
      { queryHostedAnalytics },
    );
    const upgradeResult = await reads.analytics('funnelRead', { since: 1000, until: 2000, funnelId: 'upgrade' });
    expect(queryHostedAnalytics).toHaveBeenCalledTimes(1);
    const sent = queryHostedAnalytics.mock.calls[0]?.[0];
    expect(sent).toMatchObject({
      operation: 'funnel',
      input: {
        serverId,
        environmentId: 'env-e2ee',
        since: 1000,
        until: 2000,
        steps: telemetryFunnel.funnels[1].steps,
      },
    });
    expect(sent?.input).not.toHaveProperty('funnelId');
    expect(JSON.stringify(sent)).not.toContain('Confidential Enterprise Upgrade');
    expect(JSON.stringify(sent)).not.toContain('Confidential Onboarding Funnel');
    expect(upgradeResult).toMatchObject({
      definition: telemetryFunnel,
      activeFunnelId: 'upgrade',
      funnels: telemetryFunnel.funnels,
      steps: [
        expect.objectContaining({ event: 'trial_started', actors: 10 }),
        expect.objectContaining({ event: 'enterprise_paid', actors: 3 }),
      ],
    });

    await expect(
      reads.analytics('funnelRead', { since: 1000, until: 2000, funnelId: 'missing' }),
    ).rejects.toMatchObject({ code: 'funnel_not_found' });
    expect(queryHostedAnalytics).toHaveBeenCalledTimes(1);

    const emptyQuery = vi.fn();
    const emptyReads = createHostedAnalyticsReads(
      { scope, serverIdentityId: serverId, environmentId: 'env-e2ee', telemetryFunnel: null },
      { queryHostedAnalytics: emptyQuery },
    );
    expect(await emptyReads.analytics('funnelRead', { since: 1000, until: 2000 })).toEqual({
      definition: null,
      funnels: [],
      steps: [],
    });
    expect(emptyQuery).not.toHaveBeenCalled();
  });
});
