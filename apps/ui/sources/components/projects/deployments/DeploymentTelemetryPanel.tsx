import * as React from 'react';
import { observeHostedAnalyticsChanges } from '@/sync/api/deployments/observeHostedAnalyticsChanges';
import { router } from 'expo-router';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DeploymentSecretRecipientV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { DatabaseCaptureFindingDetailV1 } from '@happier-dev/plugin-sdk/database';
import type {
  DatabaseCaptureEndpointV1,
  DatabaseCaptureSummaryV1,
} from '@happier-dev/database-protocol';
import { buildProductionCaptureFindingDismissalInputV1, buildProductionCaptureFindingWorkflowSeedV1, TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } from '@happier-dev/database-protocol';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { VERCEL_DEPLOYMENT_PLUGIN_ID_V1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import {
  CaptureEndpoints,
  CaptureLogs,
  CaptureQueries,
  CaptureTraces,
  CapturedRequestLogs,
  CapturedRequestWaterfall,
  captureSummaryFailed,
  countCapturedQueryExecutions,
  resolveCapturedLogRequest,
  requestLabelOf,
  type CaptureEndpointAction,
  type CaptureListDetail,
} from '@happier-dev/plugins-telemetry/capture-views';
import { CaptureQueryDetail, formatHappierDuration, mergeCaptureHistory } from '@happier-dev/plugin-ui/components';
import { isPluginUiAccessDeniedCode } from '@happier-dev/plugin-ui/actionSettlement';
import { HappierColumnEdgeContext } from '@happier-dev/plugin-ui/presentation';
import type { PluginUiResourceError, PluginUiResourceProjection } from '@happier-dev/plugin-ui/hostApi';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { useMachineServiceResource } from '@/components/machines/resources/useMachineServiceResource';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { Item } from '@/components/ui/lists/Item';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { prepareWorkflowSentenceEditorEntry } from '@/components/workflows/authoring/workflowSentenceAuthoring';
import { subjectStarterEventSeed } from '@/components/workflows/triggers/subjectTriggerStarters';
import { AddCheckSetup } from './AddCheckSetup';
import { DeploymentTelemetryToolbar } from './DeploymentTelemetryToolbar';
import { DeploymentTelemetryComparison } from './DeploymentTelemetryComparison';
import { useDeploymentTelemetryBrief, type TelemetryBriefCheckout } from './useDeploymentTelemetryBrief';
import { TelemetryAppLlmCalls } from './TelemetryAppLlmCalls';
import { useTelemetryCaptureLogFilters } from './useTelemetryCaptureLogFilters';
import { ProductAnalyticsTab } from './productAnalytics/ProductAnalyticsTab';
import { readProductEventsEndpoint, type ProductEventsEndpoint } from './productAnalytics/ProductEventsSnippet';
import { TelemetryExceptionSummary } from './TelemetryExceptionSummary';
import { TelemetryMetrics } from './TelemetryMetrics';
import { formatTelemetryCapabilityStatus } from './telemetryCapabilityStatus';
import { TelemetryCapabilityReadiness } from './TelemetryCapabilityReadiness';
import { Typography } from '@/constants/Typography';
import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { useMachineMissing } from '@/sync/store/machineListing';
import { t, usePreferredLanguage } from '@/text';
import { getAppFormattingLocale, formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { readDeploymentActionError } from './deploymentActionOutcome';
import { readDeploymentReadRefusalRecovery } from './deploymentPresentation';
import { alertActionFailure, formatActionFailureDetails, showActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { HappyError } from '@/utils/errors/errors';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createDeploymentActions } from './deploymentActions';
import { deploymentEnvironmentRoute } from './deploymentNavigation';
import { showDeploymentTelemetrySheet } from './DeploymentTelemetrySheet';
import { DeploymentSecretRecipientsNotice } from './DeploymentSecretRecipientsNotice';
import {
  TelemetryCaptureTransportContext,
  createHostedAnalyticsReads,
  createTelemetryCaptureReads,
  useTelemetryCaptureEndpointSelection,
  createTelemetryCaptureTransport,
  readTelemetryCaptureListSnapshot,
  readTelemetryCaptureStatusSnapshot,
  type TelemetryCaptureListPage,
  type TelemetryCaptureListSnapshot,
  telemetryCaptureFailure,
  type TelemetryCaptureList,
  type TelemetryCaptureReads,
  type TelemetryAppLlmCallSelection,
  type TelemetryCaptureListFilters,
} from './telemetryCaptureReads';

const ALL_LLM_CALLS: TelemetryAppLlmCallSelection = {};
const DEPLOY_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ dateStyle: 'medium', timeStyle: 'short' });
const RECEIVING_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ hour: 'numeric', minute: '2-digit' });
const REQUEST_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ hour: 'numeric', minute: '2-digit', second: '2-digit' });

/**
 * An Environment's Telemetry tab (P7 J1, P6 F14d). Not set up, it says what telemetry is for and opens the one setup
 * sheet. Set up, it shows what the collector kept for the chosen window: Endpoints, Traces (a row opens its request),
 * Logs and Queries, the selected view follows its collector while open. Settings is in its "…".
 */
export const DeploymentTelemetryPanel = React.memo(function DeploymentTelemetryPanel(
  props: Readonly<{
    detail: DeploymentEnvironmentDetailV1;
    lifetime: ServerAccountScopeLifetime | null;
    environmentName: string;
    active?: boolean;
    initialTelemetryTab?: TelemetryTab;
    openTelemetrySetup?: boolean;
    /** The Machine whose outage the enclosing Environment banner already names. */
    announcedOfflineMachineId?: string;
    /** Whether the serving native deployment delivered this collector's bindings, when observed. */
    telemetryApplied?: boolean;
    /** The Environment's serving release, when its runtime link is available. */
    servingDeploymentId?: string | null;
    /** Hosted deployment also demands collector status while its serving release is pending. */
    hostedDeploymentPluginId?: string;
    lastDeployAtMs?: number;
    appAuthoredSampling?: boolean;
    appCollectorServices?: readonly string[];
    servicesWithoutOtlp?: readonly string[];
    eventsEndpoint?: ProductEventsEndpoint;
    /** Re-read the Environment after a save, so the next save carries its new revision. */
    onChanged: () => void;
    onApproval?: (artifactId: string) => void;
  }>,
) {
  const { detail, lifetime } = props;
  const environment = detail.environment;
  const [bindingReceipt, setBindingReceipt] = React.useState<Readonly<{
    lifetime: ServerAccountScopeLifetime; environmentId: string; secretRecipients: readonly DeploymentSecretRecipientV1[];
  }> | null>(null);
  const collectorId = environment.telemetryMachineId ?? null;
  const canManage = environment.capabilities.manageBindings;
  const appCollectorLabel = props.appCollectorServices?.length
    ? t('deploymentTelemetry.recording.appCollector', { name: props.appCollectorServices.join(', ') })
    : undefined;
  const eventsEndpoint = React.useMemo(() => props.eventsEndpoint ?? readProductEventsEndpoint(detail.content),
    [detail.content, props.eventsEndpoint]);
  const open = React.useCallback((readCaptureStatus?: TelemetryCaptureReads['status']) => {
    if (!lifetime) return;
    showDeploymentTelemetrySheet({
      detail,
      lifetime,
      environmentName: props.environmentName,
      appAuthoredSampling: props.appAuthoredSampling,
      readCaptureStatus,
      eventsEndpoint,
      setTelemetry: (input, expectedRevision) => createDeploymentActions(lifetime, environment.projectSourceId).setTelemetry(
        expectedRevision === undefined ? environment : { ...environment, revision: expectedRevision },
        input,
      ),
      onRevisionChanged: props.onChanged,
      setBindings: input => createDeploymentActions(lifetime, environment.projectSourceId).setBindings(input),
      onSaved: result => {
        setBindingReceipt('secretRecipients' in result && result.secretRecipients
          ? { lifetime, environmentId: environment.id, secretRecipients: result.secretRecipients }
          : null);
        props.onChanged();
      },
      onApproval: props.onApproval,
    });
  }, [detail, environment, eventsEndpoint, lifetime, props.appAuthoredSampling, props.environmentName, props.onChanged, props.onApproval]);
  const openSetupOnRoute = useEventCallback(() => open());
  const setupRequested = props.openTelemetrySetup === true && props.active !== false && canManage && lifetime !== null;
  React.useEffect(() => {
    if (setupRequested) openSetupOnRoute();
  }, [setupRequested, openSetupOnRoute]);
  const notice = bindingReceipt && bindingReceipt.lifetime === lifetime && bindingReceipt.environmentId === environment.id
    ? <DeploymentSecretRecipientsNotice recipients={bindingReceipt.secretRecipients}
        serverId={bindingReceipt.lifetime.scope.serverId} testID="project-deployments.telemetry.secrets-sent" /> : null;
  if (!collectorId) {
    if (environment.telemetryPlacement === 'hosted' && lifetime) {
      return (<>
        {notice}
        <HostedProductAnalyticsPanel
          key={JSON.stringify([lifetime.scope, environment.serverId, environment.id])}
          detail={detail}
          lifetime={lifetime}
          onChanged={props.onChanged}
          onOpenSettings={canManage ? open : null}
          active={props.active ?? true}
          environmentName={props.environmentName}
          servingDeploymentId={props.servingDeploymentId}
          eventsEndpoint={eventsEndpoint}
        />
      </>);
    }
    return (<>
      {notice}
      <EmptyState
        testID="project-deployments.telemetry.off"
        layout="page"
        scene="nothingListening"
        title={t('deploymentTelemetry.empty.title', {
          name: props.environmentName,
        })}
        subtitle={appCollectorLabel ?? t('deploymentTelemetry.empty.body')}
        {...(canManage && lifetime
          ? {
              primaryAction: {
                label: t('deploymentTelemetry.empty.action'),
                onPress: () => open(),
                testID: 'project-deployments.telemetry.setup',
              },
            }
          : {
              actionUnavailableReason: t('deploymentTelemetry.sheet.noAccess'),
            })}
      />
    </>);
  }
  return (<>
    {notice}
    <DeploymentTelemetryTabs
      environment={environment}
      detail={detail}
      lifetime={lifetime}
      collectorId={collectorId}
      announcedOfflineMachineId={props.announcedOfflineMachineId}
      active={props.active ?? true}
      initialTelemetryTab={props.initialTelemetryTab}
      telemetryApplied={props.telemetryApplied}
      servingDeploymentId={props.servingDeploymentId}
      hostedDeploymentPluginId={props.hostedDeploymentPluginId}
      lastDeployAtMs={props.lastDeployAtMs}
      appCollectorLabel={appCollectorLabel}
      servicesWithoutOtlp={props.servicesWithoutOtlp}
      environmentName={props.environmentName}
      eventsEndpoint={eventsEndpoint}
      onOpenSettings={canManage && lifetime ? open : null}
    />
  </>);
});

