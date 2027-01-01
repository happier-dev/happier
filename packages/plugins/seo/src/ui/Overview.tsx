import { useSeoWords } from './useSeoWords.js';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { SeoFailure } from './useSeoRead.js';
import { formatSeoNumber } from './seoIntlCache.js';
/**
 * The site's Overview: what search did over the period (four measures and their chart, deploys marked on it), how
 * healthy the pages are, and the crawls behind both. Every value comes from the view model; this file only lays it out
 * through the shared owners (Select, ItemGroup, StackedSeriesChart, CompositionStrip, Popover, states).
 */
import * as React from 'react';
import {
  Button,
  CompositionStrip,
  ContentInset,
  EmptyState,
  Action,
  HappierPressable,
  HappierSkeletonBlock,
  Icon,
  IconButton,
  Item,
  ItemGroup,
  LoadingState,
  Popover,
  Row,
  Select,
  StackedSeriesChart,
  Stack,
  SurfaceState,
  Text,
  usePluginTheme,
  useSeriesAreaWash,
  type HappierSeries,
  type StackedSeriesPlot,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import type {
  SeoChartDay,
  SeoCrawlRow,
  SeoDeployMarker,
  SeoHealth,
  SeoKpi,
  SeoKpiId,
  SeoPeriod,
} from './model.js';
import { formatCompact, pagePath } from './model.js';
import { SeoStateText, SeverityDot } from './parts.js';
import { formatCount, formatPercent, sourceSetup } from './sources.js';

export type SeoDevice = 'all' | 'desktop' | 'mobile';
type SeoSearchHistory =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'offline'; machine: string; lastSeen: string | null }>
  | Readonly<{
      kind: 'failed';
      title: string;
      failure: SeoFailure;
      onRetry: () => unknown;
    }>
  | Readonly<{
      kind: 'ready';
      kpis: readonly SeoKpi[];
      days: readonly SeoChartDay[];
      markers: readonly SeoDeployMarker[];
      finalThrough: string | null;
    }>;

export type SeoOverviewHistory =
  | Exclude<SeoSearchHistory, { kind: 'ready' }>
  | (Extract<SeoSearchHistory, { kind: 'ready' }> & Readonly<{
      offlineCrawlMachine?: string;
      /** Set while the chosen device or country is being read, or when that read failed: its numbers aren't here yet. */
      searchRead?: Exclude<SeoSearchHistory, { kind: 'ready' | 'offline' }>;
      /** Null until the first crawl finishes. */
      health: SeoHealth | null;
      healthLine: string;
      /** Set while the finished crawl behind `health` is being read, or when that read failed. */
      healthRead?: Readonly<{ kind: 'loading' }> | Readonly<{ kind: 'failed'; failure: SeoFailure; onRetry: () => unknown }>;
      /** The site crawls again after each deploy of its Environment. */
      crawlsAfterDeploy?: boolean;
      crawls: readonly SeoCrawlRow[];
    }>);

export type SeoOverviewProps = Readonly<{
  period: SeoPeriod;
  onPeriodChange: (period: SeoPeriod) => void;
  device: SeoDevice;
  onDeviceChange: (device: SeoDevice) => void;
  searchFiltersEnabled?: boolean;
  countryFilter?: Readonly<{ value: string; choices: readonly string[]; onChange: (value: string) => void }>;
  /** Set while Search Console isn't connected: with no retained days the page offers it in place of an empty chart. */
  onConnectSearch?: (() => void) | undefined;
  comparedWith?: string;
  history: SeoOverviewHistory;
  /** A crawl in progress: said on one live line above the last finished crawl's numbers. */
  running: Readonly<{
    label: string;
    done: number | null;
    total: number | null;
  }> | null;
  onOpenDeployDiff: (crawlId: string) => void;
  renderDeploySearchImpact?: (crawlId: string) => React.ReactNode;
  unplottedSearchDeploys?: readonly { id: string; title: string }[];
  onOpenAudit: () => void;
  onOpenIssue: (issueId: string) => void;
  onOpenCrawl: (crawlId: string) => void;
  onFixCritical: () => void;
  onRecrawl: () => void;
}>;

const DEFAULT_PLOTTED: readonly SeoKpiId[] = ['clicks', 'impressions'];
const CHART_HEIGHT = 220;
/** The Environment's summary draws the same lines on a plot half as high. */
const SUMMARY_CHART_HEIGHT = 112;
const SPARK_HEIGHT = 24;
/** The room a version chip is centred in over its deploy's hairline. */
const MARKER_SLOT = 72;
/** The band above the plot the version chips sit in, so a chip never covers the lines it annotates (lab R3). */
const MARKER_BAND = 28;

