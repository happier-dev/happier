/**
 * The site page surface: reads the site's history through the plugin's own Actions on its home Machine, keeps it
 * live through the `history` Resource (pushed when a crawl or sync commits), maps every read through `model.ts`, and
 * turns "… with agent" into a New Session through the host. Pages below it take typed props only.
 */
import { useSeoWords } from './useSeoWords.js';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import { SeoEnvironmentSearch, seoAgentSessionRequest } from './EnvironmentSearch.js';
import { formatSeoNumber } from './seoIntlCache.js';
import { inSentence } from './words.js';
import * as React from 'react';
import {
  defineUiSurface,
  useExecutePluginAction,
  usePluginHostApi,
  usePluginHostReadiness,
  usePluginSurfaceActivity,
  useSurfaceContext,
  LoadingState,
  Action,
  ErrorState,
  Button,
  ContentInset,
  Row,
  ScrollArea,
  Stack,
  Text,
  usePluginTranslation,
  type PluginActionExecution,
} from '@happier-dev/plugin-ui';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import type { SeoCountryChoices, SeoDeployComparisonReport } from '../gsc.js';
import { isKeywordAuditFinding } from '../keywords.js';
import type { Site, TriggerKind } from '../sites.js';
import { matchesSiteTriggerPlacement } from '../siteTriggerPlacement.js';
import { bingServiceRef, gscServiceRef, PRODUCT_CONTEXT_PATH, SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import {
  auditIssues,
  comparisonWindow,
  formatDay,
  changeRows,
  crawlRows,
  crawledPageRow,
  diffBanners,
  fixCriticalIntent,
  fixIssueIntent,
  formatMoment,
  growthView,
  issueCounts,
  missingTags,
  shareTags,
  projectSearchCardHistory,
  pagePath,
  impressionsText,
  pagesText,
  queryRow,
  searchPageRow,
  siteHealth,
  siteHeader,
  shortSha,
  type SeoAgentIntent,
  type SeoAuditRead,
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
import { keywordListChanges, latestSuccessfulSeoCrawl, mergeCrawlDiff, parseSeoHistory, useSeoAccountDataChanges,
  useSeoHistory, useSeoHomeCrawls, useSeoHomeRevision, useSeoPrivateDeployLabels, type SeoSpeedDemand } from './historyReads.js';
import { seoSearchReportIdentity, useSeoSites } from './siteReads.js';
import { SeoSiteForm, siteSettings } from './SiteForm.js';
import { useSeoPlaybooks } from './useSeoPlaybooks.js';
import { SeoReadFailure } from './SeoReadFailure.js';
import { errorCode, seoFailure, useSeoPagedRead, useSeoRead, type SeoFailure } from './useSeoRead.js';
import { SeoLinkGraph, SeoAiBots, SeoUrlInspection, SeoSearchSources } from './Crawl.js';
import { findingSummary, indexNowReceipts, inspectionView, type SeoIndexNowReceiptRow } from './crawlModel.js';
import { growthPlacementHasCloudHistory } from '@happier-dev/plugin-sdk/protocol';
import { SeoSiteMoveSurface, useSeoSitePlacement } from './SiteMove.js';
import { SeoKeywordLibrarySurface, SeoSiteKeywordsSurface } from './KeywordsSurface.js';
import { SeoSiteReferrals, useSeoBingReferrals } from './ReferralsSurface.js';
import { SeoSiteSpeed } from './SpeedSurface.js';
import { SeoSiteLearning } from './Learning.js';
import { sourceSetup } from './sources.js';

const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });
export { SEO_HISTORY_RESOURCE } from './historyReads.js';
const OFFLINE_CODE = 'seo_history_machine_unavailable';
const SITE_GONE = { code: 'seo_site_not_found' } as const;

type CrawlPages = { items: SeoCrawledPage[]; nextCursor: string | null };
type ReceiptCursor = { key: string; host: string };
type ReceiptPage = { items: SeoIndexNowReceiptRow[]; nextCursor: ReceiptCursor | null; placement?: 'cloud' | 'machine' };

function MoreSeoRows({ title, paging }: Readonly<{
  title: string;
  paging: { hasMore: boolean; busy: boolean; failure?: SeoFailure; loadMore: () => void };
}>) {
  if (paging.failure) return <Action.Failure layout="centered" execution={paging.failure} onRetry={paging.loadMore} />;
  return paging.hasMore ? <Button title={title} size="small" variant="plain" busy={paging.busy} onPress={paging.loadMore} /> : null;
}

/** Refusals of a search source that another account can answer. */
const ACCOUNT_REFUSALS: ReadonlySet<string> = new Set([
  'gsc_access_denied', 'gsc_connection_required', 'bing_access_denied', 'bing_connection_required', 'reconnect_required',
]);

/** What `indexnow/submit` answered when it sent nothing, in words. */
const indexNowNotes = (text: PluginTranslate): Readonly<Record<string, string>> => ({
  disabled: text('plugins.seo.ui.indexnowIsOffForThis', 'IndexNow is off for this site. Add its key in Edit site.'),
  crawl_unavailable: text('plugins.seo.ui.thatDeployHasNoFinished', 'That deploy has no finished crawl yet. Crawl the site, then submit again.'),
  no_baseline: text('plugins.seo.ui.thereIsNoEarlierCrawl', 'There is no earlier crawl to compare with, so no changed pages to send yet.'),
  no_changes: text('plugins.seo.ui.noPublicPagesChangedIn', 'No public pages changed in that deploy, so nothing was sent.'),
});

