import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { HappierSeries } from '@happier-dev/plugin-ui/presentation';
import type {
  MachineProcessesAnswerV1,
  ProcessOwnerRefV1,
  ProcessRowV1,
  ProcessSampleV1,
  OwnerRowV1,
} from '@happier-dev/protocol/machines/processes/machineProcessesV1';

import {
  formatMachineBytes,
  type MachineVitalsTimeline,
} from '@/components/machines/vitals/machineVitalsPresentation';
import { formatMachineDuration } from '@/components/machines/durationWords';
import { VitalsHistoryChart } from '@/components/machines/vitals/VitalsHistoryChart';
import { useVitalsTileRoom, VitalsTileRoomContext } from '@/components/machines/vitals/VitalsSheet';
import {
  formatVitalsPercent,
  vitalsAreaWash,
  vitalsPercentScale,
} from '@/components/machines/vitals/vitalsFormat';
import { usageSignatureAccent } from '@/components/settings/usage/usageAccent';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup, ItemGroupDefaultSurfaceProvider } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import {
  ProcessOwnershipPill,
  ProcessPortChips,
} from './processesCollectionAnatomy';
import { describeProcessTitle } from './processOwnerIdentity';

const HOUR_MS = 60 * 60 * 1000;
/** The height of one history in the single column (lab r3 `tab-detail`). */
const COLUMN_CHART_HEIGHT_PX = 40;
/** Two side-by-side columns need about two readable measures. */
const TWO_COLUMN_MIN_WIDTH_PX = 640;

export type ProcessDetailInput = Readonly<{
  row: ProcessRowV1;
  owner: ProcessOwnerRefV1 | null;
  ownerTitle: string | null;
  machineName: string;
  platform: MachineProcessesAnswerV1['platform'];
  homeDir?: string;
  samples: readonly ProcessSampleV1[] | undefined;
  ceiling?: OwnerRowV1['ceiling'];
  onCopyCommand: ((command: string) => void) | null;
  onOpenSession: ((sessionId: string) => void) | null;
}>;

function buildTimeline(
  samples: readonly ProcessSampleV1[],
  nowMs: number,
): MachineVitalsTimeline {
  return {
    start: nowMs - HOUR_MS,
    end: nowMs,
    points: samples.map((sample) => ({
      t: sample.capturedAtMs,
      cpu: sample.cpuPercent ?? null,
      cpuMax: sample.cpuPercent ?? null,
      usedBytes: sample.memoryBytes,
      usedBytesMax: sample.memoryBytes,
      level: 'not_reported' as const,
      rxBps: null,
      txBps: null,
    })),
  };
}

/**
 * A process's detail in place, under its row (lab `rp` D; pushed on a phone, Dp): the command as delivered
 * (redacted on the machine), who started it, how Happier knows it belongs here in the four kinds of
 * evidence, its memory and CPU for the last hour on 0-based scales, and the facts that are always true.
 * Below two columns (a Session's Resources pane, a phone) it is one quiet column (lab r3 `tab-detail`): the
 * plain command with its button beneath, then sections apart by space, bare charts and ruled facts.
 */