function FilterBar(props: SeoOverviewProps) {
  const text = usePluginTranslation();
  const offline = props.history.kind === 'offline';
  return (
    <ContentInset><Row gap="small" align="center" wrap>
      <Select
        label={text('plugins.seo.ui.period', 'Period')}
        presentation="segmented"
        options={[
          { value: '7d', label: text('plugins.seo.ui.7d', '7d') },
          { value: '28d', label: text('plugins.seo.ui.28d', '28d') },
          { value: '3m', label: text('plugins.seo.ui.3m', '3m') },
          { value: '16m', label: text('plugins.seo.ui.16m', '16m') },
        ]}
        value={props.period}
        disabled={offline}
        onChange={(value) => props.onPeriodChange(value as SeoPeriod)}
      />
      <Select
        label={text('plugins.seo.ui.device', 'Device')}
        presentation="segmented"
        options={[
          { value: 'all', label: text('plugins.seo.ui.all2', 'All') },
          { value: 'desktop', label: text('plugins.seo.ui.desktop', 'Desktop') },
          { value: 'mobile', label: text('plugins.seo.ui.mobile', 'Mobile') },
        ]}
        value={props.device}
        disabled={offline || props.searchFiltersEnabled === false}
        onChange={(value) => props.onDeviceChange(value as SeoDevice)}
      />
      {props.countryFilter && (props.countryFilter.value || props.countryFilter.choices.length > 0) ? (
        <Select
          label={text('plugins.seo.ui.country', 'Country')}
          presentation="menu"
          options={[
            { value: 'all', label: text('plugins.seo.ui.allCountries', 'All countries') },
            ...(props.countryFilter.value && !props.countryFilter.choices.includes(props.countryFilter.value)
              ? [{ value: props.countryFilter.value, label: props.countryFilter.value }] : []),
            ...props.countryFilter.choices.map(code => ({ value: code, label: code })),
          ]}
          value={props.countryFilter.value || 'all'}
          disabled={offline || props.searchFiltersEnabled === false}
          onChange={value => props.countryFilter?.onChange(value === 'all' ? '' : String(value))}
        />
      ) : null}
      <Stack grow />
      {props.comparedWith ? (
        <Text
          variant="meta"
          tone="muted"
          value={text('plugins.seo.ui.comparedWith2', 'Compared with {period}', { period: props.comparedWith })}
        />
      ) : null}
    </Row></ContentInset>
  );
}

/** A hairline line of the measure's last 28 days, drawn by the shared chart owner. */
function Sparkline(
  props: Readonly<{
    id: string;
    values: readonly (number | null)[];
    plotted: boolean;
  }>,
) {
  const theme = usePluginTheme();
  const series = React.useMemo<HappierSeries[]>(
    () => [
      {
        id: props.id,
        label: props.id,
        color: props.plotted ? theme.colors.text : theme.colors.mutedText,
        points: props.values.map((y, index) => ({
          id: String(index),
          x: index,
          y,
        })),
      },
    ],
    [
      props.id,
      props.plotted,
      props.values,
      theme.colors.mutedText,
      theme.colors.text,
    ],
  );
  return (
    <Stack gap="none" style={{ height: SPARK_HEIGHT, alignSelf: 'stretch' }}>
      <StackedSeriesChart
        theme={theme}
        label=""
        series={series}
        variant="line"
        size="inline"
        viewportHeight={SPARK_HEIGHT}
        strokeWidth={1}
        fitLine
        showAxis={false}
        showLegend={false}
        showGrid={false}
        showReadout={false}
        decorative
      />
    </Stack>
  );
}

