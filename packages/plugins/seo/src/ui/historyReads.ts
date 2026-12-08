import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useLivePluginResource, usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui';
import { createPluginUiHostApiResourceClient, createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { SeoCrawledPage, SeoDiff } from './model.js';

type ReadAction = <T>(id: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<T>;

export const SEO_HISTORY_RESOURCE = { pluginId: SEO_PLUGIN_ID, localId: 'history' } as const;

/** The rail has no launch operand. Bind the selected site's input on the same Resource store. */
export function useSeoHistory(railSiteId: string | undefined) {
  const host = usePluginHostApi();
  const launched = useLivePluginResource(SEO_HISTORY_RESOURCE, { enabled: railSiteId === undefined });
  const { active } = usePluginSurfaceActivity();
  const { pending, ready, revision } = usePluginHostReadiness();
  const entry = useMemo(() => {
    const client = createPluginUiHostApiResourceClient(host);
    const input = railSiteId ? { siteId: railSiteId } : undefined;
    return createPluginUiResourceStore({ client: {
      ...client,
      readResource: (resource, options) => host.readResource(resource, { ...options, input }),
      watchResource: (resource, listener, options) => host.watchResource(resource, listener, { ...options, input }),
    } }).getEntry(SEO_HISTORY_RESOURCE);
  }, [host, railSiteId]);
  const subscribe = useCallback((listener: () => void) => railSiteId && active && !pending
    ? entry.subscribe(listener, true) : () => {}, [railSiteId, active, pending, ready, revision, entry]);
  const resource = useSyncExternalStore(subscribe, entry.getSnapshot, entry.getSnapshot);
  return railSiteId === undefined ? launched : { resource, refresh: entry.refresh };
}

async function* pages<T extends { nextCursor: string | null }>(
  read: ReadAction, id: string, siteId: string, crawlId: string, signal: AbortSignal,
) {
  let after: string | null = null;
  do {
    signal.throwIfAborted();
    const page: T = await read(id, { siteId, crawlId, ...(after ? { after } : {}) }, signal);
    yield page;
    after = page.nextCursor;
  } while (after);
}

export async function readCrawlPages(read: ReadAction, siteId: string, crawlId: string, signal: AbortSignal) {
  const result: SeoCrawledPage[] = [];
  for await (const page of pages<{ items: SeoCrawledPage[]; nextCursor: string | null }>(read, SEO_ACTION_IDS.pagesList, siteId, crawlId, signal)) {
    result.push(...page.items);
  }
  return result;
}

export async function readCrawlDiff(read: ReadAction, siteId: string, crawlId: string, signal: AbortSignal) {
  let result: SeoDiff | undefined;
  for await (const page of pages<SeoDiff>(read, SEO_ACTION_IDS.crawlDiff, siteId, crawlId, signal)) {
    if (!result) {
      result = page;
      continue;
    }
    result.changes.push(...page.changes);
    result.counts.critical += page.counts.critical;
    result.counts.warning += page.counts.warning;
    result.counts.info += page.counts.info;
    result.nextCursor = page.nextCursor;
  }
  if (!result) throw new Error('The crawl comparison was unavailable.');
  return result;
}