function DeploySearchImpact({ crawlId, read, syncedAt, hasGoogle, hasBing, bingSync }: Readonly<{
  crawlId: string;
  syncedAt: number | null;
  read: (crawlId: string, signal: AbortSignal) => Promise<SeoDeployComparisonReport>;
  hasGoogle: boolean;
  hasBing: boolean;
  /** Reads Bing's missing days; absent while the site has no Bing account to read them with. */
  bingSync?: Readonly<{ busy: boolean; run: () => void }>;
}>) {
  const words = useSeoWords();
  const { text } = words;
  const [comparison, retry] = useSeoRead(signal => read(crawlId, signal), [read, crawlId, syncedAt]);
  if (comparison.kind === 'loading') return <LoadingState title={text('plugins.seo.ui.readingSearchImpact', 'Reading Search impact')} />;
  if (comparison.kind === 'failed') return <Action.Failure layout="centered" execution={comparison.failure} title={text('plugins.seo.ui.searchImpactCouldNotBe', 'Search impact could not be read')} onRetry={retry} />;
  const { deployComparison: value, gscComparisonError, bingDeployComparison: bing } = comparison.value;
  const period = ({ startDate, endDate }: { startDate: string; endDate: string }) =>
    `${formatDay(startDate, words.locale)} – ${formatDay(endDate, words.locale)}`;
  const periods = (before: Parameters<typeof period>[0], after: Parameters<typeof period>[0]) =>
    text('plugins.seo.ui.comparedWith3', '{before} compared with {after}', { before: period(before), after: period(after) });
  const totals = (label: string, before: number, after: number) => text('plugins.seo.ui.bingImpactTotals', '{metric} {before} → {after}', {
    metric: label, before: formatSeoNumber(before, words.locale), after: formatSeoNumber(after, words.locale),
  });
  return (
    <Stack gap="medium">
      {hasGoogle ? <Stack gap="small">
        <Text variant="label" value="Google Search Console" />
        {gscComparisonError ? <Action.Failure execution={seoFailure({ code: gscComparisonError }, text)} onRetry={retry} />
          : value?.status !== 'comparable'
            ? <Text value={text('plugins.seo.ui.finalSearchConsoleDataIs', 'Final Search Console data is still needed for both comparison periods.')} />
            : <Stack gap="small">
              <Text variant="meta" value={periods(value.before, value.after)} />
              {value.incomplete ? <Text variant="meta" value={text('plugins.seo.ui.atLeastOnePeriodContains', 'At least one period contains only the reported top pages.')} /> : null}
              {value.changes.length === 0 ? <Text value={value.before.impressions === 0 && value.after.impressions === 0
                ? text('plugins.seo.ui.noClicksOrImpressionsInEither', 'Google Search reported no clicks or impressions in either period.')
                : text('plugins.seo.ui.noDeclinesInImpressionsWere', 'No declines in impressions were observed on the compared pages.')} /> : null}
              {value.changes.map(change => (
                <Row key={change.url} gap="small" wrap>
                  <Text variant="label" value={pagePath(change.url)} />
                  <Text variant="meta" value={change.impressionsDelta === null ? text('plugins.seo.ui.outsideTheReportedTopPages', 'Outside the reported top pages')
                    : impressionsText(change.impressionsDelta, words, `−${formatSeoNumber(Math.abs(change.impressionsDelta), words.locale)}`)} />
                </Row>
              ))}
            </Stack>}
      </Stack> : null}
      {hasBing ? <Stack gap="small">
        <Text variant="label" value={text('plugins.seo.ui.bingSiteImpact', 'Bing Webmaster Tools · whole site')} />
        {bing?.status === 'comparable' ? <>
          <Text variant="meta" value={periods(bing.before, bing.after)} />
          <Text value={totals(text('plugins.seo.ui.clicks', 'Clicks'), bing.before.clicks, bing.after.clicks)} />
          <Text value={totals(text('plugins.seo.ui.impressions', 'Impressions'), bing.before.impressions, bing.after.impressions)} />
          <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.bingImpactPageCoverage', 'Only whole-site numbers can be compared here. Bing Webmaster Tools shows single pages, updated once a week.')} />
        </> : bing?.status === 'unavailable'
          ? <Action.Failure execution={seoFailure({ code: bing.code }, text)} onRetry={retry} />
          : <Row gap="small" align="center" wrap>
            <Text value={bing
              ? text('plugins.seo.ui.bingImpactNeedsDays', 'Some days have no Bing numbers yet.')
              : text('plugins.seo.ui.bingImpactUnavailable', 'Bing Search impact is unavailable.')} />
            {bing && bingSync ? <Button title={text('plugins.seo.ui.syncBingWebmasterNow', 'Sync Bing Webmaster now')}
              variant="secondary" size="small" busy={bingSync.busy} onPress={bingSync.run} /> : null}
          </Row>}
      </Stack> : null}
    </Stack>
  );
}