/** One measure's figure: its name, its number and change, and its 28-day hairline. Shared by the tiles and the Environment card. */
export function SeoKpiFigure(props: Readonly<{ kpi: SeoKpi | null; label: string; plotted: boolean; loading?: boolean | undefined }>) {
  const theme = usePluginTheme();
  const { kpi } = props;
  return (
    <>
      <Text variant="meta" tone="secondary" value={props.label} />
      <Row gap="xsmall" align="baseline">
        {props.loading && !kpi ? (
          <HappierSkeletonBlock color={theme.colors.divider} width={56} height={16} style={{ alignSelf: 'center' }} />
        ) : null}
        <Text
          variant="title"
          tone={props.plotted ? 'neutral' : 'secondary'}
          // While it is read, the number keeps its line and its place under its name.
          value={kpi?.value ?? (props.loading ? '\u00a0' : '—')}
        />
        {kpi?.change ? (
          <Text
            variant="meta"
            tone={kpi.improved === false ? 'danger' : 'secondary'}
            value={kpi.improved === null ? kpi.change : `${kpi.improved ? '↑' : '↓'} ${kpi.change}`}
          />
        ) : null}
      </Row>
      {kpi ? (
        <Sparkline id={kpi.id} values={kpi.spark} plotted={props.plotted} />
      ) : (
        <Stack style={{ height: SPARK_HEIGHT }} />
      )}
    </>
  );
}

/** One measure: its number, its change, its sparkline; pressing it plots or unplots it on the chart below. */
function KpiTile(
  props: Readonly<{
    kpi: SeoKpi | null;
    label: string;
    plotted: boolean;
    loading: boolean;
    onToggle?: (() => void) | undefined;
  }>,
) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const { kpi } = props;
  const testID = `seo-kpi-${kpi?.id ?? props.label}`;
  const style = {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 140,
    padding: theme.spacing.medium,
    gap: theme.spacing.xsmall,
  };
  if (!props.onToggle) return (
    <Stack testID={testID} style={style}>
      <SeoKpiFigure kpi={kpi} label={props.label} loading={props.loading} plotted />
    </Stack>
  );
  return (
    <HappierPressable
      onPress={props.onToggle}
      accessibilityRole="switch"
      checked={props.plotted}
      disabled={!kpi}
      accessibilityLabel={text('plugins.seo.ui.plotted', '{measure}, plotted', { measure: kpi ? `${props.label} ${kpi.value}` : props.label })}
      testID={testID}
      style={style}
    >
      {/* The plotted mark spans this tile's content only, so two plotted neighbours read as two tiles (lab R3). */}
      <Stack
        style={{
          position: 'absolute',
          top: 0,
          left: theme.spacing.medium,
          right: theme.spacing.medium,
          height: 2,
          backgroundColor: props.plotted ? theme.colors.text : 'transparent',
        }}
      />
      <SeoKpiFigure kpi={kpi} label={props.label} loading={props.loading} plotted={props.plotted} />
    </HappierPressable>
  );
}

const KPI_IDS: readonly SeoKpiId[] = ['clicks', 'impressions', 'ctr', 'position'];
const kpiLabel = (id: SeoKpiId, text: PluginTranslate): string =>
  id === 'clicks' ? text('plugins.seo.ui.clicks', 'Clicks') : id === 'impressions' ? text('plugins.seo.ui.impressions', 'Impressions') : id === 'ctr' ? text('plugins.seo.ui.avgCtr', 'Avg. CTR') : text('plugins.seo.ui.avgPosition', 'Avg. position');

/** The deploy popover's three lines: version and title with ↗, commit and time, then what the deploy did. */
export function SeoDeployPopoverBody(
  props: Readonly<{ marker: SeoDeployMarker; onOpen?: (() => void) | undefined; children?: React.ReactNode }>,
) {
  const text = usePluginTranslation();
  const { marker } = props;
  return (
    <Stack
      gap="small"
      style={{ minWidth: 240 }}
      testID={`seo-deploy-popover-${marker.id}`}
    >
      <Row gap="small" align="center">
        <Text variant="label" emphasis="semiBold" value={marker.version} />
        {marker.title ? <Text variant="label" value={marker.title} /> : null}
        <Stack grow />
        {props.onOpen ? <IconButton
          accessibilityLabel={text('plugins.seo.ui.openDeployDiff', 'Open deploy diff')}
          icon={<Icon name="external" size="small" />}
          onPress={props.onOpen}
        /> : null}
      </Row>
      <Text
        variant="meta"
        tone="secondary"
        value={[marker.commit, marker.when].filter(Boolean).join(' · ')}
      />
      <Row gap="large">
        {marker.critical !== null ? (
          <Stack gap="none">
            <Text
              variant="label"
              tone={marker.critical > 0 ? 'danger' : 'neutral'}
              value={String(marker.critical)}
            />
            <Text variant="meta" tone="secondary" value={marker.critical === 1
              ? text('plugins.seo.ui.criticalIssue', 'critical issue') : text('plugins.seo.ui.criticalIssues', 'critical issues')} />
          </Stack>
        ) : null}
        {marker.impressionsChange ? (
          <Stack gap="none">
            <Text variant="label" value={marker.impressionsChange} />
            <Text
              variant="meta"
              tone="secondary"
              value={text('plugins.seo.ui.impressionsNext7Days', 'impressions, next 7 days')}
            />
          </Stack>
        ) : null}
      </Row>
      {props.children}
    </Stack>
  );
}