type WindowId = 'hour' | 'day' | 'week' | 'month';
export type TelemetryWindowId = WindowId;
export const WINDOW_MS: Readonly<Record<WindowId, number>> = { hour: 3_600_000, day: 86_400_000, week: 604_800_000, month: 30 * 86_400_000 };

export function telemetryWindowTabs(includeMonth: boolean): readonly { id: WindowId; label: string }[] {
  const tabs: { id: WindowId; label: string }[] = [
    { id: 'hour', label: t('deploymentTelemetry.window.hour') },
    { id: 'day', label: t('deploymentTelemetry.window.day') },
    { id: 'week', label: t('deploymentTelemetry.window.week') },
  ];
  if (includeMonth) tabs.push({ id: 'month', label: t('usage.last30Days') });
  return tabs;
}

function HostedProductAnalyticsPanel(
  props: Readonly<{
    detail: DeploymentEnvironmentDetailV1;
    lifetime: ServerAccountScopeLifetime;
    active: boolean;
    environmentName: string;
    servingDeploymentId?: string | null;
    eventsEndpoint: ProductEventsEndpoint;
    onChanged: () => void;
    onOpenSettings: (() => void) | null;
  }>,
) {
  const { detail, lifetime, active } = props;
  const environment = detail.environment;
  const transportOverride = React.useContext(TelemetryCaptureTransportContext);
  const { serverId, id: environmentId } = environment;
  const observeChanges = transportOverride.observeHostedChanges ?? observeHostedAnalyticsChanges;
  const [subscription, setSubscription] = React.useState<{
    lifetime: ServerAccountScopeLifetime;
    environmentId: string;
    revision?: number;
    failure?: { code: string; retry: () => void };
  }>();
  const currentSubscription = subscription?.lifetime === lifetime && subscription.environmentId === environmentId
    ? subscription : undefined;
  const refreshRevision = currentSubscription?.revision;
  React.useEffect(() => {
    if (!active) return;
    const update = (patch: (current: NonNullable<typeof subscription>) => NonNullable<typeof subscription>) =>
      setSubscription(current => patch(current?.lifetime === lifetime && current.environmentId === environmentId
        ? current : { lifetime, environmentId }));
    return observeChanges({ lifetime, serverId, environmentId },
      () => update(current => ({ ...current, revision: (current.revision ?? 0) + 1 })),
      (code, retry) => update(current => ({ ...current, failure: code === null ? undefined : { code, retry } })));
  }, [active, lifetime, serverId, environmentId, observeChanges]);
  const [windowId, setWindowId] = React.useState<WindowId>('day');
  const language = usePreferredLanguage();
  const windowTabs = React.useMemo(() => telemetryWindowTabs(true), [language]);
  const reads = React.useMemo(
    () => createHostedAnalyticsReads(
      {
        scope: lifetime.scope,
        serverIdentityId: serverId,
        environmentId,
        telemetryFunnel: detail.content?.telemetryFunnel ?? null,
      },
      {
        queryHostedAnalytics: transportOverride.queryHostedAnalytics,
        readReceipts: transportOverride.readReceipts,
        writeFunnel: async (telemetryFunnel, signal) => {
          const result = await createDeploymentActions(lifetime, environment.projectSourceId)
            .updateEnvironment(environment, { telemetryFunnel }, { signal });
          if (!result.ok) throw new HappyError(result.error, false, { code: result.error,
            details: 'details' in result ? result.details : result,
            ...('failureCause' in result ? { failureCause: result.failureCause } : {}) });
          props.onChanged();
        },
      },
    ),
    [detail.content?.telemetryFunnel, environment, environmentId, lifetime, props.onChanged, serverId,
      transportOverride.queryHostedAnalytics, transportOverride.readReceipts],
  );
  return (
    <PageContentColumn testID="project-deployments.telemetry.hosted-analytics">
      <View style={styles.panel}>
        <View style={styles.lines}>
          <View style={styles.barControls}>
            <SegmentedTabBar<WindowId>
              compact
              segmentSizing="content"
              testIDPrefix="project-deployments.telemetry.hosted.window"
              accessibilityLabel={t('deploymentTelemetry.window.label')}
              activeTabId={windowId}
              tabs={windowTabs}
              onSelectTab={setWindowId}
            />
            {props.onOpenSettings ? <TelemetryMenu onOpenSettings={props.onOpenSettings} onClear={null} /> : null}
          </View>
        </View>
        <CoreCollectionScope translationNamespace="plugins.telemetry">
          <ProductAnalyticsTab
            reads={reads}
            active={active}
            environmentName={props.environmentName}
            collectorName="Hosted Analytics"
            window={{ label: windowTabs.find(entry => entry.id === windowId)?.label ?? '', ms: WINDOW_MS[windowId] }}
            refreshKey={refreshRevision === undefined ? undefined : null}
            refreshRevision={refreshRevision}
            watchFailure={currentSubscription?.failure}
            lifetime={lifetime}
            projectSourceId={environment.projectSourceId}
            environmentId={environment.id}
            servingDeploymentId={props.servingDeploymentId}
            collectorReadiness={null}
            endpoint={props.eventsEndpoint}
            canEditFunnel={environment.capabilities.manage}
            onReloadEnvironment={props.onChanged}
          />
        </CoreCollectionScope>
      </View>
    </PageContentColumn>
  );
}
/** The capture lists, then a view per enabled capability (P7 J4 LLM calls, J5 Metrics; lab p7Cost-env, p7Flows-metrics). */
export type TelemetryTab = TelemetryCaptureList | 'llmCalls' | 'metrics' | 'product';
const CAPTURE_TAB_IDS: readonly TelemetryCaptureList[] = ['endpoints', 'traces', 'logs', 'queries'];
const isCaptureTab = (tab: TelemetryTab): tab is TelemetryCaptureList => (CAPTURE_TAB_IDS as readonly string[]).includes(tab);
const TAB_LABELS: Readonly<Record<TelemetryTab, () => string>> = {
  endpoints: () => t('deploymentTelemetry.tabs.endpoints'),
  traces: () => t('deploymentTelemetry.tabs.traces'),
  logs: () => t('deploymentTelemetry.tabs.logs'),
  queries: () => t('deploymentTelemetry.tabs.queries'),
  llmCalls: () => t('deploymentTelemetry.tabs.llmCalls'),
  metrics: () => t('deploymentTelemetry.tabs.metrics'),
  product: () => t('deploymentTelemetry.product.tab'),
};

