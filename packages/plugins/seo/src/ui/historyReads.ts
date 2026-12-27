import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity, usePluginUiDataClientOrNull } from '@happier-dev/plugin-ui';
import { createPluginUiHostApiResourceClient, createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { SeoCrawlList, SeoDiff } from './model.js';
import type { SeoFormFactor } from './Speed.js';
import type { SeoCwvRead } from './speedModel.js';

export type SeoSpeedDemand = Readonly<{ url: string; formFactor: SeoFormFactor }>;
type SeoHistoryInput = Readonly<{ siteId: string; speed?: SeoSpeedDemand }>;

export function parseSeoHistory(content: Readonly<{ bytes: Uint8Array }> | undefined) {
  if (!content) return null;
  try {
    return JSON.parse(new TextDecoder().decode(content.bytes)) as SeoCrawlList & { speed?: SeoCwvRead };
  } catch {
    return null;
  }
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

// The Site operand selects the placed reads. A legacy full SEO dataKv hint also matches it.
export function useSeoHomeRevision(siteId: string | undefined) {
  const [revision, setRevision] = useState(0);
  const selection = useMemo(() => siteId ? { kind: 'kv' as const, key: siteId } : null, [siteId]);
  useSeoAccountDataChanges(selection, useCallback(() => setRevision(current => current + 1), []));
  return revision;
}

export const SEO_HISTORY_RESOURCE = { pluginId: SEO_PLUGIN_ID, localId: 'history' } as const;

// A bound host can survive keyed Site views changing. Resource entries are keyed by the exact Site operand.
const historyStores = new WeakMap<ReturnType<typeof usePluginHostApi>, ReturnType<typeof createPluginUiResourceStore>>();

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
      return input ? JSON.stringify(input) : '';
    },
    readResource: (reference, options) => host.readResource(SEO_HISTORY_RESOURCE, { ...options, input: siteInput(reference) }),
    watchResource: (reference, listener, options) => host.watchResource(SEO_HISTORY_RESOURCE, listener, { ...options, input: siteInput(reference) }),
  } });
  historyStores.set(host, store);
  return store;
}

export function useSeoHistory(siteId: string, cloud: boolean, speed: SeoSpeedDemand | undefined) {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const { pending, ready, revision } = usePluginHostReadiness();
  const reference = { ...SEO_HISTORY_RESOURCE, siteId, ...(speed ? { speed } : {}) };
  const entry = historyStore(host).getEntry(reference);
  const subscribe = useCallback((listener: () => void) => active && !cloud && !pending && ready !== false
    ? entry.subscribe(listener, true) : () => {}, [active, cloud, pending, ready, revision, entry]);
  const resource = useSyncExternalStore(subscribe, entry.getSnapshot, entry.getSnapshot);
  // Without its Machine the Resource never starts, so a Cloud Site's crawls have to be read from Home instead.
  const machineUnavailable = !pending && (ready === false || resource.error !== undefined);
  // What the page already read stays; the App says when the computer behind it went away.
  return { resource, refresh: entry.refresh, machineUnavailable, machineOffline: !pending && ready === false };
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
