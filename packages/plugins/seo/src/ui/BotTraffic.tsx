/**
 * Bots that visited the site: AI assistants and search engines by day, then each bot behind them. Two sources answer,
 * never both: request traces a computer keeps, or the page's own script. The card always says which one it read.
 */
import * as React from 'react';
import { deploymentProductAnalyticsReader, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
  Action,
  Button,
  ItemGroup,
  LoadingState,
  RankedRows,
  resolveHappierSeriesRampColor,
  Row,
  Stack,
  StackedSeriesChart,
  Text,
  usePluginHostApi,
  usePluginHostReadiness,
  usePluginTheme,
  type HappierSeries,
} from '@happier-dev/plugin-ui';
import { crawlerName, crawlerVendor, purposeTitles, type SeoCrawlerPurpose } from './crawlModel.js';
import { SECTION_INSET, VendorMark } from './parts.js';
import { formatSeoDay } from './seoIntlCache.js';
import { formatCount } from './sources.js';
import { seoFailure, useSeoRead, type SeoFailure } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

const DAY = 86_400_000;
const CHART_HEIGHT = 160;
const CHART_ID = 'seo-bots-chart';

type BotTraffic = ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.botTraffic.result.parse>;
type BotRow = BotTraffic['rows'][number];
type BotGroupId = 'ai' | 'search' | 'other';
type BotAddress = Readonly<{ serverId: string; environmentId: string }>;

const GROUP_BY_PURPOSE: Readonly<Record<SeoCrawlerPurpose, BotGroupId>> = {
  ai_search: 'ai',
  user_retrieval: 'ai',
  training: 'ai',
  traditional_search: 'search',
};
const isCrawlerPurpose = (purpose: string): purpose is SeoCrawlerPurpose => Object.hasOwn(GROUP_BY_PURPOSE, purpose);
/** Steps of the shared chart ramp far enough apart to tell three stacked inks from each other. */
const GROUPS: readonly Readonly<{ id: BotGroupId; step: number }>[] = [
  { id: 'ai', step: 0 },
  { id: 'search', step: 3 },
  { id: 'other', step: 6 },
];

/** Each group's total, its visits per day and its bots, most frequent first. */
function botGroups(rows: readonly BotRow[]) {
  return GROUPS.map(({ id, step }) => {
    const byDay = new Map<number, number>();
    const bots = new Map<string, { family: string; purpose: string; count: number }>();
    let total = 0;
    for (const row of rows) {
      if ((isCrawlerPurpose(row.purpose) ? GROUP_BY_PURPOSE[row.purpose] : 'other') !== id) continue;
      total += row.count;
      byDay.set(row.at, (byDay.get(row.at) ?? 0) + row.count);
      const bot = bots.get(row.family) ?? { family: row.family, purpose: row.purpose, count: 0 };
      bot.count += row.count;
      bots.set(row.family, bot);
    }
    return { id, step, total, byDay, bots: [...bots.values()].sort((a, b) => b.count - a.count) };
  });
}

async function readBotTraffic(
  host: ReturnType<typeof usePluginHostApi>, address: BotAddress, since: number, until: number, signal: AbortSignal,
): Promise<BotTraffic> {
  const read = deploymentProductAnalyticsReader(host, address, signal);
  const rows: BotRow[] = [];
  for (;;) {
    signal.throwIfAborted();
    const page = TELEMETRY_ANALYTICS_SCHEMAS_V1.botTraffic.result.safeParse(await read({
      operation: 'botTraffic', input: { ...address, since, until, offset: rows.length },
    }));
    if (!page.success || (page.data.hasMore && page.data.rows.length === 0))
      throw new PluginError({ code: 'analytics_result_unavailable' });
    rows.push(...page.data.rows);
    if (!page.data.hasMore) return { ...page.data, rows };
  }
}

