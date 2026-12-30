import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { HappierSeries } from '@happier-dev/plugin-ui/presentation';

import { usageSignatureAccent, withUsageAccentAlpha } from '@/components/settings/usage/usageAccent';
import { MachineVitalsRangeBar, useMachineVitalsRange } from '@/components/machines/vitals/MachineVitalsRangeBar';
import { VitalsHistoryChart } from '@/components/machines/vitals/VitalsHistoryChart';
import { VitalsSheet, VitalsTile } from '@/components/machines/vitals/VitalsSheet';
import {
  buildMachineServiceTimeline,
  formatMachineBytes,
  resolveMachineServiceUsageScales,
  type MachineVitalsTimeline,
} from '@/components/machines/vitals/machineVitalsPresentation';
import { formatVitalsPercent, resolveVitalsAxis, vitalsAreaWash } from '@/components/machines/vitals/vitalsFormat';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeActionExecutionPrerequisite, presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMachineServiceUsageHistory } from '@/sync/domains/machines/resources/useMachineVitalsHistory';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

const NO_FRESHNESS = { kind: 'none' } as const;

/**
 * A service's CPU and memory over the chosen range (pfc-redesign service page), from the Machine's own per-service
 * history: the Machine Overview's range and charts, drawn for this service alone. It reads only while the page is
 * presented; a Machine that keeps no history for it says so instead of drawing an empty chart.
 */
export const MachineServiceUsageHistory = React.memo(function MachineServiceUsageHistory(props: Readonly<{
  serverId: string;
  machineId: string;
  serviceId: string;
  active: boolean;
  replicas: readonly number[];
}>) {
  const language = usePreferredLanguage();
  const { theme } = useUnistyles();
  const [range] = useMachineVitalsRange();
  const [selected, setSelected] = React.useState<number>();
  const [selectorOpen, setSelectorOpen] = React.useState(false);
  const replica = selected !== undefined && props.replicas.includes(selected) ? selected : undefined;
  const replicaItems = React.useMemo(() => [
    { id: 'all', testID: 'machine-service-history-replica:all', title: t('machineServices.usage.allReplicas') },
    ...props.replicas.map(number => ({ id: String(number), testID: `machine-service-history-replica:${number}`,
      title: t('machineServices.usage.replica', { number }) })),
  ], [props.replicas, language]);
  const usage = useMachineServiceUsageHistory({ serverId: props.serverId, machineId: props.machineId,
    serviceId: props.serviceId, replica, range, enabled: props.active });
  const read = React.useMemo(() => buildMachineServiceTimeline({ range, serviceId: props.serviceId, history: usage.history }),
    [range, props.serviceId, usage.history]);
  const history = usage.history;
  const hasServiceHistory = history?.service?.serviceId === props.serviceId;
  // While another range reads, keep the same service's history view and name the new range on its axis.
  const serviceKey = JSON.stringify([props.serverId, props.machineId, props.serviceId]);
  const lastDrawn = React.useRef<{ serviceKey: string; replica?: number; supported: boolean; timeline: MachineVitalsTimeline | null } | null>(null);
  if (history) lastDrawn.current = { serviceKey, replica, supported: hasServiceHistory, timeline: read };
  const retained = usage.status === 'loading' && lastDrawn.current?.serviceKey === serviceKey ? lastDrawn.current : null;
  const timeline = read ?? (retained?.replica === replica ? retained?.timeline : null) ?? null;
  const freshness = usage.status === 'error' ? 'stale' : 'live';
  const axis = React.useMemo(() => resolveVitalsAxis(range, timeline, false), [range, timeline, language]);
  const accent = usageSignatureAccent(theme);
  const charts = React.useMemo(() => timeline ? serviceCharts(timeline, accent, theme.dark) : null, [timeline, accent, theme.dark, language]);
  // The Machine's typed refusal is said as itself (the same presentation as Processes); only a cause-less failure is generic.
  const failure = usage.status === 'error' && usage.failure?.errorCode
    ? presentActionExecutionFailure({ ...usage.failure, errorCode: usage.failure.errorCode }, t('common.requestFailed'), { closedCodesOnly: true })
    : null;
  const accessRefused = usage.status === 'error'
    && describeActionExecutionPrerequisite(usage.failure?.errorCode)?.recovery === 'access';
  return (
    <>
      {hasServiceHistory || retained?.supported ? (
        <ItemGroup header="none" surface="none">
          {props.replicas.length ? (
            <DropdownMenu testID="machine-service-history-replica" items={replicaItems}
              open={selectorOpen} onOpenChange={setSelectorOpen}
              itemTrigger={{ showSelectedDetail: false,
                title: replica === undefined ? t('machineServices.usage.allReplicas') : t('machineServices.usage.replica', { number: replica }) }}
              selectedId={replica === undefined ? 'all' : String(replica)}
              onSelect={(id) => setSelected(id === 'all' ? undefined : Number(id))} />
          ) : null}
          <MachineVitalsRangeBar freshness={NO_FRESHNESS} showRange />
        </ItemGroup>
      ) : null}
      {timeline && charts ? (
        <VitalsSheet testID="machine-service-usage-history">
          <VitalsTile testID="machine-service-usage-history-cpu" label={t('machineServices.usage.cpu')}
            value={null}>
            <VitalsHistoryChart testID="machine-service-usage-history-cpu-chart" label={t('machineServices.usage.cpu')}
              timeline={timeline} series={charts.cpu.series} variant="area" domain={charts.cpu.domain}
              scaleTicks={charts.cpu.ticks} axis={axis} format={formatPercentLabel} freshness={freshness} live={false} />
          </VitalsTile>
          <VitalsTile testID="machine-service-usage-history-memory" label={t('machineServices.facts.memory')}
            value={null}>
            <VitalsHistoryChart testID="machine-service-usage-history-memory-chart" label={t('machineServices.facts.memory')}
              timeline={timeline} series={charts.memory.series} variant="area" domain={charts.memory.domain}
              scaleTicks={charts.memory.ticks} axis={axis} format={formatMemoryLabel} freshness={freshness} live={false} />
          </VitalsTile>
        </VitalsSheet>
      ) : null}
      {usage.status === 'error' ? (
        <ItemGroup header="none" surface="none">
          <SurfaceStateCard testID="machine-service-usage-history-error" size="line" kind={accessRefused ? 'unavailable' : 'error'}
            title={failure?.reason ?? t('common.requestFailed')}
            diagnosticCode={usage.failure?.errorCode}
            action={accessRefused ? undefined : { label: t('common.retry'), onPress: usage.retry }} />
        </ItemGroup>
      ) : timeline && charts || usage.status === 'loading' ? null : (
        <ItemGroup header="none" surface="none">
          <SurfaceStateCard testID="machine-service-usage-history-none" size="line" kind={hasServiceHistory ? 'empty' : 'unavailable'}
            title={hasServiceHistory ? t('ui.pluginUi.empty') : t('machineVitals.notReported')} />
        </ItemGroup>
      )}
    </>
  );
});

