import { useSeoWords } from './useSeoWords.js';
import * as React from 'react';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import { readSocialAvailability } from './socialAvailability.js';
import { defineUiSurface, LoadingState, usePluginHostApi } from '@happier-dev/plugin-ui';
import { SEO_PLUGIN_ID, socialPostsView, socialScheduledList } from '../seoActionIds.js';
import { SeoGrowthColumn } from './GrowthColumn.js';
import { siteRows } from './model.js';
import { SeoSiteForm } from './SiteForm.js';
import { useSeoSites } from './siteReads.js';
import { SeoReadFailure } from './SeoReadFailure.js';
import { useSeoKeywordLists, useSeoReadRecovery } from './historyReads.js';
import { useSeoRead } from './useSeoRead.js';

const growthView = { pluginId: SEO_PLUGIN_ID, localId: 'growth' };
/** The Posts page's tabs a person reaches from the column; each opens the page on that tab. */
const SOCIAL_VIEWS = [
  { id: 'queue', icon: 'list' },
  { id: 'published', icon: 'send' },
  { id: 'replies', icon: 'chat' },
  { id: 'campaigns', icon: 'tag' },
] as const;

function GrowthColumnSurface({ selectedId, keywordListId }: Readonly<{ selectedId: string | null; keywordListId: string | null | undefined }>) {
  const words = useSeoWords();
  const { text } = words;
  const host = usePluginHostApi();
  const { value: sites, refresh: refreshSites } = useSeoSites();
  const rows = React.useMemo(() => sites.value ? siteRows(sites.value, {}, words) : undefined, [sites.value, words]);
  const [summary, retrySummary] = useSeoRead(async signal => {
    const result = await host.executeAction(socialScheduledList, { summary: true }, { signal });
    const count = result && typeof result === 'object' && 'needYou' in result ? result.needYou : null;
    return typeof count === 'number' ? count : null;
  }, [host]);
  const summaryFailed = summary.kind === 'failed';
  // The history lives on a Machine that can be away; whether Social is installed does not.
  const [availability, retryAvailability] = useSeoRead(
    summaryFailed ? signal => readSocialAvailability(host, signal) : null, [host],
  );
  useSeoReadRecovery(summaryFailed, retrySummary);
  useSeoReadRecovery(summaryFailed && availability.kind === 'failed', retryAvailability);
  const showSocial = summary.kind === 'ready' || (availability.kind === 'ready' && availability.value);
  const needYou = summary.kind === 'ready' ? summary.value : null;
  const [keywordsRead] = useSeoKeywordLists();
  const keywordLists = keywordsRead.kind === 'ready' ? keywordsRead.value : null;
  const [search, setSearch] = React.useState('');
  const [adding, setAdding] = React.useState(false);

  if (!rows) {
    if (!sites.error) return <LoadingState title={text('plugins.seo.ui.readingSites', 'Reading sites')} rows={3} />;
    return (
      <SeoReadFailure error={sites.error} title={text('plugins.seo.ui.sitesCouldNotBeRead', 'Sites could not be read')}
        onRetry={() => void refreshSites()} />
    );
  }
  const socialTitles = { queue: text('plugins.seo.ui.queue', 'Queue'), published: text('plugins.seo.ui.published', 'Published'), replies: text('plugins.seo.ui.replies', 'Replies'), campaigns: text('plugins.seo.ui.campaigns', 'Campaigns') };
  return (<>
    <SeoGrowthColumn
      sites={rows}
      selectedId={selectedId}
      onSelect={(siteId) => void host.openSurface(growthView, { siteId }).catch(() => undefined)}
      onAddSite={() => setAdding(true)}
      search={search}
      onSearchChange={setSearch}
      {...(keywordLists ? { keywords: {
        lists: keywordLists.map((list) => ({ id: list.id, name: list.name, terms: list.terms.length })),
        selectedId: keywordListId,
        onSelect: (listId: string | null) =>
          void host.openSurface(growthView, { view: 'keywords', ...(listId ? { listId } : {}) }).catch(() => undefined),
      } } : {})}
      social={showSocial ? {
        rows: SOCIAL_VIEWS.map((view) => ({ ...view, title: socialTitles[view.id],
          ...(view.id === 'queue' && needYou ? { attention: needYou === 1 ? text('plugins.seo.ui.1NeedsYou', '1 needs you')
            : text('plugins.seo.ui.needYou', '{count} need you', { count: needYou }) } : {}) })),
        selectedId: null,
        onSelect: (view) => void host.openSurface(socialPostsView, undefined, { subPath: view }).catch(() => undefined),
      } : null}
    />
    {adding ? <SeoSiteForm
      onCancel={() => setAdding(false)}
      onSave={(site) => {
        setAdding(false);
        if (sites.subscription !== 'live') void refreshSites();
        void host.openSurface(growthView, { siteId: site.id }).catch(() => undefined);
      }} /> : null}
  </>);
}

export const renderSurface: RenderSurface = defineUiSurface(({ launchInput }) => {
  const input = launchInput && typeof launchInput === 'object' ? launchInput as Record<string, unknown> : {};
  const keywordListId = input.view === 'keywords' ? (typeof input.listId === 'string' ? input.listId : null) : undefined;
  return <GrowthColumnSurface selectedId={typeof input.siteId === 'string' ? input.siteId : null} keywordListId={keywordListId} />;
});
