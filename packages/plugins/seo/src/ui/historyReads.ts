import { useCallback, useSyncExternalStore } from 'react';
import { usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui';
import { createPluginUiHostApiResourceClient, createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { SeoCrawledPage, SeoDiff } from './model.js';

type ReadAction = <T>(id: string, input: Record<string, unknown>, signal: AbortSignal) => Promise<T>;

export const SEO_HISTORY_RESOURCE = { pluginId: SEO_PLUGIN_ID, localId: 'history' } as const;

// A bound host can survive keyed Site views changing. Resource entries are keyed by the exact Site operand.
const historyStores = new WeakMap<ReturnType<typeof usePluginHostApi>, ReturnType<typeof createPluginUiResourceStore>>();

function historyStore(host: ReturnType<typeof usePluginHostApi>) {
  const current = historyStores.get(host);
  if (current) return current;
  const client = createPluginUiHostApiResourceClient(host);
  function siteInput(reference: Parameters<typeof host.readResource>[0]) {
    return typeof reference === 'object' && 'siteId' in reference && typeof reference.siteId === 'string'
      ? { siteId: reference.siteId } : undefined;
  }
  const store = createPluginUiResourceStore({ client: {
    ...client,
    resourceKey: reference => siteInput(reference)?.siteId ?? '',
    readResource: (reference, options) => host.readResource(SEO_HISTORY_RESOURCE, { ...options, input: siteInput(reference) }),
    watchResource: (reference, listener, options) => host.watchResource(SEO_HISTORY_RESOURCE, listener, { ...options, input: siteInput(reference) }),
  } });
  historyStores.set(host, store);
  return store;
}

export function useSeoHistory(siteId: string) {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const { pending, ready, revision } = usePluginHostReadiness();
  const reference = { ...SEO_HISTORY_RESOURCE, siteId };
  const entry = historyStore(host).getEntry(reference);
  const subscribe = useCallback((listener: () => void) => active && !pending && ready !== false
    ? entry.subscribe(listener, true) : () => {}, [active, pending, ready, revision, entry]);
  const resource = useSyncExternalStore(subscribe, entry.getSnapshot, entry.getSnapshot);
  return { resource, refresh: entry.refresh };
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
