/**
 * The site page surface: reads the site's history through the plugin's own Actions on its home Machine, keeps it
 * live through the `history` Resource (pushed when a crawl or sync commits), maps every read through `model.ts`, and
 * turns "… with agent" into a New Session through the host. Pages below it take typed props only.
 */
import * as React from 'react';
import {
  defineUiSurface,
  useExecutePluginAction,
  usePluginHostApi,
  LoadingState,
  ErrorState,
  Button,
  Row,
  Stack,
  Text,
} from '@happier-dev/plugin-ui';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import type { SeoDeployComparisonReport } from '../gsc.js';
import type { Site } from '../sites.js';
import { gscServiceRef, PRODUCT_CONTEXT_PATH, SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import {
  auditIssues,
  comparisonWindow,
  formatDay,
  changeRows,
  chartDays,
  crawlRows,
  crawledPageRow,
  deployMarkers,
  diffBanners,
  fixCriticalIntent,
  fixIssueIntent,
  formatMoment,
  growthView,
  issueCounts,
  missingTags,
  shareTags,
  overviewKpis,
  pagePath,
  queryRow,
  searchPageRow,
  siteHealth,
  siteHeader,
  type SeoAgentIntent,
  type SeoAuditRead,
  type SeoCrawlList,
  type SeoCrawledPage,
  type SeoDiff,
  type SeoGrowthFilters,
  type SeoKeywordMetric,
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
import { SeoGrowthTab, type SeoGrowthSubtab, type SeoPlaybooksProps } from './Growth.js';
import { mergeCrawlDiff, useSeoHistory } from './historyReads.js';
import { useSeoSites } from './siteReads.js';
import { SeoSiteForm } from './SiteForm.js';
import { useSeoPlaybooks } from './useSeoPlaybooks.js';
import { errorCode, errorMessage, useSeoPagedRead, useSeoRead } from './useSeoRead.js';
import { SeoLinkGraph, SeoAiBots, SeoUrlInspection, SeoSearchSources } from './Crawl.js';
import { findingSummary, indexNowReceipts, inspectionView, type SeoIndexNowReceiptRow } from './crawlModel.js';
import { SeoSiteMoveSurface } from './SiteMove.js';
import { SeoKeywordLibrarySurface, SeoSiteKeywordsSurface } from './KeywordsSurface.js';
import { SeoSiteReferrals } from './ReferralsSurface.js';
import { SeoSiteSpeed } from './SpeedSurface.js';
import { SeoSiteLearning } from './Learning.js';
import { SOURCE_SETUP } from './sources.js';

const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });
export { SEO_HISTORY_RESOURCE } from './historyReads.js';
const OFFLINE_CODE = 'seo_history_machine_unavailable';

type CrawlPages = { items: SeoCrawledPage[]; nextCursor: string | null };
type ReceiptCursor = { key: string; host: string };
type ReceiptPage = { items: SeoIndexNowReceiptRow[]; nextCursor: ReceiptCursor | null; placement?: 'cloud' | 'machine' };

function MoreSeoRows({ title, paging }: Readonly<{
  title: string;
  paging: { hasMore: boolean; busy: boolean; failure?: { message: string; code: string }; loadMore: () => void };
}>) {
  if (paging.failure) return <ErrorState title={paging.failure.message} details={paging.failure.code} onRetry={paging.loadMore} />;
  return paging.hasMore ? <Button title={title} size="small" variant="plain" busy={paging.busy} onPress={paging.loadMore} /> : null;
}

/** What `indexnow/submit` answered when it sent nothing, in words. */
const INDEXNOW_NOTES: Readonly<Record<string, string>> = {
  disabled: 'IndexNow is off for this site. Add its key in Edit site.',
  crawl_unavailable: 'That deploy has no finished crawl yet. Crawl the site, then submit again.',
  no_baseline: 'There is no earlier crawl to compare with, so no changed pages to send yet.',
  no_changes: 'No public pages changed in that deploy, so nothing was sent.',
};

function parseHistory(content: Readonly<{ bytes: Uint8Array }> | undefined): SeoCrawlList | null {
  if (!content) return null;
  try {
    return JSON.parse(new TextDecoder().decode(content.bytes)) as SeoCrawlList;
  } catch {
    return null;
  }
}

