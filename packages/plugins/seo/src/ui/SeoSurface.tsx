/**
 * The site page surface: reads the site's history through the plugin's own Actions on its home Machine, keeps it
 * live through the `history` Resource (pushed when a crawl or sync commits), maps every read through `model.ts`, and
 * turns "… with agent" into a New Session through the host. Pages below it take typed props only.
 */
import * as React from 'react';
import {
  defineUiSurface,
  useExecutePluginAction,
  useLivePluginResource,
  usePluginHostApi,
  LoadingState,
  ErrorState,
} from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import {
  auditIssues,
  comparisonWindow,
  formatDay,
  changeRows,
  chartDays,
  crawlRows,
  deployMarkers,
  diffBanners,
  fixCriticalIntent,
  fixIssueIntent,
  formatMoment,
  growthView,
  issueCounts,
  missingTags,
  shareTags,
  type SeoCardPage,
  overviewKpis,
  pagePath,
  siteHealth,
  siteHeader,
  type SeoAgentIntent,
  type SeoAuditRead,
  type SeoCrawlList,
  type SeoDiff,
  type SeoGrowthFilters,
  type SeoIssue,
  type SeoPeriod,
  type SeoReport,
  type SeoSeverity,
} from './model.js';
import { SeoFirstRun, SeoSitePage, type SeoSiteTab } from './SitePage.js';
import {
  SeoOverview,
  type SeoDevice,
  type SeoOverviewHistory,
} from './Overview.js';
import { SeoAudit, type SeoAuditMode } from './Audit.js';
import { SeoGrowthTab, type SeoGrowthSubtab } from './Growth.js';

const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });
export const SEO_HISTORY_RESOURCE = {
  pluginId: SEO_PLUGIN_ID,
  localId: 'history',
} as const;
const OFFLINE_CODE = 'seo_history_machine_unavailable';

type Read<T> =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; value: T }>
  | Readonly<{ kind: 'failed'; code: string; message: string }>;

const errorCode = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  typeof error.code === 'string'
    ? error.code
    : 'seo_read_failed';
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'The read failed.';

/** One read per dependency change, abandoned when the inputs change or the page leaves. */
function useSeoRead<T>(
  read: ((signal: AbortSignal) => Promise<T>) | null,
  deps: readonly unknown[],
): [Read<T>, () => void] {
  const [state, setState] = React.useState<Read<T>>({ kind: 'loading' });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!read) return;
    const controller = new AbortController();
    read(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setState({ kind: 'ready', value });
      },
      (error) => {
        if (!controller.signal.aborted)
          setState({
            kind: 'failed',
            code: errorCode(error),
            message: errorMessage(error),
          });
      },
    );
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller names the read's inputs.
  }, [...deps, attempt, read === null]);
  return [state, React.useCallback(() => setAttempt((value) => value + 1), [])];
}

function parseHistory(content: Readonly<{ bytes: Uint8Array }> | undefined): SeoCrawlList | null {
  if (!content) return null;
  try {
    return JSON.parse(new TextDecoder().decode(content.bytes)) as SeoCrawlList;
  } catch {
    return null;
  }
}


