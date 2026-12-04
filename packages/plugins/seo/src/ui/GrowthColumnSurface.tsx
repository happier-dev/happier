import * as React from 'react';
import type { PluginUiHostApi, RenderSurface } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface, ErrorState, LoadingState, usePluginHostApi } from '@happier-dev/plugin-ui';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { Site } from '../sites.js';
import { SeoGrowthColumn } from './GrowthColumn.js';
import { siteRows, type SeoSiteRow } from './model.js';

const sitesList = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.sitesList };
const keywordsList = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.keywordsList };
const growthView = { pluginId: SEO_PLUGIN_ID, localId: 'growth' };
const scheduledList = { pluginId: 'happier.social', localId: 'scheduled-list' };
const postsView = { pluginId: scheduledList.pluginId, localId: 'posts' };

type ScheduledPost = Readonly<{
  outcome: { status: string } | null;
  automation: { enabled: boolean; missedSchedules?: readonly unknown[] } | null;
}>;

async function readPages<T>(host: PluginUiHostApi, action: typeof sitesList | typeof keywordsList | typeof scheduledList, signal: AbortSignal) {
  const items: T[] = [];
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await host.executeAction(action, cursor ? { cursor } : {}, { signal });
    if (!page || typeof page !== 'object' || !('items' in page) || !Array.isArray(page.items)) {
      throw new Error('The list is unavailable.');
    }
    items.push(...(page.items as T[]));
    cursor = 'nextCursor' in page && typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
  } while (cursor);
  return items;
}

function needsYou(post: ScheduledPost): boolean {
  if (post.outcome === null) return post.automation?.enabled === true && !!post.automation.missedSchedules?.length;
  return ['failed', 'partial', 'outcome_unknown'].includes(post.outcome.status);
}

type SitesState =
  | 'loading'
  | Readonly<{ kind: 'failed'; code: string; message: string }>
  | SeoSiteRow[];

const readErrorCode = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'seo_sites_read_failed';
const readErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Sites could not be read.';

type KeywordListRow = Readonly<{ id: string; name: string; terms: readonly unknown[] }>;

function GrowthColumnSurface({ selectedId, keywordListId }: Readonly<{ selectedId: string | null; keywordListId: string | null | undefined }>) {
  const host = usePluginHostApi();
  const [sites, setSites] = React.useState<SitesState>('loading');
  const [attempt, setAttempt] = React.useState(0);
  const [socialCount, setSocialCount] = React.useState<number | null>(null);
  const [keywordLists, setKeywordLists] = React.useState<readonly KeywordListRow[] | null>(null);
  const [search, setSearch] = React.useState('');
  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setSites('loading');
    void readPages<Site>(host, sitesList, signal).then(siteRows).then((rows) => {
      if (!signal.aborted) setSites(rows);
    }).catch((error) => {
      if (!signal.aborted) setSites({ kind: 'failed', code: readErrorCode(error), message: readErrorMessage(error) });
    });
    return () => controller.abort();
  }, [host, attempt]);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readPages<ScheduledPost>(host, scheduledList, signal).then((posts) => {
      if (!signal.aborted) setSocialCount(posts.filter(needsYou).length);
    }).catch(() => {
      if (!signal.aborted) setSocialCount(null);
    });
    return () => controller.abort();
  }, [host]);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // The library is optional in the column: without Account storage the Keywords group is left out.
    void readPages<KeywordListRow>(host, keywordsList, signal).then((lists) => {
      if (!signal.aborted) setKeywordLists(lists);
    }).catch(() => {
      if (!signal.aborted) setKeywordLists(null);
    });
    return () => controller.abort();
  }, [host]);

  if (sites === 'loading') return <LoadingState title="Reading sites" rows={3} />;
  if (!Array.isArray(sites)) {
    return (
      <ErrorState
        title="Sites could not be read"
        description={sites.message}
        details={sites.code}
        retryLabel="Retry"
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  }
  return (
    <SeoGrowthColumn
      sites={sites}
      selectedId={selectedId}
      onSelect={(siteId) => void host.openSurface(growthView, { siteId }).catch(() => undefined)}
      search={search}
      onSearchChange={setSearch}
      {...(keywordLists ? { keywords: {
        lists: keywordLists.map((list) => ({ id: list.id, name: list.name, terms: list.terms.length })),
        selectedId: keywordListId,
        onSelect: (listId: string | null) =>
          void host.openSurface(growthView, { view: 'keywords', ...(listId ? { listId } : {}) }).catch(() => undefined),
      } } : {})}
      social={socialCount === null ? null : {
        rows: [{ id: postsView.localId, title: 'Posts', ...(socialCount ? { detail: `${socialCount} need you` } : {}) }],
        selectedId: null,
        onSelect: () => void host.openSurface(postsView).catch(() => undefined),
      }}
    />
  );
}

export const renderSurface: RenderSurface = defineUiSurface(({ launchInput }) => {
  const input = launchInput && typeof launchInput === 'object' ? launchInput as Record<string, unknown> : {};
  const keywordListId = input.view === 'keywords' ? (typeof input.listId === 'string' ? input.listId : null) : undefined;
  return <GrowthColumnSurface selectedId={typeof input.siteId === 'string' ? input.siteId : null} keywordListId={keywordListId} />;
});