export const ProcessDetail = React.memo(function ProcessDetail(
  props: ProcessDetailInput,
) {
  const { theme } = useUnistyles();
  const { row } = props;
  const [wide, setWide] = React.useState(false);
  const onLayout = React.useCallback(
    (event: LayoutChangeEvent) => {
      const width = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
      if (width !== null) setWide(width >= TWO_COLUMN_MIN_WIDTH_PX);
    },
    [],
  );
  const name = describeProcessTitle(row);
  const sessionId =
    props.owner?.kind === 'session' ? props.owner.sessionId : null;
  const proven = row.level === 'proven';
  // The daemon's lineage ends with the process itself; the crumb names it once, as its own last part.
  const parents = (row.chain ?? []).filter((link) => link.pid !== row.pid);
  return (
    <View
      testID={`machine-processes-detail-${row.ref}`}
      accessibilityLabel={t('machineProcesses.detail.label', { name })}
      style={[styles.root, wide ? null : styles.rootColumn]}
      onLayout={onLayout}
    >
      <View style={wide ? styles.head : styles.headColumn}>
        {row.command ? (
          <Text
            selectable
            style={[styles.command, wide ? styles.commandBox : null]}
            testID="machine-processes-detail-command"
          >
            {row.command}
          </Text>
        ) : null}
        <View style={wide ? [styles.headActions, styles.headActionsEnd] : styles.headActions}>
          {row.command && props.onCopyCommand ? (
            <RoundButton
              size="small"
              display="secondary"
              title={t('machineProcesses.menu.copyCommand')}
              onPress={() => props.onCopyCommand?.(row.command!)}
            />
          ) : null}
          {sessionId && props.onOpenSession ? (
            <RoundButton
              size="small"
              display="secondary"
              title={t('machineProcesses.menu.openSession')}
              onPress={() => props.onOpenSession?.(sessionId)}
            />
          ) : null}
        </View>
      </View>
      {props.ownerTitle || parents.length > 0 ? (
        <View style={styles.chain} accessibilityRole="text">
          <Text style={wide ? styles.key : styles.label}>
            {t('machineProcesses.detail.startedBy')}
          </Text>
          {props.ownerTitle ? (
            <Text style={styles.chainPart}>{props.ownerTitle}</Text>
          ) : null}
          {parents.map((link) => (
            <React.Fragment key={link.pid}>
              <Icon
                name="caret-right"
                size={12}
                color={theme.colors.text.tertiary}
              />
              <Text style={styles.chainPart}>{link.name}</Text>
              {link.exitedAtMs ? (
                <Text style={styles.quiet}>
                  {t('machineProcesses.detail.quitAt', {
                    time: formatAsOfTime(link.exitedAtMs),
                  })}
                </Text>
              ) : null}
            </React.Fragment>
          ))}
          <Icon
            name="caret-right"
            size={12}
            color={theme.colors.text.tertiary}
          />
          <Text style={[styles.chainPart, styles.chainSelf]}>{row.name}</Text>
        </View>
      ) : null}
      <View style={[styles.columns, wide ? styles.columnsWide : null]}>
        <View style={[styles.column, wide ? styles.columnWide : null]}>
          <View style={styles.keyRow}>
            <Text style={wide ? styles.key : styles.heading}>
              {t('machineProcesses.detail.howHappierKnows')}
            </Text>
            <ProcessOwnershipPill level={row.level} />
          </View>
          {row.evidence ? null : (
            // The evidence arrives with the detail read, a moment after the row; until then say so rather than leave the section bare.
            <Text
              style={styles.quiet}
              testID="machine-processes-evidence-loading"
            >
              {t('common.loading')}
            </Text>
          )}
          {(row.evidence ?? []).map((entry) => (
            <View
              key={entry.kind}
              style={styles.evidence}
              testID={`machine-processes-evidence-${entry.kind}-${entry.state}`}
            >
              <Icon
                name={entry.state === 'met' ? 'check' : 'minus-circle'}
                size={14}
                color={
                  entry.state === 'met'
                    ? theme.colors.text.primary
                    : theme.colors.text.tertiary
                }
              />
              <View style={styles.evidenceText}>
                <Text
                  style={
                    entry.state === 'met'
                      ? styles.evidenceTitle
                      : [styles.evidenceTitle, styles.evidenceTitleQuiet]
                  }
                >
                  {t(`machineProcesses.detail.evidence.${entry.kind}`)}
                </Text>
                <Text style={styles.quiet}>
                  {t(`machineProcesses.detail.reasons.${entry.reason}`)}
                </Text>
              </View>
            </View>
          ))}
          {proven ? null : (
            <Text style={styles.quiet}>
              {row.level === 'left_behind'
                ? t('machineProcesses.detail.leftBehindWhy')
                : t('machineProcesses.detail.likelyWhy')}
            </Text>
          )}
          <Text style={styles.platform}>
            {t(`machineProcesses.platform.${props.platform}`)}
          </Text>
        </View>
        <View style={[styles.column, wide ? styles.columnWide : null]}>
          <ProcessHistory
            row={row}
            samples={props.samples}
            machineName={props.machineName}
            wide={wide}
          />
          {/* The facts that are always true, in the one label/value anatomy the kill dialog uses. */}
          <ItemGroupDefaultSurfaceProvider value={wide ? 'sheet' : 'flat'}>
          <ItemGroup header="none" rows="facts">
            {row.ports && row.ports.length > 0 ? (
              <Item
                title={t('machineProcesses.detail.facts.port')}
                mode="info"
                showChevron={false}
                density="compact"
                rightElement={
                  <View style={styles.inline}>
                    <ProcessPortChips ports={row.ports} />
                  </View>
                }
              />
            ) : null}
            <Item
              title={t('machineProcesses.detail.facts.folder')}
              mode="info"
              showChevron={false}
              density="compact"
              detailStyle={styles.mono}
              detail={
                props.platform === 'win32'
                  ? t('machineProcesses.detail.cwdUnavailableWindows')
                  : row.cwd
                    ? formatPathRelativeToHome(row.cwd, props.homeDir)
                    : '—'
              }
            />
            <Item
              title={t('machineProcesses.detail.facts.running')}
              mode="info"
              showChevron={false}
              density="compact"
              detail={t('machineProcesses.kill.runningSince', {
                time: formatAsOfTime(row.startedAtMs),
                duration: formatMachineDuration(Math.max(0, Date.now() - row.startedAtMs)),
              })}
            />
            <Item
              title={t('machineProcesses.detail.facts.process')}
              mode="info"
              showChevron={false}
              density="compact"
              detailStyle={styles.tabular}
              detail={
                row.principalName
                  ? t('machineProcesses.detail.processValue', {
                      pid: row.pid,
                      user: row.principalName,
                    })
                  : String(row.pid)
              }
            />
          </ItemGroup>
          </ItemGroupDefaultSurfaceProvider>
          {props.ceiling ? <ItemGroup title={t('machineProcesses.ceiling.title')} description={t('machineProcesses.ceiling.scopeHelp')}>
            <Item mode="info" title={t('machineProcesses.tiles.memory')} detail={t('machineProcesses.ceiling.usage', {
              used: props.ceiling.usedBytes === undefined ? '—' : formatMachineBytes(props.ceiling.usedBytes, 'memory'),
              limit: formatMachineBytes(props.ceiling.limitBytes, 'memory'),
            })} />
            <Item mode="info" testID="machine-processes-ceiling-throttles"
              title={props.ceiling.throttleCount5m === undefined ? t('machineProcesses.ceiling.throttlesUnknown')
                : t('machineProcesses.ceiling.throttles', { count: props.ceiling.throttleCount5m })} />
          </ItemGroup> : null}
        </View>
      </View>
    </View>
  );
});