export function SeoSiteSurface(
  props: Readonly<{ siteId: string; initialSite?: Site; now?: number }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const hostApi = usePluginHostApi();
  const { revision: machineReadmission, pending: machinePending } = usePluginHostReadiness();
  const { active } = usePluginSurfaceActivity();
  const { accountEncryptionMode } = useSurfaceContext();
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
  const [siteForm, setSiteForm] = React.useState<'edit' | 'add' | { connectGscAccount: string } | null>(null);
  const [removed, setRemoved] = React.useState(false);
  const [extensions, setExtensions] = React.useState<SeoAuditRead | null>(null);
  const [keywordMetrics, setKeywordMetrics] = React.useState<Readonly<Record<string, SeoKeywordMetric>>>();
  const [period, setPeriod] = React.useState<SeoPeriod>('28d');
  const [device, setDevice] = React.useState<SeoDevice>('all');
  const [country, setCountry] = React.useState('');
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

  const { value: inventory, refresh: refreshSites } = useSeoSites({ enabled: initialSite === undefined });
  const site = initialSite ?? inventory.value?.find(candidate => candidate.id === siteId);
  // The list can be older than a Site that was just added: read it once more before calling the Site gone.
  const [confirmedGone, setConfirmedGone] = React.useState<string | null>(null);
  const missing = !site && inventory.value !== undefined;
  React.useEffect(() => {
    if (!missing) return;
    let current = true;
    const settled = () => { if (current) setConfirmedGone(siteId); };
    void refreshSites().then(settled, settled);
    return () => { current = false; };
  }, [missing, refreshSites, siteId]);
  const homeRevision = useSeoHomeRevision(site?.id);
  const placement = useSeoSitePlacement(site?.id, homeRevision);
  const historyPlacement = placement.read.kind === 'ready' ? placement.read.value.placement : null;
  const cloud = growthPlacementHasCloudHistory(historyPlacement);
  const syncsGscByHand = !cloud;
  const [speedDemand, setSpeedDemand] = React.useState<SeoSpeedDemand>();
  const connectedAccount = site?.gscConnectedAccountId
    ? { service: gscServiceRef, accountId: site.gscConnectedAccountId } : null;
  const searchAccountId = connectedAccount?.accountId;
  const reportIdentity = site && seoSearchReportIdentity(site);
  const connectedReportIdentity = JSON.stringify([reportIdentity, searchAccountId]);
  const hasGoogleImpact = !!(searchAccountId && site?.gscProperty);
  const hasBingImpact = !!site?.bingProperty;
  const readDeployImpact = React.useCallback((crawlId: string, signal: AbortSignal) =>
    exec<SeoDeployComparisonReport>(SEO_ACTION_IDS.gscReport, { siteId, compareDeployCrawlId: crawlId, comparisonOnly: true,
      ...(searchAccountId ? { connectedAccount: { service: gscServiceRef, accountId: searchAccountId } } : {}),
      ...(device !== 'all' ? { device } : {}), ...(country ? { country } : {}),
    }, signal), [country, device, exec, searchAccountId, siteId, site?.bingProperty]);
  const [machineRead] = useSeoRead(
    site ? (signal) => hostApi.readMachineDisplayName(
      { serverId: site.serverId, machineId: site.homeMachineId }, { signal },
    ) : null,
    [hostApi, site?.serverId, site?.homeMachineId],
  );

  const { resource: historyResource, refresh: refreshHistory, machineUnavailable, machineOffline } = useSeoHistory(
    siteId, cloud, tab === 'speed' && !cloud ? speedDemand : undefined,
  );
  const machineHistory = React.useMemo(() => parseSeoHistory(historyResource.value), [historyResource.value]);
  const readsFromHome = cloud || machineUnavailable;
  const homeCrawls = useSeoHomeCrawls(site && readsFromHome ? siteId : undefined, homeRevision);
  const crawlsFromHome = readsFromHome && homeCrawls.kind === 'ready' ? homeCrawls.value : null;
  const deployLabels = useSeoPrivateDeployLabels(site?.serverId,
    cloud && accountEncryptionMode === 'e2ee' ? crawlsFromHome?.items : undefined);
  const deployVersion = (deploymentId: string | null, commitSha: string | null) =>
    (deploymentId ? deployLabels?.[deploymentId]?.version : undefined) ?? shortSha(commitSha);
  const savedTrigger = (kind: TriggerKind) => {
    const ref = site?.workflowTriggers?.[kind];
    if (site && ref && placement.read.kind === 'ready' &&
      matchesSiteTriggerPlacement(site, kind, ref, cloud ? 'cloud' : 'machine')) return ref;
    return undefined;
  };
  const deployTrigger = site?.environmentId && site.crawlAfterDeploy ? savedTrigger('deploy') : undefined;
  const [deploySchedule] = useSeoRead(
    active && deployTrigger ? signal => hostApi.executeAction(
      'workflow.trigger.list', { automationId: deployTrigger.automationId }, { signal },
    ) : null,
    [hostApi, deployTrigger?.automationId, homeRevision],
    true,
  );
  const deploySet = deploySchedule.kind === 'ready' && 'sets' in deploySchedule.value
    ? deploySchedule.value.sets.find(set => set.automationId === deployTrigger?.automationId)
    : undefined;
  const crawlsAfterDeploy = deploySet?.health === 'available' && deploySet.enabled && !deploySet.turnOffPending
    && deploySet.triggers.some(trigger => trigger.id === deployTrigger?.triggerId && trigger.kind === 'pluginEvent' && trigger.enabled);
  const dailyAutomationId = savedTrigger('daily')?.automationId;
  const [dailySync] = useSeoRead(
    dailyAutomationId ? signal => hostApi.executeAction('workflow.run.summaries', { automationIds: [dailyAutomationId] }, { signal }) : null,
    [hostApi, dailyAutomationId, homeRevision],
  );
  const lastDailyRunState = dailySync.kind === 'ready' && 'automationSummaries' in dailySync.value
    ? dailySync.value.automationSummaries.find(summary => summary.automationId === dailyAutomationId)?.lastRun?.state
    : undefined;
  const dailySyncFailed = lastDailyRunState === 'failed' || lastDailyRunState === 'interrupted';
  const { crawls, latest, deploymentCrawlIds } = React.useMemo(() => {
    const crawls = cloud ? crawlsFromHome : crawlsFromHome ?? machineHistory;
    return {
      crawls,
      latest: latestSuccessfulSeoCrawl(crawls),
      // The Search report includes deployment attempts regardless of crawl outcome.
      deploymentCrawlIds: JSON.stringify(crawls?.items.filter((item) => item.deploymentId !== null)
        .map((item) => item.crawlId) ?? []),
    };
  }, [cloud, crawlsFromHome, machineHistory]);
  const latestCrawlId = latest?.crawlId ?? null;
  const activeDiffCrawlId = diffCrawlId ?? latestCrawlId;
  const syncedAt = crawls?.searchSyncedAt ?? null;
  const [historyBaseline, setHistoryBaseline] = React.useState({ siteId, seen: false,
    syncedAt, latestCrawlId, deploymentCrawlIds, auditRevision: 0, reportRevision: 0 });
  if (historyBaseline.siteId !== siteId || (crawls && (!historyBaseline.seen ||
    historyBaseline.syncedAt !== syncedAt || historyBaseline.latestCrawlId !== latestCrawlId ||
    historyBaseline.deploymentCrawlIds !== deploymentCrawlIds))) {
    const laterHistory = historyBaseline.siteId === siteId && historyBaseline.seen;
    const crawlOrSyncChanged = laterHistory &&
      (historyBaseline.syncedAt !== syncedAt || historyBaseline.latestCrawlId !== latestCrawlId);
    const deploymentsChanged = laterHistory && historyBaseline.deploymentCrawlIds !== deploymentCrawlIds;
    setHistoryBaseline({ siteId, seen: crawls !== null, syncedAt, latestCrawlId, deploymentCrawlIds,
      auditRevision: historyBaseline.auditRevision + Number(crawlOrSyncChanged),
      reportRevision: historyBaseline.reportRevision + Number(crawlOrSyncChanged || deploymentsChanged) });
  }
  const needsChecks = tab === 'growth';
  const [checks] = useSeoRead(
    needsChecks ? signal => exec<{ keywordMetric: boolean }>(SEO_ACTION_IDS.checksAvailability, {}, signal) : null,
    [exec, needsChecks],
  );
  // Establish the opening history baseline before reading its projections. Later pushes
  // invalidate only the projections whose inputs changed.
  const historyReady = readsFromHome ? homeCrawls.kind !== 'loading' : !machinePending &&
    (historyResource.value !== undefined || historyResource.error !== undefined);
  const canReadPlaced = active && placement.read.kind !== 'loading';
  const readReport = canReadPlaced && historyReady;
  // A Machine can come back with the same crawl and Search data. Reread its
  // placed Actions even when the history snapshot has nothing new to publish.
  const historyReadmission = cloud ? 0 : machineReadmission;
  const bingReferrals = useSeoBingReferrals(site, now, {
    active: active && !showSources && tab === 'growth' && growthTab === 'referrals',
    searchRevision: cloud ? homeRevision : syncedAt,
    placementRevision: historyPlacement?.revision,
    readmission: historyReadmission,
  });
  const [reportRead, retryReport] = useSeoRead(
    site && readReport
      ? (signal) =>
          exec<SeoReport>(
            SEO_ACTION_IDS.gscReport,
            { siteId },
            signal,
          )
      : null,
    [exec, historyBaseline.reportRevision, historyReadmission],
    false,
    { retainKey: reportIdentity },
  );
  const hasSearchData = reportRead.kind === 'ready' && !!reportRead.value.latestFinalDate;
  const [countryChoices] = useSeoRead(
    readReport && site?.gscProperty && connectedAccount && hasSearchData
      ? signal => exec<SeoCountryChoices>(SEO_ACTION_IDS.gscReport, { siteId, connectedAccount, countriesOnly: true }, signal)
      : null,
    [exec, historyBaseline.syncedAt, historyPlacement?.revision, historyReadmission],
    true,
    { active: !showSources && tab === 'overview', identityKey: connectedReportIdentity },
  );
  const [filteredReport, retryFilteredReport] = useSeoRead(
    site && readReport && connectedAccount && (device !== 'all' || country)
      ? signal => exec<SeoReport>(SEO_ACTION_IDS.gscReport, { siteId, connectedAccount,
        ...(device !== 'all' ? { device } : {}), ...(country ? { country } : {}),
      }, signal)
      : null,
    [exec, historyBaseline.reportRevision],
    true,
    { identityKey: JSON.stringify([connectedReportIdentity, country, device]) },
  );
  const invalidateKeywordAudit = React.useCallback(() => {
    setHistoryBaseline(current => ({ ...current, auditRevision: current.auditRevision + 1 }));
  }, []);
  useSeoAccountDataChanges(site?.keywordAttachments?.length ? keywordListChanges : null, invalidateKeywordAudit);
  const auditIdentity = JSON.stringify([connectedReportIdentity, site?.keywordAttachments]);
  // The Site can reuse the crawl across mounts. Search and keyword evidence needs this view's inputs.
  const auditInputs = React.useMemo(() => ({ identity: auditIdentity, revision: historyBaseline.auditRevision }),
    [auditIdentity, historyBaseline.auditRevision]);
  const [auditRead, retryAudit] = useSeoRead(
    site && canReadPlaced && (cloud || !machinePending)
      ? async signal => ({ inputs: auditInputs, audit: await exec<SeoAuditRead>(SEO_ACTION_IDS.audit, { siteId }, signal) })
      : null,
    [exec, auditInputs, historyReadmission],
    false,
    { retainKey: site && JSON.stringify([SEO_ACTION_IDS.audit, site.serverId, siteId]) },
  );

  const diffPaging = useSeoPagedRead<SeoDiff, string>(
    site && tab === 'audit' && auditMode === 'diff' && activeDiffCrawlId
      ? (after, signal) => exec(SEO_ACTION_IDS.crawlDiff, { siteId, crawlId: activeDiffCrawlId, ...(after ? { after } : {}) }, signal) : null,
    mergeCrawlDiff, [exec, site?.id, activeDiffCrawlId],
  );
  const { result: diffRead, retry: retryDiff } = diffPaging;

  const settledAudit = auditRead.kind === 'ready' ? auditRead.value : null;
  const refreshingAuditInputs = settledAudit !== null && settledAudit.inputs !== auditInputs;
  const baselineAudit = React.useMemo((): SeoAuditRead | null => {
    const value = settledAudit?.audit ?? null;
    if (!value?.crawl || !refreshingAuditInputs) return value;
    return {
      ...value,
      findings: value.findings.filter(finding => !isKeywordAuditFinding(finding.code)),
      sourceErrors: value.sourceErrors.filter(({ source }) => source !== gscServiceRef.localId),
    };
  }, [settledAudit, refreshingAuditInputs]);
  const audit = React.useMemo(() => baselineAudit?.crawl && extensions?.crawl?.crawlId === baselineAudit.crawl.crawlId
    ? {
      ...baselineAudit,
      extensions: extensions.extensions,
      sourceErrors: [...baselineAudit.sourceErrors, ...extensions.sourceErrors.filter(({ source }) => source !== gscServiceRef.localId)],
    }
    : baselineAudit, [baselineAudit, extensions]);
  const finishedCrawl = audit?.crawl ?? latest;
  const confirmedNoFinishedCrawl = baselineAudit !== null && finishedCrawl === null;
  const issues = React.useMemo(() => audit ? auditIssues(audit, words) : [], [audit, words]);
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
  const saveAccount = useExecutePluginAction(action(SEO_ACTION_IDS.siteSave));
  const syncBing = useExecutePluginAction(action(SEO_ACTION_IDS.searchSync));
  const lastBingSite = React.useRef<Site | null>(null);
  const [pickerFailure, setPickerFailure] = React.useState<SeoFailure | null>(null);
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
      void hostApi.openNewSession(seoAgentSessionRequest(intent, site));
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

  /** One read of a connected search source, after connecting it and whenever the person asks again. */
  async function readSource(source: 'gsc' | 'bing', selectedSite: Site) {
    const property = source === 'gsc' ? selectedSite.gscProperty : selectedSite.bingProperty;
    const accountId = source === 'gsc' ? selectedSite.gscConnectedAccountId : selectedSite.bingConnectedAccountId;
    if (!property || !accountId || (source === 'gsc' && !syncsGscByHand)) return;
    if (source === 'bing') lastBingSite.current = selectedSite;
    const outcome = source === 'gsc'
      ? await sync.execute({ siteId, connectedAccount: { service: gscServiceRef, accountId } })
      : await syncBing.execute({ siteId, source, bingAccount: { service: bingServiceRef, accountId } });
    if (outcome.status !== 'success') return;
    if (outcome.result && typeof outcome.result === 'object' && 'skipped' in outcome.result &&
      outcome.result.skipped === 'cloud_placement') return;
    if (historyResource.subscription !== 'live') await refreshHistory();
  }

  if (removed) return <SeoGrowthLanding removedSiteId={siteId} />;
  // Adding or editing a site is a flow sheet over the page it started from.
  const connectGscAccount = typeof siteForm === 'object' ? siteForm?.connectGscAccount : undefined;
  const siteFormSheet = siteForm ? <SeoSiteForm site={siteForm === 'add' ? undefined : site ?? undefined}
    connectGscAccount={connectGscAccount}
    keepsHistoryAtHome={siteForm !== 'add' && cloud}
    onCancel={() => setSiteForm(null)} onSave={(updated) => {
      if (updated.id === siteId) {
        setDevice('all');
        setCountry('');
        if (connectGscAccount) void readSource('gsc', updated);
      } else {
        void hostApi.openSurface({ pluginId: SEO_PLUGIN_ID, localId: 'growth' }, { siteId: updated.id });
      }
      setSiteForm(null);
    }} /> : null;

  if (!site) return inventory.error || (missing && confirmedGone === siteId)
    ? <SeoReadFailure title={text('plugins.seo.ui.thisSiteCouldNotBe', 'This site could not be read')} error={inventory.error ?? SITE_GONE} />
    : <LoadingState title={text('plugins.seo.ui.readingTheSite', 'Reading the site')} />;
  const machineName = machineRead.kind === 'ready' && machineRead.value.status === 'ready'
    ? machineRead.value.displayName : text('plugins.seo.ui.itsHomeMachine', 'its home Machine');
  const offline = (!cloud && machineOffline) ||
    [reportRead, auditRead].some(
      (read) => read.kind === 'failed' && read.code === OFFLINE_CODE,
    ) ||
    (!crawlsFromHome && historyResource.error !== undefined &&
      errorCode(historyResource.error) === OFFLINE_CODE);
  const header = siteHeader(site, {
    machineName,
    machineOnline: !offline,
    historyPlacement: cloud ? 'cloud' : placement.read.kind === 'loading' ? null : 'machine',
    latestFinalDate: report?.latestFinalDate ?? null,
  }, words);
  const searchFiltersEnabled = connectedAccount !== null && !!site.gscProperty;
  const hasSelection = searchFiltersEnabled && (device !== 'all' || !!country);
  const selectedReport = filteredReport.kind === 'ready' ? filteredReport.value : null;
  const chartReport = (hasSelection ? selectedReport : null) ?? report;
  const observations = chartReport?.daily ?? [];
  const retainedDays = country ? report?.daily ?? observations : observations;
  const comparedWith = (!country || observations.length) ? comparisonWindow(retainedDays, period, words) : null;
  const history: SeoOverviewHistory = chartReport
    ? {
        kind: 'ready',
        ...projectSearchCardHistory(chartReport, observations, period,
          { now, labels: deployLabels }, words, retainedDays),
        // The numbers of every device and country never stand under a selected one.
        ...(hasSelection && filteredReport.kind !== 'ready' ? { searchRead: filteredReport.kind === 'failed'
          ? { kind: 'failed' as const, title: text('plugins.seo.ui.searchFilterCouldNotBe', 'Search filter could not be applied'),
              failure: filteredReport.failure, onRetry: retryFilteredReport }
          : { kind: 'loading' as const } } : {}),
        health: audit ? siteHealth(audit, issues) : null,
        ...(auditRead.kind === 'failed' ? { healthRead: { kind: 'failed' as const, failure: auditRead.failure, onRetry: retryAudit } }
          : auditRead.kind === 'loading' ? { healthRead: { kind: 'loading' as const } } : {}),
        crawlsAfterDeploy,
        ...(offline ? { offlineCrawlMachine: machineName } : {}),
        healthLine: finishedCrawl ? text('plugins.seo.ui.fromTheCrawlOf', 'From the crawl of {time}. {pages}.', {
          time: inSentence(formatMoment(finishedCrawl.startedAt, now, words), words.locale), pages: pagesText(finishedCrawl.pagesTotal, words) })
          : confirmedNoFinishedCrawl && !offline
            ? text('plugins.seo.ui.healthShowsAfterTheFirst', 'No finished crawl yet. Health shows after the first crawl.') : '',
        crawls: crawlRows(crawls?.items ?? [], { now, labels: deployLabels }, words),
      }
    : offline
      ? { kind: 'offline', machine: machineName, lastSeen: null }
    : reportRead.kind === 'failed'
      ? {
          kind: 'failed',
          title: text('plugins.seo.ui.searchHistoryCouldNotBe', 'Search history could not be read'),
          failure: reportRead.failure,
          onRetry: retryReport,
        }
      : auditRead.kind === 'failed'
        ? {
            kind: 'failed',
            title: text('plugins.seo.ui.theLatestCrawlCouldNot', 'The latest crawl could not be read'),
            failure: auditRead.failure,
            onRetry: retryAudit,
          }
        : { kind: 'loading' };
  const critical = issues.filter((issue) => issue.severity === 'Critical');
  const counts = issueCounts(issues);
  const diff = diffRead.kind === 'ready' && diffRead.value.crawlId === activeDiffCrawlId ? diffRead.value : null;
  const diffCrawl = diff ? crawls?.items.find((item) => item.crawlId === diff.crawlId) : undefined;
  const auditViewCrawl = auditMode === 'diff' ? diffCrawl : finishedCrawl;
  const refused = ({ execution }: { execution: PluginActionExecution }) =>
    execution.status === 'error' || execution.status === 'outcomeUnknown' ? execution : undefined;
  const bingFailure = refused(syncBing);
  const syncFailure = refused(sync) ?? bingFailure;
  const attemptedBingSite = lastBingSite.current;
  const retryBing = bingFailure?.code === 'bing_unavailable' && bingFailure.retryable && attemptedBingSite?.id === siteId
    ? () => { void readSource('bing', attemptedBingSite); }
    : undefined;
  const sourceError = pickerFailure ?? refused(saveAccount) ?? syncFailure;
  const actionError = refused(crawl) ?? refused(remove) ?? refused(enrichAudit) ?? sourceError;
  async function onSiteAction(id: string) {
    if (id === 'edit' || id === 'add') setSiteForm(id);
    if (id === 'sources') setShowSources(true);
    if (id === 'move') setShowMove(true);
    if (id === 'remove' && (await remove.execute({ siteId, ...(site ? { siteName: site.displayName } : {}) })).status === 'success') setRemoved(true);
    if ((id === 'gsc' || id === 'bing') && site) await readSource(id, site);
  }
  async function readKeyword(value: string) {
    setKeywordMissing(false);
    const outcome = await keyword.execute({ keyword: value });
    if (outcome.status !== 'success') return;
    const { metric } = outcome.result as { metric: SeoKeywordMetric | null };
    if (metric) setKeywordMetrics(current => ({ ...current, [value]: metric }));
    else setKeywordMissing(true);
  }

  // The person signs in or pastes a key in Happier's own account picker, never in an Agent draft.
  const connectSource = async (source: 'gsc' | 'bing') => {
    setPickerFailure(null);
    try {
      const selection = await hostApi.openConnectedAccounts({ service: source === 'gsc' ? gscServiceRef : bingServiceRef });
      if (selection?.kind !== 'connected' && selection?.kind !== 'selected') return;
      const { accountId } = selection.account;
      // Bing's property is the site itself. Google has several kinds, so the person confirms theirs in the site form.
      if (source === 'gsc' && !site.gscProperty) return setSiteForm({ connectGscAccount: accountId });
      const saved = await saveAccount.execute({ ...siteSettings(site), ...(source === 'gsc' ? { gscConnectedAccountId: accountId }
        : { bingProperty: new URL('/', site.baseUrl).href, bingConnectedAccountId: accountId }) });
      if (saved.status !== 'success') return;
      const { site: updated } = saved.result as { site: Site };
      await readSource(source, updated);
    } catch (error) {
      setPickerFailure(seoFailure(error, text));
    }
  };
  if (showSources) {
    const deploys = report?.deploys ?? [];
    const receipts = receiptsRead.kind === 'ready' ? indexNowReceipts(receiptsRead.value.items, deploys, words) : null;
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
      } else setIndexNowNote(indexNowNotes(text)[status] ?? text('plugins.seo.ui.nothingWasSentToIndexnow', 'Nothing was sent to IndexNow.'));
    };
    const indexNowError = indexNow.execution.status === 'error' || indexNow.execution.status === 'outcomeUnknown'
      ? indexNow.execution : null;
    return (
      <Stack gap="medium">
        <Button title={text('plugins.seo.ui.backToTheSite', 'Back to the site')} variant="plain" size="small" onPress={() => setShowSources(false)} />
        {receiptsRead.kind === 'failed' && site.indexNowKey ? <Action.Failure layout="centered" execution={receiptsRead.failure} title={text('plugins.seo.ui.indexnowReceiptsCouldNotBe', 'IndexNow receipts could not be read')} onRetry={retryReceipts} /> : null}
        {checkLatestDeploy && latestReceipts.kind === 'failed' ? <Action.Failure layout="centered" execution={latestReceipts.failure} title={text('plugins.seo.ui.theLatestDeploysIndexnowReceipt', 'The latest deploy’s IndexNow receipt could not be read')} onRetry={retryLatestReceipts} /> : null}
        {sourceError ? <ContentInset><Action.Failure execution={sourceError} onRetry={sourceError === bingFailure ? retryBing : undefined} /></ContentInset> : null}
        {indexNowError ? <Action.Failure layout="centered" execution={indexNowError} /> : null}
        {indexNowNote ? <ErrorState kind="unavailable" layout="line" title={indexNowNote} /> : null}
        <SeoSearchSources
          sources={{
            gsc: site.gscProperty && connectedAccount
              ? { property: site.gscProperty, through: report?.latestFinalDate ? formatDay(report.latestFinalDate, words.locale) : null }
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
                  ? text('plugins.seo.ui.submitChangedPagesFrom', 'Submit changed pages from {version}', { version: latestDeploy.commitSha.slice(0, 7) })
                  : text('plugins.seo.ui.submitChangedPagesFromThe', 'Submit changed pages from the latest deploy'),
                busy: indexNowTarget === 'submit',
                onPress: () => void sendIndexNow({ deploymentId: latestDeploy.deploymentId }, 'submit'),
              }
            : null}
          onConnect={source => void connectSource(source)}
          onEditGscDaily={cloud ? () => setSiteForm('edit') : undefined}
          onEditIndexNow={() => setSiteForm('edit')}
          onRetry={(deploymentId, host, receiptRevision) =>
            void sendIndexNow({ deploymentId, host, retry: true,
              ...(receiptRevision === undefined ? {} : { receiptRevision }) }, `${deploymentId}:${host}`)}
        />
        <MoreSeoRows title={text('plugins.seo.ui.loadMoreReceipts', 'Load more receipts')} paging={receiptPaging} />
        {siteFormSheet}
      </Stack>
    );
  }
  const speedPages = [...new Set([site.baseUrl, ...(report?.pages ?? []).slice(0, 9).map((row) => row.key)])];
  const speedMarkers = (report?.deploys ?? []).map((deploy) => ({
    id: deploy.crawlId,
    at: deploy.deploymentObservedAt ?? deploy.startedAt,
    version: deployVersion(deploy.deploymentId, deploy.commitSha) ?? text('plugins.seo.ui.deploy', 'Deploy'),
  }));
  const inspection = inspectUrl ? (
    <SeoUrlInspection
      url={inspectUrl}
      inspection={inspectionRead.kind === 'ready' ? inspectionView(inspectionRead.value.inspectionResult, words) : null}
      unavailable={!connectedAccount
        ? { line: sourceSetup(text).gsc.line, action: { title: sourceSetup(text).gsc.action, onPress: () => void connectSource('gsc') } }
        : inspectionRead.kind === 'failed'
          ? { failure: inspectionRead.failure, onRetry: retryInspection }
          : null}
      onClose={() => setInspectUrl(null)}
      onFixCanonical={() => openAgent({
        skill: 'seo-regressions',
        title: text('plugins.seo.ui.fixCanonicalFor', 'Fix canonical for {page}', { page: pagePath(inspectUrl, site.baseUrl) }),
        prompt: `Use the seo-regressions skill to fix the canonical of ${inspectUrl} on ${header.name}: Google selected a different canonical than the page declares.`,
      })}
    />
  ) : null;

  return (
    <Stack gap="medium">
    <SeoSitePage
      header={header}
      dailySyncFailed={dailySyncFailed}
      notice={actionError ? <Action.Failure execution={actionError}
        {...(actionError === syncFailure && ACCOUNT_REFUSALS.has(actionError.code) ? {
          retryLabel: text('plugins.seo.ui.changeAccount', 'Change account'),
          onRetry: () => connectSource(refused(sync) ? 'gsc' : 'bing'),
        } : { onRetry: actionError === bingFailure ? retryBing : undefined })} /> : null}
      tab={tab}
      onTabChange={setTab}
      menu={[
        { id: 'edit', label: text('plugins.seo.ui.editSite', 'Edit site') },
        { id: 'add', label: text('plugins.seo.ui.addASite', 'Add a site') },
        { id: 'sources', label: text('plugins.seo.ui.searchSources', 'Search sources') },
        { id: 'move', label: text('plugins.seo.ui.moveSite', 'Move site') },
        ...(syncsGscByHand && connectedAccount && site.gscProperty ? [{ id: 'gsc', label: text('plugins.seo.ui.syncSearchConsoleNow', 'Sync Search Console now'), disabled: offline || sync.execution.status === 'pending' }] : []),
        ...(site.bingConnectedAccountId && site.bingProperty ? [{ id: 'bing', label: text('plugins.seo.ui.syncBingWebmasterNow', 'Sync Bing Webmaster now'), disabled: offline || syncBing.execution.status === 'pending' }] : []),
        { id: 'remove', label: text('plugins.seo.ui.removeSite', 'Remove site'), destructive: true, disabled: remove.execution.status === 'pending' },
      ]}
      onMenuSelect={onSiteAction}
      crawling={crawl.execution.status === 'pending'}
      onCrawlNow={crawlNow}
      speed={tab === 'speed' ? (
        <SeoSiteSpeed site={site} now={now} period={period} pages={speedPages} markers={speedMarkers} onAgent={openAgent}
          homeRevision={readsFromHome ? homeRevision : 0} onDemand={setSpeedDemand} demand={speedDemand}
          machineRead={readsFromHome ? undefined : machineHistory?.speed}
          machineLive={!readsFromHome && historyResource.subscription === 'live'} />
      ) : null}
      keywords={tab === 'keywords' ? (
        <SeoSiteKeywordsSurface
          site={site}
          searchSyncedAt={syncedAt}
          onInspect={setInspectUrl}
          onAgent={openAgent}
        />
      ) : null}
      learning={tab === 'learning' ? <SeoSiteLearning site={site} machineName={machineName} connectedAccount={connectedAccount} placement={placement} /> : null}
      overview={
        <SeoOverview
          period={period}
          onPeriodChange={setPeriod}
          device={searchFiltersEnabled ? device : 'all'}
          onDeviceChange={setDevice}
          searchFiltersEnabled={searchFiltersEnabled}
          onConnectSearch={connectedAccount !== null && site.gscProperty ? undefined : () => void connectSource('gsc')}
          {...(comparedWith ? { comparedWith } : {})}
          {...(country || (hasSearchData && countryChoices.kind === 'ready') ? { countryFilter: {
            value: searchFiltersEnabled ? country : '', choices: countryChoices.kind === 'ready' ? countryChoices.value.countries ?? [] : [], onChange: setCountry,
          } } : {})}
          history={history}
          running={
            crawl.execution.status === 'pending'
              ? { label: text('plugins.seo.ui.crawling', 'Crawling'), done: null, total: null }
              : null
          }
          onOpenDeployDiff={(crawlId) => {
            setDiffCrawlId(crawlId);
            setAuditMode('diff');
            setTab('audit');
          }}
          {...(hasBingImpact && !(history.kind === 'ready' && history.markers.length) ? {
            unplottedSearchDeploys: (crawls?.items ?? []).flatMap(crawl => {
              if (crawl.trigger !== 'deploy' || !crawl.deploymentId || crawl.state !== 'succeeded') return [];
              return [{ id: crawl.crawlId,
                title: deployVersion(crawl.deploymentId, crawl.commitSha) ?? text('plugins.seo.ui.deploy', 'Deploy') }];
            }),
          } : {})}
          {...(hasGoogleImpact || hasBingImpact ? {
            renderDeploySearchImpact: (crawlId: string) => (
              <DeploySearchImpact
                key={JSON.stringify([crawlId, device, searchAccountId])}
                crawlId={crawlId}
                read={readDeployImpact}
                syncedAt={cloud ? homeRevision : syncedAt}
                hasGoogle={hasGoogleImpact}
                hasBing={hasBingImpact}
                {...(site.bingConnectedAccountId && !offline ? { bingSync: {
                  busy: syncBing.execution.status === 'pending', run: () => void readSource('bing', site),
                } } : {})}
              />
            ),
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
          onFixCritical={() => openAgent(fixCriticalIntent({ name: header.name }, critical, words))}
          onRecrawl={crawlNow}
        />
      }
      audit={
        <Stack gap="medium">
        {auditMode === 'audit' && audit?.crawl && baselineAudit?.auditExtensionsAvailable
          ? <Button title={text('plugins.seo.ui.runAdditionalAuditChecks', 'Run additional audit checks')} variant="secondary"
          busy={enrichAudit.execution.status === 'pending'} onPress={async () => {
            const result = await enrichAudit.execute({ siteId, includeExtensions: true });
            if (result.status === 'success') setExtensions(result.result as SeoAuditRead);
          }} /> : null}
        {auditMode === 'audit' && audit?.sourceErrors?.map(({ source, code }, index) => (
          <ErrorState key={`${source}:${index}`} title={text('plugins.seo.ui.auditChecksUnavailableFrom', 'Audit checks unavailable from {source}', { source })} details={code} />
        ))}
        {auditMode === 'diff' && diffRead.kind === 'failed' ? <Action.Failure layout="centered" execution={diffRead.failure} title={text('plugins.seo.ui.crawlComparisonCouldNotBe', 'Crawl comparison could not be read')} onRetry={retryDiff} /> : null}
        <SeoAudit
          mode={auditMode}
          onModeChange={setAuditMode}
          projectName={null}
          crawledLine={
            auditViewCrawl
              ? `${text('plugins.seo.ui.crawled', 'Crawled {time}', { time: inSentence(formatMoment(auditViewCrawl.startedAt, now, words), words.locale) })} · ${pagesText(auditViewCrawl.pagesTotal, words)}`
              : auditMode === 'audit' && confirmedNoFinishedCrawl
                ? text('plugins.seo.ui.notCrawledYet', 'Not crawled yet') : null
          }
          issues={issues}
          noIssues={auditRead.kind === 'loading' || refreshingAuditInputs
            ? <LoadingState title={text('plugins.seo.ui.readingTheLatestCrawl', 'Reading the latest crawl')} rows={3} />
            : audit?.crawl ? <Text tone="secondary" value={text('plugins.seo.ui.noIssuesEveryPageReads', 'No issues. Every page reads well.')} />
            : auditRead.kind === 'failed' ? <Action.Failure layout="centered" execution={auditRead.failure}
                title={text('plugins.seo.ui.theLatestCrawlCouldNot', 'The latest crawl could not be read')} onRetry={retryAudit} />
            : confirmedNoFinishedCrawl ? <Text tone="secondary" value={text('plugins.seo.ui.noFinishedCrawlYet2', 'No finished crawl yet.')} /> : null}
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
              tags: cardPages?.length ? shareTags(cardPages, words) : null,
              bots: issue.code === 'ai_search_bot_blocked' && audit?.crawl ? (audit.robots?.bots ?? null) : null,
              pages: issue.pages.map((url) => {
                const page = cardPages?.find((entry) => entry.url === url);
                return { url, path: pagePath(url, site!.baseUrl), reason: (page && missingTags(page, words)) ?? issue.reason ?? issue.title, impressions: null };
              }),
            };
          }}
          onFix={(issue, pages) =>
            openAgent(fixIssueIntent({ name: header.name }, issue, pages, words))
          }
          onPageAction={(kind, url) => {
            if (kind === 'fix') {
              const issue = issues.find((entry) => entry.id === openIssueId);
              if (issue) openAgent(fixIssueIntent({ name: header.name }, issue, [url], words));
            } else void hostApi.openExternalLink(url);
          }}
          diff={{
            deploy: diff
              ? ((diffCrawl && deployVersion(diffCrawl.deploymentId, diffCrawl.commitSha)) ?? text('plugins.seo.ui.thisCrawl', 'This crawl'))
              : text('plugins.seo.ui.latestCrawl', 'Latest crawl'),
            comparedWith: diff?.previousCrawlId ? text('plugins.seo.ui.theCrawlBefore', 'the crawl before') : null,
            banners: diff ? diffBanners(diff.banners, words, diffCrawl?.pagesTotal) : [],
            rows: diff ? changeRows(diff, site!.baseUrl, words) : [],
            summary:
              diff &&
              !diff.banners.includes('detail_pruned') &&
              !diff.banners.includes('first_crawl')
                ? diffPaging.hasMore
                  ? diff.counts.warning === 1
                    ? text('plugins.seo.ui.criticalWarningInfoSoFar', '{critical} critical, 1 warning, {info} info in the pages loaded so far. There are more to load.', { critical: diff.counts.critical, info: diff.counts.info })
                    : text('plugins.seo.ui.criticalWarningsInfoSoFar', '{critical} critical, {warning} warnings, {info} info in the pages loaded so far. There are more to load.', { critical: diff.counts.critical, warning: diff.counts.warning, info: diff.counts.info })
                  : diff.counts.warning === 1
                    ? text('plugins.seo.ui.criticalWarningInfo', '{critical} critical, 1 warning, {info} info.', { critical: diff.counts.critical, info: diff.counts.info })
                    : text('plugins.seo.ui.criticalWarningsInfo', '{critical} critical, {warning} warnings, {info} info.', { critical: diff.counts.critical, warning: diff.counts.warning, info: diff.counts.info })
                : null,
            provenance: diff
              ? text('plugins.seo.ui.crawl2', 'Crawl {id}', { id: diff.crawlId })
              : counts.warning === 1 ? text('plugins.seo.ui.criticalWarning', '{critical} critical, 1 warning', { critical: counts.critical })
              : text('plugins.seo.ui.criticalWarnings', '{critical} critical, {warning} warnings', { critical: counts.critical, warning: counts.warning }),
            onInvestigate: diff ? () => openAgent(fixCriticalIntent({ name: header.name }, { crawlId: diff.crawlId }, words)) : undefined,
            onRecrawl: crawlNow,
          }}
        />
        {auditMode === 'diff' ? <MoreSeoRows title={text('plugins.seo.ui.loadMoreChanges', 'Load more changes')} paging={diffPaging} /> : null}
        {auditMode === 'audit' && openCard ? <MoreSeoRows title={text('plugins.seo.ui.loadMoreSocialPreviews', 'Load more social previews')} paging={cardPaging} /> : null}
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
            view={report ? growthView(report, { filters, baseUrl: site.baseUrl, keywordMetrics }, words) : null}
            reportFeedback={reportRead.kind === 'failed' ? <Action.Failure layout="centered" execution={reportRead.failure} title={text('plugins.seo.ui.searchHistoryCouldNotBe', 'Search history could not be read')} onRetry={retryReport} /> : report ? null
              : <LoadingState title={text('plugins.seo.ui.readingSearchConsole', 'Reading Search Console')} rows={6} />}
            {...(checks.kind === 'ready' && checks.value.keywordMetric ? { onReadKeyword: readKeyword } : {})}
            keywordBusy={keyword.execution.status === 'pending'}
            keywordFeedback={keyword.execution.status === 'error' || keyword.execution.status === 'outcomeUnknown'
              ? <Action.Failure layout="centered" execution={keyword.execution} />
              : keywordMissing ? <ErrorState title={text('plugins.seo.ui.noKeywordMetricsReturned', 'No keyword metrics returned')} /> : null}
            queries={report && growthTab === 'queries' ? report.queries.map(row => queryRow(row, keywordMetrics?.[row.key], words)) : []}
            searchPages={report && growthTab === 'pages' ? report.pages.map(row => searchPageRow(row, site.baseUrl, words)) : []}
            crawledPages={growthTab === 'crawled' && crawlPagesRead.kind === 'ready'
              ? crawlPagesRead.value.items.map(page => crawledPageRow(page, site.baseUrl)) : null}
            crawlPagesFeedback={latestCrawlId && growthTab === 'crawled' && crawlPagesRead.kind === 'loading'
              ? <LoadingState title={text('plugins.seo.ui.readingCrawledPages', 'Reading crawled pages')} rows={4} />
              : crawlPagesRead.kind === 'failed' ? <Action.Failure layout="centered" execution={crawlPagesRead.failure} onRetry={retryCrawlPages} /> : growthTab === 'crawled'
                ? <MoreSeoRows title={text('plugins.seo.ui.loadMoreCrawledPages', 'Load more crawled pages')} paging={crawlPaging} /> : null}
            onOptimize={(row) =>
              openAgent({
                skill: 'seo-growth',
                title: text('plugins.seo.ui.optimizeFor', 'Optimize for "{query}"', { query: row.query }),
                prompt: `Use the seo-growth skill to move "${row.query}" (position ${row.position}) onto page one for ${header.name}.`,
              })
            }
            onOpenPage={(url) => void hostApi.openExternalLink(url)}
            referrals={growthTab === 'referrals' ? (
              <SeoSiteReferrals site={site} now={now} report={report} bingRead={bingReferrals} onAgent={openAgent}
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
                  title: text('plugins.seo.ui.productContext', 'Product context'),
                  prompt: `Use the product-marketing skill to draft or update ${PRODUCT_CONTEXT_PATH} for ${header.name}.`,
                }),
            }}
          />
      }
    />
    {inspection}
    {showMove ? (
      <SeoSiteMoveSurface site={site} machineName={machineName} placement={placement} onClose={() => setShowMove(false)} />
    ) : null}
    {siteFormSheet}
    </Stack>
  );
}