export function SeoSiteSurface(
  props: Readonly<{ siteId: string; initialSite?: Site; now?: number }>,
) {
  const hostApi = usePluginHostApi();
  const { siteId, initialSite } = props;
  const now = props.now ?? Date.now();
  const exec = React.useCallback(
    <T,>(
      localId: string,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ) =>
      hostApi.executeAction(action(localId), input as never, {
        signal,
      }) as Promise<T>,
    [hostApi],
  );

  const [tab, setTab] = React.useState<SeoSiteTab>('overview');
  const [period, setPeriod] = React.useState<SeoPeriod>('28d');
  const [device, setDevice] = React.useState<SeoDevice>('all');
  const [country, setCountry] = React.useState<string | null>(null);
  const [auditMode, setAuditMode] = React.useState<SeoAuditMode>('audit');
  const [openIssueId, setOpenIssueId] = React.useState<string | null>(null);
  const [auditSearch, setAuditSearch] = React.useState('');
  const [severity, setSeverity] = React.useState<readonly SeoSeverity[] | null>(
    null,
  );
  const [diffCrawlId, setDiffCrawlId] = React.useState<string | null>(null);
  const [growthTab, setGrowthTab] =
    React.useState<SeoGrowthSubtab>('opportunities');
  const [growthSearch, setGrowthSearch] = React.useState('');
  const [filters, setFilters] = React.useState<SeoGrowthFilters>({
    minImpressions: 1_000,
    maxDifficulty: null,
  });
  const [playbookSearch, setPlaybookSearch] = React.useState('');
  const [playbookSource, setPlaybookSource] = React.useState<string | null>(
    null,
  );

  // The site row (Account Collection) and where its history lives.
  const [siteRead] = useSeoRead(
    initialSite ? null : async (signal) => {
      const { items } = await exec<{ items: Site[] }>(
        SEO_ACTION_IDS.sitesList,
        {},
        signal,
      );
      const site = items.find((item) => item.id === siteId);
      if (!site)
        throw Object.assign(
          new Error('This site is no longer in your Account.'),
          { code: 'seo_site_not_found' },
        );
      return site;
    },
    [exec, siteId],
  );
  const site = initialSite ?? (siteRead.kind === 'ready' ? siteRead.value : null);
  const [machineRead] = useSeoRead(
    site ? (signal) => hostApi.readMachineDisplayName(
      { serverId: site.serverId, machineId: site.homeMachineId }, { signal },
    ) : null,
    [hostApi, site?.serverId, site?.homeMachineId],
  );

  // Crawls are pushed: the history Resource re-reads crawls.list whenever a crawl or sync commits on the home Machine.
  const { resource: historyResource, refresh: refreshHistory } =
    useLivePluginResource(SEO_HISTORY_RESOURCE);
  const crawls = React.useMemo(() => parseHistory(historyResource.value), [historyResource.value]);
  // The initial history revision is the baseline for these reads. Starting earlier
  // can issue both requests again as soon as the first snapshot arrives.
  const historyReady = historyResource.value !== undefined || historyResource.error !== undefined;
  const generation = crawls?.items[0]?.crawlId ?? null;
  const syncedAt = crawls?.searchSyncedAt ?? null;

  const [reportRead, retryReport] = useSeoRead(
    site && historyReady
      ? (signal) =>
          exec<SeoReport>(
            SEO_ACTION_IDS.gscReport,
            {
              siteId,
              ...(device === 'all' ? {} : { device }),
              ...(country ? { country } : {}),
            },
            signal,
          )
      : null,
    [exec, site?.id, device, country, syncedAt, generation],
  );
  const [auditRead, retryAudit] = useSeoRead(
    site && historyReady
      ? (signal) => exec<SeoAuditRead>(SEO_ACTION_IDS.audit, { siteId }, signal)
      : null,
    [exec, site?.id, generation],
  );
  const [diffRead] = useSeoRead(
    site && diffCrawlId
      ? (signal) =>
          exec<SeoDiff>(
            SEO_ACTION_IDS.crawlDiff,
            { siteId, crawlId: diffCrawlId },
            signal,
          )
      : null,
    [site?.id, diffCrawlId],
  );

  // What the open issue's pages send, read from the latest crawl's pages only when a social-card issue is open.
  const openCode = openIssueId === 'missing_og_card' ? openIssueId : null;
  const latestCrawlId = crawls?.items.find((item) => item.state === 'succeeded')?.crawlId ?? null;
  const [cardPagesRead] = useSeoRead(
    site && openCode && latestCrawlId
      ? async (signal) => {
          const pages: SeoCardPage[] = [];
          let after: string | undefined;
          do {
            const page = await exec<{ items: SeoCardPage[]; nextCursor: string | null }>(
              SEO_ACTION_IDS.pagesList, { siteId, crawlId: latestCrawlId, ...(after ? { after } : {}) }, signal);
            pages.push(...page.items);
            after = page.nextCursor ?? undefined;
          } while (after);
          return pages;
        }
      : null,
    [site?.id, openCode, latestCrawlId],
  );

  const crawl = useExecutePluginAction(action(SEO_ACTION_IDS.crawlRun));
  const crawlNow = async () => {
    const result = await crawl.execute({ siteId, trigger: 'manual' });
    if (result.status === 'success' && historyResource.subscription !== 'live') {
      await refreshHistory();
    }
  };
  const openAgent = React.useCallback(
    (intent: SeoAgentIntent) => {
      void hostApi.openNewSession({
        sessionName: intent.title,
        prompt: intent.prompt,
      });
    },
    [hostApi],
  );

  if (!site) return siteRead.kind === 'failed'
    ? <ErrorState title="This site could not be read" details={siteRead.code} />
    : <LoadingState title="Reading the site" />;
  const machineName = machineRead.kind === 'ready' && machineRead.value.status === 'ready'
    ? machineRead.value.displayName : 'its home Machine';
  const offline =
    [reportRead, auditRead].some(
      (read) => read.kind === 'failed' && read.code === OFFLINE_CODE,
    ) ||
    (historyResource.error !== undefined &&
      errorCode(historyResource.error) === OFFLINE_CODE);
  const report = reportRead.kind === 'ready' ? reportRead.value : null;
  const audit = auditRead.kind === 'ready' ? auditRead.value : null;
  const issues: readonly SeoIssue[] = audit ? auditIssues(audit) : [];
  const header = siteHeader(site, {
    machineName,
    machineOnline: !offline,
    latestFinalDate: report?.latestFinalDate ?? null,
  });
  const days = report ? chartDays(report.daily, period) : [];
  const latest =
    crawls?.items.find((item) => item.state === 'succeeded') ?? null;

  const history: SeoOverviewHistory = offline
    ? { kind: 'offline', machine: machineName, lastSeen: null }
    : reportRead.kind === 'failed'
      ? {
          kind: 'failed',
          title: 'Search history could not be read',
          details: reportRead.code,
          onRetry: retryReport,
        }
      : auditRead.kind === 'failed'
        ? {
            kind: 'failed',
            title: 'The latest crawl could not be read',
            details: auditRead.code,
            onRetry: retryAudit,
          }
        : !report || !audit
          ? { kind: 'loading' }
          : {
              kind: 'ready',
              kpis: overviewKpis(report.daily, period),
              days,
              markers: deployMarkers(report, days, { now }),
              finalThrough: report.latestFinalDate ? formatDay(report.latestFinalDate) : null,
              health: siteHealth(audit, issues),
              healthLine: latest
                ? `From the crawl of ${formatMoment(latest.startedAt, now).toLowerCase()}. ${latest.pagesTotal} pages.`
                : 'No finished crawl yet.',
              crawls: crawlRows(crawls?.items ?? [], { now }),
            };
  const critical = issues.filter((issue) => issue.severity === 'Critical');
  const counts = issueCounts(issues);
  const diff = diffRead.kind === 'ready' ? diffRead.value : null;

  return (
    <SeoSitePage
      header={header}
      tab={tab}
      onTabChange={setTab}
      menu={[]}
      crawling={crawl.execution.status === 'pending'}
      onCrawlNow={crawlNow}
      overview={
        <SeoOverview
          period={period}
          onPeriodChange={setPeriod}
          device={device}
          onDeviceChange={setDevice}
          country={country}
          onCountryChange={setCountry}
          countries={[]}
          {...(report && comparisonWindow(report.daily, period) ? { comparedWith: comparisonWindow(report.daily, period)! } : {})}
          history={history}
          running={
            crawl.execution.status === 'pending'
              ? { label: 'Crawling', done: null, total: null }
              : null
          }
          onOpenDeployDiff={(crawlId) => {
            setDiffCrawlId(crawlId);
            setAuditMode('diff');
            setTab('audit');
          }}
          onOpenAudit={() => {
            setAuditMode('audit');
            setTab('audit');
          }}
          onOpenIssue={(id) => {
            setOpenIssueId(id);
            setAuditMode('audit');
            setTab('audit');
          }}
          onOpenCrawl={(crawlId) => {
            setDiffCrawlId(crawlId);
            setAuditMode('diff');
            setTab('audit');
          }}
          onFixCritical={() => openAgent(fixCriticalIntent(header, critical))}
          onRecrawl={crawlNow}
        />
      }
      audit={
        <SeoAudit
          mode={auditMode}
          onModeChange={setAuditMode}
          projectName={null}
          crawledLine={
            latest
              ? `Crawled ${formatMoment(latest.startedAt, now).toLowerCase()} · ${latest.pagesTotal} pages`
              : 'Not crawled yet'
          }
          issues={issues}
          openIssueId={openIssueId}
          onOpenIssue={setOpenIssueId}
          search={auditSearch}
          onSearchChange={setAuditSearch}
          severity={severity}
          onSeverityChange={setSeverity}
          detail={(issue) => {
            const cardPages = issue.code === 'missing_og_card' && cardPagesRead.kind === 'ready'
              ? cardPagesRead.value.filter((page) => issue.pages.includes(page.url)) : null;
            const sample = cardPages?.[0];
            return {
              share: sample ? {
                text: sample.title ?? header.name,
                card: { domain: new URL(site!.baseUrl).host, ...(sample.title ? { title: sample.title } : {}),
                  ...(sample.metaDescription ? { description: sample.metaDescription } : {}) },
              } : null,
              tags: cardPages?.length ? shareTags(cardPages) : null,
              bots: issue.code === 'ai_search_bot_blocked' && audit?.crawl ? (audit.robots?.bots ?? null) : null,
              pages: issue.pages.map((url) => {
                const page = cardPages?.find((entry) => entry.url === url);
                return { url, path: pagePath(url, site!.baseUrl), reason: (page && missingTags(page)) ?? issue.reason ?? issue.title, impressions: null };
              }),
            };
          }}
          onFix={(issue, pages) =>
            openAgent(fixIssueIntent(header, issue, pages))
          }
          onPageAction={(kind, url) => {
            if (kind === 'fix') {
              const issue = issues.find((entry) => entry.id === openIssueId);
              if (issue) openAgent(fixIssueIntent(header, issue, [url]));
            } else void hostApi.openExternalLink(url);
          }}
          diff={{
            deploy: diff
              ? (crawls?.items
                  .find((item) => item.crawlId === diff.crawlId)
                  ?.commitSha?.slice(0, 7) ?? 'This crawl')
              : 'Latest crawl',
            comparedWith: diff?.previousCrawlId ? 'the crawl before' : null,
            banners: diff ? diffBanners(diff.banners) : [],
            rows: diff ? changeRows(diff, site!.baseUrl) : [],
            summary:
              diff &&
              !diff.banners.includes('detail_pruned') &&
              !diff.banners.includes('first_crawl')
                ? `${diff.counts.critical} critical, ${diff.counts.warning} warnings, ${diff.counts.info} info.`
                : null,
            provenance: diff
              ? `Crawl ${diff.crawlId}`
              : `${counts.critical} critical, ${counts.warning} warnings`,
            onInvestigate: () => openAgent(fixCriticalIntent(header, critical)),
            onRecrawl: crawlNow,
          }}
        />
      }
      growth={
        report ? (
          <SeoGrowthTab
            tab={growthTab}
            onTabChange={setGrowthTab}
            search={growthSearch}
            onSearchChange={setGrowthSearch}
            filters={filters}
            onFiltersChange={setFilters}
            view={growthView(report, { filters, baseUrl: site!.baseUrl })}
            keywordSource={null}
            queries={[]}
            searchPages={[]}
            crawledPages={[]}
            onOptimize={(row) =>
              openAgent({
                skill: 'seo-growth',
                title: `Optimize for "${row.query}"`,
                prompt: `Use the seo-growth skill to move "${row.query}" (position ${row.position}) onto page one for ${header.name}.`,
              })
            }
            onOpenPage={(url) => void hostApi.openExternalLink(url)}
            playbooks={{
              siteName: header.name,
              context: null,
              // The catalog is read from the plugin's registry sources by the host registry Actions (owed wiring);
              // it is never a copy of the manifest's skill list.
              sources: [],
              total: 0,
              source: playbookSource,
              onSourceChange: setPlaybookSource,
              search: playbookSearch,
              onSearchChange: setPlaybookSearch,
              items: [],
              onRun: (item) =>
                openAgent({
                  skill: item.skillId,
                  title: item.title,
                  prompt: `Use the ${item.skillId} skill for ${header.name}.`,
                }),
              onInstall: () => {},
              onAddUrl: () => {},
              onEditContext: () =>
                openAgent({
                  skill: 'product-marketing',
                  title: 'Product context',
                  prompt: `Use the product-marketing skill to draft or update .agents/product-marketing.md for ${header.name}.`,
                }),
            }}
          />
        ) : (
          <LoadingState title="Reading Search Console" rows={6} />
        )
      }
    />
  );
}

