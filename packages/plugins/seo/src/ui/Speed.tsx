/**
 * The Speed tab: Core Web Vitals from three sources on one time axis, never blended (Real users, Chrome users, Lab
 * runs), deploy markers across every lane, the start-a-lab-run popover, the live run and the completed run's detail.
 * Takes typed props only; the surface reads `cwv/read` and Telemetry's `events/web-vitals` and maps them through
 * `speedModel.ts`.
 */
import { seoSpeedFixWords } from './checkWords.js';
import { formatMoment } from './model.js';
import { SECTION_INSET } from './parts.js';
import { useSeoWords } from './useSeoWords.js';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import * as React from 'react';
import {
  Button,
  ContentInset,
  DetailsPane,
  DetailsPaneFooter,
  FactStrip,
  HappierRadioChoiceList,
  Icon,
  ItemGroup,
  Popover,
  Row,
  Select,
  StackedSeriesChart,
  Stack,
  SurfaceState,
  Text,
  usePluginTheme,
  type HappierSeries,
  type StackedSeriesPlot,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  labInpNote,
  labDeployDelta,
  labRunLabel,
  labDiffRows,
  labFacts,
  formatMilliseconds,
  type SeoCwvMetric,
  type SeoLabRun,
  type SeoSpeedBand,
  type SeoSpeedLane,
} from './speedModel.js';

const METRICS = [
  { value: 'lcp', label: 'LCP' },
  { value: 'inp', label: 'INP' },
  { value: 'cls', label: 'CLS' },
  { value: 'ttfb', label: 'TTFB' },
] as const;
const formFactors = (text: PluginTranslate) => [
  { value: 'PHONE', label: text('plugins.seo.ui.mobile', 'Mobile') },
  { value: 'DESKTOP', label: text('plugins.seo.ui.desktop', 'Desktop') },
];
const LABEL_WIDTH = 256;
/** A chart narrower than this says nothing beside its label, so it takes its own line under it. */
const MIN_PLOT_WIDTH = 280;
const LANE_HEIGHT = { rum: 128, crux: 92, lab: 92 } as const;

export type SeoFormFactor = 'PHONE' | 'DESKTOP';
export type SeoSpeedMarker = Readonly<{
  id: string;
  at: number;
  version: string;
}>;
export type SeoLabRunner = 'local' | 'psi';
export type SeoLabStart = Readonly<{
  page: string;
  pages: readonly string[];
  formFactor: SeoFormFactor;
  runner: SeoLabRunner;
}>;

export type SeoSpeedTabProps = Readonly<{
  metric: SeoCwvMetric;
  onMetricChange: (metric: SeoCwvMetric) => void;
  formFactor: SeoFormFactor;
  onFormFactorChange: (formFactor: SeoFormFactor) => void;
  lanes: readonly SeoSpeedLane[];
  /** One time axis for every lane, oldest first; deploy markers are an overlay, never an observation. */
  axis: readonly number[];
  markers: readonly SeoSpeedMarker[];
  runs: readonly SeoLabRun[];
  running: Readonly<{ run: number; of: number }> | null;
  start: SeoLabStart;
  onStartChange: (start: SeoLabStart) => void;
  onRunLab: () => unknown;
  onCancelRun?: () => unknown;
  openRunId: string | null;
  onOpenRun: (id: string | null) => void;
  /** The lane whose action is running now (a CrUX refresh), so its button shows it is busy. */
  busyLane?: SeoSpeedLane['id'] | null;
  onLaneAction: (lane: SeoSpeedLane['id']) => void;
  onFixWithAgent: (run: SeoLabRun) => void;
}>;

const bandMarks = (band: SeoSpeedBand | null) =>
  band === 'poor'
    ? (['danger'] as const)
    : band === 'needsImprovement'
      ? (['warning'] as const)
      : ([] as const);

/** The lane's value pill. Its band word is the pill's explanation (hover, focus or press), never a line under it. */
function ValuePill(props: Readonly<{ lane: SeoSpeedLane }>) {
  const [open, setOpen] = React.useState(false);
  const { lane } = props;
  if (!lane.tip)
    return (
      <Text
        variant="label"
        tone="secondary"
        value={lane.valueText}
        testID={`seo-speed-value-${lane.id}`}
      />
    );
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={lane.valueText}
      triggerAppearance="status"
      triggerSize="small"
      triggerMarks={bandMarks(lane.band)}
      triggerAccessibilityLabel={`${lane.title} ${lane.valueText}, ${lane.tip}`}
      placement="bottom"
      testID={`seo-speed-value-${lane.id}`}
    >
      <Text variant="meta" value={lane.tip} />
    </Popover>
  );
}

