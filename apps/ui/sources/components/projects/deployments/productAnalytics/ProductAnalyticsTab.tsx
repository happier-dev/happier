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
import { t, usePreferredLanguage } from '@/text';
import { canDownloadWebFile, downloadWebFile } from '@/sync/runtime/files/downloadWebFile';
import type { NativeCacheFileShareResult } from '@/sync/runtime/files/nativeCacheFileSink';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';
import { deploymentEnvironmentRoute } from '../deploymentNavigation';
import type { TelemetryCaptureReads } from '../telemetryCaptureReads';
import { telemetryCaptureFailure } from '../telemetryCaptureReads';
import type { ProductBreakdownSegment } from './ProductBreakdownCard';
import type { ProductEventsEndpoint } from './ProductEventsSnippet';
import type { ProductFunnelStatus } from './ProductFunnelCard';
import { ProductAnalyticsView } from './ProductAnalyticsView';
import { ProductDeploymentDiff } from './ProductDeploymentDiff';
import { readProductFilterRouteParam } from './productAnalyticsModel';
import type {
  ProductAnalyticsData,
  ProductDeployImpact,
  ProductDeployMarker,
  ProductFilter,
  ProductFunnelEdit,
  ProductKpi,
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
  productViewQuery,
  type ProductViewChoice,
  readProductAnalytics,
  readProductBreakdown,
  readProductEventNames,
  readProductFunnel,
  readProductImpact,
  readProductLiveSnapshot,
  readProductMarkers,
  readProductPropertyChoices,
  type ReadProductPropertyChoices,
  readProductReleaseNames,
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
const EMPTY_CONVERSION: ProductKpi = { id: 'conversionRate', value: null, previous: null, spark: [] };
const READING_CONVERSION: ProductKpi = { ...EMPTY_CONVERSION, reading: true };
const FUNNEL_READING: ProductFunnelStatus = { kind: 'reading' };
const RETENTION_READING: ProductRetentionState = Object.freeze({ kind: 'reading' });
const LIVE_PROJECTION = { decode: ({ bytes }: { bytes: Uint8Array }) => readProductLiveSnapshot(bytes) };

type ProductSelection = Readonly<{
  source: TelemetryCaptureReads;
  windowMs: number;
  filters: readonly ProductFilter[];
}>;
type FunnelSelection = Readonly<{ product: ProductSelection; funnelId: string | null }>;
type ReadFailure = Readonly<{ code: string; detail?: string }>;

function projectProductReadFailure(error: unknown): ReadFailure {
  const diagnosed = telemetryCaptureFailure(error);
  return { code: diagnosed.code, detail: formatActionFailureDetails(diagnosed) };
}
type ProductRead<Selection, Value> = Readonly<{ selection: Selection }> & (
  | Readonly<{ kind: 'ready'; value: Value; observationInterrupted?: true; failure?: ReadFailure }>
  | Readonly<{ kind: 'failed'; failure: ReadFailure }>
);
type FunnelValue = Awaited<ReturnType<typeof readProductFunnel>>;
type FunnelRead = ProductRead<FunnelSelection, FunnelValue> & Readonly<{ catalog?: FunnelValue['funnels'] }>;
type OverviewRead = Awaited<ReturnType<typeof readProductAnalytics>> & Readonly<{
  query: { now: number; windowMs: number; filters: readonly ProductFilter[] };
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
 * The Environment's Telemetry → Product tab keeps the last read of the current selection on screen while it refreshes.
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
    watchFailure?: { code: string; retry: () => void };
    offlineSince?: number | null;
    collectorReadiness: ProductReadiness | null;
    lifetime?: ServerAccountScopeLifetime | null;
    projectSourceId?: string;
    environmentId?: string;
    createResourceClient?: MachineResourceClientFactory;
    servingDeploymentId?: string | null;
    endpoint: ProductEventsEndpoint;
    canEditFunnel: boolean;
    onReloadEnvironment?: () => void;
  }>,
) {
  const language = usePreferredLanguage();
  const { reads, active, refreshKey, collectorReadiness, offlineSince = null } = props;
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
  const [overviewPending, startOverviewRefresh] = React.useTransition();
  const [overviewResult, setOverviewResult] = React.useState<ProductRead<ProductSelection, OverviewRead> | null>(null);
  const [funnelResult, setFunnelResult] = React.useState<FunnelRead | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  const [funnelAttempt, setFunnelAttempt] = React.useState(0);
  // The funnel the person chose; null reads the Environment's first. Only the funnel read follows it.
  const [funnelId, setFunnelId] = React.useState<string | null>(null);
  const [retentionResult, setRetentionResult] = React.useState<ProductRead<
    Pick<ProductSelection, 'source' | 'filters'>, ProductRetention
  > | null>(null);
  const [retentionAttempt, setRetentionAttempt] = React.useState(0);
  const [liveOpen, setLiveOpen] = React.useState(false);
  const [hostedLive, setHostedLive] = React.useState<ProductLiveNow | null>(null);
  const [hostedLiveFailure, setHostedLiveFailure] = React.useState<string | null>(null);
  const [hostedLiveAttempt, setHostedLiveAttempt] = React.useState(0);
  const windowMs = props.window.ms;
  const selection = React.useMemo(() => ({ source: reads, windowMs, filters }), [reads, windowMs, filters]);
  const funnelSelection = React.useMemo(() => ({ product: selection, funnelId }), [selection, funnelId]);
  const retentionSelection = React.useMemo(() => ({ source: reads, filters }), [reads, filters]);
  const overview = overviewResult?.selection === selection ? overviewResult : null;
  const selectedFunnel = funnelResult?.selection === funnelSelection ? funnelResult : null;
  // Keep the observed values. Presence recovery alone cannot restore comparisons on an interrupted read.
  if (offlineSince !== null) {
    if (overview?.kind === 'ready' && !overview.observationInterrupted) {
      setOverviewResult({ ...overview, observationInterrupted: true });
    }
    if (selectedFunnel?.kind === 'ready' && !selectedFunnel.observationInterrupted) {
      setFunnelResult({ ...selectedFunnel, observationInterrupted: true });
    }
  }
  const read = overview?.kind === 'ready' ? overview.value : null;
  const funnel = selectedFunnel?.kind === 'ready' ? selectedFunnel.value : null;
  const failure = props.watchFailure ?? overview?.failure ?? null;
  const funnelStatus = React.useMemo<ProductFunnelStatus | undefined>(() => {
    if (!selectedFunnel) return FUNNEL_READING;
    if (selectedFunnel.kind === 'failed') return { kind: 'failed', ...selectedFunnel.failure };
  }, [selectedFunnel]);
  const retryFunnel = React.useCallback(() => setFunnelAttempt((value) => value + 1), []);
  const presentedRefreshKey = active ? refreshKey : undefined;
  const hasHostedUpdates = !reads.targetMachineId && props.refreshRevision !== undefined;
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
  }, [reads, active, servingDeploymentId, attempt, language]);
  const readOverview = React.useCallback(async (lastEventAt: number | null, signal: AbortSignal) => {
    const query = { now: Date.now(), windowMs: selection.windowMs, filters: selection.filters };
    try {
      const next = await readProductAnalytics(selection.source, {
        ...query, lastEventAt, collectorReadiness, signal,
      });
      if (signal.aborted) return;
      setOverviewResult({ selection, kind: 'ready', value: { ...next, query } });
    } catch (error) {
      if (!signal.aborted) {
        const failure = projectProductReadFailure(error);
        setOverviewResult((current) => current?.selection === selection && current.kind === 'ready'
          ? { ...current, observationInterrupted: true, failure }
          : { selection, kind: 'failed', failure });
      }
    }
  }, [selection, attempt, collectorReadiness]);
  useProductAnalyticsRead(presentedRefreshKey, props.refreshRevision, React.useCallback((lastEventAt, signal) => {
    const pending = readOverview(lastEventAt, signal);
    startOverviewRefresh(() => pending);
    return pending;
  }, [readOverview, startOverviewRefresh]));
  useProductAnalyticsRead(presentedRefreshKey, props.refreshRevision, React.useCallback(async (_lastEventAt, signal) => {
    const { product, funnelId } = funnelSelection;
    try {
      const next = await readProductFunnel(product.source, {
        now: Date.now(), windowMs: product.windowMs, filters: product.filters,
      }, funnelId, signal);
      if (signal.aborted) return;
      setFunnelResult({ selection: funnelSelection, kind: 'ready', value: next, catalog: next.funnels });
    } catch (error) {
      if (!signal.aborted) {
        const failure = projectProductReadFailure(error);
        setFunnelResult((current) => ({
          selection: funnelSelection,
          kind: 'failed',
          failure,
          catalog: current?.selection.product.source === product.source ? current.catalog : undefined,
        }));
      }
    }
  }, [funnelSelection, attempt, funnelAttempt, collectorReadiness]));
  // Active-user counts can change within a UTC day. Follow the selected source's existing push while receiving.
  const sourceObserved = overviewResult?.kind === 'ready' && overviewResult.selection.source === reads
    && overviewResult.value.data.readiness === 'receiving';
  const receiving = sourceObserved || (collectorReadiness !== 'redeploy_required' && typeof refreshKey === 'number');
  useProductAnalyticsRead(receiving ? presentedRefreshKey : undefined, props.refreshRevision,
    React.useCallback(async (_lastEventAt, signal) => {
      try {
        const value = await readProductRetention(retentionSelection.source, {
          now: Date.now(), filters: retentionSelection.filters,
        }, signal);
        if (!signal.aborted) setRetentionResult({ selection: retentionSelection, kind: 'ready', value });
      } catch (error) {
        if (signal.aborted) return;
        const failure = { code: telemetryCaptureFailure(error).code };
        setRetentionResult({ selection: retentionSelection, kind: 'failed', failure });
      }
    }, [retentionSelection, attempt, retentionAttempt]));
  const retentionState = React.useMemo<ProductRetentionState>(() => {
    if (retentionResult?.selection !== retentionSelection) return RETENTION_READING;
    return retentionResult.kind === 'ready' ? { kind: 'ready', retention: retentionResult.value }
      : { kind: 'failed', code: retentionResult.failure.code };
  }, [retentionResult, retentionSelection]);
  const onRetentionRetry = React.useCallback(() => setRetentionAttempt((value) => value + 1), []);
  const readBreakdown = React.useCallback((segment: ProductBreakdownSegment, signal: AbortSignal, retry?: boolean, offset?: number) =>
    read ? readProductBreakdown(reads, read.query, segment, read.visitors, signal,
      retry || offset ? undefined : read.initialBreakdowns, offset) : null,
  [reads, read]);
  const releaseSelection = read?.query;
  const readReleaseNames = React.useCallback((signal: AbortSignal) =>
    releaseSelection ? readProductReleaseNames(reads, releaseSelection, signal) : Promise.resolve([]),
  [reads, releaseSelection]);
  const readPropertyChoices = React.useCallback<ReadProductPropertyChoices>((key, offset, signal) =>
    releaseSelection
      ? readProductPropertyChoices(reads, releaseSelection, key, offset, signal)
      : Promise.resolve({ choices: [], nextOffset: null }),
  [reads, releaseSelection]);
  const readEventNames = React.useCallback((signal: AbortSignal) =>
    readProductEventNames(reads, { now: read?.query.now ?? Date.now(), windowMs }, signal),
  [reads, read, windowMs]);
  // The chosen funnel reads as active at once; its bars follow when its read lands.
  const activeFunnelId = funnelId ?? funnel?.activeFunnelId ?? null;
  const impactScope = React.useMemo(() => ({ reads, windowMs, activeFunnelId, servingDeploymentId }),
    [reads, windowMs, activeFunnelId, servingDeploymentId]);
  const readImpact = React.useCallback((marker: ProductDeployMarker) =>
    readProductImpact(impactScope.reads, marker, markers, impactScope.windowMs, impactScope.activeFunnelId),
  [impactScope, markers]);
  const renderCommitDiff = React.useCallback((impact: Extract<ProductDeployImpact, { kind: 'compared' }>) => {
    const repository = impact.repositoryComparison;
    if (!active || !lifetime || !repository) return null;
    return <ProductDeploymentDiff key={`${repository.projectSourceId}:${repository.beforeSha}:${repository.afterSha}`}
      projectSourceId={repository.projectSourceId} lifetime={lifetime}
      range={{ kind: 'revisionRange', baseOid: repository.beforeSha, headOid: repository.afterSha }} />;
  }, [active, lifetime]);
  const revision = funnel?.revision ?? 0;
  // Choices describe the Environment. Their measurements still belong to the exact read selection.
  const funnels = funnelResult?.selection.product.source === reads ? funnelResult.catalog : undefined;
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
      const until = read?.query.now ?? Date.now();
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
  const currentSelection = read?.query;
  const selectedFunnelDefinition = funnel?.funnels.find((item) => item.id === funnel.activeFunnelId);
  const onCreateView = React.useCallback(async (choice: ProductViewChoice) => {
    if (!currentSelection || !authoringSource || lifetime?.isCurrent() === false) return;
    const { scope, address } = authoringSource;
    const collectorMachineId = reads.targetMachineId;
    const view = productViewQuery({ selection: currentSelection, choice, address, collectorMachineId, funnel: selectedFunnelDefinition });
    if (!view) return;
    const execute = createFrontDoorUiActionExecutor(undefined, { serverId: scope.serverId, expectedAccountId: scope.accountId });
    const definition = {
      title: choice.kind === 'metric' ? t(`deploymentTelemetry.product.metrics.${choice.metric}`)
        : t(`deploymentTelemetry.product.cards.segments.${choice.segment}`),
      source: {
        kind: 'product-analytics',
        ...(collectorMachineId ? { collectorMachineId } : {}),
        query: view.query,
      },
      presentation: { kind: 'chart', measure: view.measure },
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
  }, [authoringSource, currentSelection, lifetime, reads.targetMachineId, selectedFunnelDefinition]);
  const overviewInterrupted = overview?.kind === 'ready' && overview.observationInterrupted;
  const funnelInterrupted = selectedFunnel?.kind === 'ready' && selectedFunnel.observationInterrupted;
  const conversion = funnel?.kpi ?? (funnelStatus?.kind === 'reading' ? READING_CONVERSION : EMPTY_CONVERSION);
  const kpis = React.useMemo(() => read ? [
    ...(overviewInterrupted ? read.data.kpis.map(kpi => ({ ...kpi, previous: null })) : read.data.kpis),
    funnelInterrupted ? { ...conversion, previous: null } : conversion,
  ] : null, [read, conversion, overviewInterrupted, funnelInterrupted]);
  const trend = React.useMemo(() => {
    if (!read) return null;
    if (!funnel || (!funnel.conversionBuckets.length && !funnel.previousConversionBuckets.length)) return read.data.trend;
    const conversionAt = new Map(funnel.conversionBuckets.map(bucket => [bucket.at, bucket.conversionFromStart]));
    const previousConversionAt = new Map(funnel.previousConversionBuckets.map(bucket => [bucket.at + windowMs, bucket.conversionFromStart]));
    return read.data.trend.map(bucket => ({
      ...bucket,
      values: { ...bucket.values, conversionRate: conversionAt.get(bucket.at) ?? null },
      previous: { ...bucket.previous, conversionRate: previousConversionAt.get(bucket.at) ?? null },
    }));
  }, [read, funnel, windowMs]);
  const liveNow = hasHostedUpdates ? hostedLive : live?.value ?? null;
  const observedUntil = offlineSince ?? (read && failure ? read.query.now : null);
  // One page object per real change: a Live now tick replaces only `live`, so the view's other inputs keep identity.
  const data = React.useMemo<ProductAnalyticsData | null>(() => read && kpis && trend
    ? { ...read.data, offlineSince: observedUntil, kpis, trend, funnel: funnel?.funnel ?? null, funnels, activeFunnelId, markers, live: liveNow }
    : null,
  [read, observedUntil, funnel, funnels, kpis, trend, activeFunnelId, markers, liveNow]);
  return (
    <ProductAnalyticsView
      data={data}
      refreshing={presentedRefreshKey !== undefined && overviewPending}
      failure={failure}
      onRetry={props.watchFailure?.retry ?? (() => setAttempt((value) => value + 1))}
      environmentName={props.environmentName}
      collectorName={props.collectorName}
      window={props.window}
      now={read?.query.now ?? Date.now()}
      filters={filters}
      onFiltersChange={setFilters}
      onOpenRelease={onOpenRelease}
      readImpact={readImpact}
      impactScope={impactScope}
      renderCommitDiff={renderCommitDiff}
      readBreakdown={active ? readBreakdown : undefined}
      readEventNames={active ? readEventNames : undefined}
      readReleaseNames={active ? readReleaseNames : undefined}
      readPropertyChoices={active ? readPropertyChoices : undefined}
      onLiveOpenChange={liveReference || hasHostedUpdates ? setLiveOpen : undefined}
      liveFailure={hasHostedUpdates ? hostedLiveFailure : live?.error ? live.error.code ?? 'telemetry_unavailable' : null}
      onLiveRetry={hasHostedUpdates ? retryHostedLive : live?.refresh}
      receiptFailure={receiptFailure}
      onSaveFunnel={props.canEditFunnel ? onSaveFunnel : null}
      onDeleteFunnel={props.canEditFunnel ? onDeleteFunnel : null}
      onReloadFunnel={onReloadFunnel}
      funnelStatus={funnelStatus}
      onRetryFunnel={retryFunnel}
      onSelectFunnel={onSelectFunnel}
      onExportEvents={reads.supportsProductPrivacyActions ? onExportEvents : null}
      onDeleteActor={props.canEditFunnel && reads.supportsProductPrivacyActions ? onDeleteActor : null}
      onCreateView={authoringSource && currentSelection ? onCreateView : undefined}
      retention={retentionState}
      onRetentionRetry={onRetentionRetry}
      endpoint={props.endpoint}
    />
  );
}
