import { useLivePluginResourceProjection } from '@happier-dev/plugin-ui';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID, SEO_SITES_RESOURCE_ID } from '../seoActionIds.js';
import type { Site } from '../sites.js';

export const SEO_SITES_RESOURCE = { pluginId: SEO_PLUGIN_ID, localId: SEO_SITES_RESOURCE_ID } as const;
const decoder = new TextDecoder();
const sitesProjection = {
  decode: ({ bytes }: Readonly<{ bytes: Uint8Array }>) => (JSON.parse(decoder.decode(bytes)) as { items: Site[] }).items,
};

export function useSeoSites(options?: Readonly<{ enabled?: boolean }>) {
  return useLivePluginResourceProjection(SEO_SITES_RESOURCE, sitesProjection, snapshot => snapshot, options);
}

export function seoSearchReportIdentity(site: Pick<Site, 'serverId' | 'id' | 'gscProperty'>): string {
  return JSON.stringify([SEO_ACTION_IDS.gscReport, site.serverId, site.id, site.gscProperty]);
}