function LaneLabel(
  props: Readonly<{ lane: SeoSpeedLane; busy: boolean; onAction: () => void }>,
) {
  const { lane } = props;
  return (
    <Stack
      gap="small"
      // Alone on its line it spans the page; beside the plot the plot takes the room that is left.
      style={{ flexBasis: LABEL_WIDTH, flexGrow: 1, minWidth: 0 }}
      testID={`seo-speed-lane-label-${lane.id}`}
    >
      <Stack gap="none">
        <Row gap="small" align="center">
          <Text variant="label" emphasis="semiBold" value={lane.title} />
          <Stack grow />
          <ValuePill lane={lane} />
        </Row>
        <Text variant="meta" tone="secondary" value={lane.source} />
      </Stack>
      {lane.unavailable ? (
        <Stack gap="xsmall" align="flex-start">
          <Text variant="meta" tone="secondary" value={lane.unavailable.line} />
          <Button
            title={lane.unavailable.action}
            variant="plain"
            size="small"
            busy={props.busy}
            onPress={props.onAction}
          />
        </Stack>
      ) : (
        <Row gap="medium" wrap align="center">
          {lane.facts.map((fact) => (
            <Row key={fact.text} gap="xsmall" align="center">
              <Icon name={fact.icon} size="small" tone="secondary" />
              <Text variant="meta" tone="secondary" value={fact.text} />
            </Row>
          ))}
          {lane.refresh ? (
            <Button
              title={lane.refresh}
              variant="plain"
              size="small"
              busy={props.busy}
              onPress={props.onAction}
            />
          ) : null}
        </Row>
      )}
    </Stack>
  );
}

function bucketOf(axis: readonly number[], at: number): number {
  let best = -1;
  for (let index = 0; index < axis.length; index += 1)
    if (axis[index]! <= at) best = index;
  return best;
}

function MarkerOverlay(
  props: Readonly<{
    plot: StackedSeriesPlot;
    markers: readonly SeoSpeedMarker[];
    axis: readonly number[];
  }>,
) {
  const theme = usePluginTheme();
  return (
    <>
      {props.markers.map((marker) => {
        const x = props.plot.centers[bucketOf(props.axis, marker.at)];
        return x === undefined ? null : (
          <Stack
            key={marker.id}
            style={{
              position: 'absolute',
              left: x,
              top: 0,
              width: 1,
              height: props.plot.height,
              backgroundColor: theme.colors.divider,
            }}
          />
        );
      })}
    </>
  );
}

function LanePlot(
  props: Readonly<{
    lane: SeoSpeedLane;
    axis: readonly number[];
    markers: readonly SeoSpeedMarker[];
  }>,
) {
  const theme = usePluginTheme();
  const { lane, axis } = props;
  const series = React.useMemo<HappierSeries[]>(() => {
    const byBucket = new Map<number, number>();
    for (const point of lane.points)
      if (point.value !== null) {
        const bucket = bucketOf(axis, point.at);
        if (bucket >= 0) byBucket.set(bucket, point.value);
      }
    return [
      {
        id: lane.id,
        label: `${lane.title} · ${lane.source}`,
        color:
          lane.id === 'rum' ? theme.colors.text : theme.colors.secondaryText,
        points: axis.map((at, index) => ({
          id: String(index),
          x: index,
          y: byBucket.get(index) ?? null,
        })),
      },
    ];
  }, [axis, lane, theme.colors.secondaryText, theme.colors.text]);
  return (
    <Stack style={{ height: LANE_HEIGHT[lane.id], flexBasis: MIN_PLOT_WIDTH, flexGrow: 1000, minWidth: 0 }}>
      <StackedSeriesChart
        theme={theme}
        label={`${lane.title}, ${lane.source}`}
        series={series}
        variant="line"
        size="inline"
        viewportHeight={LANE_HEIGHT[lane.id]}
        showAxis={false}
        showLegend={false}
        showGrid={false}
        testID={`seo-speed-lane-${lane.id}`}
        renderPlotOverlay={(plot) => (
          <MarkerOverlay plot={plot} markers={props.markers} axis={axis} />
        )}
      />
    </Stack>
  );
}