/** Mount one per Environment (key it by its address): a refresh keeps the bots already on screen. */
export function SeoSiteBots(props: Readonly<{ address: BotAddress; since: number; until: number }>) {
  const { text } = useSeoWords();
  const host = usePluginHostApi();
  const { revision } = usePluginHostReadiness();
  const { address: { serverId, environmentId }, since, until } = props;
  const [bots, retry] = useSeoRead(
    signal => readBotTraffic(host, { serverId, environmentId }, since, until, signal),
    [host, serverId, environmentId, since, until, revision],
  );
  const [openError, setOpenError] = React.useState<SeoFailure>();
  const openTelemetry = () => {
    setOpenError(undefined);
    void host.openDeployment({ serverId, environmentId, tab: 'telemetry' })
      .catch((error: unknown) => setOpenError(seoFailure(error, text)));
  };
  return (
    <ItemGroup
      title={text('plugins.seo.ui.botsThatVisited', 'Bots that visited')}
      description={text('plugins.seo.ui.botsThatVisitedDescription', 'AI assistants and search engines over the last 28 days. Bots are never counted as people.')}
      testID="seo-bots"
    >
      {bots.kind === 'loading' ? <LoadingState title={text('plugins.seo.ui.readingBotVisits', 'Reading bot visits')} rows={4} />
        : bots.kind === 'failed' ? <Action.Failure layout="centered" execution={bots.failure} onRetry={retry}
            title={text('plugins.seo.ui.botVisitsCouldNotBe', 'Bot visits could not be read')} />
        : <BotVisits traffic={bots.value} since={since} until={until} openError={openError}
            onOpenTelemetry={host.version().methods.includes('openDeployment') ? openTelemetry : undefined} />}
    </ItemGroup>
  );
}