/**
 * Memory and CPU for the last hour through the vitals chart owner. In two columns CPU stands on a fixed 0–100 % of the
 * machine beside its labelled scale; the single column draws bare curves, each on its own highest reading from 0, its
 * present value above it.
 */
function ProcessHistory(
  props: Readonly<{
    row: ProcessRowV1;
    samples: readonly ProcessSampleV1[] | undefined;
    machineName: string;
    wide: boolean;
  }>,
) {
  const { wide } = props;
  const room = useVitalsTileRoom();
  const bareRoom = React.useMemo(() => ({ ...room, chart: 'spark' as const, fill: true }), [room]);
  const language = usePreferredLanguage();
  const { theme } = useUnistyles();
  const accent = wide ? usageSignatureAccent(theme) : theme.colors.text.primary;
  const samples = props.samples ?? [];
  const nowMs =
    samples.length > 0 ? samples[samples.length - 1]!.capturedAtMs : Date.now();
  const timeline = React.useMemo(
    () => buildTimeline(samples, nowMs),
    [nowMs, samples],
  );
  const memoryKind = props.row.memoryKind
    ? t(`machineProcesses.detail.memoryKinds.${props.row.memoryKind}`)
    : t('machineProcesses.columns.memory');
  const memoryMax =
    Math.max(
      1,
      ...samples.map((sample) => sample.memoryBytes ?? 0),
      props.row.memoryBytes ?? 0,
    ) * (wide ? 1.25 : 1);
  const cpuMax = Math.max(1, ...samples.map((sample) => sample.cpuPercent ?? 0), props.row.cpuPercent ?? 0);
  const memorySeries = React.useMemo(
    (): readonly HappierSeries[] => [
      {
        id: 'memory',
        label: memoryKind,
        color: accent,
        fillOpacity: vitalsAreaWash(theme.dark),
        points: samples.map((sample) => ({
          id: String(sample.capturedAtMs),
          x: sample.capturedAtMs,
          y: sample.memoryBytes,
        })),
      },
    ],
    [accent, memoryKind, samples, theme.dark],
  );
  const cpuSeries = React.useMemo(
    (): readonly HappierSeries[] => [
      {
        id: 'cpu',
        label: t('machineProcesses.columns.cpu'),
        color: accent,
        ...(wide ? {} : { fillOpacity: vitalsAreaWash(theme.dark) }),
        points: samples.map((sample) => ({
          id: String(sample.capturedAtMs),
          x: sample.capturedAtMs,
          y: sample.cpuPercent ?? null,
        })),
      },
    ],
    [language, accent, samples, theme.dark, wide],
  );
  const axis = [
    t('machineProcesses.detail.hourAgo'),
    t('machineProcesses.detail.now'),
  ] as const;
  const formatMemory = (value: number) => formatMachineBytes(value, 'memory');
  if (!wide) {
    const memoryNow = props.row.memoryBytes === null ? '—' : formatMemory(props.row.memoryBytes);
    const cpuNow = props.row.cpuPercent === undefined ? '—' : `${formatVitalsPercent(props.row.cpuPercent)}%`;
    const drawn = samples.length > 1;
    return (
      <VitalsTileRoomContext.Provider value={bareRoom}>
        <View style={styles.historyColumn}>
          <HistoryReading label={memoryKind} value={memoryNow} axis={drawn ? axis : null}
            note={drawn ? null : t('machineProcesses.detail.noHistory')}>
            {drawn ? <VitalsHistoryChart label={memoryKind} timeline={timeline} series={memorySeries} variant="area"
              domain={{ min: 0, max: memoryMax }} scaleTicks={[]} axis={axis} format={formatMemory} freshness="live" live
              testID="machine-processes-detail-memory" /> : null}
          </HistoryReading>
          <HistoryReading label={t('machineProcesses.columns.cpu')} value={cpuNow} axis={drawn ? axis : null}
            note={t('machineProcesses.detail.cpuOf', { machine: props.machineName })}>
            {drawn ? <VitalsHistoryChart label={t('machineProcesses.columns.cpu')} timeline={timeline} series={cpuSeries} variant="area"
              domain={{ min: 0, max: cpuMax }} scaleTicks={[]} axis={axis} format={(value) => `${formatVitalsPercent(value)}%`}
              freshness="live" live testID="machine-processes-detail-cpu" /> : null}
          </HistoryReading>
        </View>
      </VitalsTileRoomContext.Provider>
    );
  }
  return (
    <View style={styles.history}>
      <View style={styles.keyRow}>
        <Text style={styles.key}>{memoryKind}</Text>
        <Text style={styles.value}>
          {props.row.memoryBytes === null
            ? '—'
            : formatMemory(props.row.memoryBytes)}
        </Text>
      </View>
      {samples.length > 1 ? (
        <VitalsHistoryChart
          label={memoryKind}
          timeline={timeline}
          series={memorySeries}
          variant="area"
          domain={{ min: 0, max: memoryMax }}
          scaleTicks={[
            { value: memoryMax / 2, label: formatMemory(memoryMax / 2) },
            { value: memoryMax, label: formatMemory(memoryMax) },
          ]}
          axis={['', '']}
          format={formatMemory}
          freshness="live"
          live
          testID="machine-processes-detail-memory"
        />
      ) : (
        <Text style={styles.quiet}>
          {t('machineProcesses.detail.noHistory')}
        </Text>
      )}
      <Text style={styles.quiet}>
        {t('machineProcesses.detail.memoryShared')}
      </Text>
      <View style={styles.keyRow}>
        <Text style={styles.key}>{t('machineProcesses.columns.cpu')}</Text>
        <Text style={styles.value}>
          {props.row.cpuPercent === undefined
            ? '—'
            : `${formatVitalsPercent(props.row.cpuPercent)}%`}
        </Text>
        <Text style={styles.quiet}>
          {t('machineProcesses.detail.cpuOf', { machine: props.machineName })}
        </Text>
      </View>
      {samples.length > 1 ? (
        <VitalsHistoryChart
          label={t('machineProcesses.columns.cpu')}
          timeline={timeline}
          series={cpuSeries}
          variant="line"
          domain={vitalsPercentScale.domain}
          scaleTicks={vitalsPercentScale.ticks}
          axis={axis}
          format={(value) => `${formatVitalsPercent(value)}%`}
          freshness="live"
          live
          testID="machine-processes-detail-cpu"
        />
      ) : null}
    </View>
  );
}