/** Only presence decides the offline words; an unanswered presence (null) is never offline. */
const sameCollectorPresence = (left: MachinePresenceSummary, right: MachinePresenceSummary) =>
  left.presenceOnline === right.presenceOnline;

type KeyFlowRoute = Pick<DatabaseCaptureEndpointV1, 'serviceName' | 'method' | 'route'>;

const captureProjection = (list: TelemetryCaptureList): PluginUiResourceProjection<TelemetryCaptureListSnapshot> => ({
  decode: content => readTelemetryCaptureListSnapshot(list, content.bytes),
});
const CAPTURE_PROJECTIONS = {
  endpoints: captureProjection('endpoints'),
  traces: captureProjection('traces'),
  logs: captureProjection('logs'),
  queries: captureProjection('queries'),
} satisfies Record<TelemetryCaptureList, PluginUiResourceProjection<TelemetryCaptureListSnapshot>>;
const CAPTURE_STATUS_PROJECTION = {
  decode: ({ bytes }: Readonly<{ bytes: Uint8Array }>) => readTelemetryCaptureStatusSnapshot(bytes),
};

function captureResourceFailure(error: PluginUiResourceError | undefined) {
  return error ? telemetryCaptureFailure({ ...error, ok: false,
    errorCode: error.code ?? 'telemetry_unavailable', error: error.message }) : null;
}

export function useTelemetryCaptureStatus(
  lifetime: ServerAccountScopeLifetime | null,
  reads: TelemetryCaptureReads | null,
  active: boolean,
  options?: Readonly<{ follow?: boolean; admissionKey?: string; refreshOnReveal?: boolean }>,
) {
  const { createResourceClient } = React.useContext(TelemetryCaptureTransportContext);
  const reference = React.useMemo(() => reads?.statusReference() ?? null, [reads]);
  const resource = useMachineServiceResource({
    accountLifetime: lifetime,
    reference,
    targetMachineId: reads?.targetMachineId,
    active,
    follow: options?.follow ?? false,
    retainSettledFinite: !options?.follow && !options?.refreshOnReveal,
    admissionKey: options?.admissionKey,
    projection: CAPTURE_STATUS_PROJECTION,
    createClient: createResourceClient,
  });
  return { resource, failure: captureResourceFailure(resource?.error) };
}

const endpointKey = (item: DatabaseCaptureEndpointV1) => JSON.stringify([item.serviceName, item.method, item.route]);
const summaryKey = (item: DatabaseCaptureSummaryV1) => item.id;

function capturePageWithHistory(newest: TelemetryCaptureListPage, anchor: TelemetryCaptureListPage, older: TelemetryCaptureListPage): TelemetryCaptureListPage | null {
  if (newest.list !== anchor.list || newest.list !== older.list) return null;
  if (newest.list === 'endpoints' && anchor.list === 'endpoints' && older.list === 'endpoints') {
    const items = mergeCaptureHistory(newest.items, anchor.items, older.items, endpointKey);
    return items ? { ...older, items } : null;
  }
  if (newest.list !== 'endpoints' && anchor.list !== 'endpoints' && older.list !== 'endpoints') {
    const items = mergeCaptureHistory(newest.items, anchor.items, older.items, summaryKey);
    return items ? { ...older, items } : null;
  }
  return null;
}

/** Follow the live head, retaining contiguous older pages in their original cursor window. */
export function useTelemetryCaptureList(
  lifetime: ServerAccountScopeLifetime | null,
  reads: TelemetryCaptureReads | null,
  active: boolean,
  list: TelemetryCaptureList,
  windowMs: number,
  filters?: TelemetryCaptureListFilters,
) {
  const { createResourceClient } = React.useContext(TelemetryCaptureTransportContext);
  const reference = React.useMemo(() => reads?.listReference(list, windowMs, filters) ?? null, [reads, list, windowMs, filters]);
  const resource = useMachineServiceResource({
    accountLifetime: lifetime,
    reference,
    targetMachineId: reads?.targetMachineId,
    active,
    follow: true,
    retainPresentationDuringRefresh: true,
    projection: CAPTURE_PROJECTIONS[list],
    createClient: createResourceClient,
  });
  const snapshot = resource?.value;
  const [older, setOlder] = React.useState<Readonly<{
    reference: typeof reference;
    snapshot: TelemetryCaptureListSnapshot;
    page: TelemetryCaptureListPage;
    failure: ReturnType<typeof telemetryCaptureFailure> | null;
    pending: boolean;
  }> | null>(null);
  const pendingPage = React.useRef<AbortController | null>(null);
  const discardOlder = React.useCallback(() => {
    pendingPage.current?.abort();
    pendingPage.current = null;
    setOlder(null);
  }, []);
  const merged = React.useMemo(() => older?.reference === reference && snapshot
    ? capturePageWithHistory(snapshot.page, older.snapshot.page, older.page) : null, [older, reference, snapshot]);
  const detached = older !== null && merged === null;
  if (detached) setOlder(null);
  React.useEffect(() => {
    const pending = pendingPage.current;
    return () => {
      pending?.abort();
      if (pendingPage.current === pending) pendingPage.current = null;
    };
  }, [active, reference, older?.snapshot, older?.pending]);
  const current = merged ? older : null;
  const data = merged ?? snapshot?.page ?? null;
  const reading = resource ? resource.pending !== 'idle' : active;
  const readPending = resource?.readPending;
  const more = React.useCallback(() => {
    if (!active || !reads || !snapshot || !data?.nextCursor || readPending?.() !== 'idle' || pendingPage.current) return;
    const controller = new AbortController();
    pendingPage.current = controller;
    const anchor = current?.snapshot ?? snapshot;
    const { since, until } = anchor.window;
    setOlder({ reference, snapshot: anchor, page: data, failure: null, pending: true });
    const next: Promise<TelemetryCaptureListPage> = data.list === 'endpoints'
      ? reads.endpoints(since, until, data.nextCursor, controller.signal).then(page => ({
        list: 'endpoints', items: [...data.items, ...page.items], nextCursor: page.nextCursor,
      }))
      : reads.summaries(data.list, since, until, data.nextCursor, controller.signal, filters).then(page => ({
        list: data.list, items: [...data.items, ...page.items], nextCursor: page.nextCursor,
      }));
    next.then(
      page => {
        if (!controller.signal.aborted) {
          pendingPage.current = null;
          setOlder({ reference, snapshot: anchor, page, failure: null, pending: false });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          pendingPage.current = null;
          setOlder({ reference, snapshot: anchor, page: data, failure: telemetryCaptureFailure(error), pending: false });
        }
      },
    );
  }, [active, reads, snapshot, data, readPending, reference, current, filters]);
  const resourceFailure = captureResourceFailure(resource?.error);
  return {
    state: {
      data,
      window: snapshot?.window,
      coverage: snapshot?.coverage,
      readAt: snapshot?.window.until ?? null,
      // A push refresh keeps the last admitted page, including an empty page.
      reading: data === null && reading,
      failure: resourceFailure ?? current?.failure ?? null,
      resourceFailure,
      loadingMore: active && current?.pending === true && pendingPage.current !== null,
    },
    more,
    discardOlder,
    refresh: current?.failure ? more : resource?.refresh,
  };
}

