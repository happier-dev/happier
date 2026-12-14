import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import {
  COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1,
  COMMUNITY_INDEX_HTTP_PATH_V1,
  CommunityIndexFollowingV1Schema,
  HAPPIER_COMMUNITY_SOURCE_ID,
  REGISTRY_ACTION_OUTPUT_SCHEMAS_V1,
  type RegistryItemSummaryV1,
} from '@happier-dev/protocol/registries';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';

export type CommunityIndexFollowingResult =
  | Readonly<{ ok: true; listings: readonly RegistryItemSummaryV1[] }>
  | Readonly<{ ok: false; code: 'failed' }>;

/**
 * Reads published listings from creators the current Account follows through the
 * canonical `community.following.list` route (`GET /v1/community-index/following`).
 */
export async function readCommunityFollowingListings(
  scope: ServerAccountScope,
  signal?: AbortSignal,
): Promise<CommunityIndexFollowingResult> {
  const transport = await captureActionAccountTransport(scope, signal);
  try {
    const home = getServerProfileById(scope.serverId);
    if (!home) return { ok: false, code: 'failed' };
    const response = await transport.request(`${COMMUNITY_INDEX_HTTP_PATH_V1}/following`, {
      method: 'GET',
      signal,
    });
    if (!response.ok) return { ok: false, code: 'failed' };
    const parsed = CommunityIndexFollowingV1Schema.safeParse(await response.json());
    if (!parsed.success) return { ok: false, code: 'failed' };
    if (!parsed.data.listings.length) return { ok: true, listings: [] };

    const canonicalHomeUrl = home.canonicalServerUrl ?? home.serverUrl;
    const customCatalogUrl = isHappierCloudServerUrl(canonicalHomeUrl) ? null
      : new URL(COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, home.publicServerUrl ?? canonicalHomeUrl).href;
    const registry = await scopedHomeActionExecutor(scope)('registries.sources.list', {}, {
      surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, signal,
    });
    if (!registry.ok || !transport.accountLifetime.isCurrent()) return { ok: false, code: 'failed' };
    // The registry action validates its output before returning it.
    const { sources } = registry.result as ReturnType<typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list']['parse']>;
    const source = sources.find(candidate => candidate.enabled && (customCatalogUrl === null
      ? candidate.id === HAPPIER_COMMUNITY_SOURCE_ID
      : candidate.origin.kind === 'user' && candidate.format === 'happier-catalog'
        && new URL(candidate.url).href === customCatalogUrl));
    if (!source) return { ok: false, code: 'failed' };

    return { ok: true, listings: parsed.data.listings.map(listing => ({ ...listing, sourceId: source.id })) };
  } finally {
    transport.dispose();
  }
}