/** One bare history of the single column: its name and present value on one line, the curve, and one line under it. */
function HistoryReading(props: Readonly<{
  label: string;
  value: string;
  axis: readonly [string, string] | null;
  note: string | null;
  children?: React.ReactNode;
}>) {
  return (
    <View style={styles.reading}>
      <View style={styles.readingHead}>
        <Text style={[styles.label, styles.readingLabel]}>{props.label}</Text>
        <Text style={styles.readingValue}>{props.value}</Text>
      </View>
      {props.axis ? <View style={styles.readingChart}>{props.children}</View> : null}
      {props.axis || props.note ? (
        <View style={styles.readingAxis}>
          {props.axis ? <Text style={styles.caption}>{props.axis[0]}</Text> : null}
          {props.note ? <Text style={[styles.caption, styles.readingNote]}>{props.note}</Text> : null}
          {props.axis ? <Text style={styles.caption}>{props.axis[1]}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    gap: 14,
    paddingVertical: theme.space.s12,
  },
  rootColumn: {
    gap: theme.space.s20,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s12,
  },
  headColumn: {
    alignItems: 'flex-start',
    gap: theme.space.s10,
  },
  headActions: {
    flexDirection: 'row',
    gap: theme.space.s8,
  },
  headActionsEnd: {
    marginLeft: 'auto',
  },
  command: {
    ...Typography.mono(),
    ...Typography.variant('meta'),
    fontFamily: Typography.mono().fontFamily,
    color: theme.colors.text.primary,
    flexShrink: 1,
    minWidth: 0,
    maxWidth: '100%',
    // A path or hash in a command has no break opportunity; without this it runs past the page's right gutter.
    ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as const) : {}),
  },
  commandBox: {
    backgroundColor: theme.colors.surface.inset,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.space.s10,
    paddingVertical: theme.space.s6,
  },
  chain: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s6,
  },
  // A one-word Session title or process name wraps inside the page instead of running past its edge.
  chainPart: {
    flexShrink: 1,
    minWidth: 0,
    ...Typography.variant('meta'),
    color: theme.colors.text.primary,
  },
  chainSelf: {
    ...Typography.default('medium'),
  },
  columns: {
    gap: theme.space.s20,
  },
  columnsWide: {
    flexDirection: 'row',
  },
  column: {
    gap: theme.space.s10,
    minWidth: 0,
  },
  columnWide: {
    flex: 1,
  },
  keyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  key: {
    ...Typography.variant('meta'),
    ...Typography.default('medium'),
    color: theme.colors.text.secondary,
  },
  // The single column's section heading, and the quiet name before a value.
  heading: {
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  label: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
  value: {
    ...Typography.variant('meta'),
    ...Typography.tabular(),
    ...Typography.default('medium'),
    color: theme.colors.text.primary,
  },
  evidence: {
    flexDirection: 'row',
    gap: theme.space.s8,
    alignItems: 'flex-start',
  },
  evidenceText: {
    flex: 1,
    gap: 1,
  },
  evidenceTitle: {
    ...Typography.default('medium'),
    color: theme.colors.text.primary,
  },
  evidenceTitleQuiet: {
    color: theme.colors.text.secondary,
  },
  quiet: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
  },
  platform: {
    ...Typography.variant('meta'),
    color: theme.colors.text.tertiary,
    marginTop: theme.space.s4,
  },
  history: {
    gap: theme.space.s8,
  },
  historyColumn: {
    gap: theme.space.s16,
  },
  reading: {
    gap: theme.space.s4,
  },
  readingHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s12,
  },
  readingLabel: {
    flex: 1,
    minWidth: 0,
  },
  readingValue: {
    ...Typography.variant('meta'),
    ...Typography.tabular(),
    ...Typography.default('semiBold'),
    color: theme.colors.text.primary,
  },
  readingChart: {
    height: COLUMN_CHART_HEIGHT_PX,
  },
  readingAxis: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  readingNote: {
    flexShrink: 1,
    minWidth: 0,
  },
  caption: {
    ...Typography.variant('micro'),
    color: theme.colors.text.tertiary,
  },
  inline: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    flexShrink: 1,
    minWidth: 0,
    gap: theme.space.s6,
    // Wrapped chips grow the row past its single line; the padding keeps the first and last line off the card's edges.
    paddingVertical: theme.space.s6,
  },
  mono: {
    ...Typography.mono(),
  },
  tabular: {
    ...Typography.tabular(),
  },
}));