export const DeploymentTelemetryTabs = React.memo(function DeploymentTelemetryTabs(props: Readonly<{
  environment: Pick<DeploymentEnvironmentDetailV1['environment'], 'id' | 'serverId' | 'projectSourceId'>;
  detail?: DeploymentEnvironmentDetailV1;
  lifetime: ServerAccountScopeLifetime | null;
  collectorId: string;
  announcedOfflineMachineId?: string;
  active: boolean;
  initialTelemetryTab?: TelemetryTab;
  telemetryApplied?: boolean;
  servingDeploymentId?: string | null;
  hostedDeploymentPluginId?: string;
  lastDeployAtMs?: number;
  appCollectorLabel?: string;
  servicesWithoutOtlp?: readonly string[];
  environmentName?: string;
  eventsEndpoint?: ProductEventsEndpoint;
  onOpenSettings?: ((readStatus?: TelemetryCaptureReads['status']) => void) | null;
}>) {
  const { detail, lifetime, collectorId, active, telemetryApplied, servingDeploymentId, hostedDeploymentPluginId } = props;
  const hosted = hostedDeploymentPluginId !== undefined;
  const demandCollectorStatus = hosted || telemetryApplied === true;
  const { environment } = props;
  const record = detail?.environment;
  const canManage = record?.capabilities.manage === true;
  const serverId = lifetime?.scope.serverId ?? null;
  usePreferredLanguage();
  const locale = getAppFormattingLocale();
  const collectorLabel = useServerScopedMachineLabel(serverId, collectorId);
  const collectorMissing = useMachineMissing(serverId, canManage ? collectorId : null);
  const machine = collectorLabel ?? t('projects.deployments.aMachine');
  const { presenceOnline: collectorOnline } = useMachinePresenceSummary(serverId, collectorId, lifetime, sameCollectorPresence);
  const fixtures = React.useContext(TelemetryCaptureTransportContext);
  const { createResourceClient } = fixtures;
  const transport = React.useMemo(() => lifetime ? createTelemetryCaptureTransport(
    createFrontDoorUiActionExecutor(undefined, { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId }),
  ) : null, [lifetime]);
  const invoke = fixtures.invoke ?? transport?.invoke;
  const readPrices = fixtures.readPrices ?? transport?.readPrices;
  const readReceipts = fixtures.readReceipts ?? transport?.readReceipts;
  const reads = React.useMemo(() => lifetime && invoke
    ? createTelemetryCaptureReads(invoke, { scope: lifetime.scope, environmentId: environment.id,
      serverIdentityId: environment.serverId, collectorMachineId: collectorId }, readReceipts)
    : null, [invoke, lifetime, environment.id, environment.serverId, collectorId, readReceipts]);
  const capabilities = resolveDeploymentTelemetryCapabilitiesV1(detail?.content?.telemetry);
  const tabIdsKey = [...CAPTURE_TAB_IDS, ...(capabilities.appLlmCost ? ['llmCalls'] : []),
    ...(capabilities.metrics ? ['metrics'] : []), ...(capabilities.events ? ['product'] : [])].join(',');
  const tabIds = React.useMemo<readonly TelemetryTab[]>(
    () => tabIdsKey.split(',') as TelemetryTab[],
    [tabIdsKey],
  );
  const tabItems = React.useMemo(
    () => tabIds.map(id => ({ id, label: TAB_LABELS[id]() })),
    [tabIds, locale],
  );
  const [selection, setSelection] = React.useState<{ entry: TelemetryTab | undefined; tab: TelemetryTab } | null>(null);
  const chosenTab = selection && selection.entry === props.initialTelemetryTab ? selection.tab : props.initialTelemetryTab ?? 'endpoints';
  // A capability turned off in settings takes its view with it; the tab falls back to Endpoints.
  const tab = tabIds.includes(chosenTab) ? chosenTab : 'endpoints';
  const productTab = tab === 'product';
  const windowTabs = React.useMemo(() => telemetryWindowTabs(productTab), [locale, productTab]);
  const { endpoint, filters: endpointFilter, open: openEndpoint, close: closeEndpoint } = useTelemetryCaptureEndpointSelection(reads, tab === 'endpoints');
  const [selectedWindowId, setWindowId] = React.useState<WindowId>('day');
  const windowId = selectedWindowId === 'month' && !productTab ? 'day' : selectedWindowId;
  const [llmFilter, setLlmFilter] = React.useState<Readonly<{
    reads: TelemetryCaptureReads;
    selection: TelemetryAppLlmCallSelection;
  }> | null>(null);
  const onSelectTab = React.useCallback((id: TelemetryTab) => { setSelection({ entry: props.initialTelemetryTab, tab: id }); setOpenTrace(null); closeEndpoint(); }, [props.initialTelemetryTab, closeEndpoint]);
  const onSelectWindow = React.useCallback((id: WindowId) => { setWindowId(id); setOpenTrace(null); }, []);
  const { resource: collectorStatus, failure: statusFailure } = useTelemetryCaptureStatus(
    lifetime, active && (demandCollectorStatus || tab === 'product') ? reads : null, active, {
      follow: true,
      admissionKey: JSON.stringify([record?.revision, hosted ? servingDeploymentId : undefined]),
    },
  );
  const status = collectorStatus?.value;
  const openSettings = useEventCallback(() => {
    const current = collectorStatus?.freshness === 'fresh' && !collectorStatus.error ? status : undefined;
    props.onOpenSettings?.(current ? async () => current : reads?.status);
  });
  const onOpenSettingsMenu = props.onOpenSettings ? openSettings : null;
  const refreshStatus = collectorStatus?.refresh;
  const [openTrace, setOpenTrace] = React.useState<Readonly<{
    reads: TelemetryCaptureReads;
    request: DatabaseCaptureSummaryV1;
  }> | null>(null);
  const openRequest = React.useCallback((request: DatabaseCaptureSummaryV1) => {
    if (reads) setOpenTrace({ reads, request });
  }, [reads]);
  const [addingCheck, setAddingCheck] = React.useState<KeyFlowRoute | null>(null);
  // An LLM call's or a log line's trace replaces its list; Traces opens its requests beside the list (`CaptureTraces` detail).
  const trace = (tab === 'llmCalls' || tab === 'logs') && openTrace?.reads === reads ? openTrace : null;
  const [openTraceId, setOpenTraceId] = React.useState<string | null>(null);
  const [openQueryId, setOpenQueryId] = React.useState<string | null>(null);
  const captureTab = isCaptureTab(tab) ? tab : null;
  const logFilters = useTelemetryCaptureLogFilters(reads);
  const llmTab = tab === 'llmCalls' && !!readPrices;
  const llmSelection = llmFilter && llmFilter.reads === reads ? llmFilter.selection : ALL_LLM_CALLS;
  const llmFilters = React.useMemo(() => ({ appLlmCalls: llmSelection }), [llmSelection]);
  const { state, more, discardOlder, refresh } = useTelemetryCaptureList(lifetime, reads, active && !trace && (captureTab !== null || llmTab),
    endpoint || llmTab ? 'traces' : captureTab ?? 'endpoints', WINDOW_MS[windowId],
    llmTab ? llmFilters : captureTab === 'logs' ? logFilters.selection : endpointFilter);
  const retry = React.useCallback(() => {
    void refreshStatus?.();
    void refresh?.();
  }, [refresh, refreshStatus]);
  const clear = reads && canManage ? async () => {
    try {
      await reads.clear();
    } catch (error) {
      const failure = telemetryCaptureFailure(error);
      if (lifetime?.isCurrent() && failure.code !== 'approval_canceled' && failure.code !== PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE) {
        const outcome = readDeploymentActionError(error);
        const reason = outcome.kind === 'refused' && outcome.code !== 'unknown_error'
          ? presentActionFailureOutcome(outcome.failure ?? { errorCode: outcome.code, error: outcome.code }, 'deployment').reason : null;
        alertActionFailure({ ...failure, reason: reason ?? t('deploymentTelemetry.menu.clearFailed') });
      }
      return;
    }
    if (!lifetime?.isCurrent()) return;
    discardOlder();
    setOpenTrace(current => current?.reads === reads ? null : current);
    setOpenTraceId(null);
    setOpenQueryId(null);
  } : null;
  const offline = collectorOnline === false;
  const readLogBody = React.useCallback((id: string) => active && reads ? reads.logBody(id) : Promise.reject(new Error('telemetry_unavailable')), [active, reads]);

  // An Environment-linked check requires a controller, even when the collector observes it.
  const checkSetup = canManage && lifetime && record?.controllerMachineId
    ? { lifetime, controllerMachineId: record.controllerMachineId } : null;
  const canAddCheck = checkSetup !== null;
  const endpointDemand = active && tab === 'endpoints' ? reads : null;
  const { openBrief } = useDeploymentTelemetryBrief(lifetime, endpointDemand);
  const setupDemand = active && record?.capabilities.manageBindings ? record : null;
  const { openingBrief: openingSetup, openBrief: openSetup } = useDeploymentTelemetryBrief(lifetime, setupDemand);
  const addTelemetry = setupDemand && lifetime ? () => {
    const { serverId } = lifetime.scope;
    void openSetup(() => ({
      kind: 'add_telemetry',
      environment: { serverId, projectSourceId: setupDemand.projectSourceId, environmentId: setupDemand.id },
      sourceScope: { serverId, machineId: collectorId },
    }));
  } : null;
  const canInvestigateEndpoint = endpointDemand !== null && state.window != null;
  const investigateEndpoint = useEventCallback(({ serviceName, method, route }: DatabaseCaptureEndpointV1) => {
    const window = state.window;
    if (!endpointDemand || !window) return;
    void openBrief(signal => endpointDemand.endpointFinding({ serviceName, method, route }, window.since, window.until, signal));
  });
  const endpointActions = React.useMemo<readonly CaptureEndpointAction[]>(() => [
    ...(canAddCheck ? [{ id: 'add-check', label: t('deploymentTelemetry.addCheck'), onSelect: setAddingCheck }] : []),
    ...(canInvestigateEndpoint ? [{
      id: 'send-to-agent', label: t('deploymentTelemetry.request.investigate'), onSelect: investigateEndpoint,
    }] : []),
  ], [canAddCheck, canInvestigateEndpoint, investigateEndpoint, locale]);

  const traceDetail = React.useMemo<CaptureListDetail<DatabaseCaptureSummaryV1>>(() => ({
    openId: openTraceId,
    onOpenChange: setOpenTraceId,
    render: (request) => reads ? (
      <TelemetryRequestDetail key={request.id} reads={reads} lifetime={lifetime} active={active} request={request}
        locale={locale} onAddCheck={canAddCheck ? setAddingCheck : undefined} environment={environment} />
    ) : null,
  }), [openTraceId, reads, lifetime, active, locale, canAddCheck, environment]);
  const queryDetail = React.useMemo<CaptureListDetail<DatabaseCaptureSummaryV1>>(() => ({
    openId: openQueryId,
    onOpenChange: setOpenQueryId,
    render: (query) => reads ? (
      <TelemetryQueryDetail key={query.id} reads={reads} active={active} query={query} />
    ) : null,
  }), [openQueryId, reads, active]);
  const data = captureTab ? state.data : null;
  const failed = captureTab !== null && state.failure !== null && !state.reading;
  const retainedFailure = !trace && (captureTab !== null || llmTab) && state.data !== null && state.failure !== null;
  const readiness = status?.environmentReadiness;
  const keptOn = t('deploymentTelemetry.recording.keptOn', { machine });
  const firstDataLabel = () => {
    const lastDeploy = props.lastDeployAtMs === undefined ? undefined :
      `${t('projects.deployments.services.columnLastDeploy')} ${formatWithCachedDateTimeFormatter(
        props.lastDeployAtMs,
        locale,
        DEPLOY_TIME_FORMAT_OPTIONS,
      )}`;
    // This panel mounts for the saved Requests collector.
    const savedPreference = `${t('deploymentTelemetry.sheet.requests')} ${t('deploymentTelemetry.state.on')}`;
    return [t('deploymentTelemetry.recording.waiting'), lastDeploy, savedPreference].filter(Boolean).join(' · ');
  };
  // On a capability's own view the bar says that capability's delivery; the capture lists say the collector's.
  const capabilitySample = tab === 'llmCalls' ? status?.capabilityLastSampleAt?.appLlmCost
    : tab === 'metrics' ? status?.capabilityLastSampleAt?.metrics : undefined;
  const waitsForDeploy = telemetryApplied === false || readiness === 'redeploy_required';
  // Environment readers can have capture access without a direct computer share.
  const showCollectorMissing = collectorMissing && !trace && (state.resourceFailure !== null || (waitsForDeploy && !state.data?.items.length));
  // A full collector drops what arrives: it needs the person, so it speaks in the attention ink (Clear is in "…").
  const storageFull = !waitsForDeploy && status?.storageFull === true;
  const collectorLabelText = waitsForDeploy
    ? `${keptOn} ${t('deploymentTelemetry.recording.nextDeploy')}`
    : storageFull ? t('deploymentTelemetry.recording.storageFull')
    : hosted && readiness === 'waiting_for_first_data'
      ? `${firstDataLabel()} ${hostedDeploymentPluginId === VERCEL_DEPLOYMENT_PLUGIN_ID_V1
        ? t('deploymentTelemetry.recording.vercelTracingIntegration')
        : t('deploymentTelemetry.recording.nextDeploy')}`
    : capabilitySample !== undefined ? formatTelemetryCapabilityStatus(capabilitySample)
    : !hosted && status?.lastReceivedAt === null ? firstDataLabel()
    : (!hosted || readiness === 'receiving') && typeof status?.lastReceivedAt === 'number' ? t('deploymentTelemetry.recording.receiving', {
      time: formatWithCachedDateTimeFormatter(status.lastReceivedAt, locale, RECEIVING_TIME_FORMAT_OPTIONS),
    }) : keptOn;
  const body = failed && data === null ? (
    <SurfaceStateCard
      testID={offline ? 'project-deployments.telemetry.offline' : 'project-deployments.telemetry.unavailable'}
      kind="unavailable"
      title={offline ? t('deploymentTelemetry.offline.title', { machine }) : t('deploymentTelemetry.unavailable.title')}
      reason={offline ? t('deploymentTelemetry.offline.body')
        : state.failure && isPluginUiAccessDeniedCode(state.failure.failureCause?.errorCode ?? state.failure.code)
          ? t('ui.pluginUi.actionDenied')
          : (state.failure && readDeploymentReadRefusalRecovery(state.failure.code, state.failure.context, undefined, state.failure.failureCause?.errorCode)?.remedy)
            ?? t('deploymentTelemetry.unavailable.reason').replace(/^./u, first => first.toLocaleUpperCase(locale))}
      diagnosticCode={offline ? null : state.failure?.code}
      diagnosticDetail={!offline && state.failure ? formatActionFailureDetails(state.failure) : undefined}
      action={{ label: t('common.retry'), onPress: retry, testID: 'project-deployments.telemetry.retry' }}
    />
  ) : trace ? (
    <TelemetryRequestDetail
      reads={trace.reads}
      lifetime={lifetime}
      active={active}
      request={trace.request}
      locale={locale}
      onBack={() => setOpenTrace(null)}
      backLabel={tab === 'logs' ? t('deploymentTelemetry.tabs.logs') : t('deploymentTelemetry.request.backToCalls')}
      onAddCheck={canAddCheck ? setAddingCheck : undefined}
      environment={environment}
    />
  ) : tab === 'llmCalls' && reads && readPrices ? (
    <TelemetryAppLlmCalls key={JSON.stringify([lifetime?.scope, environment.id, collectorId])}
      reads={reads} readPrices={readPrices} environmentId={environment.id} lifetime={lifetime} active={active} windowMs={WINDOW_MS[windowId]} locale={locale} onOpenCall={openRequest}
      calls={{
        items: state.data?.list === 'traces' ? state.data.items : undefined,
        more: state.data?.nextCursor ? { onPress: more, busy: state.loadingMore } : null,
        failure: state.data === null ? state.failure : null,
        refresh,
      }}
      selection={llmSelection}
      onSelect={selection => setLlmFilter({ reads, selection })} {...(addTelemetry ? { onAddWithAgent: addTelemetry } : {})} />
  ) : tab === 'product' && reads && props.eventsEndpoint && props.environmentName !== undefined ? (
    <ProductAnalyticsTab key={JSON.stringify([lifetime?.scope, environment.id, collectorId])}
      reads={reads} active={active} environmentName={props.environmentName} collectorName={machine}
      window={{ label: windowTabs.find(entry => entry.id === windowId)?.label ?? '', ms: WINDOW_MS[windowId] }}
      refreshKey={collectorStatus?.pending === 'initial' ? undefined : status?.capabilityLastSampleAt?.events ?? null}
      refreshRevision={status?.analyticsRevision}
      offlineSince={offline ? status?.capabilityLastSampleAt?.events ?? null : null}
      lifetime={lifetime} createResourceClient={createResourceClient} servingDeploymentId={servingDeploymentId}
      projectSourceId={environment.projectSourceId} environmentId={environment.id}
      collectorReadiness={waitsForDeploy ? 'redeploy_required' : null}
      endpoint={props.eventsEndpoint} canEditFunnel={canManage} />
  ) : tab === 'metrics' && reads ? (
    <TelemetryMetrics key={JSON.stringify([lifetime?.scope, environment.id, collectorId])}
      reads={reads} lifetime={lifetime} active={active} windowMs={WINDOW_MS[windowId]} locale={locale} />
  ) : data?.list === 'endpoints' ? (
    <CaptureEndpoints items={data.items} loading={state.reading} locale={locale}
      onOpen={endpoint => { openEndpoint(endpoint); setOpenTraceId(null); }}
      actions={endpointActions}
      more={data.nextCursor ? { onPress: more, busy: state.loadingMore } : null} />
  ) : data?.list === 'traces' ? (
    <CaptureTraces items={data.items} loading={state.reading} locale={locale}
      detail={traceDetail}
      more={data.nextCursor ? { onPress: more, busy: state.loadingMore } : null} />
  ) : data?.list === 'logs' ? (
    <CaptureLogs items={data.items} loading={state.reading} locale={locale} readBody={readLogBody} onOpenTrace={openRequest}
      more={data.nextCursor ? { onPress: more, busy: state.loadingMore } : null} />
  ) : data?.list === 'queries' ? (
    <CaptureQueries items={data.items} loading={state.reading} locale={locale}
      detail={queryDetail}
      more={data.nextCursor ? { onPress: more, busy: state.loadingMore } : null} />
  ) : (
    <SurfaceStateCard testID="project-deployments.telemetry.reading" kind="loading" size="line" title={t('common.loading')} />
  );

  // Before the first data, what each choice waits for leads (lab p7Setup-waiting). Once requests arrive the data leads
  // and what is still missing follows it (lab p7Setup-tab).
  const setupLeads = status?.lastReceivedAt === null;
  const readinessSection = detail ? (
    <TelemetryCapabilityReadiness lastReceivedAt={status?.capabilityLastSampleAt ? status.lastReceivedAt : undefined}
      samples={status?.lastReceivedAt === undefined ? undefined : status.capabilityLastSampleAt}
      servicesWithoutOtlp={props.servicesWithoutOtlp} recorded={capabilities}
      onAddTelemetry={addTelemetry} addingTelemetry={openingSetup} />
  ) : null;

  return (
    <PageContentColumn testID="project-deployments.telemetry.recording">
    <View style={styles.panel}>
      {capabilities.exceptions ? (
        <TelemetryExceptionSummary active={active} environmentId={environment.id} lifetime={lifetime}
          retainedLastSeen={status?.capabilityLastSampleAt?.exceptions} />
      ) : null}
      {setupLeads ? readinessSection : null}
      <View style={styles.lines}>
      {!failed && statusFailure ? (
        <SurfaceStateCard kind="unavailable" size="line" title={t('deploymentTelemetry.unavailable.title')}
          diagnosticCode={statusFailure?.code} diagnosticDetail={statusFailure ? formatActionFailureDetails(statusFailure) : undefined}
          action={{ label: t('common.retry'), onPress: retry }} />
      ) : null}
      {retainedFailure ? (
        <SurfaceFreshnessLine
          testID={offline ? 'project-deployments.telemetry.offline' : 'project-deployments.telemetry.stale'}
          tone="warning"
          glyph={offline ? 'wifi-slash' : undefined}
          asOf={state.readAt}
          machineUnreachable={offline ? { name: machine, announced: props.announcedOfflineMachineId === collectorId } : undefined}
          emphasis={offline ? undefined : t('deploymentTelemetry.unavailable.title')}
          reason={offline ? t('deploymentTelemetry.offline.reason')
            : `${t('deploymentTelemetry.unavailable.title')} · ${t('deploymentTelemetry.unavailable.reason')}`}
          actions={[
            { label: t('common.retry'), onPress: retry, testID: 'project-deployments.telemetry.retry' },
            ...(state.failure ? [{ label: t('approvals.technicalDetails'),
              onPress: () => { if (state.failure) showActionFailureDetails(state.failure); },
              testID: 'project-deployments.telemetry.failure-details' }] : []),
          ]}
        />
      ) : null}
      {props.appCollectorLabel ? (
        <Text variant="meta" style={styles.facts} testID="project-deployments.telemetry.app-collector">
          {props.appCollectorLabel}
        </Text>
      ) : null}
      <DeploymentTelemetryToolbar
        tabs={(
          <SegmentedTabBar<TelemetryTab>
            accessibilityLabel={t('deploymentTelemetry.tabs.label')}
            testIDPrefix="project-deployments.telemetry.tab"
            segmentSizing="content"
            activeTabId={tab}
            tabs={tabItems}
            // Six views outgrow a phone: the trailing ones move behind More, the selected one stays (D44).
            overflow={{ label: t('common.more'), testID: 'project-deployments.telemetry.tab.more' }}
            onSelectTab={onSelectTab}
          />
        )}
        status={(
          showCollectorMissing ? (
            <SurfaceFreshnessLine
              testID="project-deployments.telemetry.collector-missing"
              tone="warning"
              reason={t('deploymentTelemetry.recording.collectorMissing')}
              action={onOpenSettingsMenu ? {
                label: t('sessionHandoff.failure.chooseAnotherMachine'),
                testID: 'project-deployments.telemetry.choose-collector',
                onPress: onOpenSettingsMenu,
              } : undefined}
            />
          ) : !detail || retainedFailure ? null : tab === 'product' && offline ? (
            <SurfaceFreshnessLine
              testID="project-deployments.telemetry.collector-offline"
              presentation="chip"
              glyph="wifi-slash"
              tone="warning"
              reason={t('deploymentTelemetry.offline.title', { machine })}
              action={{
                label: t('runs.openMachine'),
                testID: 'project-deployments.telemetry.open-collector',
                onPress: () => router.push(machinePageHref({ door: 'rail', target: { machineId: collectorId, serverId: serverId ?? undefined } })),
              }}
            />
          ) : (
            <Text variant="meta" style={storageFull ? styles.factsAttention : styles.facts} testID="project-deployments.telemetry.collector">
              {collectorLabelText}
            </Text>
          )
        )}
        controls={(
          <View style={styles.barControls}>
            <SegmentedTabBar<WindowId>
              role="radiogroup"
              accessibilityLabel={t('deploymentTelemetry.window.label')}
              testIDPrefix="project-deployments.telemetry.window"
              segmentSizing="content"
              activeTabId={windowId}
              tabs={windowTabs}
              onSelectTab={onSelectWindow}
            />
            {onOpenSettingsMenu || addTelemetry || clear
              ? <TelemetryMenu onOpenSettings={onOpenSettingsMenu}
                  onAddTelemetry={addTelemetry}
                  openingSetup={openingSetup} onClear={clear} /> : null}
          </View>
        )}
      />
      {captureTab === 'logs' ? <SelectionListFilterChips placement="inline"
        filters={logFilters.filtersFor(data?.list === 'logs' ? data.items : [])} /> : null}
      {endpoint ? <TextLinkButton testID="telemetry.capture.endpoint.back" icon="caret-left"
        label={t('deploymentTelemetry.tabs.endpoints')} tone="quiet" size="meta"
        onPress={() => { closeEndpoint(); setOpenTraceId(null); }} /> : null}
      {active && endpoint && reads && lifetime && capabilities.metrics ? (
        <DeploymentTelemetryComparison reads={reads} lifetime={lifetime} serviceName={endpoint.serviceName}
          route={endpoint} windowMs={WINDOW_MS[windowId]} locale={locale} />
      ) : null}
      </View>
      {/* The capture views are the shared public owners; a core page binds them through its Collection scope. */}
      <CoreCollectionScope translationNamespace="plugins.telemetry">{body}</CoreCollectionScope>
      {setupLeads ? null : readinessSection}
      {addingCheck && checkSetup ? (
        <AddCheckSetup
          testID="project-deployments.telemetry.add-check"
          collectorPlacement
          onClose={() => setAddingCheck(null)}
          lifetime={checkSetup.lifetime}
          deploymentEnvironment={{ serverId: environment.serverId,
            projectSourceId: environment.projectSourceId, environmentId: environment.id }}
          seed={subjectStarterEventSeed('addCheck', {
            subject: { kind: 'environment', environmentId: environment.id, machineId: checkSetup.controllerMachineId },
            environmentName: props.environmentName,
            // A Key flow is checked on the collector that keeps its requests (J5 "Check from").
            controllerMachineId: collectorId,
            newContributedCheck: {
              kind: TELEMETRY_KEY_FLOW_HEALTH_KIND_V1,
              config: {
                environmentId: environment.id,
                serviceName: addingCheck.serviceName,
                measure: {
                  kind: 'route',
                  routes: [{ method: addingCheck.method, route: addingCheck.route }],
                  statistic: 'p95',
                },
              },
            },
          })}
        />
      ) : null}
    </View>
    </PageContentColumn>
  );
});