/** Run a lab audit: page and device side by side, 50/50, then where it runs, then one primary. */
export function SeoLabStartBody(
  props: Readonly<{
    start: SeoLabStart;
    onChange: (start: SeoLabStart) => void;
    onRun: () => unknown;
  }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const theme = usePluginTheme();
  const { start } = props;
  return (
    <Stack gap="medium" testID="seo-lab-start">
      <Stack gap="none">
        <Text variant="label" emphasis="semiBold" value={text('plugins.seo.ui.runALabAudit', 'Run a lab audit')} />
        <Text
          variant="meta"
          tone="secondary"
          value={text('plugins.seo.ui.measuresOnePageTheSame', 'Measures one page the same way every time.')}
        />
      </Stack>
      <Row gap="medium">
        <Stack grow style={{ flexBasis: 0 }}>
          <Select
            label={text('plugins.seo.ui.page', 'Page')}
            presentation="field"
            options={start.pages.map((page) => ({ value: page, label: page }))}
            value={start.page}
            onChange={(value) =>
              props.onChange({ ...start, page: String(value) })
            }
          />
        </Stack>
        <Stack grow style={{ flexBasis: 0 }}>
          <Select
            label={text('plugins.seo.ui.device', 'Device')}
            presentation="segmented"
            options={formFactors(text)}
            value={start.formFactor}
            onChange={(value) =>
              props.onChange({ ...start, formFactor: value as SeoFormFactor })
            }
          />
        </Stack>
      </Row>
      <HappierRadioChoiceList
        presentation="rows"
        theme={theme}
        accessibilityLabel={text('plugins.seo.ui.runsOn', 'Runs on')}
        value={start.runner}
        onChange={(runner) => props.onChange({ ...start, runner })}
        options={[
          {
            id: 'local',
            title: text('plugins.seo.ui.localChrome', 'Local Chrome'),
            description: text('plugins.seo.ui.loadsThePageThreeTimes', "Loads the page three times on the site's Machine and keeps the median."),
            trailing: labRunLabel('local', words),
            trailingTone: 'quiet',
          },
          {
            id: 'psi',
            title: 'PageSpeed Insights',
            description: text('plugins.seo.ui.googleLoadsThePageOnce', 'Google loads the page once and receives its address.'),
            trailing: labRunLabel('psi', words),
            trailingTone: 'quiet',
          },
        ]}
      />
      <Text
        variant="meta"
        tone="secondary"
        value={text('plugins.seo.ui.bothLoadThePageOn', 'Both load the page on a simulated device. Compare runs of the same page, device and runner.')}
      />
      <Row gap="small" justify="flex-end">
        <Button
          title={text('plugins.seo.ui.runLabAudit', 'Run lab audit')}
          onPress={props.onRun}
          testID="seo-lab-run"
        />
      </Row>
    </Stack>
  );
}

function RunRow(props: Readonly<{ run: SeoLabRun; onOpen: () => void }>) {
  const words = useSeoWords();
  const { text } = words;
  const { run } = props;
  const tbt = labFacts(run, words).find((fact) => fact.metric === 'tbt');
  const delta = labDeployDelta(run, words);
  const when = formatMoment(run.observedAt, Date.now(), words);
  return (
    <Row gap="medium" align="center" style={SECTION_INSET} testID={`seo-lab-row-${run.id}`}>
      <Stack grow gap="none">
        <Text variant="label" value={run.url} numberOfLines={1} />
        <Text
          variant="meta"
          tone="secondary"
          value={[
            run.source === 'psi' ? 'PageSpeed Insights' : text('plugins.seo.ui.localChrome', 'Local Chrome'),
            run.strategy,
            when,
            ...(run.commitSha ? [text('plugins.seo.ui.deploy2', 'deploy {version}', { version: run.commitSha.slice(0, 7) })] : []),
          ].join(' · ')}
        />
      </Stack>
      <Stack gap="none" align="flex-end">
        <Text
          variant="label"
          tone={
            tbt?.band === 'poor'
              ? 'danger'
              : tbt?.band === 'needsImprovement'
                ? 'warning'
                : 'neutral'
          }
          value={tbt ? `TBT ${tbt.value}` : '—'}
        />
        {delta ? (
          <Text
            variant="meta"
            tone={delta.worse ? 'warning' : 'secondary'}
            value={delta.text}
          />
        ) : null}
      </Stack>
      <Button
        title={text('plugins.seo.ui.details', 'Details')}
        variant="plain"
        size="small"
        onPress={props.onOpen}
      />
    </Row>
  );
}

