import * as React from 'react';
import { Platform } from 'react-native';
import { createCoalescedScheduler, type CoalescedScheduler } from '@happier-dev/plugin-sdk/async';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS, ArtifactActionOutputSchemasV1 } from '@happier-dev/plugin-sdk/resources';
import type { AnalyticsViewDefinitionInputV1 } from '@happier-dev/database-protocol/v1';

import { useDestinationParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMachineServiceResource, type MachineResourceClientFactory } from '@/components/machines/resources/useMachineServiceResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorUiActionExecutor, readActionApprovalRequestCreatedError } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { canDownloadWebFile, downloadWebFile } from '@/sync/runtime/files/downloadWebFile';
import type { NativeCacheFileShareResult } from '@/sync/runtime/files/nativeCacheFileSink';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { deploymentEnvironmentRoute } from '../deploymentNavigation';
import type { TelemetryCaptureReads } from '../telemetryCaptureReads';
import { telemetryCaptureFailure } from '../telemetryCaptureReads';
import type { ProductBreakdownSegment } from './ProductBreakdownCard';
import type { ProductEventsEndpoint } from './ProductEventsSnippet';
import { ProductAnalyticsView } from './ProductAnalyticsView';
import { readProductFilterRouteParam } from './productAnalyticsModel';
import type {
  ProductAnalyticsData,
  ProductDeployMarker,
  ProductFilter,
  ProductFunnelEdit,
  ProductLiveNow,
  ProductReadiness,
  ProductRetention,
  ProductRetentionState,
} from './productAnalyticsModel';
import {
  deleteProductActor,
  deleteProductFunnel,
  exportProductEvents,
  projectProductLive,
  productTrendInput,
  productViewBreakdownInput,
  type ProductViewChoice,
  readProductAnalytics,
  readProductBreakdown,
  readProductEventNames,
  readProductFunnel,
  readProductImpact,
  readProductLiveSnapshot,
  readProductMarkers,
  readProductRetention,
  saveProductFunnel,
} from './productAnalyticsReads';

async function deliverProductExportFile(fileName: string, content: string, mimeType: string): Promise<NativeCacheFileShareResult['status']> {
  if (Platform.OS === 'web') {
    if (!canDownloadWebFile()) return 'unavailable';
    downloadWebFile(new Blob([content], { type: mimeType }), fileName);
    return 'shared';
  }
  const { shareNativeDownload } = await import('@/sync/runtime/files/nativeCacheFileSink');
  const result = await shareNativeDownload({ name: fileName, mimeType },
    sink => sink.writeBytes(new TextEncoder().encode(content)));
  return result.status === 'cache_unavailable' ? 'unavailable' : result.status;
}

const selectProductFilters = (params: Readonly<Record<string, string | string[] | undefined>>) =>
  typeof params.productFilters === 'string' ? params.productFilters : undefined;
const NO_MARKERS: readonly ProductDeployMarker[] = Object.freeze([]);
const RETENTION_READING: ProductRetentionState = Object.freeze({ kind: 'reading' });
const LIVE_PROJECTION = { decode: ({ bytes }: { bytes: Uint8Array }) => readProductLiveSnapshot(bytes) };

type Read = Awaited<ReturnType<typeof readProductAnalytics>> & Readonly<{
  source: TelemetryCaptureReads;
  selection: { now: number; windowMs: number; filters: readonly ProductFilter[] };
}>;

function useProductAnalyticsRead(
  refreshKey: number | null | undefined,
  refreshRevision: number | undefined,
  read: (lastEventAt: number | null, signal: AbortSignal) => Promise<void>,
) {
  const scheduler = React.useRef<CoalescedScheduler | null>(null);
  const latest = React.useRef<number | null>(null);
  const active = refreshKey !== undefined;
  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const current = createCoalescedScheduler({ drain: () => read(latest.current, controller.signal) });
    scheduler.current = current;
    return () => {
      scheduler.current = null;
      current.dispose();
      controller.abort();
    };
  }, [active, read]);
  React.useEffect(() => {
    if (refreshKey === undefined) return;
    latest.current = refreshKey;
    scheduler.current?.trigger();
  }, [read, refreshKey, refreshRevision]);
}