/**
 * The one "…" of a capture view, on an Environment's Telemetry tab and a checkout's Dev servers page: its rare
 * moves (settings, retrying after a gap, turning capture off) and Clear, the destructive one, last.
 */
export function TelemetryMenu({ onOpenSettings = null, onAddTelemetry = null, openingSetup = false, onRetry = null,
  onRestart = null, restarting = false, onTurnOff = null,
  onClear,
  testID = 'project-deployments.telemetry.menu' }: Readonly<{
  onOpenSettings?: (() => void) | null;
  onAddTelemetry?: (() => void) | null;
  openingSetup?: boolean;
  onRetry?: (() => Promise<void>) | null;
  onRestart?: (() => void) | null;
  restarting?: boolean;
  onTurnOff?: (() => Promise<void>) | null;
  onClear: (() => Promise<void>) | null;
  testID?: string;
}>) {
  const [open, setOpen] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const [turningOff, setTurningOff] = React.useState(false);
  const [retrying, setRetrying] = React.useState(false);
  const items = [
    ...(onOpenSettings ? [{ id: 'settings', testID: `${testID}.settings`,
      title: t('deploymentTelemetry.menu.settings') }] : []),
    ...(onAddTelemetry ? [{ id: 'add-telemetry', testID: `${testID}.add-telemetry`,
      title: t('deploymentTelemetry.menu.addTelemetry'), disabled: openingSetup }] : []),
    ...(onRetry ? [{ id: 'retry', testID: `${testID}.retry`,
      title: t('deploymentTelemetry.local.retry'), disabled: retrying }] : []),
    ...(onRestart ? [{ id: 'restart', testID: `${testID}.restart`,
      title: t('localServices.actions.restartTitle'), disabled: restarting }] : []),
    ...(onTurnOff ? [{ id: 'turn-off', testID: `${testID}.turn-off`,
      title: t('deploymentTelemetry.local.turnOff'), disabled: turningOff }] : []),
    ...(onClear ? [{ id: 'clear', testID: `${testID}.clear`,
      title: t('deploymentTelemetry.menu.clear'), destructive: true, disabled: clearing }] : []),
  ];
  return (
    <DropdownMenu
      open={open}
      onOpenChange={setOpen}
      items={items}
      matchTriggerWidth={false}
      placement="bottom"
      popoverAccessibilityLabel={t('common.more')}
      onSelect={id => {
        setOpen(false);
        if (id === 'settings') onOpenSettings?.();
        if (id === 'add-telemetry') onAddTelemetry?.();
        if (id === 'restart') onRestart?.();
        if (id === 'retry' && onRetry && !retrying) {
          setRetrying(true);
          void onRetry().finally(() => setRetrying(false));
        }
        if (id === 'turn-off' && onTurnOff && !turningOff) {
          setTurningOff(true);
          void onTurnOff().finally(() => setTurningOff(false));
        }
        if (id === 'clear' && onClear && !clearing) {
          setClearing(true);
          void onClear().finally(() => setClearing(false));
        }
      }}
      trigger={({ toggle }) => (
        <IconButton testID={testID} iconName="dots-three" variant="plain"
          accessibilityLabel={t('common.more')} onPress={toggle} />
      )}
    />
  );
}