/** Landing view when Growth opens from the rail with no siteId: picks the first site or shows the first-run scene. */
function SeoGrowthLanding() {
  const hostApi = usePluginHostApi();
  const [read, retry] = useSeoRead(
    (signal) =>
      hostApi.executeAction(action(SEO_ACTION_IDS.sitesList), {} as never, {
        signal,
      }) as Promise<{ items: Site[] }>,
    [hostApi],
  );
  if (read.kind === 'loading') {
    return <LoadingState title="Reading sites" rows={4} />;
  }
  if (read.kind === 'failed') {
    return (
      <ErrorState
        title="Sites could not be read"
        description={read.message}
        details={read.code}
        retryLabel="Retry"
        onRetry={retry}
      />
    );
  }
  const first = read.value.items[0];
  if (first) return <SeoSiteSurface siteId={first.id} initialSite={first} />;
  return (
    <SeoFirstRun
      onAddSite={() =>
        void hostApi.openNewSession({
          sessionName: 'Add a site to Growth',
          prompt:
            'Use the seo-growth skill to add a site with happier.seo/actions/sites/save and run its first crawl.',
        })
      }
      onConnectDeployments={() =>
        void hostApi.openNewSession({
          sessionName: 'Connect Deployments to Growth',
          prompt:
            'Use the seo-growth skill to link a deployment environment to an SEO site and enable post-deploy crawls.',
        })
      }
    />
  );
}

/** The site page as a mounted surface: uses launchInput.siteId when supplied, or loads the landing view from the rail. */
export const renderSurface = defineUiSurface((context) => {
  const input = context.launchInput as { siteId?: unknown } | undefined;
  return typeof input?.siteId === 'string' && input.siteId.length > 0 ? (
    <SeoSiteSurface siteId={input.siteId} />
  ) : (
    <SeoGrowthLanding />
  );
});

export default renderSurface;