/** Landing view when Growth opens from the rail with no siteId: picks the first site or shows the first-run scene. */
function SeoGrowthLanding({ removedSiteId, addSite = false }: Readonly<{ removedSiteId?: string; addSite?: boolean }> = {}) {
  const text = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const [adding, setAdding] = React.useState(addSite);
  const [selectedId, setSelectedId] = React.useState<string>();
  const { value: sites, refresh } = useSeoSites();
  if (!sites.value && !sites.error) {
    return <LoadingState title={text('plugins.seo.ui.readingSites', 'Reading sites')} rows={4} />;
  }
  if (!sites.value) {
    return (
      <SeoReadFailure error={sites.error} title={text('plugins.seo.ui.sitesCouldNotBeRead', 'Sites could not be read')}
        onRetry={() => void refresh()} />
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
            sessionName: text('plugins.seo.ui.connectDeploymentsToGrowth', 'Connect Deployments to Growth'),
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

/**
 * The site page as a mounted surface: uses launchInput.siteId when supplied, or loads the landing view from the rail.
 * `view: 'addSite'` opens the landing view of an Account without a Site with its form (Social asks for it).
 */
export const renderSurface: RenderSurface = defineUiSurface((context) => {
  if (context.surface.target.kind === 'deploymentEnvironment') return <SeoEnvironmentSearch />;
  const input = context.launchInput as { siteId?: unknown; view?: unknown; listId?: unknown } | undefined;
  if (input?.view === 'keywords') {
    const listId = typeof input.listId === 'string' && input.listId.length > 0 ? input.listId : null;
    return <ScrollArea><SeoKeywordLibrarySurface key={listId ?? 'all'} listId={listId} /></ScrollArea>;
  }
  return <ScrollArea>{typeof input?.siteId === 'string' && input.siteId.length > 0 ? (
    <SeoSiteSurface key={input.siteId} siteId={input.siteId} />
  ) : input?.view === 'addSite' ? (
    <SeoGrowthLanding key="add-site" addSite />
  ) : (
    <SeoGrowthLanding />
  )}</ScrollArea>;
});

export default renderSurface;
