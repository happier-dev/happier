import * as React from 'react';

import { useMachineServiceResource, type MachineResourceClientFactory } from '@/components/machines/resources/useMachineServiceResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { TelemetryCaptureReads } from '../telemetryCaptureReads';
import { telemetryCaptureFailure } from '../telemetryCaptureReads';
import type { ProductBreakdownSegment } from './ProductBreakdownCard';
import type { ProductEventsEndpoint } from './ProductEventsSnippet';
import { ProductAnalyticsView } from './ProductAnalyticsView';
import type {
  ProductDeployMarker,
  ProductFilter,
  ProductReadiness,
  ProductRetention,
  ProductRetentionState,
} from './productAnalyticsModel';
import {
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
  const [retention, setRetention] = React.useState<ProductRetention | null>(null);
  const [retentionFailure, setRetentionFailure] = React.useState<string | null>(null);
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
    readProductFunnel(reads, selection, controller.signal).then(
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
  }, [reads, selection, funnelAttempt]);
  // Retention reads only once the Environment is receiving: beside the page's reads when the collector already pushed
  // an event, otherwise after the first read finds one. Onboarding and redeploy states read none.
  const receiving = collectorReadiness !== 'redeploy_required'
    && (typeof refreshKey === 'number' || read?.data.readiness === 'receiving');
  React.useEffect(() => {
    if (!active || refreshKey === undefined || !receiving) return;
    const controller = new AbortController();
    readProductRetention(reads, { now: Date.now(), filters }, controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setRetention(next);
        setRetentionFailure(null);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setRetentionFailure(telemetryCaptureFailure(error).code);
      },
    );
    return () => controller.abort();
  }, [reads, active, refreshKey, filters, receiving, attempt, retentionAttempt]);
  const retentionState = React.useMemo<ProductRetentionState>(() =>
    retention ? { kind: 'ready', retention }
      : retentionFailure ? { kind: 'failed', code: retentionFailure } : RETENTION_READING,
  [retention, retentionFailure]);
  const onRetentionRetry = React.useCallback(() => setRetentionAttempt((value) => value + 1), []);
  const readBreakdown = React.useCallback((segment: ProductBreakdownSegment, signal: AbortSignal) =>
    read ? readProductBreakdown(reads, read.selection, segment, read.visitors, signal) : null,
  [reads, read]);
  const readImpact = React.useCallback((marker: ProductDeployMarker) =>
    readProductImpact(reads, marker, markers, windowMs),
  [reads, markers, windowMs]);
  const revision = funnel?.revision ?? 0;
  const onSaveFunnel = React.useCallback(
    async (steps: Parameters<typeof saveProductFunnel>[2]) => {
      await saveProductFunnel(reads, revision, steps);
      setFunnelAttempt((value) => value + 1);
    },
    [reads, revision],
  );
  return (
    <ProductAnalyticsView
      data={read && funnel ? { ...read.data, kpis: [...read.data.kpis, funnel.kpi],
        funnel: funnel.funnel, markers, live: live?.value ?? null } : null}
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
      retention={retentionState}
      onRetentionRetry={onRetentionRetry}
      endpoint={props.endpoint}
    />
  );
}
