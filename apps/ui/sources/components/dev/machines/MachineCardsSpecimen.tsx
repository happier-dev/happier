import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { getWidgetSizeFootprintV1, type WidgetSizeV1 } from '@happier-dev/protocol/widgets';
import type { MachinePublishedResourceSummaryV1, MachineResourceSummaryV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import type { MachineVitalsHistoryV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1';
import type { MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';

import { CpuTile } from '@/components/machines/vitals/CpuTile';
import { buildMachineVitalsTimeline } from '@/components/machines/vitals/machineVitalsPresentation';
import { MemoryTile } from '@/components/machines/vitals/MemoryTile';
import { resolveVitalsAxis } from '@/components/machines/vitals/vitalsFormat';
import { VitalsTileRoomContext } from '@/components/machines/vitals/VitalsSheet';
import { METRIC_TILE_ROOM } from '@/components/machines/widgets/MachineMetricWidget';
import { VitalsContent } from '@/components/machines/widgets/MachineVitalsWidget';
import { MachineWidgetColumn } from '@/components/machines/widgets/machineWidgetKit';
import { MachineWorkingCountsProvider } from '@/components/machines/work/machineWorkingCounts';
import type { IconName } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { t } from '@/text';

const GB = 1024 ** 3;
const MINUTE = 60_000;
const NAME = 'devbox-fsn1';
const TARGET = { serverId: 'specimen', machineId: 'specimen-machine' } as const;
const noop = () => {};

/** The lab's devbox (machine-surfaces-1204 b1): 23% busy, 21 of 32 GB free; `pressed` is the same computer short of memory. */
function createReading(now: number, pressed: boolean) {
  const total = 32 * GB;
  const used = (pressed ? 30 : 11) * GB;
  const busy = pressed ? 61 : 23;
  const level = pressed ? 'elevated' : 'calm';
  const host = { logicalCores: 8, memoryTotalBytes: total, bootedAt: now - (6 * 24 + 4) * 60 * MINUTE };
  const swapUsed = pressed ? 2.6 * GB : 0;
  const sample: MachineVitalsSampleV1 = { v: 1, sampledAt: now, intervalMs: 2_000,
    cpu: { reported: true, busyPct: busy, load1: pressed ? 4.1 : 2.31, userPct: busy - 6, systemPct: 6,
      perCore: [41, 33, 28, 22, 19, 17, 14, 10].map(value => pressed ? value + 38 : value) },
    memory: { reported: true, totalBytes: total, availableBytes: total - used, usedBytes: used, pressure: { level, source: 'psi' },
      composition: [{ kind: 'apps', bytes: used * 0.7 }, { kind: 'kernel', bytes: used * 0.18 }, { kind: 'cached_files', bytes: used * 0.12 }],
      swap: { kind: 'swap', totalBytes: 4 * GB, usedBytes: swapUsed, swapping: pressed } },
    disk: { reported: true, volumes: [] }, network: { reported: false, reason: 'unavailable' } };
  const history: MachineVitalsHistoryV1 = { range: '1h', bucketMs: MINUTE, today: { rxBytes: 0, txBytes: 0 },
    points: Array.from({ length: 59 }, (_, index) => {
      const cpu = busy + Math.sin(index / 3) * 5 + (index % 11 === 0 ? 14 : 0);
      const mem = used * (pressed ? 0.72 + index / 210 : 0.96 + Math.sin(index / 6) * 0.04);
      return { t: now - (59 - index) * MINUTE, cpu, cpuMax: cpu + 9, mem, memMax: Math.min(total, mem * 1.05),
        lvl: pressed && index > 46 ? 'elevated' : 'calm', swp: null, rx: null, tx: null };
    }) };
  const published: MachinePublishedResourceSummaryV1 = { v: 1, vitals: { state: 'reporting' }, host,
    attention: pressed ? { level: 'look', reasons: [{ key: 'memory', kind: 'memory_pressure', level: 'look', metric: 'memory', since: now - 12 * MINUTE,
      pressure: 'elevated', swapping: true, swapUsedBytes: swapUsed, swapTotalBytes: 4 * GB }] } : { level: 'calm', reasons: [] } };
  const summary: MachineResourceSummaryV1 = { sampledAt: now, stepMs: 15_000, seriesFrom: null,
    cpu: { busyPct: busy, tone: 'calm', series: [], logicalCores: 8 },
    memory: { availableBytes: total - used, totalBytes: total, pressure: level, tone: pressed ? 'warn' : 'calm', series: [] },
    disk: { volumeId: 'root', volumeLabel: '/', availableBytes: 97_000_000_000, totalBytes: 240_000_000_000, tone: 'calm', series: [] },
    network: { rxBps: 2_100_000, txBps: 340_000, tone: 'calm', rxSeries: [], txSeries: [] } };
  return { host, sample, published, summary, timeline: buildMachineVitalsTimeline({ range: '1h', history, samples: [sample] }) };
}
type Reading = ReturnType<typeof createReading>;

function MachineCard(props: Readonly<{ id: string; size: WidgetSizeV1; mark: IconName; title: string; children: React.ReactNode }>) {
  const { size } = props;
  const presentation = React.useMemo(() => ({ size, footprint: getWidgetSizeFootprintV1('home', size)! }), [size]);
  return <View style={size === 'full' ? styles.whole : styles.half}>
    <WidgetFrame testID={`machine-cards.${props.id}`} frameStyle="card" placement="home" widgetPresentation={presentation} mark={props.mark} title={props.title}
      source={NAME} body={{ kind: 'content', children: props.children }} />
  </View>;
}

/** Home's Metric card for one vital: the Overview's own tile in the room this size gives it. */
function MetricCard(props: Readonly<{ metric: 'cpu' | 'memory'; size: WidgetSizeV1; reading: Reading; now: number; group: string }>) {
  const { metric, size, reading, now } = props;
  const id = `${props.group}.${metric}.${size}`;
  const tile = { sample: reading.sample, timeline: reading.timeline, axis: resolveVitalsAxis('1h', reading.timeline, true), freshness: 'live', live: true } as const;
  return <MachineCard id={id} size={size} mark={metric === 'cpu' ? 'cpu' : 'stack'}
    title={t(metric === 'cpu' ? 'machines.widgets.inputs.cpu' : 'machines.widgets.inputs.memory')}>
    <MachineWidgetColumn testID={`${id}.body`}>
      <VitalsTileRoomContext.Provider value={METRIC_TILE_ROOM[size]}>
        {metric === 'cpu' ? <CpuTile {...tile} host={reading.host} /> : <MemoryTile {...tile} attention={reading.published.attention} nowMs={now} />}
      </VitalsTileRoomContext.Provider>
    </MachineWidgetColumn>
  </MachineCard>;
}

/** Home's Vitals card at Medium, the size whose rows need no further reading. */
function VitalsCard(props: Readonly<{ reading: Reading; now: number; group: string }>) {
  const { reading, now } = props;
  const id = `${props.group}.vitals`;
  const facts = React.useMemo(() => ({ machine: createMachineFixture({ id: TARGET.machineId, daemonState: { resources: reading.published } }), name: NAME, online: true,
    recipient: false, daemonStateVersion: 1, lastSeenAt: now }), [now, reading.published]);
  return <MachineCard id={id} size="medium" mark="cpu" title={NAME}>
    <VitalsContent size="medium" summary={reading.summary} availability={{ kind: 'reporting', summary: reading.summary, freshness: 'live' }} facts={facts}
      target={TARGET} open={noop} testID={`${id}.body`} />
  </MachineCard>;
}

/** Dev-only: Home's machine cards over made-up readings (`/dev/session-resources-specimen?scene=machine-cards`), calm and short of memory. */
export function MachineCardsSpecimen() {
  const [now] = React.useState(() => Date.now());
  const groups = React.useMemo(() => [{ id: 'calm', reading: createReading(now, false) }, { id: 'pressed', reading: createReading(now, true) }], [now]);
  return <MachineWorkingCountsProvider>
    <ItemList testID="machine-cards-specimen" pageColumn="dashboard">
      {groups.map(({ id, reading }) => <ItemGroup key={id} header="none" surface="none">
        <View style={styles.cards}>
          {(['medium', 'tall', 'full'] as const).map(size => <React.Fragment key={size}>
            <MetricCard metric="cpu" size={size} reading={reading} now={now} group={id} />
            <MetricCard metric="memory" size={size} reading={reading} now={now} group={id} />
          </React.Fragment>)}
          <VitalsCard reading={reading} now={now} group={id} />
        </View>
      </ItemGroup>)}
    </ItemList>
  </MachineWorkingCountsProvider>;
}

const styles = StyleSheet.create(theme => ({
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
  half: { flexGrow: 1, flexBasis: 340, minWidth: 0 },
  whole: { flexBasis: '100%', minWidth: 0 },
}));
