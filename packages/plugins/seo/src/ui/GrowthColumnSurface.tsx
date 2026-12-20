import * as React from 'react';
import type { PluginUiHostApi, RenderSurface } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, ErrorState, LoadingState, usePluginHostApi } from '@happier-dev/plugin-ui';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { SeoGrowthColumn } from './GrowthColumn.js';
import { siteRows } from './model.js';
import { SeoSiteForm } from './SiteForm.js';
import { useSeoSites } from './siteReads.js';
import { errorCode, errorMessage } from './useSeoRead.js';

const keywordsList = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.keywordsList };
const growthView = { pluginId: SEO_PLUGIN_ID, localId: 'growth' };
const scheduledList = { pluginId: 'happier.social', localId: 'scheduled-list' };
const SCHEDULED_LIST_ACTION_ID = 'happier.social/actions/scheduled-list';
const postsView = { pluginId: scheduledList.pluginId, localId: 'posts' };
/** The Posts page's tabs a person reaches from the column; each opens the page on that tab. */
const SOCIAL_VIEWS = [
  { id: 'queue', title: 'Queue', icon: 'list' },
  { id: 'published', title: 'Published', icon: 'send' },
  { id: 'replies', title: 'Replies', icon: 'chat' },
  { id: 'campaigns', title: 'Campaigns', icon: 'tag' },
] as const;

async function readKeywordLists(host: PluginUiHostApi, signal: AbortSignal) {
  const items: KeywordListRow[] = [];
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await host.executeAction(keywordsList, cursor ? { cursor } : {}, { signal });
    if (!page || typeof page !== 'object' || !('items' in page) || !Array.isArray(page.items)) {
      throw new Error('The list is unavailable.');
    }
    items.push(...(page.items as KeywordListRow[]));
    cursor = 'nextCursor' in page && typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
  } while (cursor);
  return items;
}

type KeywordListRow = Readonly<{ id: string; name: string; terms: readonly unknown[] }>;

function GrowthColumnSurface({ selectedId, keywordListId }: Readonly<{ selectedId: string | null; keywordListId: string | null | undefined }>) {
  const host = usePluginHostApi();
  const { value: sites, refresh: refreshSites } = useSeoSites();
  const rows = React.useMemo(() => sites.value ? siteRows(sites.value) : undefined, [sites.value]);
  // `null` while Social is not known to be installed; `needYou` is null when its post history could not be read.
  const [social, setSocial] = React.useState<Readonly<{ needYou: number | null }> | null>(null);
  const [keywordLists, setKeywordLists] = React.useState<readonly KeywordListRow[] | null>(null);
  const [search, setSearch] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void host.executeAction(scheduledList, { summary: true }, { signal }).then(
      (summary) => {
        const count = summary && typeof summary === 'object' && 'needYou' in summary ? summary.needYou : null;
        return { needYou: typeof count === 'number' ? count : null };
      },
      // The history lives on a Machine that can be away; whether Social is installed does not.
      () => host.executeAction('action.spec.get', { id: SCHEDULED_LIST_ACTION_ID, includeOutputSchema: false }, { signal })
        .then(() => ({ needYou: null })),
    ).then((next) => {
      if (!signal.aborted) setSocial(next);
    }).catch(() => {
      if (!signal.aborted) setSocial(null);
    });
    return () => controller.abort();
  }, [host]);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // The library is optional in the column: without Account storage the Keywords group is left out.
    void readKeywordLists(host, signal).then((lists) => {
      if (!signal.aborted) setKeywordLists(lists);
    }).catch(() => {
      if (!signal.aborted) setKeywordLists(null);
    });
    return () => controller.abort();
  }, [host]);

  if (!rows) {
    if (!sites.error) return <LoadingState title="Reading sites" rows={3} />;
    return (
      <ErrorState
        title="Sites could not be read"
        description={errorMessage(sites.error)}
        details={errorCode(sites.error)}
        retryLabel="Retry"
        onRetry={() => void refreshSites()}
      />
    );
  }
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
        rows: SOCIAL_VIEWS.map((view) => ({ ...view,
          ...(view.id === 'queue' && social.needYou ? { attention: `${social.needYou} need you` } : {}) })),
        selectedId: null,
        onSelect: (view) => void host.openSurface(postsView, { view }).catch(() => undefined),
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
