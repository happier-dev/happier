import * as React from 'react';
import { isCommunityIndexCatalogUrlV1 } from '@happier-dev/protocol/registries';

import { useRegistrySourceDescriptor } from '@/registries/useRegistrySourceRevision';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { CommunityIndexReportTarget } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The matched Home Action or this admitted Community catalog's public report endpoint. */
export function useCommunityReportTarget(
  sourceId: string,
): CommunityIndexReportTarget | null {
  const source = useRegistrySourceDescriptor(sourceId);
  const sourceUrl = source && 'url' in source ? source.url : undefined;
  const scope = useAccountSettingsScope();
  const serverId = scope?.serverId;
  const accountId = scope?.accountId;
  return React.useMemo(() => resolveCommunityReportTarget(sourceUrl,
    serverId && accountId ? { serverId, accountId } : null), [accountId, serverId, sourceUrl]);
}

export function resolveCommunityReportTarget(
  sourceUrl: string | undefined, scope: ServerAccountScope | null,
): CommunityIndexReportTarget | null {
  if (!sourceUrl || !isCommunityIndexCatalogUrlV1(sourceUrl)) return null;
  const home = scope ? originOf(getServerProfileById(scope.serverId)?.serverUrl) : null;
  return scope && home !== null && home === originOf(sourceUrl)
    ? { kind: 'governed', scope }
    : { kind: 'public', catalogUrl: sourceUrl };
}
