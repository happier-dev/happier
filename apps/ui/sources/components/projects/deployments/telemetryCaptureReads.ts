import * as React from 'react';
import {
  DATABASE_CAPTURE_CLEAR_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
  type buildProductionCaptureFindingDismissalInputV1,
  DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1,
  DatabaseCaptureClearResultV1Schema,
  DatabaseCaptureConfigureResultV1Schema,
  DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1,
  DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
  DATABASE_CAPTURE_STATUS_ACTION_ID_V1,
  DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
  DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
  DatabaseCaptureEndpointsListResultV1Schema,
  DatabaseCaptureLogsListResultV1Schema,
  DatabaseCaptureQueriesListResultV1Schema,
  DatabaseCaptureResourceSnapshotV1Schema,
  DatabaseCaptureQueryGetResultV1Schema,
  DatabaseCaptureStatusResultV1Schema,
  DatabaseCaptureTraceGetResultV1Schema,
  DatabaseCaptureTracesListResultV1Schema,
  type DatabaseCaptureCoverageV1,
  type DatabaseCaptureEndpointCursorV1,
  type DatabaseCaptureEndpointV1,
  type DatabaseCaptureCursorV1,
  type DatabaseCaptureSummaryV1,
  type DatabaseCaptureSourceV1,
  type DatabaseCaptureTracesListInputV1,
  type DatabaseCaptureLogsListInputV1,
  TELEMETRY_COSTS_READ_ACTION_ID_V1,
  TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
  TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1,
  TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1,
  TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1,
  TELEMETRY_EVENTS_LIVE_ACTION_ID_V1,
  TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1,
  TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1,
  TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1,
  TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
  TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
  TELEMETRY_FUNNEL_SET_ACTION_ID_V1,
  TELEMETRY_ANALYTICS_SCHEMAS_V1,
  TELEMETRY_METRICS_READ_ACTION_ID_V1,
  TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { DatabaseFindingDismissResultV1ProtocolSchema, DatabaseFindingReadResultV1ProtocolSchema, type TelemetryKeyFlowMeasureV1 } from '@happier-dev/plugin-sdk/database';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { ProtocolSchemaInput } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { compareProductRegression, productAnalyticsBreakdownLimit, projectCapturedLogBody, regressionCompareResultSchema, resolveDeploymentRegression, resolveFunnelPatch } from '@happier-dev/plugins-telemetry/capture-views';
import {
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_DELETE_ACTOR_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
  DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
  DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
  HostedAnalyticsDeleteActorResultV1Schema,
  HostedAnalyticsExportResultV1Schema,
  HostedAnalyticsQueryResultV1Schema,
  type HostedAnalyticsQueryOperationV1,
} from '@happier-dev/protocol/deployments/hostedAnalyticsQueryV1';
import { HostedAnalyticsOverviewInputV1Schema, HostedAnalyticsOverviewResultV1Schema } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { resolveDeploymentTelemetryFunnelsV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { decodeDeploymentReceiptHistoryPageV1, DeploymentReceiptGetResultV1Schema, type DeploymentReceiptListInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ActionApprovalRequestCreatedResultSchema, createActionExecuteFailureError, parseActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { USAGE_PRICE_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import type { PluginUiTelemetryCaptureReadReferenceV1 } from '@happier-dev/protocol/daemon/machineServiceLogsResource';
import type { MachineResourceClientFactory } from '@/components/machines/resources/useMachineServiceResource';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { observeHostedAnalyticsChanges } from '@/sync/api/deployments/observeHostedAnalyticsChanges';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import type { createFrontDoorUiActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';
import { readSafeFailureDetails, type ActionFailureContext } from '@/utils/errors/alertActionFailure';

/**
 * Capture reads (P6 F14d, P5 F7): the same `capture/*` Actions every capture reader uses, with an Environment (relayed
 * to its collector Machine) or a worktree checkout (on the Machine that runs it) as their source. The Action's admission decides once
 * per request that this viewer may read the Environment; there is no timer and no retry loop here.
 */
export type TelemetryCaptureActionId =
  | typeof DATABASE_CAPTURE_CLEAR_ACTION_ID_V1
  | typeof DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1
  | typeof DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_STATUS_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_LOGS_LIST_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1
  | typeof DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1
  | typeof TELEMETRY_METRICS_READ_ACTION_ID_V1
  | typeof TELEMETRY_COSTS_READ_ACTION_ID_V1
  | typeof TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1
  | typeof TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1
  | (typeof TELEMETRY_ANALYTICS_ACTION_IDS)[TelemetryAnalyticsRead];

/** The Product tab's analytics Actions (plan F3/F4), keyed by the schema owner's own names. */
const TELEMETRY_ANALYTICS_ACTION_IDS = {
  names: TELEMETRY_EVENTS_NAMES_LIST_ACTION_ID_V1,
  properties: TELEMETRY_EVENTS_PROPERTIES_LIST_ACTION_ID_V1,
  trend: TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
  breakdown: TELEMETRY_EVENTS_BREAKDOWN_ACTION_ID_V1,
  retention: TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1,
  live: TELEMETRY_EVENTS_LIVE_ACTION_ID_V1,
  export: TELEMETRY_EVENTS_EXPORT_ACTION_ID_V1,
  deleteActor: TELEMETRY_EVENTS_DELETE_ACTOR_ACTION_ID_V1,
  funnelRead: TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
  funnelSet: TELEMETRY_FUNNEL_SET_ACTION_ID_V1,
} as const satisfies Partial<Record<keyof typeof TELEMETRY_ANALYTICS_SCHEMAS_V1, string>>;
export type TelemetryAnalyticsRead = keyof typeof TELEMETRY_ANALYTICS_ACTION_IDS;
/** One analytics Action's operand without the Environment address the reads add, and its parsed result. */
export type TelemetryAnalyticsInput<K extends TelemetryAnalyticsRead> =
  Omit<ProtocolSchemaInput<(typeof TELEMETRY_ANALYTICS_SCHEMAS_V1)[K]['input']>, 'serverId' | 'environmentId'>;
export type TelemetryAnalyticsResult<K extends TelemetryAnalyticsRead> =
  ReturnType<(typeof TELEMETRY_ANALYTICS_SCHEMAS_V1)[K]['result']['parse']>;

export type TelemetryCaptureInvoke = (
  request: Readonly<{
    scope: ServerAccountScope;
    collectorMachineId: string;
    actionId: TelemetryCaptureActionId;
    input: unknown;
    signal?: AbortSignal;
  }>,
) => Promise<unknown>;

/** The viewer's Usage model prices for the App calls a collector reported (Usage's own `usage.prices.get`). */
export type TelemetryUsagePricesRead = (
  request: Readonly<{ scope: ServerAccountScope; modelIds: readonly string[]; signal?: AbortSignal }>,
) => Promise<unknown>;
type TelemetryReceiptsRead = (input: DeploymentReceiptListInputV1, signal?: AbortSignal) => Promise<unknown>;

async function readProductDeploymentReceiptPage(
  readReceipts: TelemetryReceiptsRead,
  input: Parameters<TelemetryReceiptsRead>[0],
  signal?: AbortSignal,
) {
  const raw = await readReceipts(input, signal);
  const failure = parseActionExecuteFailure(raw);
  if (failure) throw createActionExecuteFailureError(failure);
  const page = decodeDeploymentReceiptHistoryPageV1(raw, input.environmentId);
  if (!page.ok) throw new HappyError(page.error, false, { code: page.error });
  return page;
}

/** Both reads use the same front door scoped to the mounted caller. */
export function createTelemetryCaptureTransport(execute: ReturnType<typeof createFrontDoorUiActionExecutor>): Readonly<{
  invoke: TelemetryCaptureInvoke;
  readPrices: TelemetryUsagePricesRead;
  readReceipts: TelemetryReceiptsRead;
}> {
  return {
    invoke: request => execute('action.invoke',
      { action: parseQualifiedPluginActionId(request.actionId)!, input: request.input },
      {
        externalActionTarget: { kind: 'machine', machineId: request.collectorMachineId },
        ...(request.signal ? { signal: request.signal } : {}),
      }),
    readPrices: request => execute(USAGE_PRICE_ACTION_IDS.get, { modelIds: [...request.modelIds] },
      request.signal ? { signal: request.signal } : undefined),
    readReceipts: (input, signal) => execute(DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, input, { signal }),
  };
}

export type HostedAnalyticsQuery = (
  request: Readonly<{
    scope: ServerAccountScope;
    operation: HostedAnalyticsQueryOperationV1;
    input: unknown;
    signal?: AbortSignal;
  }>,
) => Promise<unknown>;

/** Dev specimens and tests supply fixture collector answers (and the Home's price catalog) here. */
export const TelemetryCaptureTransportContext = React.createContext<Readonly<{
  invoke?: TelemetryCaptureInvoke;
  createResourceClient?: MachineResourceClientFactory;
  readPrices?: TelemetryUsagePricesRead;
  readReceipts?: TelemetryReceiptsRead;
  queryHostedAnalytics?: HostedAnalyticsQuery;
  observeHostedChanges?: typeof observeHostedAnalyticsChanges;
}>>({});

/** The costs read's bucket: hours for a day or less, so a day's chart has bars; days for longer windows. */
export function telemetryCostsGranularity(windowMs: number): 'hour' | 'day' {
  return windowMs > 2 * 86_400_000 ? 'day' : 'hour';
}

export function telemetryCaptureFailureCode(error: unknown): string {
  return telemetryCaptureFailure(error).code;
}

/** The existing capture error and Action envelopes share one diagnostic projection. */
export function telemetryCaptureFailure(error: unknown): Readonly<{
  code: string; failureCause?: ActionFailureCauseV1; context: ActionFailureContext;
}> {
  const action = parseActionExecuteFailure(error);
  const failure = action ?? (error instanceof HappyError ? error : undefined);
  return {
    code: action?.errorCode ?? (error instanceof HappyError ? error.code : undefined) ?? 'telemetry_unavailable',
    failureCause: failure?.failureCause,
    context: {
      ...readSafeFailureDetails(failure?.details),
      ...(failure?.requestId === undefined ? {} : { requestId: failure.requestId }),
      ...(failure?.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
    },
  };
}

/** Collector reads answer typed failures in-band (`{ ok: false, code }`); a shape this build cannot read says so. */
function settle<T extends { ok: boolean }>(
  parsed: { success: true; data: T } | { success: false },
): Extract<T, { ok: true }> {
  if (!parsed.success) {
    throw unreadableCapture();
  }
  const data = parsed.data as T & { code?: unknown; reason?: unknown; cause?: { message?: unknown } };
  if (!data.ok) {
    const code = typeof data.code === 'string' ? data.code : 'telemetry_unavailable';
    const message = typeof data.cause?.message === 'string'
      ? data.cause.message
      : typeof data.reason === 'string' ? data.reason : code;
    throw new HappyError(message, false, { code, details: data });
  }
  return data as Extract<T, { ok: true }>;
}


/** Turn on/off settles, or the person's approval policy holds it as an approval request. */
export type TelemetryCaptureConfigureOutcome =
  | Readonly<{ kind: 'configured'; enabled: boolean }>
  | Readonly<{ kind: 'approval_pending'; artifactId: string }>;

export type TelemetryCaptureList = Exclude<keyof typeof DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1, 'costs' | 'metrics'>;
export type TelemetryAppLlmCallSelection = NonNullable<DatabaseCaptureTracesListInputV1['appLlmCalls']>;
export type TelemetryCaptureLogSelection = Pick<DatabaseCaptureLogsListInputV1, 'serviceName' | 'severityNumber'>;
export type TelemetryCaptureListFilters = TelemetryCaptureLogSelection & Readonly<{
  appLlmCalls?: TelemetryAppLlmCallSelection;
  endpoint?: DatabaseCaptureEndpointCursorV1;
}>;

/** Both capture surfaces navigate an endpoint through the same selected Trace-list operand. */
export function useTelemetryCaptureEndpointSelection(reads: TelemetryCaptureReads | null, active: boolean) {
  const [selected, setSelected] = React.useState<Readonly<{
    reads: TelemetryCaptureReads | null; endpoint: DatabaseCaptureEndpointCursorV1;
  }> | null>(null);
  const endpoint = active && selected?.reads === reads ? selected.endpoint : null;
  const filters = React.useMemo(() => endpoint ? { endpoint } : undefined, [endpoint]);
  const open = React.useCallback(({ serviceName, method, route }: DatabaseCaptureEndpointV1) => {
    setSelected({ reads, endpoint: { serviceName, method, route } });
  }, [reads]);
  const close = React.useCallback(() => setSelected(null), []);
  return { endpoint, filters, open, close };
}
export type TelemetryMetricsSelection = Readonly<{ serviceName?: string; serviceVersion?: string }>;
export type TelemetryCapturePage<Item, Cursor> = Readonly<{
  items: readonly Item[];
  nextCursor: Cursor | null;
}>;
export type TelemetryCaptureListPage =
  | (Readonly<{ list: 'endpoints'; hasCapturedRequests?: true }> & TelemetryCapturePage<DatabaseCaptureEndpointV1, DatabaseCaptureEndpointCursorV1>)
  | (Readonly<{ list: Exclude<TelemetryCaptureList, 'endpoints'> }> & TelemetryCapturePage<DatabaseCaptureSummaryV1, DatabaseCaptureCursorV1>);
export type TelemetryCaptureListSnapshot = Readonly<{
  page: TelemetryCaptureListPage;
  window: Readonly<{ since: number; until: number }>;
  coverage: DatabaseCaptureCoverageV1 | undefined;
}>;

function unreadableCapture() {
  const code = 'telemetry_unreadable';
  return new HappyError(code, false, { code });
}

function readTelemetryCaptureSnapshot(bytes: Uint8Array) {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw unreadableCapture();
  }
  const parsed = DatabaseCaptureResourceSnapshotV1Schema.safeParse(raw);
  if (!parsed.success) throw unreadableCapture();
  return parsed.data;
}

export function readTelemetryCaptureCostsSnapshot(bytes: Uint8Array) {
  const snapshot = readTelemetryCaptureSnapshot(bytes);
  if (snapshot.view !== 'costs') throw unreadableCapture();
  return settle({ success: true, data: snapshot.result });
}

export function readTelemetryCaptureMetricsSnapshot(bytes: Uint8Array) {
  const snapshot = readTelemetryCaptureSnapshot(bytes);
  if (snapshot.view !== 'metrics') throw unreadableCapture();
  return snapshot.result;
}

export function readTelemetryCaptureStatusSnapshot(bytes: Uint8Array) {
  const snapshot = readTelemetryCaptureSnapshot(bytes);
  if (snapshot.view !== 'status') throw unreadableCapture();
  return settle({ success: true, data: snapshot.result });
}

export function readTelemetryCaptureListSnapshot(list: TelemetryCaptureList, bytes: Uint8Array): TelemetryCaptureListSnapshot {
  const snapshot = readTelemetryCaptureSnapshot(bytes);
  if (snapshot.view !== list) throw unreadableCapture();
  if (!snapshot.window) throw unreadableCapture();
  const { window, coverage } = snapshot;
  if (snapshot.view === 'endpoints') {
    const { items, nextCursor, hasCapturedRequests } = settle({ success: true, data: snapshot.result });
    return { page: { list: snapshot.view, items, nextCursor: nextCursor ?? null,
      ...(hasCapturedRequests && { hasCapturedRequests }) }, window, coverage };
  }
  const { items, nextCursor } = settle({ success: true, data: snapshot.result });
  return { page: { list: snapshot.view, items, nextCursor: nextCursor ?? null }, window, coverage };
}

/** The place whose capture is read: an Environment on its collector, or one worktree checkout on its own Machine. */
export type TelemetryCaptureEnvironment = Readonly<{
  scope: ServerAccountScope;
  collectorMachineId: string;
}> & (
  | Readonly<{ environmentId: string; serverIdentityId: string; worktree?: undefined }>
  | Readonly<{ environmentId?: undefined; worktree: Readonly<{ projectId: string; workspaceId: string }> }>
);

/** The host's own result-row bound for one read; the collector pages beneath it. */
const PAGE_LIMIT = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;

function source(environment: TelemetryCaptureEnvironment): DatabaseCaptureSourceV1 {
  if (environment.worktree) {
    return {
      kind: 'worktree' as const,
      serverId: environment.scope.serverId,
      machineId: environment.collectorMachineId,
      projectId: environment.worktree.projectId,
      workspaceId: environment.worktree.workspaceId,
    };
  }
  return {
    kind: 'environment' as const,
    serverId: environment.serverIdentityId,
    environmentId: environment.environmentId,
  };
}

/** The Environment-bound capture reads one Telemetry tab makes, each one Action request on the collector. */
export function createTelemetryCaptureReads(
  invoke: TelemetryCaptureInvoke,
  environment: TelemetryCaptureEnvironment,
  readReceipts?: TelemetryReceiptsRead,
) {
  const address = { serverId: environment.serverIdentityId, environmentId: environment.environmentId };
  const call = async (
    actionId: TelemetryCaptureActionId,
    input: unknown,
    signal?: AbortSignal,
  ) => {
    const result = await invoke({
      scope: environment.scope,
      collectorMachineId: environment.collectorMachineId,
      actionId,
      input,
      ...(signal ? { signal } : {}),
    });
    const failure = parseActionExecuteFailure(result);
    if (failure) throw createActionExecuteFailureError(failure);
    return result;
  };
  async function readComparison(
    operand: Readonly<{serviceName: string; measure: TelemetryKeyFlowMeasureV1}>
      | Readonly<{measure: {kind: 'product'}; funnelId?: string}>,
    windowMs: number,
    signal?: AbortSignal,
  ) {
    if (environment.worktree) throw unreadableCapture();
    const raw = await call(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1, {
      serverId: environment.serverIdentityId, environmentId: environment.environmentId, ...operand, windowMs,
    }, signal);
    const result = regressionCompareResultSchema.safeParse(raw);
    if (!result.success) throw unreadableCapture();
    return result.data;
  }
  type FindingDismissal = NonNullable<ReturnType<typeof buildProductionCaptureFindingDismissalInputV1>>;
  const window = (since: number, until: number) => ({ since, until });
  return {
    targetMachineId: environment.collectorMachineId,
    analyticsViewSource: environment.worktree ? null : { scope: environment.scope, address },
    supportsProductPrivacyActions: !environment.worktree,
    analyticsLiveReference(): PluginUiTelemetryCaptureReadReferenceV1 | null {
      if (environment.worktree) return null;
      return {
        hostRead: 'telemetry.capture',
        input: {
          action: parseQualifiedPluginActionId(TELEMETRY_EVENTS_LIVE_ACTION_ID_V1)!,
          input: { serverId: environment.serverIdentityId, environmentId: environment.environmentId },
        },
      };
    },
    async productReceipts(signal?: AbortSignal) {
      if (!readReceipts || environment.worktree) return [];
      return (await readProductDeploymentReceiptPage(readReceipts, {
        serverId: environment.scope.serverId, environmentId: environment.environmentId, state: 'succeeded',
      }, signal)).items;
    },
    /** `funnelId` compares that named funnel's conversion; null compares the Environment's first funnel. */
    compareProduct(windowMs: number, funnelId: string | null, signal?: AbortSignal) {
      return readComparison({ measure: { kind: 'product' },
        ...(funnelId === null ? {} : { funnelId }),
      }, windowMs, signal);
    },
    compareService(serviceName: string, measure: TelemetryKeyFlowMeasureV1, windowMs: number, signal?: AbortSignal) {
      return readComparison({ serviceName, measure }, windowMs, signal);
    },
    listReference(list: TelemetryCaptureList, windowMs: number, filters?: TelemetryCaptureListFilters): PluginUiTelemetryCaptureReadReferenceV1 {
      return {
        hostRead: 'telemetry.capture',
        input: {
          action: parseQualifiedPluginActionId(DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1[list])!,
          input: { source: source(environment), page: { limit: PAGE_LIMIT }, ...filters },
        },
        windowMs,
      };
    },
    costsReference(selection: TelemetryAppLlmCallSelection, windowMs: number): PluginUiTelemetryCaptureReadReferenceV1 {
      return {
        hostRead: 'telemetry.capture',
        input: {
          action: parseQualifiedPluginActionId(TELEMETRY_COSTS_READ_ACTION_ID_V1)!,
          input: { source: source(environment), ...selection, granularity: telemetryCostsGranularity(windowMs), groupByRoute: true },
        },
        windowMs,
      };
    },
    metricsReference(selection: TelemetryMetricsSelection, windowMs: number): PluginUiTelemetryCaptureReadReferenceV1 {
      return {
        hostRead: 'telemetry.capture',
        input: {
          action: parseQualifiedPluginActionId(TELEMETRY_METRICS_READ_ACTION_ID_V1)!,
          input: { view: 'overview', serverId: source(environment).serverId,
            ...(environment.environmentId === undefined ? {} : { environmentId: environment.environmentId }), ...selection },
        },
        windowMs,
      };
    },
    statusReference(): PluginUiTelemetryCaptureReadReferenceV1 {
      return {
        hostRead: 'telemetry.capture',
        input: { action: parseQualifiedPluginActionId(DATABASE_CAPTURE_STATUS_ACTION_ID_V1)!, input: { source: source(environment) } },
      };
    },
    async clear() {
      return settle(DatabaseCaptureClearResultV1Schema.safeParse(
        await call(DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, { source: source(environment) }),
      ));
    },
    /** A worktree's Project Capture switch on its Machine (P5 Q3). */
    async configure(enabled: boolean): Promise<TelemetryCaptureConfigureOutcome> {
      if (!environment.worktree) throw new HappyError('telemetry_unavailable', false, { code: 'telemetry_unavailable' });
      const project = { serverId: environment.scope.serverId, machineId: environment.collectorMachineId,
        projectId: environment.worktree.projectId };
      const result = await call(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled });
      const approval = ActionApprovalRequestCreatedResultSchema.safeParse(result);
      if (approval.success) return { kind: 'approval_pending', artifactId: approval.data.artifactId };
      return { kind: 'configured', enabled: settle(DatabaseCaptureConfigureResultV1Schema.safeParse(result)).enabled };
    },
    async status(signal?: AbortSignal) {
      return settle(
        DatabaseCaptureStatusResultV1Schema.safeParse(
          await call(DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source: source(environment) }, signal),
        ),
      );
    },
    async endpoints(
      since: number,
      until: number,
      before: DatabaseCaptureEndpointCursorV1 | null,
      signal?: AbortSignal,
    ): Promise<
      TelemetryCapturePage<
        DatabaseCaptureEndpointV1,
        DatabaseCaptureEndpointCursorV1
      >
    > {
      const page = settle(
        DatabaseCaptureEndpointsListResultV1Schema.safeParse(
          await call(
            DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
            {
              source: source(environment),
              page: { limit: PAGE_LIMIT, ...(before ? { before } : {}) },
              ...window(since, until),
            },
            signal,
          ),
        ),
      );
      return { items: page.items, nextCursor: page.nextCursor ?? null };
    },
    async endpointFinding(endpoint: DatabaseCaptureEndpointCursorV1, since: number, until: number, signal: AbortSignal) {
      const result = settle(DatabaseCaptureEndpointsListResultV1Schema.safeParse(await call(
        DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
        { source: source(environment), page: { limit: 1 }, endpoint, ...window(since, until) }, signal,
      )));
      return result.finding;
    },
    async summaries(
      list: Exclude<TelemetryCaptureList, 'endpoints'>,
      since: number,
      until: number,
      before: DatabaseCaptureCursorV1 | null,
      signal?: AbortSignal,
      filters?: TelemetryCaptureListFilters,
    ): Promise<
      TelemetryCapturePage<DatabaseCaptureSummaryV1, DatabaseCaptureCursorV1>
    > {
      const input = {
        source: source(environment),
        page: { limit: PAGE_LIMIT, ...(before ? { before } : {}) },
        ...window(since, until),
        ...filters,
      };
      const raw = await call(
        DATABASE_CAPTURE_LIST_ACTION_BY_VIEW_V1[list],
        input,
        signal,
      );
      const schema =
        list === 'traces'
          ? DatabaseCaptureTracesListResultV1Schema
          : list === 'logs'
            ? DatabaseCaptureLogsListResultV1Schema
            : DatabaseCaptureQueriesListResultV1Schema;
      const page = settle(schema.safeParse(raw));
      return { items: page.items, nextCursor: page.nextCursor ?? null };
    },
    /** Retained individual calls for the LLM calls view; each row keeps its own Trace detail operand. */
    async appLlmCalls(
      selection: TelemetryAppLlmCallSelection,
      since: number,
      until: number,
      before: DatabaseCaptureCursorV1 | null,
      signal?: AbortSignal,
    ) {
      const input = { source: source(environment), page: { limit: PAGE_LIMIT, ...(before ? { before } : {}) },
        ...window(since, until), appLlmCalls: selection };
      const result = settle(DatabaseCaptureTracesListResultV1Schema.safeParse(
        await call(DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, input, signal),
      ));
      return { items: result.items, nextCursor: result.nextCursor ?? null };
    },
    async readFindingDismissal(input: FindingDismissal, signal: AbortSignal) {
      const result = settle(DatabaseFindingReadResultV1ProtocolSchema.safeParse(
        await call(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1, input, signal),
      ));
      if (!('dismissed' in result)) throw unreadableCapture();
      return result.dismissed;
    },
    async dismissFinding(input: FindingDismissal, signal: AbortSignal) {
      settle(DatabaseFindingDismissResultV1ProtocolSchema.safeParse(
        await call(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1, input, signal),
      ));
    },
    async trace(
      traceId: string,
      signal?: AbortSignal,
      workflowFindingId?: string,
    ) {
      const traceRead = { source: source(environment), traceId, page: { limit: PAGE_LIMIT },
        ...(workflowFindingId === undefined ? {} : { workflowFindingId }) };
      return settle(DatabaseCaptureTraceGetResultV1Schema.safeParse(
        await call(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, traceRead, signal),
      ));
    },
    /**
     * One analytics Action on the collector, admitted once by its owner (`admitTelemetryRead`); a result this build
     * cannot read is the same typed `telemetry_unavailable` the capture reads raise.
     */
    async productOverview(input: TelemetryProductOverviewInput, signal?: AbortSignal) {
      if (environment.worktree) throw new HappyError('telemetry_unavailable', false, { code: 'telemetry_unavailable' });
      const raw = await call(TELEMETRY_EVENTS_OVERVIEW_ACTION_ID_V1, { ...input, ...address }, signal);
      const parsed = HostedAnalyticsOverviewResultV1Schema.safeParse(raw);
      if (!parsed.success) throw new HappyError('telemetry_unavailable', false, { code: 'telemetry_unavailable' });
      return parsed.data;
    },
    async analytics<K extends TelemetryAnalyticsRead>(kind: K, input: TelemetryAnalyticsInput<K>, signal?: AbortSignal): Promise<TelemetryAnalyticsResult<K>> {
      if (environment.worktree) throw new HappyError('telemetry_unavailable', false, { code: 'telemetry_unavailable' });
      const raw = await call(TELEMETRY_ANALYTICS_ACTION_IDS[kind], { ...input, ...address }, signal);
      const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1[kind].result.safeParse(raw);
      if (!parsed.success) throw new HappyError('telemetry_unavailable', false, { code: 'telemetry_unavailable' });
      return parsed.data as TelemetryAnalyticsResult<K>;
    },
    /** A captured query's detail, only when the person opens it. */
    async query(id: string, signal?: AbortSignal) {
      return settle(
        DatabaseCaptureQueryGetResultV1Schema.safeParse(
          await call(
            DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
            {
              source: source(environment),
              id,
            },
            signal,
          ),
        ),
      );
    },
    /** A cut log line's whole body, only when the person opens it. */
    async logBody(id: string, signal?: AbortSignal) {
      const read = settle(
        DatabaseCaptureQueryGetResultV1Schema.safeParse(
          await call(
            DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
            {
              source: source(environment),
              id,
              kind: 'log',
            },
            signal,
          ),
        ),
      );
      return projectCapturedLogBody(read.detail);
    },
  };
}

type TelemetryProductOverviewInput = Omit<ReturnType<typeof HostedAnalyticsOverviewInputV1Schema.parse>, 'serverId' | 'environmentId'>;
export type TelemetryCaptureReads = ReturnType<typeof createTelemetryCaptureReads>;

const HOSTED_ANALYTICS_OPERATIONS: Readonly<Partial<Record<TelemetryAnalyticsRead, HostedAnalyticsQueryOperationV1>>> = {
  names: 'names',
  properties: 'properties',
  trend: 'trend',
  breakdown: 'breakdown',
  retention: 'retention',
  live: 'live',
  funnelRead: 'funnel',
};

async function defaultQueryHostedAnalytics(
  request: Parameters<HostedAnalyticsQuery>[0],
): Promise<unknown> {
  const execute = scopedHomeActionExecutor(request.scope);
  const result = await execute(
    DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1,
    { operation: request.operation, input: request.input },
    { surface: 'ui', authority: 'present_user', ...(request.signal ? { signal: request.signal } : {}) },
  );
  if (!result.ok) throw createActionExecuteFailureError(result);
  return HostedAnalyticsQueryResultV1Schema.parse(result.result).result;
}

/**
 * Product Analytics reader for Environments backed by Happier Cloud Hosted Analytics (`/v1/hosted/analytics/query`)
 * without a self-hosted collector Machine. Reuses the exact same `ProductAnalyticsTab` contract.
 */
export function createHostedAnalyticsReads(
  environment: Readonly<{
    scope: ServerAccountScope;
    serverIdentityId: string;
    environmentId: string;
    /** Decrypted local funnel definition from the opened Environment Artifact (`null` when none is saved yet). */
    telemetryFunnel?: TelemetryAnalyticsResult<'funnelRead'>['definition'];
    servingDeploymentId?: string | null | undefined;
  }>,
  options?: Readonly<{
    queryHostedAnalytics?: HostedAnalyticsQuery;
    readReceipts?: TelemetryReceiptsRead;
    writeFunnel?: (patch: ReturnType<typeof resolveFunnelPatch>, signal?: AbortSignal) => Promise<void>;
  }>,
): TelemetryCaptureReads {
  const query = options?.queryHostedAnalytics ?? defaultQueryHostedAnalytics;
  const unsupported = () => Promise.reject(new HappyError('hosted_analytics_only', false, { code: 'hosted_analytics_only' }));
  const readReceipts: TelemetryReceiptsRead = options?.readReceipts ?? (async (input, signal) => {
    const result = await scopedHomeActionExecutor(environment.scope)(
      DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, input, { surface: 'ui', authority: 'present_user', signal },
    );
    return result.ok ? result.result : result;
  });
  const address = { serverId: environment.serverIdentityId, environmentId: environment.environmentId };
  function executeQuery(operation: HostedAnalyticsQueryOperationV1, input: object, signal?: AbortSignal) {
    return query({
      scope: environment.scope,
      operation,
      input: { ...input, ...address },
      signal,
    });
  }
  type FunnelRead = TelemetryAnalyticsInput<'funnelRead'>;
  type Funnel = ReturnType<typeof resolveDeploymentTelemetryFunnelsV1>[number];
  async function readFunnel(active: Funnel, input: Omit<FunnelRead, 'funnelId'>, signal?: AbortSignal) {
    const steps = active.steps.map(step => (
      step.propertyFilter
        ? { event: step.event, propertyFilter: { key: step.propertyFilter.key, value: step.propertyFilter.value } }
        : { event: step.event }
    ));
    const raw = await executeQuery('funnel', { ...input, steps }, signal);
    const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.result.safeParse(raw);
    if (!parsed.success) throw unreadableCapture();
    return parsed.data;
  }
  return {
    targetMachineId: '',
    analyticsViewSource: { scope: environment.scope, address },
    supportsProductPrivacyActions: true,
    statusReference: () => null,
    listReference: () => null,
    costsReference: () => null,
    metricsReference: () => null,
    analyticsLiveReference: () => null,
    status: unsupported,
    configure: unsupported,
    clear: unsupported,
    list: unsupported,
    costs: unsupported,
    metrics: unsupported,
    compareService: unsupported,
    async productReceipts(signal) {
      return (await readProductDeploymentReceiptPage(readReceipts, {
        serverId: environment.scope.serverId, environmentId: environment.environmentId, state: 'succeeded',
      }, signal)).items;
    },
    async compareProduct(windowMs, funnelId, signal) {
      const invokedAtMs = Date.now();
      const address = { serverId: environment.scope.serverId, environmentId: environment.environmentId };
      const execute = scopedHomeActionExecutor(environment.scope);
      const resolved = await resolveDeploymentRegression({
        invokedAtMs, windowMs, servingDeploymentId: environment.servingDeploymentId,
        readPage: cursor => readProductDeploymentReceiptPage(readReceipts, {
          ...address, state: 'succeeded', orderBy: 'settledAt', ...(cursor ? { cursor } : {}),
        }, signal),
        async readSource(deploymentId) {
          const result = await execute(DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, { ...address, deploymentId, projection: 'investigation' },
            { surface: 'ui', authority: 'present_user', signal });
          requireActionSuccess(result);
          const receipt = DeploymentReceiptGetResultV1Schema.parse(result.result);
          if (!receipt.ok) throw new HappyError(receipt.error, false, { code: receipt.error });
          const investigation = receipt.investigation;
          if (!investigation?.sourceLabel) return undefined;
          return {
            label: investigation.sourceLabel,
            ...(investigation.source?.kind === 'repository' ? { projectSourceId: investigation.source.projectSourceId } : {}),
          };
        },
      });
      if ('status' in resolved) return resolved;
      const funnels = resolveDeploymentTelemetryFunnelsV1(environment.telemetryFunnel);
      const active = funnelId === null ? funnels[0] : funnels.find(funnel => funnel.id === funnelId);
      return compareProductRegression({
        resolved, kind: 'product', invokedAtMs, funnelRequested: funnelId !== null,
        readTrend: async window => TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.result.parse(await executeQuery('trend', window, signal)),
        readProductWindow: async window => HostedAnalyticsOverviewResultV1Schema.parse(await executeQuery(
          'overview', { ...window, limit: productAnalyticsBreakdownLimit }, signal,
        )),
        readFunnel: active && (window => readFunnel(active, window, signal)),
      });
    },
    async productOverview(input, signal) {
      return HostedAnalyticsOverviewResultV1Schema.parse(await executeQuery('overview', input, signal));
    },
    appLlmCalls: unsupported,
    readFindingDismissal: unsupported,
    dismissFinding: unsupported,
    trace: unsupported,
    query: unsupported,
    logBody: unsupported,
    async analytics<K extends TelemetryAnalyticsRead>(
      kind: K,
      input: TelemetryAnalyticsInput<K>,
      signal?: AbortSignal,
    ): Promise<TelemetryAnalyticsResult<K>> {
      if (kind === 'export' || kind === 'deleteActor') {
        const actionId = kind === 'export'
          ? DEPLOYMENT_ENVIRONMENT_ANALYTICS_EXPORT_ACTION_ID_V1
          : DEPLOYMENT_ENVIRONMENT_ANALYTICS_DELETE_ACTOR_ACTION_ID_V1;
        const result = await scopedHomeActionExecutor(environment.scope)(
          actionId, { operation: kind, input: { ...input, ...address } },
          { surface: 'ui', authority: 'present_user', signal },
        );
        requireActionSuccess(result, actionId);
        const schema = kind === 'export' ? HostedAnalyticsExportResultV1Schema : HostedAnalyticsDeleteActorResultV1Schema;
        return schema.parse(result.result).result as TelemetryAnalyticsResult<K>;
      }
      if (kind === 'funnelSet' && options?.writeFunnel) {
        try {
          const patch = resolveFunnelPatch(input as TelemetryAnalyticsInput<'funnelSet'>, environment.telemetryFunnel ?? null);
          await options.writeFunnel(patch, signal);
          return { ok: true } as TelemetryAnalyticsResult<K>;
        } catch (error) {
          if (isPluginError(error)) throw new HappyError(error.code, false, { code: error.code, cause: error });
          throw error;
        }
      }
      const operation = HOSTED_ANALYTICS_OPERATIONS[kind];
      if (!operation) throw new HappyError('telemetry_unavailable', false, { code: 'telemetry_unavailable' });
      if (kind === 'funnelRead' && environment.telemetryFunnel !== undefined) {
        const definition = environment.telemetryFunnel;
        const funnels = resolveDeploymentTelemetryFunnelsV1(definition);
        const { funnelId, ...rest } = input as TelemetryAnalyticsInput<'funnelRead'>;
        const active = funnelId === undefined ? funnels[0] : funnels.find(funnel => funnel.id === funnelId);
        if (!active && funnelId !== undefined) {
          throw new HappyError('funnel_not_found', false, { code: 'funnel_not_found' });
        }
        if (!active) {
          return { definition, funnels, steps: [] } as TelemetryAnalyticsResult<K>;
        }
        const result = await readFunnel(active, rest, signal);
        return { ...result, definition, activeFunnelId: active.id, funnels } as TelemetryAnalyticsResult<K>;
      }
      const raw = await executeQuery(operation, input, signal);
      const parsed = TELEMETRY_ANALYTICS_SCHEMAS_V1[kind].result.safeParse(raw);
      if (!parsed.success) throw new HappyError('telemetry_unavailable', false, { code: 'telemetry_unavailable' });
      return parsed.data as TelemetryAnalyticsResult<K>;
    },
  };
}