/** Deploys drawn on the plot the chart hands over: a hairline per deploy, its version chip, rose when it broke pages. */
function DeployMarkers(
  props: Readonly<{
    plot: StackedSeriesPlot;
    markers: readonly SeoDeployMarker[];
    openId: string | null;
    onOpenChange: (id: string | null) => void;
    onOpenDiff?: ((id: string) => void) | undefined;
    onOpenSearchImpact?: ((crawlId: string) => void) | undefined;
  }>,
) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  return (
    <>
      {props.markers.map((marker) => {
        const x = props.plot.centers[marker.day];
        if (x === undefined) return null;
        const open = props.openId === marker.id;
        return (
          <React.Fragment key={marker.id}>
            <Stack
              style={{
                position: 'absolute',
                left: x,
                top: 0,
                width: 1,
                height: props.plot.height,
                backgroundColor: open
                  ? theme.colors.text
                  : theme.colors.divider,
              }}
            />
            <Stack
              align="center"
              style={{
                position: 'absolute',
                left: x - MARKER_SLOT / 2,
                width: MARKER_SLOT,
                top: -MARKER_BAND,
              }}
            >
              <Popover
                open={open}
                onOpenChange={(next) =>
                  props.onOpenChange(next ? marker.id : null)
                }
                trigger={marker.version}
                triggerAppearance="status"
                triggerSize="small"
                {...(marker.critical
                  ? { triggerMarks: ['danger' as const] }
                  : {})}
                triggerAccessibilityLabel={[marker.version, marker.title]
                  .filter(Boolean)
                  .join(' ')}
                placement="bottom"
                testID={`seo-deploy-${marker.id}`}
              >
                <SeoDeployPopoverBody
                  marker={marker}
                  onOpen={props.onOpenDiff ? () => props.onOpenDiff?.(marker.id) : undefined}
                >
                  {props.onOpenSearchImpact ? (
                    <Button title={text('plugins.seo.ui.searchImpact', 'Search impact')} variant="plain" size="small" onPress={() => {
                      props.onOpenChange(null);
                      props.onOpenSearchImpact?.(marker.id);
                    }} />
                  ) : null}
                </SeoDeployPopoverBody>
              </Popover>
            </Stack>
          </React.Fragment>
        );
      })}
    </>
  );
}