/** The completed run: lab metrics with TBT (never a lab INP), the change since the last deploy, and the fixes. */
export function SeoLabRunDetail(
  props: Readonly<{ run: SeoLabRun; onClose: () => void; onFix: () => void }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const { run } = props;
  const facts = labFacts(run, words);
  const diff = labDiffRows(run, words);
  const score = run.metrics.score;
  return (
    <DetailsPane
      open
      title={text('plugins.seo.ui.labRun', 'Lab run')}
      subtitle={[
        run.url,
        run.source === 'psi' ? 'PageSpeed Insights' : text('plugins.seo.ui.localChrome', 'Local Chrome'),
        run.strategy,
      ].join(' · ')}
      onClose={props.onClose}
    >
      <Stack gap="large" testID="seo-lab-detail">
        <ItemGroup
          title={text('plugins.seo.ui.labMetrics', 'Lab metrics')}
          surface="none"
          description={
            typeof score === 'number'
              ? text('plugins.seo.ui.performance', 'Performance {score}', { score: Math.round(score * 100) })
              : text('plugins.seo.ui.performanceScoreNotReported', 'Performance score not reported')
          }
        >
          <FactStrip
            facts={facts.map((fact) => ({
              key: fact.metric,
              label: fact.label,
              value: fact.value,
              ...(fact.band === 'poor'
                ? { tone: 'danger' as const }
                : fact.band === 'needsImprovement'
                  ? { tone: 'attention' as const }
                  : {}),
            }))}
          />
          <Text
            variant="meta"
            tone="secondary"
            value={`${labRunLabel(run.source, words)}. ${labInpNote(text)}`}
            testID="seo-lab-inp-note"
          />
        </ItemGroup>
        {run.deployId ? (
          <ItemGroup
            title={text('plugins.seo.ui.sinceTheLastDeploy', 'Since the last deploy')}
            surface="none"
            description={
              run.diff
                ? text('plugins.seo.ui.comparedOnTheSamePage', 'Compared on the same page, device and runner.')
                : text('plugins.seo.ui.aComparisonNeedsALab', 'A comparison needs a lab run from the previous deploy.')
            }
          >
            {diff.map((row) => (
              <Row key={row.metric} gap="medium">
                <Stack grow>
                  <Text variant="label" value={row.label} />
                </Stack>
                <Text variant="label" tone="secondary" value={row.before} />
                <Text
                  variant="label"
                  tone={row.worse ? 'warning' : 'neutral'}
                  value={row.after}
                />
              </Row>
            ))}
          </ItemGroup>
        ) : null}
        {run.lcpElement ? (
          <ItemGroup
            title={text('plugins.seo.ui.largestContentfulPaint', 'Largest contentful paint')}
            surface="none"
            description={text('plugins.seo.ui.theElementThePagePainted', 'The element the page painted last.')}
          >
            <Text variant="label" value={run.lcpElement} selectable />
          </ItemGroup>
        ) : null}
        {run.diagnostics?.length ? (
          <ItemGroup
            title={text('plugins.seo.ui.topFixes', 'Top fixes')}
            surface="none"
            description={text('plugins.seo.ui.rankedByTheTimeEach', 'Ranked by the time each saves.')}
          >
            {run.diagnostics.map((item) => (
              <Row key={item.id} gap="medium">
                <Stack grow>
                  <Text variant="label" value={seoSpeedFixWords(item.id, text)} />
                </Stack>
                <Text
                  variant="meta"
                  tone="secondary"
                  value={`−${formatMilliseconds(item.savingsMs, words.locale)}`}
                />
              </Row>
            ))}
          </ItemGroup>
        ) : null}
      </Stack>
      <DetailsPaneFooter>
        <Button title={text('plugins.seo.ui.fixWithAgent2', 'Fix with agent')} onPress={props.onFix} />
      </DetailsPaneFooter>
    </DetailsPane>
  );
}