type RequestRead =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; trace: Awaited<ReturnType<TelemetryCaptureReads['trace']>>; queryCount: number }>
  | Readonly<{ kind: 'unavailable'; code: string; reason?: string; failure?: ReturnType<typeof telemetryCaptureFailure> }>;

/** A trace row's request (lab p7AddNow-trace): what it was, where its time went, its waterfall and its logs. */
export function TelemetryRequestDetail(props: Readonly<{
  reads: TelemetryCaptureReads;
  lifetime: ServerAccountScopeLifetime | null;
  active: boolean;
  request: DatabaseCaptureSummaryV1;
  locale: string;
  /** The way back, where the detail replaced its list itself; omitted where its Collection owns the way back. */
  onBack?: () => void;
  /** The list the detail returns to, when it is not Traces (an LLM call opens its trace here too). */
  backLabel?: string;
  onAddCheck?: (route: KeyFlowRoute) => void;
  /** The local checkout whose app made this request. */
  checkout?: TelemetryBriefCheckout;
  /** The Environment whose app made this request. */
  environment?: Pick<DeploymentEnvironmentDetailV1['environment'], 'id' | 'serverId' | 'projectSourceId'>;
}>) {
  const { reads, lifetime, active, locale, onAddCheck } = props;
  const traceId = props.request.traceId ?? null;
  // The whole detail stands on the sheet edge, its header and its sections alike (lab dbCapture-traces): beside the
  // list the column draws none of that edge, so the detail insets itself and its sections read it as their edge.
  const columnEdgePx = React.useContext(HappierColumnEdgeContext);
  const detailInsetPx = Math.max(0, PAGE_LIST_METRICS.sheetInsetPx - columnEdgePx);
  const [read, setRead] = React.useState<RequestRead>({ kind: 'loading' });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    if (!traceId) {
      setRead({ kind: 'unavailable', code: 'telemetry_trace_missing' });
      return;
    }
    const controller = new AbortController();
    setRead({ kind: 'loading' });
    reads.trace(traceId, controller.signal).then(
      trace => {
        if (!controller.signal.aborted) setRead({ kind: 'ready', trace, queryCount: countCapturedQueryExecutions(trace.summaries) });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const failure = telemetryCaptureFailure(error);
        const code = failure.code;
        const reason = error instanceof HappyError && error.message !== code ? error.message : undefined;
        setRead({ kind: 'unavailable', code, reason, failure });
      },
    );
    return () => controller.abort();
  }, [reads, active, traceId, attempt]);
  const readBody = React.useCallback((id: string) => active ? reads.logBody(id) : Promise.reject(new Error('telemetry_unavailable')), [active, reads]);
  const request = React.useMemo(() => props.request.kind !== 'log' ? props.request
    : read.kind === 'ready' ? resolveCapturedLogRequest(props.request, read.trace.summaries) : undefined, [props.request, read]);
  const summary = request ?? props.request;
  const { serviceName, endpointMethod, endpointRoute } = request ?? {};
  const queries = read.kind === 'ready' ? read.queryCount : null;
  const findings = active && request && read.kind === 'ready'
    ? read.trace.findings?.filter(candidate => candidate.verification.observationKey === request.id)
    : undefined;
  const status = summary.httpStatusCode == null ? null : String(summary.httpStatusCode);
  const facts = [
    summary.serviceName ?? null,
    status,
    summary.durationMs == null ? null : formatHappierDuration(summary.durationMs, locale),
    formatWithCachedDateTimeFormatter(summary.at, locale, REQUEST_TIME_FORMAT_OPTIONS),
  ].filter((part): part is string => part !== null && part.length > 0);
  return (
    <HappierColumnEdgeContext.Provider value={columnEdgePx + detailInsetPx}>
    <View style={[styles.detail, { paddingHorizontal: detailInsetPx }]} testID="project-deployments.telemetry.request">
      <View style={styles.detailHeader}>
        {props.onBack ? (
          <TextLinkButton testID="project-deployments.telemetry.request.back" icon="caret-left" label={props.backLabel ?? t('deploymentTelemetry.request.back')}
            onPress={props.onBack} tone="quiet" size="meta" />
        ) : null}
        {/* The request's identity (title step, its facts under it) leads; its actions stand at the line's end and, where
            the line is short, wrap under the whole identity (lab dbCapture-traces: "GET /invoices/48210 … Logs for this
            request"; tracep: title, then facts). */}
        <View style={styles.titleLine}>
          <View style={styles.identity}>
            <Text variant="title" style={styles.requestTitle} numberOfLines={2}>{request
              ? requestLabelOf(request) : summary.serviceName ?? t('deploymentTelemetry.tabs.traces')}</Text>
            <Text variant="meta" style={styles.facts}>
              {[...facts, ...(queries === null ? [] : [t('deploymentTelemetry.request.queries', { count: queries })])].map((part, index) => (
                <React.Fragment key={index}>
                  {index === 0 ? null : ' · '}
                  {/* Only the failing status speaks; the rest of the line stays quiet (lab p7AddNow-trace "500"). */}
                  {part === status && captureSummaryFailed(summary) ? <Text variant="meta" style={styles.failedStatus}>{part}</Text> : part}
                </React.Fragment>
              ))}
            </Text>
          </View>
          {onAddCheck && serviceName && endpointMethod && endpointRoute ? (
            <RoundButton size="small" display="secondary" testID="project-deployments.telemetry.request.add-check"
              title={t('deploymentTelemetry.addCheck')}
              onPress={() => onAddCheck({ serviceName, method: endpointMethod, route: endpointRoute })} />
          ) : null}
        </View>
      </View>
      {read.kind === 'loading' ? (
        <SurfaceStateCard kind="loading" size="line" title={t('deploymentTelemetry.request.reading')} />
      ) : read.kind === 'unavailable' ? (
        <SurfaceStateCard testID="project-deployments.telemetry.request.unavailable" kind="unavailable" size="line"
          title={read.reason ?? t('deploymentTelemetry.request.unavailable')} diagnosticCode={read.code}
          diagnosticDetail={read.failure ? formatActionFailureDetails(read.failure) : undefined}
          action={{ label: t('common.retry'), onPress: () => setAttempt(value => value + 1) }} />
      ) : (
        <>
          {request && findings?.map(finding => <TraceFindingRow key={finding.evidenceIdentity}
            finding={finding} requestLabel={requestLabelOf(request)} traceId={traceId} reads={reads} lifetime={lifetime} checkout={props.checkout} environment={props.environment} />)}
          <CapturedRequestWaterfall trace={read.trace} locale={locale} title={t('deploymentTelemetry.request.waterfall')} showSlowest />
          <CapturedRequestLogs trace={read.trace} locale={locale} readBody={readBody}
            title={request ? undefined : t('deploymentTelemetry.tabs.logs')} />
        </>
      )}
    </View>
    </HappierColumnEdgeContext.Provider>
  );
}

