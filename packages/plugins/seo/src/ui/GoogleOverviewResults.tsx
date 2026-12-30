import {
  Action, Button, Item, ItemGroup, Link, LoadingState, Stack, usePluginHostApi,
} from '@happier-dev/plugin-ui';
import { isObjectRecord } from '@happier-dev/plugin-sdk/validation';
import {
  DATAFORSEO_GOOGLE_OVERVIEW_ARTIFACT_KIND, dataForSeoDomain, dataForSeoGoogleOverviewSummary,
  type dataForSeoGoogleOverviewsResult,
} from '@happier-dev/seo-protocol/v1';
import { marketText } from './MarketFields.js';
import { formatSeoDate, formatSeoNumber, formatSeoTime } from './seoIntlCache.js';
import { seoFailure, useSeoPagedRead } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

type OverviewRun = ReturnType<typeof dataForSeoGoogleOverviewSummary.parse>;
type HistoryPage = { items: { artifactId: string; run: OverviewRun }[]; nextCursor: string | null };
type SeoWords = ReturnType<typeof useSeoWords>;

function counts({ text, locale }: SeoWords, { cited, successful, total }: Pick<OverviewRun, 'cited' | 'successful' | 'total'>) {
  if (!successful) return text('plugins.seo.ui.noQuestionCouldBeMeasured', 'No question could be measured.');
  const count = (value: number) => formatSeoNumber(value, locale);
  const cites = successful === 1 ? text('plugins.seo.ui.overviewCitedFor1', 'Cited for {cited} of 1 measured query.', { cited: count(cited) })
    : text('plugins.seo.ui.overviewCitedFor', 'Cited for {cited} of {measured} measured queries.', { cited: count(cited), measured: count(successful) });
  return total > successful
    ? `${cites} ${text('plugins.seo.ui.overviewNotMeasured', 'Not measured: {count}.', { count: count(total - successful) })}` : cites;
}

export function GoogleOverviewResults({ measured }: {
  measured: ReturnType<typeof dataForSeoGoogleOverviewsResult.parse>;
}) {
  const words = useSeoWords();
  const { text } = words;
  return (
    <ItemGroup title={text('plugins.seo.ui.googleAiOverviews', 'Google AI Overviews')} description={counts(words, measured)}>
      {measured.observations.map(row => {
        if (row.status === 'failed') {
          return (
            <Item key={row.query} title={row.query}>
              <Action.Failure title={text('plugins.seo.ui.notMeasured', 'Not measured')} execution={seoFailure({ code: row.code }, text)} />
            </Item>
          );
        }
        if (row.status === 'not_shown') {
          return <Item key={row.query} title={row.query} subtitle={text('plugins.seo.ui.noOverviewShown', 'No Overview shown')} />;
        }
        return (
          <Item key={row.query} title={row.query} subtitle={row.citedPages.length
            ? text('plugins.seo.ui.overviewSiteCited', 'Site cited in Overview')
            : text('plugins.seo.ui.overviewSiteNotCited', 'Overview shown, site not cited')}>
            {row.citedPages.length ? row.citedPages.map(url => <Link key={url} title={url} url={url} />) : null}
          </Item>
        );
      })}
    </ItemGroup>
  );
}

export function GoogleOverviewHistory({ site, latestArtifactId, onOpen }: {
  site: string;
  latestArtifactId: string | null;
  onOpen: (artifactId: string) => void;
}) {
  const host = usePluginHostApi();
  const words = useSeoWords();
  const { text, locale } = words;
  const domain = dataForSeoDomain(site);
  const historyTitle = text('plugins.seo.ui.savedOverviewRuns', 'Saved runs shown');
  const history = useSeoPagedRead<HistoryPage, string>(
    domain ? async (cursor, signal) => {
      const page = await host.executeAction('artifact.list', {
        kind: DATAFORSEO_GOOGLE_OVERVIEW_ARTIFACT_KIND, sort: 'created_desc',
        ...(cursor === null ? {} : { cursor }),
      }, { signal });
      if (!isObjectRecord(page) || !Array.isArray(page.items)) {
        throw new Error('seo_read_failed');
      }
      const items = page.items.flatMap(item => {
        if (!isObjectRecord(item) || typeof item.artifactId !== 'string' || !isObjectRecord(item.header)) return [];
        const parsed = dataForSeoGoogleOverviewSummary.safeParse(item.header.aiOverview);
        return parsed.success && parsed.data.domain === domain ? [{ artifactId: item.artifactId, run: parsed.data }] : [];
      });
      return { items, nextCursor: typeof page.nextCursor === 'string' ? page.nextCursor : null };
    } : null,
    (previous, next) => ({ items: [...previous.items, ...next.items], nextCursor: next.nextCursor }),
    [host, domain, latestArtifactId],
  );
  if (!domain) return null;
  if (history.result.kind === 'loading') return <LoadingState title={historyTitle} rows={1} />;
  if (history.result.kind === 'failed') {
    return <Action.Failure title={historyTitle} execution={history.result.failure} onRetry={history.retry} />;
  }
  const markets = new Map<string, HistoryPage['items']>();
  for (const item of history.result.value.items) {
    const market = marketText(item.run.locationCode, item.run.languageCode, words);
    const group = markets.get(market);
    if (group) group.push(item);
    else markets.set(market, [item]);
  }
  return (
    <ItemGroup title={historyTitle}>
      {markets.size === 0 ? <Item title={text('plugins.seo.ui.noSavedOverviewRuns', 'No saved Overview runs for this site')} /> : null}
      {[...markets].map(([market, items]) => {
        const totals = { cited: 0, successful: 0, total: 0 };
        for (const { run } of items) {
          totals.cited += run.cited;
          totals.successful += run.successful;
          totals.total += run.total;
        }
        return (
          <Stack key={market} gap="small">
            {/* One run says its own numbers in the row below; several are added up beside their market. */}
            <Item title={market} {...(items.length > 1 ? { subtitle: counts(words, totals) } : {})} />
            {items.map(({ artifactId, run }) => (
              <Item key={artifactId} title={`${formatSeoDate(run.observedAtMs, locale)} · ${formatSeoTime(run.observedAtMs, locale)}`}
                subtitle={counts(words, run)}
                accessory={<Button title={text('plugins.seo.ui.open2', 'Open')} variant="secondary" size="small"
                  onPress={() => onOpen(artifactId)} />} />
            ))}
          </Stack>
        );
      })}
      {history.failure ? <Action.Failure execution={history.failure} onRetry={history.loadMore} />
        : history.hasMore ? <Button title={text('plugins.seo.ui.moreOverviewRuns', 'Load more runs')}
          size="small" variant="plain" busy={history.busy} onPress={history.loadMore} /> : null}
    </ItemGroup>
  );
}