function formatPercentLabel(value: number): string {
  return `${formatVitalsPercent(value)}%`;
}

function formatMemoryLabel(value: number): string {
  return formatMachineBytes(value, 'memory');
}

/** The two charts' series and scales: each the range's mean with its maximum overlaid, as the Machine's own. */
function serviceCharts(timeline: MachineVitalsTimeline, accent: string, dark: boolean) {
  const scales = resolveMachineServiceUsageScales(timeline);
  const series = (key: 'cpu' | 'usedBytes', maxKey: 'cpuMax' | 'usedBytesMax'): readonly HappierSeries[] => [
    { id: key, label: t('machineVitals.history.mean'), color: accent, fillOpacity: vitalsAreaWash(dark),
      points: timeline.points.map((point) => ({ id: String(point.t), x: point.t, y: point[key] })) },
    { id: `${key}-maximum`, label: t('machineVitals.history.maximum'), color: withUsageAccentAlpha(accent, 0.55), overlay: true,
      points: timeline.points.map((point) => ({ id: String(point.t), x: point.t, y: point[maxKey] })) },
  ];
  return {
    cpu: { series: series('cpu', 'cpuMax'), domain: scales.cpu.domain,
      ticks: scales.cpu.ticks.map((value) => ({ value, label: value === 0 ? '' : formatPercentLabel(value) })) },
    memory: { series: series('usedBytes', 'usedBytesMax'), domain: scales.memory.domain,
      ticks: scales.memory.ticks.map((value) => ({ value, label: value === 0 ? '' : formatMemoryLabel(value) })) },
  };
}