function DeploySearchImpact({ crawlId, read }: Readonly<{
  crawlId: string;
  read: (crawlId: string, signal: AbortSignal) => Promise<SeoDeployComparisonReport['deployComparison']>;
}>) {
  const [comparison, retry] = useSeoRead(signal => read(crawlId, signal), [read, crawlId], true);
  if (comparison.kind === 'loading') return <LoadingState title="Reading Search impact" />;
  if (comparison.kind === 'failed') return <ErrorState title="Search impact could not be read"
    description={comparison.message} details={comparison.code} onRetry={retry} />;
  const value = comparison.value;
  if (value?.status !== 'comparable') {
    return <Text value="Final Search Console data is still needed for both comparison periods." />;
  }
  return (
    <Stack gap="small">
      <Text variant="meta" value={`${formatDay(value.before.startDate)} – ${formatDay(value.before.endDate)} compared with ${formatDay(value.after.startDate)} – ${formatDay(value.after.endDate)}`} />
      {value.incomplete ? <Text variant="meta" value="At least one period contains only the reported top pages." /> : null}
      {value.changes.length === 0 ? <Text value="No declines in impressions were observed on the compared pages." /> : null}
      {value.changes.map(change => (
        <Row key={change.url} gap="small" wrap>
          <Text variant="label" value={pagePath(change.url)} />
          <Text variant="meta" value={change.impressionsDelta === null ? 'Outside the reported top pages'
            : `−${Math.abs(change.impressionsDelta).toLocaleString()} impressions`} />
        </Row>
      ))}
    </Stack>
  );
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
  const [siteForm, setSiteForm] = React.useState<'edit' | 'add' | null>(null);
  const [savedSite, setSavedSite] = React.useState<Site | null>(null);
  const [removed, setRemoved] = React.useState(false);
  const [extensions, setExtensions] = React.useState<SeoAuditRead | null>(null);
  const [keywordMetrics, setKeywordMetrics] = React.useState<Readonly<Record<string, SeoKeywordMetric>>>();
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
  const [inspectUrl, setInspectUrl] = React.useState<string | null>(null);
  const [showSources, setShowSources] = React.useState(false);
  const [showMove, setShowMove] = React.useState(false);
  const [indexNowTarget, setIndexNowTarget] = React.useState<string | null>(null);
  const [indexNowNote, setIndexNowNote] = React.useState<string | null>(null);
  const [filters, setFilters] = React.useState<SeoGrowthFilters>({
    minImpressions: null,
    maxDifficulty: null,
  });

  const { value: inventory } = useSeoSites({ enabled: initialSite === undefined });
  const site = savedSite ?? initialSite ?? inventory.value?.find(candidate => candidate.id === siteId);
  const connectedAccount = site?.gscConnectedAccountId
    ? { service: gscServiceRef, accountId: site.gscConnectedAccountId } : null;
  const searchAccountId = connectedAccount?.accountId;
  const readDeployImpact = React.useCallback(async (crawlId: string, signal: AbortSignal) => {
    const report = await exec<SeoDeployComparisonReport>(SEO_ACTION_IDS.gscReport, { siteId, compareDeployCrawlId: crawlId, comparisonOnly: true,
      connectedAccount: { service: gscServiceRef, accountId: searchAccountId },
      ...(device !== 'all' ? { device } : {}), ...(country ? { country } : {}),
    }, signal);
    return report.deployComparison;
  }, [country, device, exec, searchAccountId, siteId]);
  const [machineRead] = useSeoRead(
    site ? (signal) => hostApi.readMachineDisplayName(
      { serverId: site.serverId, machineId: site.homeMachineId }, { signal },
    ) : null,
    [hostApi, site?.serverId, site?.homeMachineId],
  );

  // Crawls are pushed: the history Resource re-reads crawls.list whenever a crawl or sync commits on the home Machine.
  const { resource: historyResource, refresh: refreshHistory, machineUnavailable } = useSeoHistory(siteId);
  const [homeCrawls] = useSeoRead(
    site && machineUnavailable ? signal => exec<SeoCrawlList>(SEO_ACTION_IDS.crawlsList, { siteId }, signal) : null,
    [exec, site?.id], true,
  );
  const crawlsFromHome = machineUnavailable && homeCrawls.kind === 'ready' ? homeCrawls.value : null;
  const { crawls, latest, deploymentCrawlIds } = React.useMemo(() => {
    const crawls = crawlsFromHome ?? parseHistory(historyResource.value);
    return {
      crawls,
      latest: crawls?.items.find((item) => item.state === 'succeeded') ?? null,
      // The Search report includes deployment attempts regardless of crawl outcome.
      deploymentCrawlIds: JSON.stringify(crawls?.items.filter((item) => item.deploymentId !== null)
        .map((item) => item.crawlId) ?? []),
    };
  }, [crawlsFromHome, historyResource.value]);
  const latestCrawlId = latest?.crawlId ?? null;
  const syncedAt = crawls?.searchSyncedAt ?? null;
  const [historyBaseline, setHistoryBaseline] = React.useState({ siteId, seen: false,
    syncedAt, latestCrawlId, deploymentCrawlIds, auditRevision: 0, reportRevision: 0 });
  const [reportRead, retryReport] = useSeoRead(
    site
      ? (signal) =>
          exec<SeoReport>(
            SEO_ACTION_IDS.gscReport,
            { siteId },
            signal,
          )
      : null,
    [exec, site?.id, historyBaseline.reportRevision],
  );
  const [filteredReport, retryFilteredReport] = useSeoRead(
    site && connectedAccount && (device !== 'all' || country)
      ? signal => exec<SeoReport>(SEO_ACTION_IDS.gscReport, { siteId, connectedAccount,
          ...(device !== 'all' ? { device } : {}), ...(country ? { country } : {}) }, signal)
      : null,
    [exec, site?.id, connectedAccount?.accountId, device, country, historyBaseline.reportRevision],
    true,
  );
  const [auditRead, retryAudit] = useSeoRead(
    site
      ? (signal) => exec<SeoAuditRead>(SEO_ACTION_IDS.audit, { siteId }, signal)
      : null,
    [exec, site?.id, historyBaseline.auditRevision],
  );

  if (historyBaseline.siteId !== siteId || (crawls && (!historyBaseline.seen ||
    historyBaseline.syncedAt !== syncedAt || historyBaseline.latestCrawlId !== latestCrawlId ||
    historyBaseline.deploymentCrawlIds !== deploymentCrawlIds))) {
    const sameSite = historyBaseline.siteId === siteId;
    const laterHistory = sameSite && historyBaseline.seen;
    const firstHistory = sameSite && !historyBaseline.seen && site ? crawls : null;
    const auditedCrawlId = auditRead.kind === 'ready' ? auditRead.value.crawl?.crawlId ?? null : null;
    const firstAuditNeedsRefresh = firstHistory !== null && (syncedAt !== null || auditedCrawlId !== latestCrawlId);
    // The full Report does not expose a Search sync or the successful crawl behind its opportunities.
    const firstReportNeedsRefresh = firstHistory !== null && (syncedAt !== null || latestCrawlId !== null ||
      firstHistory.items.some(item => item.deploymentId !== null));
    const crawlOrSyncChanged = laterHistory &&
      (historyBaseline.syncedAt !== syncedAt || historyBaseline.latestCrawlId !== latestCrawlId);
    const deploymentsChanged = laterHistory && historyBaseline.deploymentCrawlIds !== deploymentCrawlIds;
    setHistoryBaseline({ siteId, seen: crawls !== null, syncedAt, latestCrawlId, deploymentCrawlIds,
      auditRevision: historyBaseline.auditRevision + Number(firstAuditNeedsRefresh || crawlOrSyncChanged),
      reportRevision: historyBaseline.reportRevision + Number(firstReportNeedsRefresh || crawlOrSyncChanged || deploymentsChanged) });
  }
  const diffPaging = useSeoPagedRead<SeoDiff, string>(
    site && tab === 'audit' && auditMode === 'diff' && diffCrawlId
      ? (after, signal) => exec(SEO_ACTION_IDS.crawlDiff, { siteId, crawlId: diffCrawlId, ...(after ? { after } : {}) }, signal) : null,
    mergeCrawlDiff, [exec, site?.id, diffCrawlId],
  );
  const { result: diffRead, retry: retryDiff } = diffPaging;

  const baselineAudit = auditRead.kind === 'ready' ? auditRead.value : null;
  const audit = React.useMemo(() => baselineAudit?.crawl && extensions?.crawl?.crawlId === baselineAudit.crawl.crawlId
    ? { ...baselineAudit, extensions: extensions.extensions, sourceErrors: extensions.sourceErrors }
    : baselineAudit, [baselineAudit, extensions]);
  const issues = React.useMemo(() => audit ? auditIssues(audit) : [], [audit]);
  const openCard = issues.find(issue => issue.id === openIssueId && issue.code === 'missing_og_card');
  const auditedCrawlId = audit?.crawl?.crawlId;
  const cardPaging = useSeoPagedRead<CrawlPages, string>(
    site && tab === 'audit' && auditMode === 'audit' && openCard && auditedCrawlId
      ? (after, signal) => exec(SEO_ACTION_IDS.pagesList, {
          siteId, crawlId: auditedCrawlId, urls: openCard.pages, ...(after ? { after } : {}),
        }, signal) : null,
    (previous, next) => ({ ...next, items: [...previous.items, ...next.items] }), [exec, site?.id, auditedCrawlId, openCard],
  );
  const cardPagesRead = cardPaging.result;
  const crawlPaging = useSeoPagedRead<CrawlPages, string>(
    site && tab === 'growth' && growthTab === 'crawled' && latestCrawlId
      ? (after, signal) => exec(SEO_ACTION_IDS.pagesList, { siteId, crawlId: latestCrawlId, ...(after ? { after } : {}) }, signal) : null,
    (previous, next) => ({ ...next, items: [...previous.items, ...next.items] }), [exec, site?.id, latestCrawlId],
  );
  const { result: crawlPagesRead, retry: retryCrawlPages } = crawlPaging;

  // URL Inspection is read only and runs when the person opens a page's inspection, never on render.
  const [inspectionRead, retryInspection] = useSeoRead(
    site && inspectUrl && connectedAccount
      ? (signal) => exec<{ inspectionResult: unknown }>(SEO_ACTION_IDS.gscInspect,
          { siteId, url: inspectUrl, connectedAccount }, signal)
      : null,
    [exec, site?.id, inspectUrl, connectedAccount?.accountId], true,
  );

  const receiptPaging = useSeoPagedRead<ReceiptPage, ReceiptCursor>(
    site && showSources && site.indexNowKey
      ? (after, signal) => exec(SEO_ACTION_IDS.indexNowReceipts, after ? { siteId, after } : { siteId }, signal)
      : null,
    (previous, next) => ({ ...next, items: [...previous.items, ...next.items], placement: next.placement ?? previous.placement }),
    [exec, site?.id, site?.indexNowKey],
  );
  const { result: receiptsRead, retry: retryReceipts } = receiptPaging;
  const report = reportRead.kind === 'ready' ? reportRead.value : null;
  const latestDeploy = React.useMemo(() => showSources ? [...(report?.deploys ?? [])].sort((a, b) =>
    (b.deploymentObservedAt ?? b.startedAt) - (a.deploymentObservedAt ?? a.startedAt))[0] : undefined,
  [showSources, report]);
  const machineReceipts = receiptsRead.kind === 'ready' && (receiptsRead.value.placement ?? 'machine') === 'machine'
    ? receiptsRead.value : undefined;
  const lastDeployHasReceipt = machineReceipts?.items.some(receipt => receipt.deploymentId === latestDeploy?.deploymentId);
  const checkLatestDeploy = showSources && machineReceipts && latestDeploy && receiptPaging.hasMore && !lastDeployHasReceipt;
  const [latestReceipts, retryLatestReceipts] = useSeoRead<ReceiptPage>(checkLatestDeploy
    ? (signal) => exec(SEO_ACTION_IDS.indexNowReceipts, { siteId, deploymentId: latestDeploy.deploymentId }, signal)
    : null, [exec, siteId, latestDeploy?.deploymentId], true);

  const crawl = useExecutePluginAction(action(SEO_ACTION_IDS.crawlRun));
  const indexNow = useExecutePluginAction(action(SEO_ACTION_IDS.indexNowSubmit));
  const sync = useExecutePluginAction(action(SEO_ACTION_IDS.gscSync));
  const remove = useExecutePluginAction(action(SEO_ACTION_IDS.siteRemove));
  const enrichAudit = useExecutePluginAction(action(SEO_ACTION_IDS.audit));
  const keyword = useExecutePluginAction(action(SEO_ACTION_IDS.keywordMetric));
  const [keywordMissing, setKeywordMissing] = React.useState(false);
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
        ...(intent.skill ? { skills: [intent.skill] } : {}),
        ...(site ? { placement: { kind: 'exactTarget' as const, serverId: site.serverId,
          machineId: site.workspaceTarget?.machineId ?? site.homeMachineId,
          ...(site.workspaceTarget ? { directory: site.workspaceTarget.directory } : {}) } } : {}),
      });
    },
    [hostApi, site],
  );
  const showPlaybooks = tab === 'growth' && growthTab === 'opportunities' && reportRead.kind === 'ready';
  const playbooks = useSeoPlaybooks(showPlaybooks);
  const [contextRead] = useSeoRead(
    showPlaybooks && site?.workspaceTarget ? signal => exec<{ context: SeoPlaybooksProps['context'] }>(
      SEO_ACTION_IDS.siteContext, { siteId }, signal) : null,
    [exec, site?.id, site?.workspaceTarget?.directory], true,
  );

  if (removed) return <SeoGrowthLanding removedSiteId={siteId} />;
  // Adding or editing a site is a flow sheet over the page it started from.
  const siteFormSheet = siteForm ? <SeoSiteForm site={siteForm === 'edit' ? site ?? undefined : undefined}
    onCancel={() => setSiteForm(null)} onSave={(updated) => {
      if (updated.id === siteId) {
        setSavedSite(updated);
        setDevice('all');
        setCountry(null);
      } else {
        void hostApi.openSurface({ pluginId: SEO_PLUGIN_ID, localId: 'growth' }, { siteId: updated.id });
      }
      setSiteForm(null);
    }} /> : null;

  if (!site) return inventory.error || inventory.value
    ? <ErrorState title="This site could not be read" details={inventory.error ? errorCode(inventory.error) : 'seo_site_not_found'} />
    : <LoadingState title="Reading the site" />;
  const machineName = machineRead.kind === 'ready' && machineRead.value.status === 'ready'
    ? machineRead.value.displayName : 'its home Machine';
  const offline =
    [reportRead, auditRead].some(
      (read) => read.kind === 'failed' && read.code === OFFLINE_CODE,
    ) ||
    (!crawlsFromHome && historyResource.error !== undefined &&
      errorCode(historyResource.error) === OFFLINE_CODE);
  const header = siteHeader(site, {
    machineName,
    machineOnline: !offline,
    latestFinalDate: report?.latestFinalDate ?? null,
  });
  const hasSelection = device !== 'all' || country !== null;
  const chartReport = hasSelection && filteredReport.kind === 'ready' ? filteredReport.value : report;
  const days = chartReport ? chartDays(chartReport.daily, period) : [];
  const history: SeoOverviewHistory = chartReport
    ? {
        kind: 'ready',
        kpis: overviewKpis(chartReport.daily, period),
        days,
        markers: deployMarkers(chartReport, days, { now }),
        finalThrough: chartReport.latestFinalDate ? formatDay(chartReport.latestFinalDate) : null,
        health: audit ? siteHealth(audit, issues) : null,
        ...(auditRead.kind === 'failed' ? { healthRead: { kind: 'failed' as const, details: auditRead.code, onRetry: retryAudit } }
          : auditRead.kind === 'loading' ? { healthRead: { kind: 'loading' as const } } : {}),
        crawlsAfterDeploy: Boolean(site.environmentId && site.crawlAfterDeploy),
        ...(offline ? { offlineCrawlMachine: machineName } : {}),
        healthLine: latest ? `From the crawl of ${formatMoment(latest.startedAt, now).toLowerCase()}. ${latest.pagesTotal} pages.`
          : offline ? '' : 'No finished crawl yet.',
        crawls: crawlRows(crawls?.items ?? [], { now }),
      }
    : offline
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
        : { kind: 'loading' };
  const critical = issues.filter((issue) => issue.severity === 'Critical');
  const counts = issueCounts(issues);
  const diff = diffRead.kind === 'ready' && diffRead.value.crawlId === diffCrawlId ? diffRead.value : null;
  const diffCrawl = diff ? crawls?.items.find((item) => item.crawlId === diff.crawlId) : undefined;
  const auditViewCrawl = auditMode === 'diff' ? diffCrawl : audit !== null ? audit.crawl : latest;
  const actionError = [crawl.execution, sync.execution, remove.execution, enrichAudit.execution].find(
    outcome => outcome.status === 'error' || outcome.status === 'outcomeUnknown');
  async function onSiteAction(id: string) {
    if (id === 'edit' || id === 'add') setSiteForm(id);
    if (id === 'sources') setShowSources(true);
    if (id === 'move') setShowMove(true);
    if (id === 'remove' && (await remove.execute({ siteId })).status === 'success') setRemoved(true);
    if (id === 'sync' && connectedAccount && (await sync.execute({ siteId, connectedAccount })).status === 'success'
      && historyResource.subscription !== 'live') await refreshHistory();
  }
  async function readKeyword(value: string) {
    setKeywordMissing(false);
    const outcome = await keyword.execute({ keyword: value });
    if (outcome.status !== 'success') return;
    const { metric } = outcome.result as { metric: SeoKeywordMetric | null };
    if (metric) setKeywordMetrics(current => ({ ...current, [value]: metric }));
    else setKeywordMissing(true);
  }

  const connectSearch = (source: 'gsc' | 'bing') => openAgent({
    skill: 'seo-growth',
    title: source === 'gsc' ? 'Connect Search Console' : 'Connect Bing Webmaster',
    prompt: source === 'gsc'
      ? `Use the seo-growth skill to connect Google Search Console to ${header.name} and set its property.`
      : `Use the seo-growth skill to connect Bing Webmaster Tools to ${header.name} and set its property.`,
  });
  if (showSources) {
    const deploys = report?.deploys ?? [];
    const receipts = receiptsRead.kind === 'ready' ? indexNowReceipts(receiptsRead.value.items, deploys) : null;
    const sendIndexNow = async (input: Record<string, unknown>, target: string) => {
      setIndexNowNote(null);
      setIndexNowTarget(target);
      const outcome = await indexNow.execute({ siteId, ...input });
      setIndexNowTarget(null);
      if (outcome.status !== 'success') return;
      const { status } = outcome.result as { status: string };
      if (status === 'settled') {
        retryReceipts();
        if (checkLatestDeploy) retryLatestReceipts();
      } else setIndexNowNote(INDEXNOW_NOTES[status] ?? 'Nothing was sent to IndexNow.');
    };
    const indexNowError = indexNow.execution.status === 'error' || indexNow.execution.status === 'outcomeUnknown'
      ? indexNow.execution : null;
    return (
      <Stack gap="medium">
        <Button title="Back to the site" variant="plain" size="small" onPress={() => setShowSources(false)} />
        {receiptsRead.kind === 'failed' && site.indexNowKey ? <ErrorState title="IndexNow receipts could not be read"
          description={receiptsRead.message} details={receiptsRead.code} onRetry={retryReceipts} /> : null}
        {checkLatestDeploy && latestReceipts.kind === 'failed' ? <ErrorState title="The latest deploy’s IndexNow receipt could not be read"
          description={latestReceipts.message} details={latestReceipts.code} onRetry={retryLatestReceipts} /> : null}
        {indexNowError ? <ErrorState title={indexNowError.message} details={indexNowError.code} /> : null}
        {indexNowNote ? <ErrorState kind="unavailable" layout="line" title={indexNowNote} /> : null}
        <SeoSearchSources
          sources={{
            gsc: site.gscProperty
              ? { property: site.gscProperty, through: report?.latestFinalDate ? formatDay(report.latestFinalDate) : null }
              : null,
            bing: site.bingProperty ? { property: site.bingProperty } : null,
            indexNow: Boolean(site.indexNowKey),
          }}
          receipts={receipts}
          retrying={indexNowTarget}
          submit={machineReceipts && latestDeploy && !lastDeployHasReceipt
            && (!receiptPaging.hasMore || (latestReceipts.kind === 'ready' && latestReceipts.value.items.length === 0))
            ? {
                title: latestDeploy.commitSha
                  ? `Submit changed pages from ${latestDeploy.commitSha.slice(0, 7)}`
                  : 'Submit changed pages from the latest deploy',
                busy: indexNowTarget === 'submit',
                onPress: () => void sendIndexNow({ deploymentId: latestDeploy.deploymentId }, 'submit'),
              }
            : null}
          onConnect={connectSearch}
          onEditIndexNow={() => setSiteForm('edit')}
          onRetry={(deploymentId, host, receiptRevision) =>
            void sendIndexNow({ deploymentId, host, retry: true,
              ...(receiptRevision === undefined ? {} : { receiptRevision }) }, `${deploymentId}:${host}`)}
        />
        <MoreSeoRows title="Load more receipts" paging={receiptPaging} />
        {siteFormSheet}
      </Stack>
    );
  }
  const speedPages = [...new Set([site.baseUrl, ...(report?.pages ?? []).slice(0, 9).map((row) => row.key)])];
  const speedMarkers = (report?.deploys ?? []).map((deploy) => ({
    id: deploy.crawlId,
    at: deploy.deploymentObservedAt ?? deploy.startedAt,
    version: deploy.commitSha?.slice(0, 7) ?? 'Deploy',
  }));
  const inspection = inspectUrl ? (
    <SeoUrlInspection
      url={inspectUrl}
      inspection={inspectionRead.kind === 'ready' ? inspectionView(inspectionRead.value.inspectionResult) : null}
      unavailable={!connectedAccount
        ? { line: SOURCE_SETUP.gsc.line, action: { title: SOURCE_SETUP.gsc.action, onPress: () => connectSearch('gsc') } }
        : inspectionRead.kind === 'failed'
          ? { line: inspectionRead.message, action: { title: 'Retry', onPress: retryInspection } }
          : null}
      onClose={() => setInspectUrl(null)}
      onFixCanonical={() => openAgent({
        skill: 'seo-regressions',
        title: `Fix canonical for ${pagePath(inspectUrl, site.baseUrl)}`,
        prompt: `Use the seo-regressions skill to fix the canonical of ${inspectUrl} on ${header.name}: Google selected a different canonical than the page declares.`,
      })}
    />
  ) : null;

  return (
    <Stack gap="medium">
    {actionError?.status === 'error' || actionError?.status === 'outcomeUnknown'
      ? <ErrorState title={actionError.message} details={actionError.code} /> : null}
    <SeoSitePage
      header={header}
      tab={tab}
      onTabChange={setTab}
      menu={[
        { id: 'edit', label: 'Edit site' },
        { id: 'add', label: 'Add a site' },
        { id: 'sources', label: 'Search sources' },
        { id: 'move', label: 'Move site' },
        ...(connectedAccount && site.gscProperty ? [{ id: 'sync', label: 'Sync Search Console now', disabled: offline || sync.execution.status === 'pending' }] : []),
        { id: 'remove', label: 'Remove site', destructive: true, disabled: remove.execution.status === 'pending' },
      ]}
      onMenuSelect={onSiteAction}
      crawling={crawl.execution.status === 'pending'}
      onCrawlNow={crawlNow}
      speed={tab === 'speed' ? (
        <SeoSiteSpeed site={site} now={now} period={period} pages={speedPages} markers={speedMarkers} onAgent={openAgent} />
      ) : null}
      keywords={tab === 'keywords' ? (
        <SeoSiteKeywordsSurface
          site={site}
          searchSyncedAt={syncedAt}
          onInspect={setInspectUrl}
          onAgent={openAgent}
        />
      ) : null}
      learning={tab === 'learning' ? <SeoSiteLearning site={site} machineName={machineName} connectedAccount={connectedAccount} /> : null}
      overview={
        <Stack gap="medium">
        {hasSelection && filteredReport.kind === 'failed' ? <ErrorState title="Search filter could not be applied"
          description={filteredReport.message} details={filteredReport.code} onRetry={retryFilteredReport} /> : null}
        <SeoOverview
          period={period}
          onPeriodChange={setPeriod}
          device={device}
          onDeviceChange={setDevice}
          searchFiltersEnabled={connectedAccount !== null && !!site.gscProperty}
          country={country}
          onCountryChange={setCountry}
          countries={[]}
          {...(chartReport && comparisonWindow(chartReport.daily, period) ? { comparedWith: comparisonWindow(chartReport.daily, period)! } : {})}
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
          {...(searchAccountId && site.gscProperty ? {
            renderDeploySearchImpact: (crawlId: string) => <DeploySearchImpact crawlId={crawlId} read={readDeployImpact} />,
          } : {})}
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
          onFixCritical={() => openAgent(fixCriticalIntent({ id: siteId, name: header.name }, critical))}
          onRecrawl={crawlNow}
        />
        </Stack>
      }
      audit={
        <Stack gap="medium">
        {auditMode === 'audit' && audit?.crawl ? <Button title="Run additional audit checks" variant="secondary"
          busy={enrichAudit.execution.status === 'pending'} onPress={async () => {
            const result = await enrichAudit.execute({ siteId, includeExtensions: true });
            if (result.status === 'success') setExtensions(result.result as SeoAuditRead);
          }} /> : null}
        {auditMode === 'audit' && audit?.sourceErrors?.map(({ source, code }, index) => (
          <ErrorState key={`${source}:${index}`} title={`Audit checks unavailable from ${source}`} details={code} />
        ))}
        {auditMode === 'diff' && diffRead.kind === 'failed' ? <ErrorState title="Crawl comparison could not be read"
          details={diffRead.code} description={diffRead.message} onRetry={retryDiff} /> : null}
        <SeoAudit
          mode={auditMode}
          onModeChange={setAuditMode}
          projectName={null}
          crawledLine={
            auditViewCrawl
              ? `Crawled ${formatMoment(auditViewCrawl.startedAt, now).toLowerCase()} · ${auditViewCrawl.pagesTotal} pages`
              : auditMode === 'audit' ? 'Not crawled yet' : null
          }
          issues={issues}
          openIssueId={openIssueId}
          onOpenIssue={setOpenIssueId}
          search={auditSearch}
          onSearchChange={setAuditSearch}
          severity={severity}
          onSeverityChange={setSeverity}
          detail={(issue) => {
            const cardPages = issue === openCard && cardPagesRead.kind === 'ready'
              ? cardPagesRead.value.items : null;
            const sample = cardPages?.find(page => page.ogImage) ?? cardPages?.[0];
            return {
              share: sample ? {
                text: sample.title ?? header.name,
                card: { domain: new URL(site.baseUrl).host,
                  title: sample.ogTitle ?? sample.title ?? undefined,
                  description: sample.ogDescription ?? sample.metaDescription ?? undefined,
                  imageUrl: sample.ogImage ?? undefined },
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
            openAgent(fixIssueIntent({ id: siteId, name: header.name }, issue, pages))
          }
          onPageAction={(kind, url) => {
            if (kind === 'fix') {
              const issue = issues.find((entry) => entry.id === openIssueId);
              if (issue) openAgent(fixIssueIntent({ id: siteId, name: header.name }, issue, [url]));
            } else void hostApi.openExternalLink(url);
          }}
          diff={{
            deploy: diff
              ? (diffCrawl?.commitSha?.slice(0, 7) ?? 'This crawl')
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
            onInvestigate: () => openAgent(fixCriticalIntent({ id: siteId, name: header.name }, critical)),
            onRecrawl: crawlNow,
          }}
        />
        {auditMode === 'diff' ? <MoreSeoRows title="Load more changes" paging={diffPaging} /> : null}
        {auditMode === 'audit' && openCard ? <MoreSeoRows title="Load more social previews" paging={cardPaging} /> : null}
        {auditMode === 'audit' && audit?.crawl && !openIssueId ? (
          <>
            <SeoLinkGraph
              summary={findingSummary(issues)}
              pages={audit.crawl.pagesTotal}
              onOpenIssue={setOpenIssueId}
            />
            <SeoAiBots bots={audit.robots?.bots ?? []} llms={audit.llms ?? null} />
          </>
        ) : null}
        </Stack>
      }
      growth={
          <SeoGrowthTab
            tab={growthTab}
            onTabChange={setGrowthTab}
            search={growthSearch}
            onSearchChange={setGrowthSearch}
            filters={filters}
            onFiltersChange={setFilters}
            view={report ? growthView(report, { filters, baseUrl: site.baseUrl, keywordMetrics }) : null}
            reportFeedback={reportRead.kind === 'failed' ? <ErrorState title="Search history could not be read"
              details={reportRead.code} onRetry={retryReport} /> : report ? null
              : <LoadingState title="Reading Search Console" rows={6} />}
            keywordSource={keywordMetrics ? 'DataForSEO (US, English)' : null}
            onReadKeyword={readKeyword}
            keywordBusy={keyword.execution.status === 'pending'}
            keywordFeedback={keyword.execution.status === 'error' || keyword.execution.status === 'outcomeUnknown'
              ? <ErrorState title={keyword.execution.message} details={keyword.execution.code} />
              : keywordMissing ? <ErrorState title="No keyword metrics returned" description="Check the DataForSEO account binding or try another query." /> : null}
            queries={report && growthTab === 'queries' ? report.queries.map(row => queryRow(row, keywordMetrics?.[row.key])) : []}
            searchPages={report && growthTab === 'pages' ? report.pages.map(row => searchPageRow(row, site.baseUrl)) : []}
            crawledPages={growthTab === 'crawled' && crawlPagesRead.kind === 'ready'
              ? crawlPagesRead.value.items.map(page => crawledPageRow(page, site.baseUrl)) : null}
            crawlPagesFeedback={latestCrawlId && growthTab === 'crawled' && crawlPagesRead.kind === 'loading'
              ? <LoadingState title="Reading crawled pages" rows={4} />
              : crawlPagesRead.kind === 'failed' ? <ErrorState title={crawlPagesRead.message}
                  details={crawlPagesRead.code} onRetry={retryCrawlPages} /> : growthTab === 'crawled'
                ? <MoreSeoRows title="Load more crawled pages" paging={crawlPaging} /> : null}
            onOptimize={(row) =>
              openAgent({
                skill: 'seo-growth',
                title: `Optimize for "${row.query}"`,
                prompt: `Use the seo-growth skill to move "${row.query}" (position ${row.position}) onto page one for ${header.name}.`,
              })
            }
            onOpenPage={(url) => void hostApi.openExternalLink(url)}
            referrals={growthTab === 'referrals' ? (
              <SeoSiteReferrals site={site} now={now} report={report} syncedAt={syncedAt} onAgent={openAgent}
                onChooseGoal={() => setSiteForm('edit')} />
            ) : null}
            playbooks={{
              ...playbooks,
              siteName: header.name,
              context: contextRead.kind === 'ready' ? contextRead.value.context : null,
              onRun: (item) => item.skillId &&
                openAgent({
                  title: item.title,
                  prompt: `Use the ${item.skillId} skill for ${header.name}.`,
                }),
              onEditContext: () =>
                openAgent({
                  skill: 'product-marketing',
                  title: 'Product context',
                  prompt: `Use the product-marketing skill to draft or update ${PRODUCT_CONTEXT_PATH} for ${header.name}.`,
                }),
            }}
          />
      }
    />
    {inspection}
    {showMove ? (
      <SeoSiteMoveSurface site={site} machineName={machineName} onClose={() => setShowMove(false)} />
    ) : null}
    {siteFormSheet}
    </Stack>
  );
}

/** Landing view when Growth opens from the rail with no siteId: picks the first site or shows the first-run scene. */
function SeoGrowthLanding({ removedSiteId }: Readonly<{ removedSiteId?: string }> = {}) {
  const hostApi = usePluginHostApi();
  const [adding, setAdding] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string>();
  const { value: sites, refresh } = useSeoSites();
  if (!sites.value && !sites.error) {
    return <LoadingState title="Reading sites" rows={4} />;
  }
  if (!sites.value) {
    return (
      <ErrorState
        title="Sites could not be read"
        description={errorMessage(sites.error)}
        details={errorCode(sites.error)}
        retryLabel="Retry"
        onRetry={() => void refresh()}
      />
    );
  }
  const addSheet = adding ? <SeoSiteForm onCancel={() => setAdding(false)} onSave={(site) =>
    void hostApi.openSurface({ pluginId: SEO_PLUGIN_ID, localId: 'growth' }, { siteId: site.id })} /> : null;
  const selected = sites.value.find(site => site.id === selectedId && site.id !== removedSiteId)
    ?? sites.value.find(site => site.id !== removedSiteId);
  if (selected?.id !== selectedId) setSelectedId(selected?.id);
  if (selected) return <SeoSiteSurface key={selected.id} siteId={selected.id} initialSite={selected} />;
  return (
    <>
      <SeoFirstRun
        onAddSite={() => setAdding(true)}
        onConnectDeployments={() =>
          void hostApi.openNewSession({
            sessionName: 'Connect Deployments to Growth',
            prompt:
              'Use the seo-growth skill to link a deployment environment to an SEO site and enable post-deploy crawls.',
            skills: ['seo-growth'],
          })
        }
      />
      {addSheet}
    </>
  );
}

/** The site page as a mounted surface: uses launchInput.siteId when supplied, or loads the landing view from the rail. */
export const renderSurface: RenderSurface = defineUiSurface((context) => {
  const input = context.launchInput as { siteId?: unknown; view?: unknown; listId?: unknown } | undefined;
  if (input?.view === 'keywords') {
    const listId = typeof input.listId === 'string' && input.listId.length > 0 ? input.listId : null;
    return <SeoKeywordLibrarySurface key={listId ?? 'all'} listId={listId} />;
  }
  return typeof input?.siteId === 'string' && input.siteId.length > 0 ? (
    <SeoSiteSurface key={input.siteId} siteId={input.siteId} />
  ) : (
    <SeoGrowthLanding />
  );
});

export default renderSurface;
