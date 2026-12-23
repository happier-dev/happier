import { useCallback, useSyncExternalStore } from 'react';
import { usePluginHostApi, usePluginHostReadiness, usePluginSurfaceActivity } from '@happier-dev/plugin-ui';
import { createPluginUiHostApiResourceClient, createPluginUiResourceStore } from '@happier-dev/plugin-ui/advanced';
import { SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { SeoDiff } from './model.js';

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
  // Without its Machine the Resource never starts, so a Cloud Site's crawls have to be read from Home instead.
  const machineUnavailable = !pending && (ready === false || resource.error !== undefined);
  return { resource, refresh: entry.refresh, machineUnavailable };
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
