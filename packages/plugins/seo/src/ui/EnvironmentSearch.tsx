import { Button, Row, usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { Site } from '../sites.js';
import { auditIssues, fixCriticalIntent, projectSearchCardHistory, type SeoAgentIntent, type SeoAuditRead, type SeoReport } from './model.js';
import { SearchCard } from './Overview.js';
import { useSeoSites } from './siteReads.js';
import { useSeoRead } from './useSeoRead.js';
import { useSeoWords } from './useSeoWords.js';

export function seoAgentSessionRequest(intent: SeoAgentIntent, site?: Site) {
  return {
    sessionName: intent.title,
    prompt: intent.prompt,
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
  const [report, retryReport] = useSeoRead(signal => host.executeAction(
    { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.gscReport }, { siteId: site.id }, { signal },
  ) as Promise<SeoReport>, [host, site.id]);
  const [audit] = useSeoRead(signal => host.executeAction(
    { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.audit }, { siteId: site.id }, { signal },
  ) as Promise<SeoAuditRead>, [host, site.id]);

  const critical = audit.kind === 'ready' ? auditIssues(audit.value, words).filter(issue => issue.severity === 'Critical') : [];

  function fixWithAgent() {
    const intent = fixCriticalIntent({ id: site.id, name: site.displayName }, critical, words);
    void host.openNewSession(seoAgentSessionRequest(intent, site));
  }

  return <SearchCard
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