function SearchChart(
  props: Readonly<{
    days: readonly SeoChartDay[];
    plotted: readonly SeoKpiId[];
    markers: readonly SeoDeployMarker[];
    /** The Environment's summary: a lower plot that names its own lines, without the exact values' Details. */
    summary?: boolean;
    /** The days are still being read: the plot keeps its room. */
    pending?: boolean;
    onOpenDiff?: ((id: string) => void) | undefined;
    onOpenSearchImpact?: ((crawlId: string) => void) | undefined;
  }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const theme = usePluginTheme();
  const wash = useSeriesAreaWash();
  const [openId, setOpenId] = React.useState<string | null>(null);
  const series = React.useMemo<HappierSeries[]>(
    () => [
      ...(props.plotted.includes('clicks')
        ? [
            {
              id: 'clicks',
              label: text('plugins.seo.ui.clicks', 'Clicks'),
              color: theme.colors.text,
              fillOpacity: wash,
              fillFade: true,
              axis: 'left' as const,
              points: props.days.map((day) => ({
                id: day.id,
                x: day.id,
                y: day.clicks,
                label: day.label,
              })),
            },
          ]
        : []),
      ...(props.plotted.includes('impressions')
        ? [
            {
              id: 'impressions',
              label: text('plugins.seo.ui.impressions', 'Impressions'),
              color: theme.colors.secondaryText,
              fillOpacity: wash,
              fillFade: true,
              axis: 'right' as const,
              points: props.days.map((day) => ({
                id: day.id,
                x: day.id,
                y: day.impressions,
                label: day.label,
              })),
            },
          ]
        : []),
    ],
    [
      props.days,
      props.plotted,
      theme.colors.secondaryText,
      theme.colors.text,
      wash, text,
    ],
  );
  // Four evenly spaced dates, first and last included (lab R3): weekly dates plus the last day collide on a phone.
  const ticks = React.useMemo(() => {
    const last = props.days.length - 1;
    const buckets = [...new Set([0, 1, 2, 3].map((step) => Math.round((step * last) / 3)))];
    return buckets.flatMap((bucket) => {
      const day = props.days[bucket];
      return day ? [{ label: day.label, bucket }] : [];
    });
  }, [props.days]);
  if (series.length === 0) return <Stack style={{ height: (props.summary ? SUMMARY_CHART_HEIGHT : CHART_HEIGHT) + MARKER_BAND }} />;
  return (
    <Stack style={{ paddingTop: props.markers.length > 0 || (props.pending && !props.summary) ? MARKER_BAND : 0 }}>
    <StackedSeriesChart
      theme={theme}
      label={props.pending ? text('plugins.seo.ui.readingSearchHistory', 'Reading search history')
        : text('plugins.seo.ui.clicksAndImpressions', 'Clicks and impressions')}
      series={series}
      variant="area"
      size={props.summary ? 'tile' : 'full'}
      viewportHeight={props.summary ? SUMMARY_CHART_HEIGHT : CHART_HEIGHT}
      pending={props.pending ?? false}
      showScaleValues
      scaleGutter={40}
      showLegend={props.summary ?? false}
      showGrid
      axisTicks={ticks}
      valueFormatter={(value) =>
        value >= 1000
          ? formatCompact(Math.round(value / 1000) * 1000, words.locale)
          : formatCount(value, words.locale)
      }
      testID="seo-overview-chart"
      renderPlotOverlay={(plot) => (
        <DeployMarkers
          plot={plot}
          markers={props.markers}
          openId={openId}
          onOpenChange={setOpenId}
          onOpenDiff={props.onOpenDiff}
          onOpenSearchImpact={props.onOpenSearchImpact}
        />
      )}
    />
    </Stack>
  );
}

const NO_MARKERS: readonly SeoDeployMarker[] = [];

/** A site's search on its Environment: four numbers and their two lines. The rest of SEO is one press away. */
export function SearchSummary(props: Readonly<{ history: Exclude<SeoSearchHistory, { kind: 'offline' }>; action: React.ReactNode }>) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const { history } = props;
  const loading = history.kind === 'loading';
  const ready = history.kind === 'ready' ? history : null;
  const measured = ready?.days.some(day => day.clicks !== null || day.impressions !== null);
  return (
    <ItemGroup testID="seo-search-card" title={text('plugins.seo.ui.search', 'Search')} action={props.action}>
      {history.kind === 'failed' ? (
        <Action.Failure title={history.title} execution={history.failure} onRetry={history.onRetry} />
      ) : ready && !measured ? (
        <SurfaceState kind="empty" size="line"
          title={text('plugins.seo.ui.noSearchDataForSite', 'No search data for this site yet.')} />
      ) : (
        // The numbers and lines stand on the page's text edge. The deploys are this page's own history, not marked here again.
        <ContentInset>
          <Stack gap="large" style={{ paddingVertical: theme.spacing.medium }}>
            <Row gap="large" wrap>
              {KPI_IDS.map((id) => (
                <Stack key={id} gap="xsmall" testID={`seo-kpi-${id}`} style={{ flexGrow: 1, flexBasis: 0, minWidth: 140 }}>
                  <SeoKpiFigure label={kpiLabel(id, text)} plotted loading={loading} kpi={ready?.kpis.find((kpi) => kpi.id === id) ?? null} />
                </Stack>
              ))}
            </Row>
            <SearchChart summary pending={loading} days={ready?.days ?? []} plotted={DEFAULT_PLOTTED} markers={NO_MARKERS} />
          </Stack>
        </ContentInset>
      )}
    </ItemGroup>
  );
}