/**
 * The Environment's Telemetry → Product tab keeps the last read on screen while the next one runs.
 * Collector pushes during a read request one follow-up with the latest sample.
 */
export function ProductAnalyticsTab(
  props: Readonly<{
    reads: TelemetryCaptureReads;
    active: boolean;
    environmentName: string;
    collectorName: string;
    window: Readonly<{ label: string; ms: number }>;
    /** Undefined while the collector's first status is pending. Later changes are pushed. */
    refreshKey: number | null | undefined;
    refreshRevision?: number;
    collectorReadiness: ProductReadiness | null;
    lifetime?: ServerAccountScopeLifetime | null;
    projectSourceId?: string;
    environmentId?: string;
    createResourceClient?: MachineResourceClientFactory;
    servingDeploymentId?: string | null;
    endpoint: ProductEventsEndpoint;
    canEditFunnel: boolean;
    onReloadEnvironment?: () => void;
    canDeleteActor?: boolean;
  }>,
) {
  const { reads, active, refreshKey, collectorReadiness } = props;
  const canDeleteActor = props.canDeleteActor ?? props.canEditFunnel;
  const { servingDeploymentId, lifetime, projectSourceId, environmentId } = props;
  const [markers, setMarkers] = React.useState(NO_MARKERS);
  const [receiptFailure, setReceiptFailure] = React.useState<string | null>(null);
  const filterParam = useDestinationParamsSelector(selectProductFilters);
  const filters = React.useMemo(() => readProductFilterRouteParam(filterParam), [filterParam]);
  const { push, setParams } = useRouter();
  const setFilters = React.useCallback((next: readonly ProductFilter[]) => {
    setParams({ productFilters: next.length ? JSON.stringify(next) : undefined });
  }, [setParams]);
  const onOpenRelease = React.useCallback((marker: ProductDeployMarker) => {
    if (!lifetime?.isCurrent() || !projectSourceId || !environmentId) return;
    push(deploymentEnvironmentRoute({
      serverId: lifetime.scope.serverId, projectSourceId, environmentId, deploymentId: marker.id,
    }));
  }, [lifetime, projectSourceId, environmentId, push]);
  const [read, setRead] = React.useState<Read | null>(null);
  const [funnel, setFunnel] = React.useState<Awaited<ReturnType<typeof readProductFunnel>> | null>(null);
  const [funnelFailure, setFunnelFailure] = React.useState<Readonly<{ code: string }> | null>(null);
  const [failure, setFailure] = React.useState<Readonly<{
    code: string;
    detail?: string;
  }> | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [funnelAttempt, setFunnelAttempt] = React.useState(0);
  // The funnel the person chose; null reads the Environment's first. Only the funnel read follows it.
  const [funnelId, setFunnelId] = React.useState<string | null>(null);
  // Each retention result and failure keeps the filters it was read for, so one never stands in for another's.
  const [retention, setRetention] = React.useState<Readonly<{ filters: readonly ProductFilter[]; value: ProductRetention }> | null>(null);
  const [retentionFailure, setRetentionFailure] = React.useState<Readonly<{ filters: readonly ProductFilter[]; code: string }> | null>(null);
  const [retentionAttempt, setRetentionAttempt] = React.useState(0);
  const [liveOpen, setLiveOpen] = React.useState(false);
  const [hostedLive, setHostedLive] = React.useState<ProductLiveNow | null>(null);
  const [hostedLiveFailure, setHostedLiveFailure] = React.useState<string | null>(null);
  const [hostedLiveAttempt, setHostedLiveAttempt] = React.useState(0);
  const windowMs = props.window.ms;
  const selection = React.useMemo(() => ({ windowMs, filters, attempt, collectorReadiness }),
    [windowMs, filters, attempt, collectorReadiness]);
  const presentedRefreshKey = active ? refreshKey : undefined;
  const hasHostedUpdates = props.refreshRevision !== undefined;
  const liveReference = React.useMemo(() => reads.analyticsLiveReference(), [reads]);
  const live = useMachineServiceResource({
    accountLifetime: props.lifetime ?? null,
    reference: liveOpen ? liveReference : null,
    active: active && liveOpen,
    follow: true,
    targetMachineId: reads.targetMachineId,
    projection: LIVE_PROJECTION,
    createClient: props.createResourceClient,
  });
  useProductAnalyticsRead(liveOpen && hasHostedUpdates ? presentedRefreshKey : undefined, props.refreshRevision,
    React.useCallback(async (_lastEventAt, signal) => {
      try {
        const result = await reads.analytics('live', {}, signal);
        if (signal.aborted) return;
        setHostedLive(projectProductLive(result));
        setHostedLiveFailure(null);
      } catch (error) {
        if (!signal.aborted) setHostedLiveFailure(telemetryCaptureFailure(error).code);
      }
    }, [reads, hostedLiveAttempt]));
  const retryHostedLive = React.useCallback(() => setHostedLiveAttempt((value) => value + 1), []);
  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    readProductMarkers(reads, servingDeploymentId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setMarkers(next);
        setReceiptFailure(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setReceiptFailure(telemetryCaptureFailure(error).code);
      },
    );
    return () => controller.abort();
  }, [reads, active, servingDeploymentId, attempt]);
  useProductAnalyticsRead(presentedRefreshKey, props.refreshRevision, React.useCallback(async (lastEventAt, signal) => {
    const query = { now: Date.now(), windowMs: selection.windowMs, filters: selection.filters };
    try {
      const next = await readProductAnalytics(reads, {
        ...query, lastEventAt, collectorReadiness: selection.collectorReadiness, signal,
      });
      if (signal.aborted) return;
      setRead({ ...next, source: reads, selection: query });
      setFailure(null);
    } catch (error) {
      if (!signal.aborted) {
        const diagnosed = telemetryCaptureFailure(error);
        const detail = formatActionFailureDetails(diagnosed);
        setFailure(detail ? { code: diagnosed.code, detail } : { code: diagnosed.code });
      }
    }
  }, [reads, selection]));
  useProductAnalyticsRead(presentedRefreshKey, props.refreshRevision, React.useCallback(async (_lastEventAt, signal) => {
    try {
      const next = await readProductFunnel(reads, { ...selection, now: Date.now() }, funnelId, signal);
      if (signal.aborted) return;
      setFunnel(next);
      setFunnelFailure(null);
    } catch (error) {
      if (!signal.aborted) setFunnelFailure({ code: telemetryCaptureFailure(error).code });
    }
  }, [reads, selection, funnelAttempt, funnelId]));
  // Retention reads only once the Environment is receiving: beside the page's reads when the collector already pushed
  // an event, otherwise after the first read finds one. Onboarding and redeploy states read none.
  // 30-day daily cohorts do not change on every incoming event millisecond; bucket by UTC day instead.
  const receiving = collectorReadiness !== 'redeploy_required'
    && (typeof refreshKey === 'number' || read?.data.readiness === 'receiving');
  const retentionReady = refreshKey !== undefined;
  const retentionDay = typeof refreshKey === 'number' ? Math.floor(refreshKey / 86_400_000) : null;
  React.useEffect(() => {
    if (!active || !retentionReady || !receiving) return;
    const controller = new AbortController();
    readProductRetention(reads, { now: Date.now(), filters }, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setRetention({ filters, value: next });
        setRetentionFailure(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setRetentionFailure({ filters, code: telemetryCaptureFailure(error).code });
      },
    );
    return () => controller.abort();
  }, [reads, active, retentionReady, retentionDay, filters, receiving, attempt, retentionAttempt]);
  // A failed read shows as failed unless the cohorts on screen were read for those same filters (the last good read
  // of this selection); cohorts of another filter never mask it.
  const retentionState = React.useMemo<ProductRetentionState>(() =>
    retention?.filters === filters ? { kind: 'ready', retention: retention.value }
      : retentionFailure?.filters === filters ? { kind: 'failed', code: retentionFailure.code } : RETENTION_READING,
  [filters, retention, retentionFailure]);
  const onRetentionRetry = React.useCallback(() => setRetentionAttempt((value) => value + 1), []);
  const readBreakdown = React.useCallback((segment: ProductBreakdownSegment, signal: AbortSignal, retry?: boolean) =>
    read ? readProductBreakdown(reads, read.selection, segment, read.visitors, signal, retry ? undefined : read.initialBreakdowns) : null,
  [reads, read]);
  const readEventNames = React.useCallback((signal: AbortSignal) =>
    readProductEventNames(reads, { now: read?.selection.now ?? Date.now(), windowMs }, signal),
  [reads, read, windowMs]);
  // The chosen funnel reads as active at once; its bars follow when its read lands.
  const activeFunnelId = funnelId ?? funnel?.activeFunnelId ?? null;
  const readImpact = React.useCallback((marker: ProductDeployMarker) =>
    readProductImpact(reads, marker, markers, windowMs, activeFunnelId),
  [reads, markers, windowMs, activeFunnelId]);
  const revision = funnel?.revision ?? 0;
  const funnels = funnel?.funnels;
  const onSaveFunnel = React.useCallback(
    async (edit: ProductFunnelEdit) => {
      const saved = await saveProductFunnel(reads, revision, edit, funnels ?? []);
      if (edit.funnelId === null) setFunnelId(saved);
      setFunnelAttempt((value) => value + 1);
    },
    [reads, revision, funnels],
  );
  const onDeleteFunnel = React.useCallback(
    async (id: string) => {
      await deleteProductFunnel(reads, revision, id);
      if (id === activeFunnelId) setFunnelId(null);
      setFunnelAttempt((value) => value + 1);
    },
    [reads, revision, activeFunnelId],
  );
  const { onReloadEnvironment } = props;
  const onReloadFunnel = React.useCallback(() => {
    if (onReloadEnvironment) onReloadEnvironment();
    else setFunnelAttempt((value) => value + 1);
  }, [onReloadEnvironment]);
  // Choosing the funnel already measured reads nothing (null and its own id read the same funnel).
  const onSelectFunnel = React.useCallback(
    (id: string) => { if (id !== activeFunnelId) setFunnelId(id); },
    [activeFunnelId],
  );
  const onExportEvents = React.useCallback(
    async (format: 'ndjson' | 'json') => {
      const until = read?.selection.now ?? Date.now();
      const since = until - windowMs;
      const exported = await exportProductEvents(reads, { since, until, format });
      const content = exported.format === 'ndjson' ? exported.ndjson : JSON.stringify(exported.events, null, 2);
      const slug = props.environmentName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'environment';
      const fileName = `product-events-${slug}.${exported.format === 'ndjson' ? 'jsonl' : 'json'}`;
      const mimeType = exported.format === 'ndjson' ? 'application/x-ndjson;charset=utf-8' : 'application/json;charset=utf-8';
      const status = await deliverProductExportFile(fileName, content, mimeType);
      if (status !== 'shared') return { status };
      const count = exported.format === 'ndjson'
        ? (exported.ndjson.trim() ? exported.ndjson.trim().split('\n').length : 0)
        : exported.events.length;
      return { status, count, hasMore: exported.hasMore };
    },
    [reads, read, windowMs, props.environmentName],
  );
  const onDeleteActor = React.useCallback(
    async (actorId: string) => {
      const result = await deleteProductActor(reads, actorId);
      setAttempt((value) => value + 1);
      setFunnelAttempt((value) => value + 1);
      setRetentionAttempt((value) => value + 1);
      return result;
    },
    [reads],
  );
  const authoringSource = reads.analyticsViewSource;
  const currentSelection = read?.source === reads && read.selection.filters === filters
    && read.selection.windowMs === windowMs ? read.selection : null;
  const onCreateView = React.useCallback(async (choice: ProductViewChoice) => {
    if (!currentSelection || !authoringSource || lifetime?.isCurrent() === false) return;
    const { scope, address } = authoringSource;
    const execute = createFrontDoorUiActionExecutor(undefined, { serverId: scope.serverId, expectedAccountId: scope.accountId });
    const definition = {
      title: choice.kind === 'trend' ? t(`deploymentTelemetry.product.metrics.${choice.metric}`)
        : t(`deploymentTelemetry.product.cards.segments.${choice.segment}`),
      source: {
        kind: 'product-analytics',
        ...(reads.targetMachineId ? { collectorMachineId: reads.targetMachineId } : {}),
        query: choice.kind === 'trend'
          ? { operation: 'trend', input: { ...productTrendInput(currentSelection, choice.metric), ...address } }
          : { operation: 'breakdown', input: { ...productViewBreakdownInput(currentSelection, choice.segment), ...address } },
      },
      presentation: { kind: 'chart', measure: choice.kind === 'trend' && choice.metric === 'pageviews' ? 'events' : 'uniqueActors' },
    } satisfies AnalyticsViewDefinitionInputV1;
    try {
      ArtifactActionOutputSchemasV1['artifact.create'].parse(await execute(ACTION_INVOKE_ACTION_ID_V1, {
        action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create },
        input: definition,
      }));
      return 'saved' as const;
    } catch (error) {
      if (readActionApprovalRequestCreatedError(error)) return 'approval' as const;
      throw error;
    }
  }, [authoringSource, currentSelection, lifetime, reads.targetMachineId]);
  const kpis = React.useMemo(() => read && funnel ? [...read.data.kpis, funnel.kpi] : null, [read, funnel]);
  const trend = React.useMemo(() => {
    if (!read) return null;
    if (!funnel?.conversionBuckets.length) return read.data.trend;
    const conversionAt = new Map(funnel.conversionBuckets.map(bucket => [bucket.at, bucket.conversionFromStart]));
    return read.data.trend.map(bucket => ({
      ...bucket, values: { ...bucket.values, conversionRate: conversionAt.get(bucket.at) ?? null },
    }));
  }, [read, funnel]);
  const liveNow = hasHostedUpdates ? hostedLive : live?.value ?? null;
  // One page object per real change: a Live now tick replaces only `live`, so the view's other inputs keep identity.
  const data = React.useMemo<ProductAnalyticsData | null>(() => read && funnel && kpis && trend
    ? { ...read.data, kpis, trend, funnel: funnel.funnel, funnels: funnel.funnels, activeFunnelId, markers, live: liveNow }
    : null,
  [read, funnel, kpis, trend, activeFunnelId, markers, liveNow]);
  return (
    <ProductAnalyticsView
      data={data}
      failure={read && funnel ? null : failure ?? funnelFailure}
      onRetry={() => setAttempt((value) => value + 1)}
      environmentName={props.environmentName}
      collectorName={props.collectorName}
      window={props.window}
      now={read?.selection.now ?? Date.now()}
      filters={filters}
      onFiltersChange={setFilters}
      onOpenRelease={onOpenRelease}
      readImpact={readImpact}
      readBreakdown={active ? readBreakdown : undefined}
      readEventNames={active ? readEventNames : undefined}
      onLiveOpenChange={liveReference || hasHostedUpdates ? setLiveOpen : undefined}
      liveFailure={hasHostedUpdates ? hostedLiveFailure : live?.error ? live.error.code ?? 'telemetry_unavailable' : null}
      onLiveRetry={hasHostedUpdates ? retryHostedLive : live?.refresh}
      receiptFailure={receiptFailure}
      onSaveFunnel={props.canEditFunnel ? onSaveFunnel : null}
      onDeleteFunnel={props.canEditFunnel ? onDeleteFunnel : null}
      onReloadFunnel={onReloadFunnel}
      onSelectFunnel={onSelectFunnel}
      onExportEvents={reads.supportsProductPrivacyActions ? onExportEvents : null}
      onDeleteActor={canDeleteActor && reads.supportsProductPrivacyActions ? onDeleteActor : null}
      onCreateView={authoringSource && currentSelection ? onCreateView : undefined}
      retention={retentionState}
      onRetentionRetry={onRetentionRetry}
      endpoint={props.endpoint}
    />
  );
}
