import {
  COMMUNITY_INDEX_HTTP_PATH_V1,
  CommunityIndexFollowingV1Schema,
  type RegistryItemSummaryV1,
} from '@happier-dev/protocol/registries';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';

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
    const response = await transport.request(`${COMMUNITY_INDEX_HTTP_PATH_V1}/following`, {
      method: 'GET',
      signal,
    });
    if (!response.ok) return { ok: false, code: 'failed' };
    const parsed = CommunityIndexFollowingV1Schema.safeParse(await response.json());
    return parsed.success
      ? { ok: true, listings: parsed.data.listings }
      : { ok: false, code: 'failed' };
  } finally {
    transport.dispose();
  }
}