export function SearchCard(props: Readonly<{
  history: SeoSearchHistory;
  onOpenDeployDiff?: SeoOverviewProps['onOpenDeployDiff'];
  renderDeploySearchImpact?: SeoOverviewProps['renderDeploySearchImpact'];
  unplottedSearchDeploys?: SeoOverviewProps['unplottedSearchDeploys'];
  /** Search Console isn't connected: only the deploys another source can compare, no empty tiles or chart. */
  deploysOnly?: boolean;
}>) {
  const text = usePluginTranslation();
  const theme = usePluginTheme();
  const [plotted, setPlotted] =
    React.useState<readonly SeoKpiId[]>(DEFAULT_PLOTTED);
  const [impactId, setImpactId] = React.useState<string | null>(null);
  const { history } = props;
  const ready = history.kind === 'ready' ? history : null;
  const impactLabel = ready?.markers.find(marker => marker.id === impactId)?.version
    ?? props.unplottedSearchDeploys?.find(deploy => deploy.id === impactId)?.title;
  const toggle = (id: SeoKpiId) =>
    setPlotted((current) =>
      current.includes(id)
        ? current.filter((entry) => entry !== id)
        : [...current, id],
    );
  return (
    <ItemGroup testID="seo-search-card">
      {props.deploysOnly ? null : <Row gap="none" wrap>
        {KPI_IDS.map((id) => (
          <KpiTile
            key={id}
            label={kpiLabel(id, text)}
            kpi={ready?.kpis.find((kpi) => kpi.id === id) ?? null}
            loading={history.kind === 'loading'}
            plotted={ready !== null && plotted.includes(id)}
            onToggle={DEFAULT_PLOTTED.includes(id) ? () => toggle(id) : undefined}
          />
        ))}
      </Row>}
      {history.kind !== 'offline' ? <Stack gap="small" style={{ padding: theme.spacing.medium }}>
        {history.kind === 'failed' ? (
          <Action.Failure layout="centered" title={history.title} execution={history.failure} onRetry={history.onRetry} />
        ) : (
          <>
            {ready && props.unplottedSearchDeploys?.length ? <Stack gap="xsmall">
              {props.unplottedSearchDeploys?.map(deploy => (
                <Button key={deploy.id} title={text('plugins.seo.ui.searchImpact2', 'Search impact · {version}', { version: deploy.title })}
                  variant="plain" size="small" onPress={() => setImpactId(deploy.id)} />
              ))}
            </Stack> : null}
            {!props.deploysOnly ? <>
              <SearchChart
                // While a device or country is read, the plot keeps its place and its room.
                pending={history.kind === 'loading'}
                days={ready?.days ?? []}
                plotted={plotted}
                markers={ready?.markers ?? NO_MARKERS}
                onOpenDiff={props.onOpenDeployDiff}
                onOpenSearchImpact={props.renderDeploySearchImpact ? setImpactId : undefined}
              />
              <Row gap="medium" align="center" wrap>
                {ready?.finalThrough ? (
                  <Text
                    variant="meta"
                    tone="secondary"
                    value={text('plugins.seo.ui.finalDataThrough', 'Final data through {date}', { date: ready.finalThrough })}
                  />
                ) : null}
                <Stack grow />
                <Text variant="meta" tone="secondary" value={`│ ${text('plugins.seo.ui.deploy', 'Deploy')}`} />
                <Row gap="xsmall" align="center">
                  <SeverityDot severity="Critical" />
                  <Text
                    variant="meta"
                    tone="secondary"
                    value={text('plugins.seo.ui.deployWithCriticalIssues', 'Deploy with critical issues')}
                  />
                </Row>
              </Row>
            </> : null}
            {impactId && impactLabel && props.renderDeploySearchImpact ? (
              <Stack gap="small" style={{ paddingTop: theme.spacing.medium }}>
                <Row gap="small" align="center" wrap>
                  <Text variant="label" emphasis="semiBold" value={text('plugins.seo.ui.searchImpact2', 'Search impact · {version}', { version: impactLabel })} />
                  <Button title={text('plugins.seo.ui.closeSearchImpact', 'Close search impact')} variant="plain" size="small" onPress={() => setImpactId(null)} />
                </Row>
                {props.renderDeploySearchImpact(impactId)}
              </Stack>
            ) : null}
          </>
        )}
      </Stack> : null}
    </ItemGroup>
  );
}

function OfflineHealth({ machine }: Readonly<{ machine: string }>) {
  const text = usePluginTranslation();
  return <ItemGroup title={text('plugins.seo.ui.siteHealth', 'Site health')} description={text('plugins.seo.ui.shownWhenIsOnline', 'Shown when {machine} is online.', { machine })} testID="seo-site-health" />;
}