function BotVisits(props: Readonly<{
  traffic: BotTraffic;
  since: number;
  until: number;
  openError: SeoFailure | undefined;
  onOpenTelemetry: (() => void) | undefined;
}>) {
  const words = useSeoWords();
  const { text, locale } = words;
  const theme = usePluginTheme();
  const { since, until, traffic: { source, rows, requestTracesEnabled } } = props;
  const groups = React.useMemo(() => botGroups(rows), [rows]);
  const titles: Readonly<Record<BotGroupId, string>> = {
    ai: text('plugins.seo.ui.aiAssistantsAndCrawlers', 'AI assistants and crawlers'),
    search: text('plugins.seo.ui.searchEngines', 'Search engines'),
    other: text('plugins.seo.ui.otherBots', 'Other bots'),
  };
  const color = (step: number) => resolveHappierSeriesRampColor(theme.colors.accent, theme.colors.surface, step);
  const days = Array.from({ length: Math.round((until - since) / DAY) }, (_, index) => {
    const at = since + index * DAY;
    const id = new Date(at).toISOString().slice(0, 10);
    return { at, id, label: formatSeoDay(id, locale) };
  });
  const series: readonly HappierSeries[] = groups.filter(group => group.total > 0).map(group => ({
    id: group.id,
    label: titles[group.id],
    color: color(group.step),
    points: days.map(day => ({ id: day.id, x: day.id, y: group.byDay.get(day.at) ?? 0, label: day.label })),
  }));
  const last = days.length - 1;
  // A request trace is one request; the script reports page views.
  const unit = source === 'traces' ? text('plugins.seo.ui.requests', 'requests') : text('plugins.seo.ui.pageViews', 'page views');
  const singularUnit = source === 'traces' ? text('plugins.seo.ui.oneRequest', 'request') : text('plugins.seo.ui.onePageView', 'page view');
  const tracesOff = source === 'traces' && requestTracesEnabled === false && rows.length === 0;
  const sourceDescription = tracesOff ? text('plugins.seo.ui.requestTracesAreOff', 'Request traces are off')
    : source === 'traces' ? text('plugins.seo.ui.botsFromTraces', "Counted from the app's request traces, as far back as the computer keeps them.")
    : text('plugins.seo.ui.botsFromScript', "Only bots that run the page's script are counted. Most AI crawlers don't, so they are missing here. To see them too, keep the app's request traces on a computer: turn on Requests and queries in its Telemetry settings.");
  return (
    <Stack gap="medium" style={{ ...SECTION_INSET, paddingVertical: theme.spacing.medium }}>
      <Stack gap="small" align="flex-start" testID="seo-bots-source">
        <Text variant={tracesOff ? 'body' : 'meta'} tone={tracesOff ? 'neutral' : 'secondary'} value={sourceDescription} />
        {(source === 'script' || tracesOff) && props.onOpenTelemetry ? (
          <Button title={text('plugins.seo.ui.openTelemetry', 'Open Telemetry')} variant="secondary" size="small" onPress={props.onOpenTelemetry} />
        ) : null}
        {props.openError ? <Action.Failure execution={props.openError} /> : null}
      </Stack>
      {tracesOff ? null : series.length === 0 ? (
        <Text value={source === 'traces'
          ? text('plugins.seo.ui.noBotsInTraces', 'No bot is in the request traces of the last 28 days.')
          : text('plugins.seo.ui.noBotsRanScript', "No bot ran the page's script in the last 28 days.")} />
      ) : (
        <>
          <StackedSeriesChart
            theme={theme}
            label={text('plugins.seo.ui.botVisitsPerDay', 'Bot visits per day')}
            series={series}
            variant="bar"
            size="full"
            viewportHeight={CHART_HEIGHT}
            showScaleValues
            scaleGutter={48}
            showLegend={false}
            showGrid
            axisTicks={[0, 1, 2, 3].map(step => {
              const bucket = Math.round((step * last) / 3);
              return { label: days[bucket]!.label, bucket };
            })}
            valueFormatter={value => formatCount(value, locale)}
            testID={CHART_ID}
          />
          <Row gap="large" wrap align="flex-start">
            {groups.filter(group => group.id !== 'other' || group.total > 0).map(group => {
              const named = group.bots.filter(bot => bot.family !== 'unknown');
              return (
                <Stack key={group.id} grow gap="small" style={{ flexBasis: 0, minWidth: 260 }} testID={`seo-bots-${group.id}`}>
                  <Row gap="small" align="center">
                    <Stack style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: color(group.step) }} />
                    <Text variant="label" emphasis="semiBold" value={titles[group.id]} />
                  </Row>
                  {group.total > 0 ? (
                    <Row gap="xsmall" align="baseline">
                      <Text variant="title" value={formatCount(group.total, locale)} />
                      <Text variant="meta" tone="secondary" value={group.total === 1 ? singularUnit : unit} />
                    </Row>
                  ) : <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.noneSeen', 'None seen in these 28 days.')} />}
                  {named.length > 0 ? (
                    <RankedRows
                      theme={theme}
                      size="tile"
                      label={unit}
                      valueFormatter={value => formatCount(value, locale)}
                      leads={Object.fromEntries(named.map(bot => [bot.family, <VendorMark key={bot.family} vendor={crawlerVendor(bot.family)} />]))}
                      rows={named.map(bot => ({
                        id: bot.family,
                        label: crawlerName(bot.family),
                        value: bot.count,
                        color: color(group.step),
                        // In the AI group the use tells an assistant reading for a person from a training crawl.
                        annotation: group.id === 'ai' && isCrawlerPurpose(bot.purpose)
                          ? `${crawlerVendor(bot.family)} · ${purposeTitles(text)[bot.purpose]}` : crawlerVendor(bot.family),
                      }))}
                    />
                  ) : null}
                  {group.id === 'other' ? (
                    <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.otherBotsLine', "Bots Happier doesn't know by name.")} />
                  ) : null}
                </Stack>
              );
            })}
          </Row>
        </>
      )}
    </Stack>
  );
}