function TraceFindingRow({ finding, requestLabel, traceId, reads, lifetime, checkout, environment }: Readonly<{
  finding: DatabaseCaptureFindingDetailV1;
  requestLabel: string;
  traceId: string | null;
  reads: TelemetryCaptureReads;
  lifetime: ServerAccountScopeLifetime | null;
  checkout?: TelemetryBriefCheckout;
  environment?: Pick<DeploymentEnvironmentDetailV1['environment'], 'id' | 'serverId' | 'projectSourceId'>;
}>) {
  const dismissal = React.useMemo(() => buildProductionCaptureFindingDismissalInputV1(finding), [finding]);
  const [dismissedFinding, setDismissedFinding] = React.useState<typeof dismissal>();
  const [dismissalReady, setDismissalReady] = React.useState<typeof dismissal>();
  const [dismissing, setDismissing] = React.useState(false);
  const dismissalLifetime = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    if (!dismissal || !lifetime?.isCurrent()) return;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    dismissalLifetime.current = controller;
    setDismissing(false);
    void reads.readFindingDismissal(dismissal, controller.signal).then(dismissed => {
      if (controller.signal.aborted) return;
      if (dismissed) setDismissedFinding(dismissal);
      setDismissalReady(dismissal);
    }, () => {
      // A collector without the Workbench Action still serves its trace.
    });
    return () => {
      controller.abort();
      retirement.dispose();
      dismissalLifetime.current = null;
    };
  }, [dismissal, lifetime, reads]);
  const dismiss = async () => {
    const signal = dismissalLifetime.current?.signal;
    if (!dismissal || !signal || signal.aborted) return;
    setDismissing(true);
    try {
      await reads.dismissFinding(dismissal, signal);
      if (!signal.aborted) setDismissedFinding(dismissal);
    } catch (error) {
      if (!signal.aborted) alertActionFailure({ ...telemetryCaptureFailure(error),
        reason: t('plugins.database.insights.dismissFailed') });
    } finally {
      if (!signal.aborted) setDismissing(false);
    }
  };
  const hidden = dismissal !== undefined && dismissedFinding === dismissal;
  const eventSeed = buildProductionCaptureFindingWorkflowSeedV1(finding);
  const workflowFinding = finding.kind === 'suspected_n_plus_one'
    && finding.verification.readBefore.input.source.kind === 'environment' ? finding : undefined;
  const [openingWorkflow, setOpeningWorkflow] = React.useState(false);
  const workflowRead = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => workflowRead.current?.abort(), [lifetime, reads, traceId]);
  const openWorkflow = async () => {
    if (!lifetime?.isCurrent() || workflowRead.current) return;
    const open = (seed: NonNullable<ReturnType<typeof buildProductionCaptureFindingWorkflowSeedV1>>) => {
      const entry = prepareWorkflowSentenceEditorEntry({ name: requestLabel, eventSeed: seed }, lifetime);
      if (entry) router.push(entry);
    };
    if (!workflowFinding || !traceId) {
      if (eventSeed) open(eventSeed);
      return;
    }
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    const { signal } = controller;
    workflowRead.current = controller;
    setOpeningWorkflow(true);
    try {
      const trace = await reads.trace(traceId, signal, workflowFinding.evidenceIdentity);
      if (signal.aborted) return;
      const seed = buildProductionCaptureFindingWorkflowSeedV1(workflowFinding, trace.workflowSubject);
      if (!seed) throw new HappyError('capture_source_unavailable', false, { code: 'capture_source_unavailable' });
      open(seed);
    } catch (error) {
      if (signal.aborted) return;
      const failure = telemetryCaptureFailure(error);
      const unlinked = failure.context.reason === 'database_binding_unavailable' ? environment : undefined;
      alertActionFailure({ ...failure,
        reason: t(unlinked ? 'deploymentTelemetry.request.databaseNotLinked' : 'plugins.database.insights.workflowUnavailable'),
        ...(unlinked ? { recovery: { label: t('projects.deployments.openEnvironment'), onPress: () => router.push(deploymentEnvironmentRoute({
          serverId: unlinked.serverId, projectSourceId: unlinked.projectSourceId, environmentId: unlinked.id, tab: 'overview',
        })) } } : {}) });
    } finally {
      retirement.dispose();
      workflowRead.current = null;
      setOpeningWorkflow(false);
    }
  };
  const { openingBrief, openBrief } = useDeploymentTelemetryBrief(lifetime, reads, checkout);
  if (hidden) return null;
  const testId = 'project-deployments.telemetry.request';
  return <Item title={finding.title} accessoryLayout="adaptive" rightElement={
    <View style={styles.titleLine}>
      {lifetime ? (
        <RoundButton size="small" display="secondary" testID={`${testId}.investigate:${finding.evidenceIdentity}`}
          title={t('deploymentTelemetry.request.investigate')}
          onPress={() => { void openBrief(() => finding); }} disabled={openingBrief} loading={openingBrief} />
      ) : null}
      {dismissal && dismissalReady === dismissal ? (
        <RoundButton size="small" display="secondary" testID={`${testId}.dismiss:${finding.evidenceIdentity}`}
          title={t('plugins.database.insights.dismissFinding')}
          onPress={() => { void dismiss(); }} disabled={dismissing} loading={dismissing} />
      ) : null}
      {(eventSeed || workflowFinding) && lifetime ? (
        <RoundButton size="small" display="secondary" testID={`${testId}.automate:${finding.evidenceIdentity}`}
          title={t('workflows.triggers.section.automate')} onPress={() => { void openWorkflow(); }}
          disabled={openingWorkflow} loading={openingWorkflow} />
      ) : null}
    </View>
  } />;
}