function HealthSection(
  props: SeoOverviewProps &
    Readonly<{ ready: Extract<SeoOverviewHistory, { kind: 'ready' }> }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const theme = usePluginTheme();
  const { health, healthRead, offlineCrawlMachine } = props.ready;
  const running = props.running;
  if (!health && offlineCrawlMachine !== undefined) return <OfflineHealth machine={offlineCrawlMachine} />;
  // Until a crawl has finished, the page head's Crawl now is the one action and the description the one explanation.
  const beforeFirstCrawl = !health && !healthRead;
  return (
    <ItemGroup
      title={text('plugins.seo.ui.siteHealth', 'Site health')}
      description={
        running && !beforeFirstCrawl
          ? text('plugins.seo.ui.fromTheLastFinishedCrawl', 'From the last finished crawl. A new one is running.')
          : props.ready.healthLine
      }
      action={offlineCrawlMachine === undefined && !beforeFirstCrawl ? (
        <Button
          title={text('plugins.seo.ui.recrawl', 'Re-crawl')}
          variant="plain"
          size="small"
          icon={<Icon name="refresh" size="small" />}
          disabled={running !== null}
          onPress={props.onRecrawl}
        />
      ) : undefined}
      testID="seo-site-health"
    >
      {running ? (
        <Item
          title={
            running.done !== null && running.total !== null
              ? running.total === 1 ? text('plugins.seo.ui.of1Page', '{label} · {done} of 1 page', { label: running.label, done: running.done })
                : text('plugins.seo.ui.ofPages', '{label} · {done} of {total} pages', { label: running.label, done: running.done, total: running.total })
              : `${running.label}…`
          }
          busy
          testID="seo-crawl-running"
        />
      ) : null}
      {health ? (
        <Stack gap="small" style={{ padding: theme.spacing.medium }}>
          <Row gap="xsmall" align="baseline">
            <Text
              variant="title"
              value={formatSeoNumber(health.indexable, words.locale)}
            />
            <Text
              variant="body"
              tone="secondary"
              value={text('plugins.seo.ui.indexable', '/ {count} indexable', { count: formatSeoNumber(health.total, words.locale) })}
            />
            <Stack grow />
            <Text
              variant="body"
              tone="secondary"
              value={formatPercent(health.indexable / Math.max(1, health.total), words.locale)}
            />
          </Row>
          <CompositionStrip
            theme={theme}
            label={text('plugins.seo.ui.pagesByHealth', 'Pages by health')}
            total={health.total}
            variant="strip"
            segments={[
              {
                id: 'fine',
                label: text('plugins.seo.ui.healthFine', 'fine'),
                value: health.fine,
                color: theme.colors.text,
              },
              {
                id: 'warnings',
                label: text('plugins.seo.ui.withWarnings', 'with warnings'),
                value: health.warnings,
                color: theme.colors.warning,
              },
              {
                id: 'critical',
                label: text('plugins.seo.ui.healthCritical', 'critical'),
                value: health.critical,
                color: theme.colors.danger,
              },
              {
                id: 'excluded',
                label: text('plugins.seo.ui.healthExcluded', 'excluded'),
                value: health.excluded,
                pattern: 'hatched',
                color: theme.colors.mutedText,
              },
            ]}
          />
        </Stack>
      ) : healthRead?.kind === 'loading' ? (
        <LoadingState title={text('plugins.seo.ui.readingTheLatestCrawl', 'Reading the latest crawl')} rows={2} />
      ) : healthRead?.kind === 'failed' ? (
        <Action.Failure layout="centered" title={text('plugins.seo.ui.theLatestCrawlCouldNot', 'The latest crawl could not be read')} execution={healthRead.failure} onRetry={healthRead.onRetry} />
      ) : null}
      {health?.top.map((issue) => (
        <Item
          key={issue.id}
          title={
            issue.pages.length === 1
              ? `${pagePath(issue.pages[0]!)} · ${issue.title}`
              : issue.title
          }
          subtitle={issue.reason ?? undefined}
          icon={<SeverityDot severity={issue.severity} />}
          showChevron
          onPress={() => props.onOpenIssue(issue.id)}
        />
      ))}
      {health && health.criticalIssues > 0 ? (
        <Row
          gap="small"
          align="center"
          wrap
          style={{ padding: theme.spacing.medium }}
        >
          <Button
            title={text('plugins.seo.ui.fixCriticalWithAgent', 'Fix {count} critical with agent', { count: health.critical })}
            icon={<Icon name="generate" size="small" />}
            onPress={props.onFixCritical}
          />
          <Button
            title={text('plugins.seo.ui.openAudit', 'Open audit')}
            variant="plain"
            onPress={props.onOpenAudit}
          />
        </Row>
      ) : null}
    </ItemGroup>
  );
}

