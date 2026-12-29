import { useMemo } from 'react';
import { Button, Row, usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';
import { growthPlacementHasCloudHistory } from '@happier-dev/plugin-sdk/protocol';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { Site } from '../sites.js';
import { auditIssues, fixCriticalIntent, projectSearchCardHistory, type SeoAgentIntent, type SeoAuditRead, type SeoReport } from './model.js';
import { SearchSummary } from './Overview.js';
import { latestSuccessfulSeoCrawl, parseSeoHistory, useSeoHistory, useSeoHomeCrawls, useSeoHomeRevision } from './historyReads.js';
import { useSeoSitePlacement } from './SiteMove.js';
import { useSeoSites } from './siteReads.js';
import { useSeoRead } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

export function seoAgentSessionRequest(intent: SeoAgentIntent, site?: Site) {
  return {
    sessionName: intent.title,
    prompt: site ? `${intent.prompt}

SEO siteId: ${site.id}` : intent.prompt,
    ...(intent.skill ? { skills: [intent.skill] } : {}),
    ...(site ? { placement: { kind: 'exactTarget' as const, serverId: site.serverId,
      machineId: site.workspaceTarget?.machineId ?? site.homeMachineId,
      ...(site.workspaceTarget ? { directory: site.workspaceTarget.directory } : {}) } } : {}),
  };
}

export function SeoEnvironmentSearch() {
  const { target } = useSurfaceContext();
  const { value: inventory } = useSeoSites();
  if (target.kind !== 'deploymentEnvironment' || inventory.error) return null;
  const site = inventory.value?.find(candidate =>
    candidate.serverId === target.serverId && candidate.environmentId === target.environmentId);
  return site ? <LinkedSearchCard key={site.id} site={site} /> : null;
}

function LinkedSearchCard({ site }: Readonly<{ site: Site }>) {
  const host = usePluginHostApi();
  const words = useSeoWords();
  const { text } = words;
  const homeRevision = useSeoHomeRevision(site.id);
  const { read: placement } = useSeoSitePlacement(site.id, homeRevision);
  const placed = placement.kind !== 'loading';
  const cloud = placement.kind === 'ready' && growthPlacementHasCloudHistory(placement.value.placement);
  const { resource: history, machineUnavailable } = useSeoHistory(site.id, !placed || cloud, undefined);
  const readFromHome = cloud || machineUnavailable;
  const machineCrawls = useMemo(() => parseSeoHistory(history.value), [history.value]);
  const homeCrawls = useSeoHomeCrawls(placed && readFromHome ? site.id : undefined, homeRevision);
  const latestCrawlId = latestSuccessfulSeoCrawl(readFromHome
    ? homeCrawls.kind === 'ready' ? homeCrawls.value : null
    : machineCrawls)?.crawlId;
  const searchRevision = readFromHome ? homeRevision : machineCrawls?.searchSyncedAt ?? null;
  const canRead = placed && (readFromHome || history.value !== undefined);
  const [report, retryReport] = useSeoRead(canRead ? signal => host.executeAction(
    { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.gscReport }, { siteId: site.id }, { signal },
  ) as Promise<SeoReport> : null, [host, site.id, readFromHome, searchRevision]);
  const canReadAudit = canRead && (!readFromHome || homeCrawls.kind !== 'loading');
  const [audit] = useSeoRead(canReadAudit ? signal => host.executeAction(
    { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.audit },
    { siteId: site.id, ...(latestCrawlId === undefined ? {} : { crawlId: latestCrawlId }) }, { signal },
  ) as Promise<SeoAuditRead> : null, [host, site.id, readFromHome, latestCrawlId], true);

  const critical = canReadAudit && audit.kind === 'ready'
    ? auditIssues(audit.value, words).filter(issue => issue.severity === 'Critical') : [];

  function fixWithAgent() {
    const intent = fixCriticalIntent({ name: site.displayName }, critical, words);
    void host.openNewSession(seoAgentSessionRequest(intent, site));
  }

  return <SearchSummary
    history={report.kind === 'ready' ? {
      kind: 'ready',
      ...projectSearchCardHistory(report.value, report.value.daily, '28d', { now: Date.now() }, words),
    } : report.kind === 'failed' ? {
      kind: 'failed',
      title: text('plugins.seo.ui.searchHistoryCouldNotBe', 'Search history could not be read'),
      failure: report.failure,
      onRetry: retryReport,
    } : report}
    action={<Row gap="small" wrap>
      <Button title={text('plugins.seo.ui.openInSeo', 'Open in SEO')} size="small" variant="plain"
        onPress={() => { void host.openSurface({ pluginId: SEO_PLUGIN_ID, localId: 'growth' }, { siteId: site.id }); }} />
      {critical.length > 0
        ? <Button title={text('plugins.seo.ui.fixWithAgent2', 'Fix with agent')} size="small" variant="plain" onPress={fixWithAgent} />
        : null}
    </Row>}
  />;
}
