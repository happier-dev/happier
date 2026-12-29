import {
  Action, Button, ContentInset, Item, ItemGroup, Link, LoadingState, Stack, usePluginHostApi, usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { isObjectRecord } from '@happier-dev/plugin-sdk/validation';
import {
  DATAFORSEO_GOOGLE_OVERVIEW_ARTIFACT_KIND, dataForSeoDomain, dataForSeoGoogleOverviewSummary,
  type dataForSeoGoogleOverviewsResult,
} from '@happier-dev/seo-protocol/v1';
import { marketText } from './MarketFields.js';
import { formatSeoDate, formatSeoTime } from './seoIntlCache.js';
import { seoFailure, useSeoPagedRead } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

type OverviewRun = ReturnType<typeof dataForSeoGoogleOverviewSummary.parse>;
type HistoryPage = { items: { artifactId: string; run: OverviewRun }[]; nextCursor: string | null };
type Translate = ReturnType<typeof usePluginTranslation>;

function counts(text: Translate, run: Pick<OverviewRun, 'cited' | 'successful' | 'total'>) {
  return text('plugins.seo.ui.overviewCounts', '{cited} cited / {successful} successful · {successful} / {total} measured', run);
}

export function GoogleOverviewResults({ measured }: {
  measured: ReturnType<typeof dataForSeoGoogleOverviewsResult.parse>;
}) {
  const text = usePluginTranslation();
  return (
    <ItemGroup title={text('plugins.seo.ui.googleAiOverviews', 'Google AI Overviews')} description={counts(text, measured)}>
      {measured.observations.map(row => {
        if (row.status === 'failed') {
          return (
            <Stack key={row.query} gap="small">
              <Item title={row.query} />
              <ContentInset>
                <Action.Failure title={text('plugins.seo.ui.notMeasured', 'Not measured')} execution={seoFailure({ code: row.code }, text)} />
              </ContentInset>
            </Stack>
          );
        }
        if (row.status === 'not_shown') {
          return <Item key={row.query} title={row.query} subtitle={text('plugins.seo.ui.noOverviewShown', 'No Overview shown')} />;
        }
        return (
          <Stack key={row.query} gap="small">
            <Item title={row.query} subtitle={row.citedPages.length
              ? text('plugins.seo.ui.overviewSiteCited', 'Site cited in Overview')
              : text('plugins.seo.ui.overviewSiteNotCited', 'Overview shown, site not cited')} />
            {row.citedPages.length ? (
              <ContentInset>
                <Stack gap="small">
                  {row.citedPages.map(url => <Link key={url} title={url} url={url} />)}
                </Stack>
              </ContentInset>
            ) : null}
          </Stack>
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
  const percentage = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  return (
    <ItemGroup title={historyTitle}>
      {markets.size === 0 ? <Item title={text('plugins.seo.ui.noSavedOverviewRuns', 'No saved Overview runs for this site')} /> : null}
      {[...markets].map(([market, items]) => {
        const totals = { cited: 0, successful: 0, total: 0 };
        let min = Infinity;
        let max = -Infinity;
        for (const { run } of items) {
          totals.cited += run.cited;
          totals.successful += run.successful;
          totals.total += run.total;
          if (run.successful) {
            const rate = run.cited / run.successful;
            min = Math.min(min, rate);
            max = Math.max(max, rate);
          }
        }
        const description = counts(text, totals);
        return (
          <Stack key={market} gap="small">
            <Item title={market}
              subtitle={totals.successful
                ? text('plugins.seo.ui.overviewRange', '{counts} · Range {min}–{max}', {
                  counts: description, min: percentage.format(min), max: percentage.format(max),
                })
                : description} />
            {items.map(({ artifactId, run }) => (
              <Item key={artifactId} title={`${formatSeoDate(run.observedAtMs, locale)} · ${formatSeoTime(run.observedAtMs, locale)}`}
                subtitle={counts(text, run)}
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