function CrawlsSection(
  props: SeoOverviewProps &
    Readonly<{ ready: Extract<SeoOverviewHistory, { kind: 'ready' }> }>,
) {
  const text = usePluginTranslation();
  return (
    <ItemGroup
      title={text('plugins.seo.ui.crawlsAndDeploys', 'Crawls and deploys')}
      description={props.ready.crawlsAfterDeploy ? text('plugins.seo.ui.eachDeployStartsACrawl', 'Set to crawl after each deploy.') : undefined}
      testID="seo-crawls"
    >
      {props.ready.crawls.map((crawl) => (
        <Item
          key={crawl.id}
          title={crawl.title}
          subtitle={crawl.subtitle}
          icon={
            <Icon
              name={
                crawl.kind === 'deploy'
                  ? 'rocket'
                  : crawl.kind === 'schedule'
                    ? 'waiting'
                    : 'refresh'
              }
              tone="secondary"
            />
          }
          accessory={
            crawl.state ? <SeoStateText state={crawl.state} /> : undefined
          }
          showChevron
          onPress={() => props.onOpenCrawl(crawl.id)}
        />
      ))}
    </ItemGroup>
  );
}

export function SeoOverview(props: SeoOverviewProps) {
  const text = usePluginTranslation();
  const { history } = props;
  const offlineMachine = history.kind === 'offline' ? history.machine
    : history.kind === 'ready' ? history.offlineCrawlMachine : undefined;
  return (
    <Stack gap="large" testID="seo-overview">
      {offlineMachine !== undefined ? (
        <EmptyState
          size="pane"
          layout={history.kind === 'ready' ? 'line' : undefined}
          icon="desktop"
          title={history.kind === 'offline'
            ? text('plugins.seo.ui.historyLivesOnCurrentlyOffline', 'History lives on {machine}, currently offline.', { machine: offlineMachine })
            : text('plugins.seo.ui.crawlHistoryLivesOnCurrently', 'Crawl history lives on {machine}, currently offline.', { machine: offlineMachine })}
          description={history.kind === 'offline' && history.lastSeen
            ? text('plugins.seo.ui.crawlHistoryWillBeAvailable', 'Crawl history will be available when {machine} reconnects (last online {time}).', { machine: offlineMachine, time: history.lastSeen })
            : text('plugins.seo.ui.crawlHistoryWillBeAvailableWhen', 'Crawl history will be available when {machine} reconnects.', { machine: offlineMachine })}
        />
      ) : null}
      {history.kind === 'ready' && history.days.length === 0 && props.onConnectSearch ? (
        <>
          <EmptyState
            size="pane"
            layout="line"
            title={sourceSetup(text).gsc.line}
            action={<Button title={sourceSetup(text).gsc.action} variant="secondary" size="small" onPress={props.onConnectSearch} />}
          />
          {props.unplottedSearchDeploys?.length ? <SearchCard {...props} deploysOnly /> : null}
        </>
      ) : (
        <>
          <FilterBar {...props} />
          <SearchCard {...props} history={history.kind === 'ready' ? history.searchRead ?? history : history} />
        </>
      )}
      {history.kind === 'ready' ? (
        <Row gap="large" align="flex-start" wrap>
          <Stack grow style={{ minWidth: 320, flexBasis: 0 }}>
            <HealthSection {...props} ready={history} />
          </Stack>
          <Stack grow style={{ minWidth: 320, flexBasis: 0 }}>
            <CrawlsSection {...props} ready={history} />
          </Stack>
        </Row>
      ) : history.kind === 'offline' ? (
        <Row gap="large" align="flex-start" wrap>
          <Stack grow style={{ minWidth: 320, flexBasis: 0 }}>
            <OfflineHealth machine={history.machine} />
          </Stack>
          <Stack grow style={{ minWidth: 320, flexBasis: 0 }}>
            <ItemGroup
              title={text('plugins.seo.ui.crawlsAndDeploys', 'Crawls and deploys')}
              description={text('plugins.seo.ui.crawlsRunOnADeploy', 'Crawls run on {machine}; a deploy while it is offline is crawled when it is back.', { machine: history.machine })}
            />
          </Stack>
        </Row>
      ) : null}
    </Stack>
  );
}
