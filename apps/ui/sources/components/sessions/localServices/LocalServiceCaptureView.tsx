import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type {
  DatabaseCaptureStatusResultV1,
  DatabaseCaptureSummaryV1,
} from '@happier-dev/database-protocol';
import {
  CaptureEndpoints,
  CaptureLogs,
  CaptureTraces,
  type CaptureListDetail,
} from '@happier-dev/plugins-telemetry/capture-views';
import { PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/protocol/plugins/actions/invocation';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useActionApprovalContinuation } from '@/components/approvals/useActionApprovalContinuation';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionLeadingColumnProvider } from '@/components/ui/lists/sectionLeadingColumn';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import { useTelemetryCaptureLogFilters } from '@/components/projects/deployments/useTelemetryCaptureLogFilters';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { Text } from '@/components/ui/text/Text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import {
  TelemetryMenu,
  TelemetryRequestDetail,
  useTelemetryCaptureList,
} from '@/components/projects/deployments/DeploymentTelemetryPanel';
import { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import {
  TelemetryCaptureTransportContext,
  createTelemetryCaptureReads,
  createTelemetryCaptureTransport,
  useTelemetryCaptureEndpointSelection,
  telemetryCaptureFailureCode,
  telemetryCaptureFailure,
  type TelemetryCaptureReads,
} from '@/components/projects/deployments/telemetryCaptureReads';
import {
  serverAccountScopeKeySuffix,
  type ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import { getPreferredLanguage, t } from '@/text';
import { alertActionFailure, formatActionFailureDetails, showActionFailureDetails } from '@/utils/errors/alertActionFailure';

import type { LocalServiceOccurrenceFault } from '@/sync/domains/local/services/serviceFailure';

import { useLocalServiceActionRunner } from './localServiceActionOutcome';
import { ServiceOutputDisclosure } from './ServiceOutputDisclosure';

function alertCaptureFailure(error: unknown, reason: string): void {
  alertActionFailure({ ...telemetryCaptureFailure(error), reason });
}

export type LocalServiceCaptureViewId = 'endpoints' | 'traces' | 'logs';

/** This checkout's running dev server people open to make traffic (`localhost:3000`), from the Servers row model. */
export type LocalServiceOpenApp = Readonly<{ name: string; address: string; open: () => Promise<unknown> }>;

/** The checkout whose capture is read: the Project's admitted checkout, on the Machine that runs it. */
export type LocalServiceCaptureWorktree = Readonly<{
  machineId: string;
  projectId: string;
  workspaceId: string;
}>;

type WindowId = 'quarter' | 'hour' | 'day';
const WINDOW_MS: Readonly<Record<WindowId, number>> = {
  quarter: 900_000,
  hour: 3_600_000,
  day: 86_400_000,
};

type CaptureStatus = Extract<DatabaseCaptureStatusResultV1, { ok: true }>;
/** What the view's body shows: the one decision the time window and the status line follow. */
type CaptureBodyKind = 'reading' | 'unavailable' | 'off' | 'fault' | 'empty' | 'list';

/** Tells the view whether the open request's detail is the page (pushed on a phone), from the Collection's own fact. */
function DetailIsPageReporter(props: Readonly<{ isPage: boolean; onChange: (isPage: boolean) => void }>): null {
  const { isPage, onChange } = props;
  React.useLayoutEffect(() => {
    onChange(isPage);
    return () => onChange(false);
  }, [isPage, onChange]);
  return null;
}
type StatusRead =
  | Readonly<{
      reads: TelemetryCaptureReads;
      kind: 'ready';
      status: CaptureStatus;
    }>
  | Readonly<{ reads: TelemetryCaptureReads; kind: 'failed'; failure: ReturnType<typeof telemetryCaptureFailure> }>;

/**
 * A worktree's Endpoints, Traces and Logs on its Dev servers page (P5 F7, lab dbCapture). The same capture reads and
 * views an Environment's Telemetry tab uses, with this checkout as their source. Off, the view says what it would
 * show and offers the one switch; Queries stay in Database Insights.
 */
export function LocalServiceCaptureView(
  props: Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    worktree: LocalServiceCaptureWorktree;
    view: LocalServiceCaptureViewId;
    active: boolean;
    machineName: string;
    onShowServers: () => void;
    restartSelectedService?: Readonly<{ name: string; run: () => Promise<unknown> }>;
    /** The selected occurrence's own supervisor fault: an empty capture says why it is empty instead of waiting. */
    occurrenceFault?: LocalServiceOccurrenceFault | null;
    /** Offered while capture waits for its first request: opening the app is what makes one (lab dbCapture-empty). */
    openApp?: LocalServiceOpenApp | null;
    testID: string;
  }>,
): React.ReactElement {
  const { lifetime, worktree, view, active, testID } = props;
  const styles = stylesheet;
  const locale = getPreferredLanguage();
  const { invoke: fixtureInvoke } = React.useContext(TelemetryCaptureTransportContext);
  const invoke = React.useMemo(() => fixtureInvoke ?? (lifetime ? createTelemetryCaptureTransport(
    createFrontDoorUiActionExecutor(undefined, { serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId }),
  ).invoke : undefined), [fixtureInvoke, lifetime]);
  const { machineId, projectId, workspaceId } = worktree;
  const reads = React.useMemo(
    () =>
      lifetime && invoke
        ? createTelemetryCaptureReads(invoke, {
            scope: lifetime.scope,
            collectorMachineId: machineId,
            worktree: { projectId, workspaceId },
          })
        : null,
    [invoke, lifetime, machineId, projectId, workspaceId],
  );
  const [windowId, setWindowId] = React.useState<WindowId>('hour');
  const [attempt, setAttempt] = React.useState(0);
  const [statusRead, setStatusRead] = React.useState<StatusRead | null>(null);
  React.useEffect(() => {
    if (!active || !reads) return;
    const controller = new AbortController();
    reads.status(controller.signal).then(
      (status) => {
        if (!controller.signal.aborted)
          setStatusRead({ reads, kind: 'ready', status });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setStatusRead({
            reads,
            kind: 'failed',
            failure: telemetryCaptureFailure(error),
          });
      },
    );
    return () => controller.abort();
  }, [active, reads, attempt]);
  const status = statusRead?.reads === reads ? statusRead : null;
  const enabled =
    status?.kind === 'ready' ? status.status.enabled !== false : null;
  // The trace the person opened beside Traces; the first one is shown until they pick (`CaptureTraces` detail).
  const [openTraceId, setOpenTraceId] = React.useState<string | null>(null);
  // The trace a Logs line belongs to replaces the lines until the person goes back to them.
  const [logTrace, setLogTrace] = React.useState<Readonly<{ reads: TelemetryCaptureReads; request: DatabaseCaptureSummaryV1 }> | null>(null);
  const openedLogTrace = view === 'logs' && logTrace?.reads === reads ? logTrace.request : null;
  const openLogTrace = React.useCallback((request: DatabaseCaptureSummaryV1) => {
    if (reads) setLogTrace({ reads, request });
  }, [reads]);
  const { endpoint, filters: endpointFilter, open: openEndpoint, close: closeEndpoint } = useTelemetryCaptureEndpointSelection(reads, view === 'endpoints');
  const logFilters = useTelemetryCaptureLogFilters(reads);
  const { state, more, refresh } = useTelemetryCaptureList(
    lifetime,
    reads,
    active && enabled !== null,
    endpoint ? 'traces' : view,
    WINDOW_MS[windowId],
    view === 'logs' ? logFilters.selection : endpointFilter,
  );
  const retry = React.useCallback(() => {
    setAttempt(value => value + 1);
    void refresh?.();
  }, [refresh]);
  const serviceAction = useLocalServiceActionRunner();
  const selected = props.restartSelectedService;
  const openApp = props.openApp ?? null;
  const fault = props.occurrenceFault ?? null;
  // Running, but its launch points at capture listeners the previous daemon held: capture says nothing true for it.
  const listenersLost = fault?.state === 'listenersLost';
  const restarting = serviceAction.pendingId === 'restart';
  const restart = async () => {
    if (!selected || restarting) return;
    if (await serviceAction.run({
      id: 'restart',
      serviceName: selected.name,
      failureTitle: t('localServices.actions.failureTitle.restart', { service: selected.name }),
      action: selected.run,
    })) retry();
  };
  const traceDetail = React.useMemo<CaptureListDetail<DatabaseCaptureSummaryV1>>(() => ({
    openId: openTraceId,
    onOpenChange: setOpenTraceId,
    render: (request, context) => reads ? (
      <>
        <DetailIsPageReporter isPage={context.pushed} onChange={setDetailIsPage} />
        <TelemetryRequestDetail key={request.id} reads={reads} lifetime={lifetime} active={active} request={request}
          locale={locale} />
      </>
    ) : null,
  }), [openTraceId, reads, lifetime, active, locale]);
  const readLogBody = React.useCallback(
    (id: string) =>
      active && reads
        ? reads.logBody(id)
        : Promise.reject(new Error('telemetry_unavailable')),
    [active, reads],
  );
  // A held Turn on is the person's approval request: the shared approval owner shows it and re-reads once it runs.
  const approval = useActionApprovalContinuation({
    scopeKey: lifetime ? serverAccountScopeKeySuffix(lifetime.scope) : '',
    serverId: lifetime?.scope.serverId ?? '',
    onExecuted: retry,
  });
  const { requestApproval } = approval;
  const [turningOn, setTurningOn] = React.useState(false);
  const turnOn = React.useCallback(async () => {
    if (!reads || turningOn) return;
    setTurningOn(true);
    try {
      const outcome = await reads.configure(true);
      if (!lifetime?.isCurrent()) return;
      if (outcome.kind === 'approval_pending')
        requestApproval(outcome.artifactId);
      else retry();
    } catch (error) {
      if (lifetime?.isCurrent())
        alertCaptureFailure(error, t('deploymentTelemetry.local.turnOnFailed'));
    } finally {
      setTurningOn(false);
    }
  }, [lifetime, reads, requestApproval, retry, turningOn]);

  // Turning capture off and clearing it live here, in the view's "…": capture has one control owner on the page.
  const turnOff = React.useCallback(async () => {
    if (!reads) return;
    try {
      const outcome = await reads.configure(false);
      if (!lifetime?.isCurrent()) return;
      if (outcome.kind === 'approval_pending')
        requestApproval(outcome.artifactId);
      else retry();
    } catch (error) {
      const code = telemetryCaptureFailureCode(error);
      if (lifetime?.isCurrent() && code !== 'approval_canceled' && code !== PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE)
        alertCaptureFailure(error, t('deploymentTelemetry.local.turnOffFailed'));
    }
  }, [lifetime, reads, requestApproval, retry]);
  const clear = React.useCallback(async () => {
    if (!reads) return;
    try {
      await reads.clear();
    } catch (error) {
      const code = telemetryCaptureFailureCode(error);
      if (lifetime?.isCurrent() && code !== 'approval_canceled' && code !== PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE)
        alertCaptureFailure(error, t('deploymentTelemetry.menu.clearFailed'));
      return;
    }
    if (lifetime?.isCurrent()) retry();
  }, [lifetime, reads, retry]);

  const ready = status?.kind === 'ready' ? status.status : null;
  const coverage = state.coverage ?? ready?.coverage;
  // The status reports a live launch still holding its binding after recording stopped. That only asks for a restart
  // while capture is on: with it off, restarting captures nothing.
  const restartRequired =
    enabled === true && status?.kind === 'ready' && status.status.restartRequired === true;

  const data = state.data;
  const failed = state.failure !== null && !state.reading;
  // The capture's state is said once: an unanswered read says it in the body, gaps and a needed restart in their own
  // line with the next step beside it; the bar says only "Preparing" or "Capture on". The gap's cause is a store
  // code, so the line says what it means for the person (events weren't kept) and offers Retry.
  const gaps = coverage && coverage.lostObservations > 0
    ? t('deploymentTelemetry.local.missed', {
        count: coverage.lostObservations,
        formattedCount: formatWithCachedNumberFormatter(coverage.lostObservations, locale),
      })
    : coverage?.reason ? '' : null;
  // One decision for what the view shows: the body draws it, and the time window and status follow it.
  const bodyKind: CaptureBodyKind = status === null
    ? 'reading'
    : status.kind === 'failed'
      ? 'unavailable'
      : failed && data === null
        ? 'unavailable'
        : enabled === false && data && data.items.length === 0 && !state.reading
          ? 'off'
          : enabled === true && fault && data && data.items.length === 0 && !state.reading
            ? 'fault'
          : enabled === true && data && data.list !== 'logs' && data.items.length === 0 && !state.reading
            ? 'empty'
            : data
              ? 'list'
              : 'reading';
  const stale = bodyKind === 'list' && failed;
  // The bar says only "Preparing" or "Capture on", and only when no line already says the capture's state.
  // The empty state takes the place of the capture status line.
  const statusText = stale || gaps !== null || restartRequired || listenersLost || bodyKind === 'empty' || enabled === false
    ? null
    : ready?.preparing
      ? t('deploymentTelemetry.local.preparing')
      : enabled
        ? t('deploymentTelemetry.local.on')
        : null;
  // The time window and "…" stand over the rows, in one place on every tab. They are there while a list is (or is about
  // to be) shown, and give way while one request's detail is the page on a phone: a window does not apply to a single
  // request (lab dbCapture-tracep), nor to a capture that did not answer.
  const [detailIsPage, setDetailIsPage] = React.useState(false);
  const windowShown = enabled !== null && bodyKind !== 'unavailable' && bodyKind !== 'off' && bodyKind !== 'fault'
    && !((view === 'traces' || endpoint) && detailIsPage) && openedLogTrace === null;
  const windowBar = (
    <View style={styles.bar}>
      <Text
        variant="meta"
        numberOfLines={1}
        testID={`${testID}-status`}
        style={styles.facts}
      >
        {statusText}
      </Text>
      <View style={styles.barEnd}>
        <SegmentedTabBar<WindowId>
          role="radiogroup"
          accessibilityLabel={t('deploymentTelemetry.window.label')}
          testIDPrefix={`${testID}-window`}
          segmentSizing="content"
          activeTabId={windowId}
          tabs={[
            {
              id: 'quarter',
              label: t('deploymentTelemetry.local.window.quarter'),
            },
            {
              id: 'hour',
              label: t('deploymentTelemetry.local.window.hour'),
            },
            { id: 'day', label: t('deploymentTelemetry.local.window.day') },
          ]}
          onSelectTab={(id) => {
            setWindowId(id);
            setOpenTraceId(null);
          }}
        />
        {/* Retry lives on the gaps line while it shows; the menu keeps the rare moves. */}
        <TelemetryMenu onRestart={enabled && selected && !restartRequired && !listenersLost ? () => { void restart(); } : null}
          restarting={restarting} onTurnOff={enabled ? turnOff : null} onClear={clear} testID={`${testID}-menu`} />
      </View>
    </View>
  );
  const ungroupedRequests = data?.list === 'endpoints' && data.hasCapturedRequests === true;
  const body =
    bodyKind === 'unavailable' ? (
      <SurfaceStateCard
        testID={`${testID}-unavailable`}
        kind="unavailable"
        title={t('deploymentTelemetry.local.unavailableTitle')}
        reason={t('deploymentTelemetry.local.unavailableBody')}
        diagnosticCode={status?.kind === 'failed' ? status.failure.code : state.failure?.code}
        diagnosticDetail={status?.kind === 'failed' ? formatActionFailureDetails(status.failure)
          : state.failure ? formatActionFailureDetails(state.failure) : undefined}
        action={{
          label: t('common.retry'),
          onPress: retry,
          testID: `${testID}-retry`,
        }}
      />
    ) : bodyKind === 'off' ? (
      <SurfaceStateCard
        testID={`${testID}-off`}
        kind="empty"
        scene="nothingListening"
        title={t('deploymentTelemetry.local.offTitle')}
        reason={t('deploymentTelemetry.local.offBody')}
        {...(approval.approvalPending
          ? {}
          : {
              action: {
                label: t('deploymentTelemetry.local.turnOn'),
                onPress: () => {
                  void turnOn();
                },
                testID: `${testID}-turn-on`,
              },
            })}
      />
    ) : bodyKind === 'fault' && listenersLost ? null : bodyKind === 'fault' && fault ? (
      // One server's fault inside a Logs page is a local failure, not a whole surface that could not open: it keeps its
      // failure mark in a sized phone or pane column instead of taking that column's failure scene.
      <SurfaceStateSizeProvider size={undefined}>
      <SurfaceStateCard
        testID={`${testID}-fault`}
        kind={fault.state === 'failed' ? 'error' : 'warning'}
        title={fault.state === 'failed'
          ? t('deploymentTelemetry.local.faultFailedTitle', { service: fault.serviceName })
          : t('deploymentTelemetry.local.faultUnhealthyTitle', { service: fault.serviceName })}
        reason={t('deploymentTelemetry.local.faultBody')}
        diagnosticCode={fault.diagnosticCode}
        // What the server printed is output: the same "Review output" line a Servers row draws, never body prose.
        body={fault.recovery ? <ServiceOutputDisclosure output={fault.recovery} align="center" testID={`${testID}-fault`} /> : undefined}
        {...(selected ? { action: {
          label: t('localServices.actions.restartTitle'),
          busy: restarting,
          disabled: restarting,
          onPress: () => { void restart(); },
          testID: `${testID}-fault-restart`,
        } } : {})}
      />
      </SurfaceStateSizeProvider>
    ) : bodyKind === 'empty' ? (
      <SurfaceStateCard
        testID={`${testID}-${ungroupedRequests ? 'empty-endpoints' : 'waiting'}`}
        kind="empty"
        iconName="globe"
        title={t(ungroupedRequests ? 'deploymentTelemetry.local.emptyEndpointsTitle' : 'deploymentTelemetry.local.waitingTitle')}
        reason={t(ungroupedRequests ? 'deploymentTelemetry.local.emptyEndpointsBody' : 'deploymentTelemetry.local.waitingBody')}
        {...(openApp ? {
          action: {
            label: t('localServices.actions.openA11y', { service: openApp.address }),
            // It points to where traffic comes from; the app opens in the browser, not a step in this flow.
            invitation: false,
            busy: serviceAction.pendingId === 'open',
            onPress: () => {
              void serviceAction.run({
                id: 'open',
                serviceName: openApp.name,
                failureTitle: t('localServices.actions.failureTitle.open', { service: openApp.name }),
                action: openApp.open,
              });
            },
            testID: `${testID}-open-app`,
          },
        } : {})}
      />
    ) : bodyKind === 'list' && data?.list === 'endpoints' ? (
      <CaptureEndpoints
        items={data.items}
        loading={state.reading}
        locale={locale}
        onOpen={endpoint => { openEndpoint(endpoint); setOpenTraceId(null); }}
        more={
          data.nextCursor ? { onPress: more, busy: state.loadingMore } : null
        }
      />
    ) : bodyKind === 'list' && data?.list === 'traces' ? (
      <CaptureTraces
        items={data.items}
        loading={state.reading}
        locale={locale}
        detail={traceDetail}
        more={
          data.nextCursor ? { onPress: more, busy: state.loadingMore } : null
        }
      />
    ) : bodyKind === 'list' && data?.list === 'logs' ? (
      <CaptureLogs
        items={data.items}
        loading={state.reading}
        locale={locale}
        readBody={readLogBody}
        onOpenTrace={openLogTrace}
        more={
          data.nextCursor ? { onPress: more, busy: state.loadingMore } : null
        }
      />
    ) : (
      <SurfaceStateCard
        testID={`${testID}-reading`}
        kind="loading"
        size="line"
        title={t('common.loading')}
      />
    );

  return (
    <View style={styles.root} testID={testID}>
      {/* The view is the section: it stands on the sheet edge and spaces its parts, so a banner or a sheet inside
          (the approval notice, the Logs sheet) starts where the table and the lines start (DBW services M1). */}
      <SectionLeadingColumnProvider>
      {approval.approvalPending ? (
        <ActionApprovalPendingNotice
          testID={`${testID}-approval`}
          presentation="banner"
          message={t('approvals.waitingForYou')}
          summary={approval.approvalSummary}
          onOpenApproval={approval.openApproval}
        />
      ) : null}
      <View style={styles.lines}>
        {enabled === false && bodyKind === 'list' ? (
          <SurfaceFreshnessLine
            testID={`${testID}-retained`}
            reason={t('ui.pluginUi.captureRetained')}
            action={approval.approvalPending ? undefined : {
              label: t('deploymentTelemetry.local.turnOn'),
              onPress: turnOn,
              busy: turningOn,
              disabled: turningOn,
              testID: `${testID}-turn-on`,
            }}
          />
        ) : null}
        {fault?.state === 'listenersLost' ? (
          // The service row's own notice and Restart, from the same diagnostic: not "Capture on", not a wait.
          <SurfaceStateCard
            testID={`${testID}-listeners-lost`}
            kind="unavailable"
            size="line"
            title={t('localServices.row.listenersLostTitle', { service: fault.serviceName })}
            reason={t('localServices.row.listenersLostBody')}
            diagnosticCode={fault.diagnosticCode}
            {...(selected ? { action: {
              label: t('localServices.actions.restartTitle'),
              busy: restarting,
              disabled: restarting,
              onPress: () => { void restart(); },
              testID: `${testID}-listeners-lost-action`,
            } } : {})}
          />
        ) : null}
        {restartRequired ? (
          <SurfaceFreshnessLine
            testID={`${testID}-restart`}
            tone="warning"
            emphasis={t('deploymentTelemetry.local.restart')}
            // The line's owner draws `emphasis` inside `reason`: what to do, then why.
            reason={`${t('deploymentTelemetry.local.restart')} ${t('deploymentTelemetry.local.restartReason')}`}
            action={selected ? {
              label: t('localServices.actions.restartTitle'),
              busy: restarting,
              disabled: restarting,
              onPress: () => { void restart(); },
            } : {
              label: t('deploymentTelemetry.local.openServers'),
              onPress: props.onShowServers,
            }}
          />
        ) : null}
        {gaps !== null ? (
          <SurfaceFreshnessLine
            testID={`${testID}-gaps`}
            tone="warning"
            emphasis={t('deploymentTelemetry.local.gaps')}
            // The line's owner draws `emphasis` inside `reason`: the state leads, then what it cost.
            reason={[t('deploymentTelemetry.local.gaps'), gaps].filter(Boolean).join(' · ')}
            action={{ label: t('common.retry'), onPress: retry }}
          />
        ) : null}
        {stale ? (
          <SurfaceFreshnessLine
            testID={`${testID}-stale`}
            tone="warning"
            asOf={state.readAt}
            reason={t('deploymentTelemetry.local.stale')}
            actions={[
              { label: t('common.retry'), onPress: retry },
              ...(state.failure ? [{ label: t('approvals.technicalDetails'),
                onPress: () => { if (state.failure) showActionFailureDetails(state.failure); },
                testID: `${testID}-failure-details` }] : []),
            ]}
          />
        ) : null}
        {windowShown ? windowBar : null}
        {endpoint && !detailIsPage ? <TextLinkButton testID="telemetry.capture.endpoint.back"
          label={t('deploymentTelemetry.tabs.endpoints')} tone="quiet" size="meta"
          onPress={() => { closeEndpoint(); setOpenTraceId(null); }} /> : null}
        {view === 'logs' && bodyKind === 'list' && openedLogTrace === null ? <SelectionListFilterChips placement="inline"
          filters={logFilters.filtersFor(data?.list === 'logs' ? data.items : [])} /> : null}
      </View>
      <CoreCollectionScope>
        {openedLogTrace && reads ? (
          <TelemetryRequestDetail key={openedLogTrace.id} reads={reads} lifetime={lifetime} active={active} request={openedLogTrace}
            locale={locale} onBack={() => setLogTrace(null)} backLabel={t('deploymentTelemetry.tabs.logs')} />
        ) : body}
      </CoreCollectionScope>
      </SectionLeadingColumnProvider>
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  // The view draws the page's sheet edge itself: its Collection, on a page column, takes that edge as drawn
  // (CoreCollectionScope), so the table and the lines above it share the sheet edge of the page's other sections.
  root: { gap: theme.space.s12, paddingHorizontal: PAGE_LIST_METRICS.sheetInsetPx },
  lines: { gap: theme.space.s12 },
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  barEnd: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  facts: { color: theme.colors.text.secondary, flexShrink: 1 },
}));
