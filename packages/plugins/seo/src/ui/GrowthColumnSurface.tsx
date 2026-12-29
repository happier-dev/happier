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
import { useSeoKeywordLists } from './historyReads.js';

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
  // `null` while Social is not known to be installed; `needYou` is null when its post history could not be read.
  const [social, setSocial] = React.useState<Readonly<{ needYou: number | null }> | null>(null);
  const [keywordsRead] = useSeoKeywordLists();
  const keywordLists = keywordsRead.kind === 'ready' ? keywordsRead.value : null;
  const [search, setSearch] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void host.executeAction(socialScheduledList, { summary: true }, { signal }).then(
      (summary) => {
        const count = summary && typeof summary === 'object' && 'needYou' in summary ? summary.needYou : null;
        return { needYou: typeof count === 'number' ? count : null };
      },
      // The history lives on a Machine that can be away; whether Social is installed does not.
      () => readSocialAvailability(host, signal)
        .then(available => available ? { needYou: null } : null),
    ).then((next) => {
      if (!signal.aborted) setSocial(next);
    }).catch(() => {
      if (!signal.aborted) setSocial(null);
    });
    return () => controller.abort();
  }, [host]);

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
      social={social === null ? null : {
        rows: SOCIAL_VIEWS.map((view) => ({ ...view, title: socialTitles[view.id],
          ...(view.id === 'queue' && social.needYou ? { attention: social.needYou === 1 ? text('plugins.seo.ui.1NeedsYou', '1 needs you')
            : text('plugins.seo.ui.needYou', '{count} need you', { count: social.needYou }) } : {}) })),
        selectedId: null,
        onSelect: (view) => void host.openSurface(socialPostsView, undefined, { subPath: view }).catch(() => undefined),
      }}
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