type QueryRead =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; detail: Awaited<ReturnType<TelemetryCaptureReads['query']>>['detail'] }>
  | Readonly<{ kind: 'unavailable'; code: string; reason?: string; failure?: ReturnType<typeof telemetryCaptureFailure> }>;

/** One captured statement's detail inside `CaptureQueries`'s detail slot (P6 F14d). */
function TelemetryQueryDetail(props: Readonly<{
  reads: TelemetryCaptureReads;
  active: boolean;
  query: DatabaseCaptureSummaryV1;
}>) {
  const { reads, active, query } = props;
  const [read, setRead] = React.useState<QueryRead>({ kind: 'loading' });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setRead({ kind: 'loading' });
    reads.query(query.id, controller.signal).then(
      result => {
        if (!controller.signal.aborted) setRead({ kind: 'ready', detail: result.detail });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const failure = telemetryCaptureFailure(error);
        const code = failure.code;
        const reason = error instanceof HappyError && error.message !== code ? error.message : undefined;
        setRead({ kind: 'unavailable', code, reason, failure });
      },
    );
    return () => controller.abort();
  }, [reads, active, query.id, attempt]);
  return (
    <View style={styles.detail} testID="project-deployments.telemetry.query">
      {read.kind === 'loading' ? (
        <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />
      ) : read.kind === 'unavailable' ? (
        <SurfaceStateCard
          testID="project-deployments.telemetry.query.unavailable"
          kind="unavailable"
          size="line"
          title={read.reason ?? t('deploymentTelemetry.unavailable.title')}
          diagnosticCode={read.code}
          diagnosticDetail={read.failure ? formatActionFailureDetails(read.failure) : undefined}
          action={{
            label: t('common.retry'),
            onPress: () => setAttempt(value => value + 1),
            testID: 'project-deployments.telemetry.query.retry',
          }}
        />
      ) : (
        <CaptureQueryDetail detail={read.detail} />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  panel: { gap: theme.space.s16 },
  // The tab's own lines stand on the edge its Collection and the page's sections inset to.
  // Its bar keeps the section gap under the page's own tabs (lab p7Flows-mark).
  lines: { gap: theme.space.s16, paddingTop: theme.space.s16, paddingHorizontal: PAGE_LIST_METRICS.sheetInsetPx },
  facts: { color: theme.colors.text.secondary },
  factsAttention: { color: theme.colors.state.attention.textForeground },
  failedStatus: { color: theme.colors.state.danger.foreground },
  barControls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  detail: { gap: theme.space.s16 },
  // The detail's header stands on the same edge as the tab bar and its sections.
  detailHeader: { gap: theme.space.s4 },
  // The title takes the line; the actions keep their width at its end and wrap under it when the line is short.
  titleLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s8 },
  // The request's identity in identifier type and the theme's ink, legible on either sheet.
  requestTitle: { ...Typography.mono(), color: theme.colors.text.primary },
  identity: { gap: theme.space.s4, flexGrow: 1, flexShrink: 1, flexBasis: 240 },
}));
