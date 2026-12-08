import * as React from 'react';

import { useMachineServiceResource, type MachineResourceClientFactory } from '@/components/machines/resources/useMachineServiceResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { TelemetryCaptureReads } from '../telemetryCaptureReads';
import { telemetryCaptureFailure } from '../telemetryCaptureReads';
import type { ProductBreakdownSegment } from './ProductBreakdownCard';
import type { ProductEventsEndpoint } from './ProductEventsSnippet';
import { ProductAnalyticsView } from './ProductAnalyticsView';
import type {
  ProductAnalyticsData,
  ProductDeployMarker,
  ProductFilter,
  ProductFunnelEdit,
  ProductReadiness,
  ProductRetention,
  ProductRetentionState,
} from './productAnalyticsModel';
import {
  deleteProductFunnel,
  readProductAnalytics,
  readProductBreakdown,
  readProductFunnel,
  readProductImpact,
  readProductLiveSnapshot,
  readProductMarkers,
  readProductRetention,
  saveProductFunnel,
} from './productAnalyticsReads';

const NO_FILTERS: readonly ProductFilter[] = Object.freeze([]);
const NO_MARKERS: readonly ProductDeployMarker[] = Object.freeze([]);
const RETENTION_READING: ProductRetentionState = Object.freeze({ kind: 'reading' });
const LIVE_PROJECTION = { decode: ({ bytes }: { bytes: Uint8Array }) => readProductLiveSnapshot(bytes) };

type Read = Awaited<ReturnType<typeof readProductAnalytics>> & Readonly<{
  selection: { now: number; windowMs: number; filters: readonly ProductFilter[] };
}>;

/**
 * The Environment's Telemetry → Product tab: one read of the analytics Actions per window, filter or collector push
 * (`refreshKey`), the last read kept on screen while the next one runs, and the canonical view over it.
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
    collectorReadiness: ProductReadiness | null;
    lifetime?: ServerAccountScopeLifetime | null;
    createResourceClient?: MachineResourceClientFactory;
    servingDeploymentId?: string | null;
    endpoint: ProductEventsEndpoint;
    canEditFunnel: boolean;
  }>,
) {
  const { reads, active, refreshKey, collectorReadiness } = props;
  const { servingDeploymentId } = props;
  const [markers, setMarkers] = React.useState(NO_MARKERS);
  const [receiptFailure, setReceiptFailure] = React.useState<string | null>(null);
  const [filters, setFilters] =
    React.useState<readonly ProductFilter[]>(NO_FILTERS);
  const [read, setRead] = React.useState<Read | null>(null);
  const [funnel, setFunnel] = React.useState<Awaited<ReturnType<typeof readProductFunnel>> | null>(null);
  const [funnelFailure, setFunnelFailure] = React.useState<Readonly<{ code: string }> | null>(null);
  const [failure, setFailure] = React.useState<Readonly<{
    code: string;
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
  const windowMs = props.window.ms;
  const selection = React.useMemo(() => active && refreshKey !== undefined
    ? { now: Date.now(), windowMs, filters } : null,
  [active, attempt, collectorReadiness, filters, reads, refreshKey, windowMs]);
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
  React.useEffect(() => {
    if (!selection || refreshKey === undefined) return;
    const controller = new AbortController();
    readProductAnalytics(reads, {
      ...selection,
      lastEventAt: refreshKey,
      collectorReadiness,
      signal: controller.signal,
    }).then(
      (next) => {
        if (controller.signal.aborted) return;
        setRead({ ...next, selection });
        setFailure(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setFailure({ code: telemetryCaptureFailure(error).code });
      },
    );
    return () => controller.abort();
  }, [reads, selection, collectorReadiness, refreshKey]);
  React.useEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    readProductFunnel(reads, selection, funnelId, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setFunnel(next);
        setFunnelFailure(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setFunnelFailure({ code: telemetryCaptureFailure(error).code });
      },
    );
    return () => controller.abort();
  }, [reads, selection, funnelAttempt, funnelId]);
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
    retentionFailure && retention?.filters !== retentionFailure.filters ? { kind: 'failed', code: retentionFailure.code }
      : retention ? { kind: 'ready', retention: retention.value } : RETENTION_READING,
  [retention, retentionFailure]);
  const onRetentionRetry = React.useCallback(() => setRetentionAttempt((value) => value + 1), []);
  const readBreakdown = React.useCallback((segment: ProductBreakdownSegment, signal: AbortSignal) =>
    read ? readProductBreakdown(reads, read.selection, segment, read.visitors, signal) : null,
  [reads, read]);
  // The chosen funnel reads as active at once; its bars follow when its read lands.
  const activeFunnelId = funnelId ?? funnel?.activeFunnelId ?? null;
  const readImpact = React.useCallback((marker: ProductDeployMarker) =>
    readProductImpact(reads, marker, markers, windowMs, activeFunnelId),
  [reads, markers, windowMs, activeFunnelId]);
  const revision = funnel?.revision ?? 0;
  const funnels = funnel?.funnels;
  const onSaveFunnel = React.useCallback(
    async (edit: ProductFunnelEdit) => {
      const saved = await saveProductFunnel(reads, revision, edit, funnels?.map((entry) => entry.id) ?? []);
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
  // Choosing the funnel already measured reads nothing (null and its own id read the same funnel).
  const onSelectFunnel = React.useCallback(
    (id: string) => { if (id !== activeFunnelId) setFunnelId(id); },
    [activeFunnelId],
  );
  const kpis = React.useMemo(() => read && funnel ? [...read.data.kpis, funnel.kpi] : null, [read, funnel]);
  const liveNow = live?.value ?? null;
  // One page object per real change: a Live now tick replaces only `live`, so the view's other inputs keep identity.
  const data = React.useMemo<ProductAnalyticsData | null>(() => read && funnel && kpis
    ? { ...read.data, kpis, funnel: funnel.funnel, funnels: funnel.funnels, activeFunnelId, markers, live: liveNow }
    : null,
  [read, funnel, kpis, activeFunnelId, markers, liveNow]);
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
      readImpact={readImpact}
      readBreakdown={active ? readBreakdown : undefined}
      onLiveOpenChange={liveReference ? setLiveOpen : undefined}
      liveFailure={live?.error ? live.error.code ?? 'telemetry_unavailable' : null}
      onLiveRetry={live?.refresh}
      receiptFailure={receiptFailure}
      onSaveFunnel={props.canEditFunnel ? onSaveFunnel : null}
      onDeleteFunnel={props.canEditFunnel ? onDeleteFunnel : null}
      onSelectFunnel={onSelectFunnel}
      retention={retentionState}
      onRetentionRetry={onRetentionRetry}
      endpoint={props.endpoint}
    />
  );
}
