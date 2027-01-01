import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { bindSeoCompletedCrawlReadingV1, readSeoCompletedCrawlSample } from '@happier-dev/seo-protocol/v1';
import { usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity, usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui';
import { createPluginUiHostApiResourceClient, createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { SEO_ACTION_IDS, SEO_PLACED_HISTORY_RESOURCE_ID, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { keywordLists } from '../keywords.js';
import type { SeoKeywordList } from './keywordModel.js';
import { shortSha, type SeoCrawl, type SeoCrawlList, type SeoDeployLabel, type SeoDiff } from './model.js';
import { useSeoRead } from './useSeoRead.js';
import type { SeoFormFactor } from './Speed.js';
import type { SeoCwvRead } from './speedModel.js';

export type SeoSpeedDemand = Readonly<{ url: string; formFactor: SeoFormFactor }>;
type SeoHistoryInput = Readonly<{ siteId: string; speed?: SeoSpeedDemand; placementRevision?: number }>;

export function parseSeoHistory(content: Readonly<{ bytes: Uint8Array }> | undefined) {
  if (!content) return null;
  try {
    return JSON.parse(new TextDecoder().decode(content.bytes)) as SeoCrawlList & { speed?: SeoCwvRead };
  } catch {
    return null;
  }
}

export function latestSuccessfulSeoCrawl(crawls: SeoCrawlList | null | undefined) {
  return crawls?.items.find(crawl => crawl.state === 'succeeded') ?? null;
}

export function completedSeoCrawlCheckSource(crawl: SeoCrawl) {
  return readSeoCompletedCrawlSample(crawl) ? { kind: 'qualified', binding: bindSeoCompletedCrawlReadingV1(crawl.siteId) } as const : null;
}

export function useSeoHomeCrawls(siteId: string | undefined, revision: number) {
  const host = usePluginHostApi();
  const [read] = useSeoRead(siteId ? signal => host.executeAction(
    { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.crawlsList }, { siteId }, { signal },
  ) as Promise<SeoCrawlList> : null, [host, siteId, revision]);
  return read;
}

type AccountDataSelection = Parameters<NonNullable<ReturnType<typeof usePluginUiDataClientOrNull>>['watchAccountData']>[0];

export function useSeoAccountDataChanges(selection: AccountDataSelection | null, onChange: () => void) {
  const { active } = usePluginSurfaceActivity();
  const data = usePluginUiDataClientOrNull();
  useEffect(() => {
    if (!active || !selection || !data) return;
    const controller = new AbortController();
    let watch: Readonly<{ dispose(): void }> | undefined;
    void data.watchAccountData(selection, () => {
      if (!controller.signal.aborted) onChange();
    }, { signal: controller.signal }).then(opened => {
      if (controller.signal.aborted) opened.dispose();
      else watch = opened;
    }).catch(() => { /* Reads still have their ordinary recovery actions. */ });
    return () => { controller.abort(); watch?.dispose(); };
  }, [active, data, onChange, selection]);
}

/** The Machine or Home that answers came back: read again what failed while it was away. */
export function useSeoReadRecovery(failed: boolean, retry: () => void) {
  const { revision } = usePluginHostReadiness();
  const failedRef = useRef(failed);
  failedRef.current = failed;
  useEffect(() => {
    if (failedRef.current) retry();
  }, [revision, retry]);
}

export const keywordListChanges = { kind: 'collection', collectionId: keywordLists.id } as const;
const keywordListAction = { pluginId: SEO_PLUGIN_ID, localId: SEO_ACTION_IDS.keywordsList };

export function useSeoKeywordLists() {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const result = useSeoRead(active ? async signal => {
    const items: SeoKeywordList[] = [];
    let cursor: string | null = null;
    do {
      signal.throwIfAborted();
      const page = await host.executeAction(keywordListAction, cursor ? { cursor } : {}, { signal }) as
        { items: readonly SeoKeywordList[]; nextCursor: string | null };
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    return items;
  } : null, [host]);
  useSeoAccountDataChanges(keywordListChanges, result[1]);
  useSeoReadRecovery(result[0].kind === 'failed', result[1]);
  return result;
}

// The Site operand selects the placed reads. A legacy full SEO dataKv hint also matches it.
export function useSeoHomeRevision(siteId: string | undefined) {
  const [revision, setRevision] = useState(0);
  const selection = useMemo(() => siteId ? { kind: 'kv' as const, key: siteId } : null, [siteId]);
  useSeoAccountDataChanges(selection, useCallback(() => setRevision(current => current + 1), []));
  return revision;
}

export const SEO_PLACED_HISTORY_RESOURCE = { pluginId: SEO_PLUGIN_ID, localId: SEO_PLACED_HISTORY_RESOURCE_ID } as const;
export const SEO_HISTORY_RESOURCE = { pluginId: SEO_PLUGIN_ID, localId: 'history' } as const;

// A bound host can survive keyed Site views changing. Resource entries are keyed by the exact Site operand.
const historyStores = new WeakMap<ReturnType<typeof usePluginHostApi>, ReturnType<typeof createPluginUiResourceStore>>();

function historyResource(reference: Parameters<ReturnType<typeof usePluginHostApi>['readResource']>[0]) {
  return typeof reference === 'object' && 'localId' in reference && reference.localId === SEO_PLACED_HISTORY_RESOURCE_ID
    ? SEO_PLACED_HISTORY_RESOURCE : SEO_HISTORY_RESOURCE;
}

function historyStore(host: ReturnType<typeof usePluginHostApi>) {
  const current = historyStores.get(host);
  if (current) return current;
  const client = createPluginUiHostApiResourceClient(host);
  function siteInput(reference: Parameters<typeof host.readResource>[0]): { siteId: string } | { siteId: string; speed: { url: string; formFactor: SeoFormFactor } } | undefined {
    if (typeof reference !== 'object' || !('siteId' in reference) || typeof reference.siteId !== 'string') return undefined;
    const { siteId, speed } = reference as SeoHistoryInput;
    return speed ? { siteId, speed: { url: speed.url, formFactor: speed.formFactor } } : { siteId };
  }
  const store = createPluginUiResourceStore({ client: {
    ...client,
    resourceKey: reference => {
      const input = siteInput(reference);
      return input ? JSON.stringify(reference) : '';
    },
    readResource: (reference, options) => host.readResource(historyResource(reference), { ...options, input: siteInput(reference) }),
    watchResource: (reference, listener, options) => host.watchResource(historyResource(reference), listener, { ...options, input: siteInput(reference) }),
  } });
  historyStores.set(host, store);
  return store;
}

export function useSeoHistory(siteId: string, cloud: boolean, speed: SeoSpeedDemand | undefined) {
  const { resource, refresh, pending, ready } = useBoundSeoHistory(
    { ...SEO_HISTORY_RESOURCE, siteId, ...(speed ? { speed } : {}) }, !cloud, true);
  // Without its Machine the Resource never starts, so a Cloud Site's crawls have to be read from Home instead.
  const machineUnavailable = !pending && (ready === false || resource.error !== undefined);
  // What the page already read stays; the App says when the computer behind it went away.
  return { resource, refresh, machineUnavailable, machineOffline: !pending && ready === false };
}

export function useSeoPlacedHistory(siteId: string, placementRevision: number | undefined, enabled: boolean) {
  return useBoundSeoHistory({ ...SEO_PLACED_HISTORY_RESOURCE, siteId, placementRevision }, enabled, false);
}

function useBoundSeoHistory(reference: SeoHistoryInput & typeof SEO_HISTORY_RESOURCE | SeoHistoryInput & typeof SEO_PLACED_HISTORY_RESOURCE,
  enabled: boolean, requiresMachine: boolean) {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const { pending, ready, revision } = usePluginHostReadiness(requiresMachine);
  const entry = historyStore(host).getEntry(reference);
  const subscribe = useCallback((listener: () => void) => active && enabled && !pending && ready !== false
    ? entry.subscribe(listener, true) : () => {}, [active, enabled, pending, ready, revision, entry]);
  const resource = useSyncExternalStore(subscribe, entry.getSnapshot, entry.getSnapshot);
  return { resource, refresh: entry.refresh, pending, ready };
}

/** The App opens private deploy receipts through the Account that can read them. A receipt doesn't change, so each is read once. */
export function useSeoPrivateDeployLabels(serverId: string | undefined, crawls: readonly SeoCrawl[] | undefined) {
  const host = usePluginHostApi();
  const receipts = useMemo(() => {
    const byId = new Map<string, string | null>();
    for (const crawl of crawls ?? []) {
      if (crawl.trigger === 'deploy' && crawl.deploymentId && crawl.commitSha === null) {
        byId.set(crawl.deploymentId, crawl.environmentId);
      }
    }
    return byId;
  }, [crawls]);
  const answered = useRef<Readonly<{ host: typeof host; serverId: string; ids: ReadonlySet<string>; labels: Readonly<Record<string, SeoDeployLabel>> }> | null>(null);
  const known = answered.current?.host === host && answered.current.serverId === serverId ? answered.current : null;
  const missing = [...receipts].filter(([deploymentId]) => !known?.ids.has(deploymentId));
  useSeoRead(serverId && missing.length > 0 ? async signal => {
    const results = await Promise.allSettled(missing.map(async ([deploymentId, environmentId]) => {
      const receipt = await host.executeAction('deployments.receipts.get', {
        serverId, deploymentId, ...(environmentId ? { environmentId } : {}), projection: 'investigation',
      }, { signal });
      if (!receipt.ok) return null;
      const built = receipt.investigation?.sourceLabel;
      return { deploymentId, version: built?.kind === 'repository' ? shortSha(built.sha) : null };
    }));
    if (signal.aborted) return;
    const read = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
    answered.current = {
      host, serverId, ids: new Set([...known?.ids ?? [], ...read.map(({ deploymentId }) => deploymentId)]),
      labels: { ...known?.labels, ...Object.fromEntries(read.flatMap(({ deploymentId, version }) => version ? [[deploymentId, { version }]] : [])) },
    };
  } : null, [host, serverId, receipts]);
  return known?.labels;
}

export function mergeCrawlDiff(previous: SeoDiff, next: SeoDiff): SeoDiff {
  return {
    ...next,
    changes: [...previous.changes, ...next.changes],
    counts: {
      critical: previous.counts.critical + next.counts.critical,
      warning: previous.counts.warning + next.counts.warning,
      info: previous.counts.info + next.counts.info,
    },
  };
}