export function SeoSpeedTab(props: SeoSpeedTabProps) {
  const text = usePluginTranslation();
  const [startOpen, setStartOpen] = React.useState(false);
  const openRun = props.runs.find((run) => run.id === props.openRunId) ?? null;
  return (
    <Stack gap="large" testID="seo-speed">
      <ContentInset><Row gap="medium" align="center" wrap>
        <Select
          label={text('plugins.seo.ui.device', 'Device')}
          presentation="segmented"
          options={formFactors(text)}
          value={props.formFactor}
          onChange={(value) => props.onFormFactorChange(value as SeoFormFactor)}
        />
        <Select
          label={text('plugins.seo.ui.metric', 'Metric')}
          presentation="segmented"
          options={METRICS}
          value={props.metric}
          onChange={(value) => props.onMetricChange(value as SeoCwvMetric)}
        />
        <Stack grow />
        {props.running ? (
          <Button
            title={props.running.of > 1 ? text('plugins.seo.ui.runningOf', 'Running · {run} of {total}', { run: props.running.run, total: props.running.of }) : text('plugins.seo.ui.running', 'Running')}
            variant="secondary"
            disabled
            onPress={() => undefined}
          />
        ) : (
          <Popover
            open={startOpen}
            onOpenChange={setStartOpen}
            trigger={text('plugins.seo.ui.runLabAudit', 'Run lab audit')}
            triggerAccessibilityLabel={text('plugins.seo.ui.runLabAudit', 'Run lab audit')}
            triggerAppearance="primary"
            placement="bottom"
            testID="seo-lab-start-trigger"
          >
            <SeoLabStartBody
              start={props.start}
              onChange={props.onStartChange}
              onRun={() => {
                setStartOpen(false);
                return props.onRunLab();
              }}
            />
          </Popover>
        )}
      </Row></ContentInset>
      <ItemGroup
        title={text('plugins.seo.ui.coreWebVitals', 'Core Web Vitals')}
        description={text('plugins.seo.ui.realUsersChromeUsersAnd', 'Real users, Chrome users and lab runs stay apart; each lane keeps its source.')}
      >
        {props.lanes.map((lane) => lane.id === 'rum' && lane.unavailable ? (
          <SurfaceState
            key={lane.id}
            kind="unavailable"
            size="line"
            title={lane.unavailable.line}
            action={{ label: lane.unavailable.action, onPress: () => props.onLaneAction(lane.id) }}
          />
        ) : (
          <Row
            key={lane.id}
            gap="medium"
            align="center"
            wrap
            style={SECTION_INSET}
            testID={`seo-speed-lane-row-${lane.id}`}
          >
            <LaneLabel
              lane={lane}
              busy={props.busyLane === lane.id}
              onAction={() => props.onLaneAction(lane.id)}
            />
            <LanePlot lane={lane} axis={props.axis} markers={props.markers} />
          </Row>
        ))}
      </ItemGroup>
      <ItemGroup
        title={text('plugins.seo.ui.labRuns', 'Lab runs')}
        description={text('plugins.seo.ui.oneRunPerPageAnd', 'One run per page and device; compare like with like.')}
      >
        {props.running ? (
          <Row gap="medium" align="center" style={SECTION_INSET} testID="seo-lab-running">
            <Stack grow>
              <Text
                variant="label"
                value={`${props.running.of > 1 ? text('plugins.seo.ui.runOf', 'Run {run} of {total}', { run: props.running.run, total: props.running.of })
                  : text('plugins.seo.ui.running', 'Running')} · ${text('plugins.seo.ui.measuringLcpBlockingTimeAnd', 'measuring LCP, blocking time and CLS')}`}
              />
            </Stack>
            {props.onCancelRun ? (
              <Button
                title={text('plugins.seo.ui.cancel', 'Cancel')}
                variant="plain"
                size="small"
                onPress={props.onCancelRun}
              />
            ) : null}
          </Row>
        ) : null}
        {props.runs.length === 0 && !props.running ? (
          <Stack style={SECTION_INSET}>
            <Text
              variant="meta"
              tone="secondary"
              value={text('plugins.seo.ui.noLabRunsYetRun', 'No lab runs yet. Run one to see how a page loads under the same conditions every time.')}
            />
          </Stack>
        ) : (
          props.runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              onOpen={() => props.onOpenRun(run.id)}
            />
          ))
        )}
      </ItemGroup>
      {openRun ? (
        <SeoLabRunDetail
          run={openRun}
          onClose={() => props.onOpenRun(null)}
          onFix={() => props.onFixWithAgent(openRun)}
        />
      ) : null}
    </Stack>
  );
}
