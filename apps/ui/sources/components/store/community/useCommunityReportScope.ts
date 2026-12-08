import * as React from 'react';
import { isCommunityIndexCatalogUrlV1 } from '@happier-dev/protocol/registries';

import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * The Account on the Home whose Store lists this source's items, or null. Reports travel over that Account's own
 * transport, so a Community source on another Home offers no Report here rather than sending it to the wrong place.
 */
export function useCommunityReportScope(
  sourceId: string,
): ServerAccountScope | null {
  const source = useRegistrySourceDescriptor(sourceId);
  const sourceUrl = source && 'url' in source ? source.url : undefined;
  const scope = useAccountSettingsScope();
  const serverId = scope?.serverId;
  const accountId = scope?.accountId;
  return React.useMemo(() => {
    if (
      !serverId ||
      !accountId ||
      !sourceUrl ||
      !isCommunityIndexCatalogUrlV1(sourceUrl)
    )
      return null;
    const home = originOf(getServerProfileById(serverId)?.serverUrl);
    return home !== null && home === originOf(sourceUrl)
      ? { serverId, accountId }
      : null;
  }, [accountId, serverId, sourceUrl]);
}
